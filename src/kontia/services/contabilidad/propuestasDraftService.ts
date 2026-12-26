/**
 * KONTIA — Gestión de propuestas contables en borrador (draft)
 * ---------------------------------------------------------------------------
 * Provee las 4 operaciones del ciclo de vida de drafts:
 *   1. Validación local espejo del servidor (centavos exactos, lado único, cuadre).
 *   2. Edición de fecha, concepto y partidas de un draft vía RPC
 *      `update_accounting_proposal_draft`.
 *   3. Descarte de draft con motivo obligatorio y auditoría inmutable vía RPC
 *      `discard_accounting_proposal_draft`.
 *   4. Regeneración desde CFDI usando la clasificación/reglas actuales vía
 *      `construirPolizaCfdi` → `save_cfdi_accounting_proposal` (ON CONFLICT UPDATE).
 *   5. Detección previa de CFDI ya contabilizados (pólizas posted vigentes no
 *      revertidas u otra propuesta posted) para bloquear aprobación y ofrecer
 *      descarte claro en la UI.
 */
import { getSupabase } from '@/kontia/lib/supabase';
import { centavosExactos } from './paqueteAnexo24';
import { construirPolizaCfdi } from './constructorPolizaCfdi';

export interface LineaDraft {
  account_id: string;
  debit: string;
  credit: string;
  concept?: string;
  rfc?: string;
  uuid_cfdi?: string;
}

export interface PropuestaDraftItem {
  id: string;
  source_key?: string | null;
  source_data?: Record<string, unknown> | null;
  rule_version?: string | null;
  concept: string;
  status: string;
  entry_date: string;
  lines: LineaDraft[];
  journal_entry_id: string | null;
  created_at?: string | null;
}

export interface ConflictoCfdiPosteado {
  cfdiUuid: string;
  entryId?: string | undefined;
  entryNumber?: number | undefined;
  entryDate?: string | undefined;
  proposalId?: string | undefined;
  motivo: string;
}

export interface ResultadoValidacionDraft {
  ok: boolean;
  totalDebe: bigint;
  totalHaber: bigint;
  error?: string;
}

/**
 * Valida partidas de borrador usando centavos exactos (BigInt), igual que
 * `public._validate_proposal_lines`. Nunca redondea ni modifica importes.
 */
export function validarLineasDraft(lineas: LineaDraft[]): ResultadoValidacionDraft {
  if (!Array.isArray(lineas) || lineas.length < 2) {
    return {
      ok: false,
      totalDebe: 0n,
      totalHaber: 0n,
      error: 'Se requieren al menos dos partidas.',
    };
  }

  let debe = 0n;
  let haber = 0n;

  for (let i = 0; i < lineas.length; i++) {
    const l = lineas[i];
    if (!l || !l.account_id || !l.account_id.trim()) {
      return {
        ok: false,
        totalDebe: debe,
        totalHaber: haber,
        error: `La partida ${i + 1} requiere una cuenta contable.`,
      };
    }

    let d: bigint;
    let c: bigint;
    try {
      d = BigInt(centavosExactos(String(l.debit ?? '').trim() || '0'));
      c = BigInt(centavosExactos(String(l.credit ?? '').trim() || '0'));
    } catch {
      return {
        ok: false,
        totalDebe: debe,
        totalHaber: haber,
        error: `La partida ${i + 1} tiene importes inválidos. Usa centavos exactos (hasta 2 decimales).`,
      };
    }

    if (d < 0n || c < 0n) {
      return {
        ok: false,
        totalDebe: debe,
        totalHaber: haber,
        error: `La partida ${i + 1} no puede tener importes negativos.`,
      };
    }

    if ((d > 0n) === (c > 0n)) {
      return {
        ok: false,
        totalDebe: debe,
        totalHaber: haber,
        error: `La partida ${i + 1} debe tener un único lado positivo (Debe o Haber).`,
      };
    }

    debe += d;
    haber += c;
  }

  if (debe <= 0n || debe !== haber) {
    return {
      ok: false,
      totalDebe: debe,
      totalHaber: haber,
      error: 'La propuesta no cuadra exactamente (Debe y Haber deben ser iguales y mayores a 0).',
    };
  }

  return { ok: true, totalDebe: debe, totalHaber: haber };
}

/** Formatea centavos en BigInt a cadena con 2 decimales (`123.45`). */
export function formatearCentavos(centavos: bigint): string {
  const signo = centavos < 0n ? '-' : '';
  const abs = centavos < 0n ? -centavos : centavos;
  const pesos = abs / 100n;
  const cents = String(abs % 100n).padStart(2, '0');
  return `${signo}${pesos}.${cents}`;
}

/** Extrae el UUID de CFDI asociado a una propuesta (desde source_data o líneas). */
export function extraerUuidsCfdiDePropuesta(p: PropuestaDraftItem): string[] {
  const set = new Set<string>();
  const srcUuid = p.source_data?.['uuid'];
  if (typeof srcUuid === 'string' && srcUuid.trim()) {
    set.add(srcUuid.trim().toUpperCase());
  }
  for (const l of p.lines ?? []) {
    if (typeof l.uuid_cfdi === 'string' && l.uuid_cfdi.trim()) {
      set.add(l.uuid_cfdi.trim().toUpperCase());
    }
  }
  return Array.from(set);
}

/** Extrae el ID interno `cfdi_documents.id` cuando `source_key` tiene formato `cfdi:<uuid>`. */
export function extraerCfdiDocumentId(sourceKey?: string | null): string | null {
  if (!sourceKey || !sourceKey.startsWith('cfdi:')) return null;
  const id = sourceKey.slice('cfdi:'.length).trim();
  return id.length > 0 ? id : null;
}

/**
 * Resuelve (puro) qué borradores tienen conflicto contra pólizas posteadas
 * vigentes o propuestas posteadas del mismo origen.
 */
export function mapearConflictosCfdiPosteados(params: {
  propuestas: PropuestaDraftItem[];
  cfdiIdToUuid: Map<string, string>;
  lineasPosteadas: Array<{
    uuid_cfdi: string;
    journal_entry_id: string;
    entry_number?: number | undefined;
    entry_date?: string | undefined;
  }>;
  propuestasPosteadasPorSourceKey: Map<string, { id: string; journal_entry_id: string | null }>;
}): Record<string, ConflictoCfdiPosteado> {
  const porUuid = new Map<
    string,
    { journal_entry_id: string; entry_number?: number | undefined; entry_date?: string | undefined }
  >();
  for (const lp of params.lineasPosteadas) {
    const key = String(lp.uuid_cfdi ?? '').trim().toUpperCase();
    if (key && !porUuid.has(key)) {
      porUuid.set(key, lp);
    }
  }

  const conflictos: Record<string, ConflictoCfdiPosteado> = {};

  for (const p of params.propuestas) {
    if (p.status !== 'draft') continue;

    // 1. Revisar otra propuesta posted con la misma source_key.
    const sKey = p.source_key ?? '';
    const postedProp = sKey ? params.propuestasPosteadasPorSourceKey.get(sKey) : undefined;
    if (postedProp && postedProp.id !== p.id) {
      const cfdiDocId = extraerCfdiDocumentId(sKey);
      const uuid =
        (cfdiDocId ? params.cfdiIdToUuid.get(cfdiDocId) : undefined) ??
        extraerUuidsCfdiDePropuesta(p)[0] ??
        sKey;
      conflictos[p.id] = {
        cfdiUuid: uuid,
        entryId: postedProp.journal_entry_id ?? undefined,
        proposalId: postedProp.id,
        motivo: 'Ya existe una póliza contabilizada para este mismo origen.',
      };
      continue;
    }

    // 2. Revisar UUIDs en source_key (`cfdi:<id>`), source_data.uuid y líneas.
    const uuids = new Set(extraerUuidsCfdiDePropuesta(p));
    const cfdiDocId = extraerCfdiDocumentId(sKey);
    if (cfdiDocId) {
      const resuelto = params.cfdiIdToUuid.get(cfdiDocId);
      if (resuelto) uuids.add(resuelto.trim().toUpperCase());
    }

    for (const uuid of uuids) {
      const hit = porUuid.get(uuid);
      if (hit) {
        const ref = hit.entry_number ? `#${hit.entry_number}` : hit.journal_entry_id.slice(0, 8);
        const fechaTxt = hit.entry_date ? ` (${hit.entry_date})` : '';
        conflictos[p.id] = {
          cfdiUuid: uuid,
          entryId: hit.journal_entry_id,
          entryNumber: hit.entry_number,
          entryDate: hit.entry_date,
          motivo: `CFDI ya contabilizado en póliza ${ref}${fechaTxt}. Descarta este borrador para evitar duplicar.`,
        };
        break;
      }
    }
  }

  return conflictos;
}

/**
 * Consulta en lote los conflictos de CFDI ya contabilizado para los borradores
 * visibles en pantalla (excluyendo pólizas revertidas y sus contrapartidas).
 */
export async function detectarCfdIsYaContabilizados(params: {
  organizationId: string;
  legalEntityId: string;
  propuestas: PropuestaDraftItem[];
}): Promise<Record<string, ConflictoCfdiPosteado>> {
  const drafts = params.propuestas.filter((p) => p.status === 'draft');
  if (!drafts.length) return {};

  const sb = getSupabase();
  const cfdiDocIds = Array.from(
    new Set(
      drafts
        .map((p) => extraerCfdiDocumentId(p.source_key))
        .filter((id): id is string => Boolean(id))
    )
  );
  const sourceKeys = Array.from(
    new Set(drafts.map((p) => p.source_key).filter((k): k is string => Boolean(k)))
  );

  const cfdiIdToUuid = new Map<string, string>();
  const uuids = new Set<string>();
  for (const p of drafts) {
    for (const u of extraerUuidsCfdiDePropuesta(p)) uuids.add(u);
  }

  if (cfdiDocIds.length > 0) {
    const { data: docs } = await sb
      .from('cfdi_documents')
      .select('id, uuid')
      .eq('organization_id', params.organizationId)
      .eq('legal_entity_id', params.legalEntityId)
      .in('id', cfdiDocIds);
    for (const d of docs ?? []) {
      if (d?.id && d?.uuid) {
        const u = String(d.uuid).trim().toUpperCase();
        cfdiIdToUuid.set(String(d.id), u);
        uuids.add(u);
      }
    }
  }

  const propuestasPosteadasPorSourceKey = new Map<
    string,
    { id: string; journal_entry_id: string | null }
  >();
  if (sourceKeys.length > 0) {
    const { data: postedProps } = await sb
      .from('accounting_proposals')
      .select('id, source_key, journal_entry_id')
      .eq('organization_id', params.organizationId)
      .eq('legal_entity_id', params.legalEntityId)
      .eq('status', 'posted')
      .in('source_key', sourceKeys);
    for (const pp of postedProps ?? []) {
      if (pp?.source_key) {
        propuestasPosteadasPorSourceKey.set(String(pp.source_key), {
          id: String(pp.id),
          journal_entry_id: pp.journal_entry_id ? String(pp.journal_entry_id) : null,
        });
      }
    }
  }

  const lineasPosteadas: Array<{
    uuid_cfdi: string;
    journal_entry_id: string;
    entry_number?: number | undefined;
    entry_date?: string | undefined;
  }> = [];

  if (uuids.size > 0) {
    const uuidVariants = Array.from(
      new Set(
        Array.from(uuids).flatMap((u) => [u, u.toLowerCase()])
      )
    );
    const { data: jlRows } = await sb
      .from('journal_lines')
      .select('uuid_cfdi, journal_entry_id')
      .eq('organization_id', params.organizationId)
      .eq('legal_entity_id', params.legalEntityId)
      .in('uuid_cfdi', uuidVariants);

    const entryIds = Array.from(
      new Set(
        (jlRows ?? [])
          .map((r) => (r?.journal_entry_id ? String(r.journal_entry_id) : ''))
          .filter(Boolean)
      )
    );

    if (entryIds.length > 0) {
      const [{ data: entries }, { data: reversals }] = await Promise.all([
        sb
          .from('journal_entries')
          .select('id, entry_number, entry_date, status')
          .eq('organization_id', params.organizationId)
          .eq('legal_entity_id', params.legalEntityId)
          .eq('status', 'posted')
          .in('id', entryIds),
        sb
          .from('accounting_reversals')
          .select('original_entry_id, reversal_entry_id')
          .eq('organization_id', params.organizationId)
          .eq('legal_entity_id', params.legalEntityId),
      ]);

      const revertidas = new Set<string>();
      for (const rv of reversals ?? []) {
        if (rv?.original_entry_id) revertidas.add(String(rv.original_entry_id));
        if (rv?.reversal_entry_id) revertidas.add(String(rv.reversal_entry_id));
      }

      const entryMap = new Map<
        string,
        { entry_number?: number | undefined; entry_date?: string | undefined }
      >();
      for (const e of entries ?? []) {
        const id = String(e.id);
        if (!revertidas.has(id)) {
          entryMap.set(id, {
            entry_number: typeof e.entry_number === 'number' ? e.entry_number : undefined,
            entry_date: e.entry_date ? String(e.entry_date) : undefined,
          });
        }
      }

      for (const jl of jlRows ?? []) {
        const eid = jl?.journal_entry_id ? String(jl.journal_entry_id) : '';
        const u = jl?.uuid_cfdi ? String(jl.uuid_cfdi).trim().toUpperCase() : '';
        const info = entryMap.get(eid);
        if (info && u) {
          lineasPosteadas.push({
            uuid_cfdi: u,
            journal_entry_id: eid,
            entry_number: info.entry_number,
            entry_date: info.entry_date,
          });
        }
      }
    }
  }

  return mapearConflictosCfdiPosteados({
    propuestas: drafts,
    cfdiIdToUuid,
    lineasPosteadas,
    propuestasPosteadasPorSourceKey,
  });
}

function normalizarErrorRpc(msg: string, rpcNombre: string): string {
  if (/could not find the function|does not exist|schema cache/i.test(msg)) {
    return `${msg} — Ejecuta db/kontia/fix_drafts_limpieza_hielo_polar.sql en Supabase para habilitar ${rpcNombre}.`;
  }
  return msg;
}

/** Edita fecha, concepto y partidas de una propuesta en estado draft. */
export async function editarDraftPropuesta(params: {
  proposalId: string;
  entryDate: string;
  concept: string;
  lines: LineaDraft[];
}): Promise<PropuestaDraftItem> {
  if (!params.entryDate.trim() || !params.concept.trim()) {
    throw new Error('Fecha y concepto son obligatorios.');
  }
  const validacion = validarLineasDraft(params.lines);
  if (!validacion.ok) {
    throw new Error(validacion.error ?? 'Partidas inválidas.');
  }

  const linesLimpias = params.lines.map((l) => ({
    account_id: l.account_id,
    debit: formatearCentavos(BigInt(centavosExactos(String(l.debit ?? '').trim() || '0'))),
    credit: formatearCentavos(BigInt(centavosExactos(String(l.credit ?? '').trim() || '0'))),
    ...(l.concept?.trim() ? { concept: l.concept.trim() } : {}),
    ...(l.rfc?.trim() ? { rfc: l.rfc.trim() } : {}),
    ...(l.uuid_cfdi?.trim() ? { uuid_cfdi: l.uuid_cfdi.trim().toUpperCase() } : {}),
  }));

  const { data, error } = await getSupabase().rpc('update_accounting_proposal_draft', {
    p_id: params.proposalId,
    p_date: params.entryDate,
    p_concept: params.concept.trim(),
    p_lines: linesLimpias,
  });

  if (error) {
    throw new Error(normalizarErrorRpc(error.message, 'update_accounting_proposal_draft'));
  }
  return data as PropuestaDraftItem;
}

/** Descarta (elimina) un borrador dejando rastro inmutable en audit_events y accounting_activity. */
export async function descartarDraftPropuesta(params: {
  proposalId: string;
  reason: string;
}): Promise<{ discarded: boolean; proposal_id: string }> {
  const motivo = params.reason.trim();
  if (motivo.length < 5) {
    throw new Error('Indica un motivo de descarte (mínimo 5 caracteres).');
  }

  const { data, error } = await getSupabase().rpc('discard_accounting_proposal_draft', {
    p_id: params.proposalId,
    p_reason: motivo,
  });

  if (error) {
    throw new Error(normalizarErrorRpc(error.message, 'discard_accounting_proposal_draft'));
  }
  return (data ?? { discarded: true, proposal_id: params.proposalId }) as {
    discarded: boolean;
    proposal_id: string;
  };
}

/**
 * Regenera una propuesta draft de CFDI con la clasificación/cuentas por defecto
 * actuales, sobrescribiendo las partidas stale del draft existente.
 */
export async function regenerarPropuestaDesdeCfdi(params: {
  organizationId: string;
  legalEntityId: string;
  proposal: PropuestaDraftItem;
}): Promise<{ proposalId: string; totalDebe: number; totalHaber: number }> {
  const sb = getSupabase();
  let cfdiUuid = extraerUuidsCfdiDePropuesta(params.proposal)[0] ?? '';

  if (!cfdiUuid) {
    const cfdiDocId = extraerCfdiDocumentId(params.proposal.source_key);
    if (!cfdiDocId) {
      throw new Error('Esta propuesta no está ligada a un CFDI y no puede regenerarse desde XML.');
    }
    const { data: doc, error } = await sb
      .from('cfdi_documents')
      .select('uuid')
      .eq('organization_id', params.organizationId)
      .eq('legal_entity_id', params.legalEntityId)
      .eq('id', cfdiDocId)
      .maybeSingle();
    if (error || !doc?.uuid) {
      throw new Error('No se encontró el CFDI asociado en esta entidad.');
    }
    cfdiUuid = String(doc.uuid);
  }

  const resultado = await construirPolizaCfdi({
    organizationId: params.organizationId,
    legalEntityId: params.legalEntityId,
    cfdiUuid,
  });

  return {
    proposalId: resultado.proposalId,
    totalDebe: resultado.totalDebe,
    totalHaber: resultado.totalHaber,
  };
}
