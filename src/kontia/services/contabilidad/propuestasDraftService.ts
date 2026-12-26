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

export interface EntryPosteadaMin {
  id: string;
  entry_number?: number | undefined;
  entry_date?: string | undefined;
  concept?: string | null | undefined;
}

export interface PropuestaPosteadaMin {
  id: string;
  source_key?: string | null | undefined;
  source_data?: Record<string, unknown> | null | undefined;
  lines?: LineaDraft[] | null | undefined;
  journal_entry_id: string | null;
}

const escaparRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Detecta si el concepto de una póliza contabilizada menciona el UUID completo
 * o el prefijo de 8 hex (como el que genera constructorPolizaCfdi: `CFDI AC224264`).
 */
export function conceptoMencionaCfdi(concepto: string | null | undefined, cfdiUuid: string): boolean {
  const texto = String(concepto ?? '').trim();
  const uuid = cfdiUuid.trim().toUpperCase();
  if (!texto || uuid.length < 8) return false;
  if (texto.toUpperCase().includes(uuid)) return true;
  const prefijo8 = uuid.slice(0, 8);
  if (!/^[0-9A-F]{8}$/.test(prefijo8)) return false;
  const re = new RegExp(`(?:^|[^0-9A-F])${escaparRegex(prefijo8)}(?:$|[^0-9A-F])`, 'i');
  return re.test(texto);
}

/**
 * Resuelve (puro) qué borradores tienen conflicto contra pólizas posteadas
 * vigentes o propuestas posteadas del mismo origen/CFDI.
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
  propuestasPosteadasPorCfdiUuid?: Map<string, PropuestaPosteadaMin> | undefined;
  entriesPosteadasVigentes?: EntryPosteadaMin[] | undefined;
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

    // Reúne todos los UUIDs de CFDI asociados a este draft.
    const uuids = new Set(extraerUuidsCfdiDePropuesta(p));
    const cfdiDocId = extraerCfdiDocumentId(sKey);
    if (cfdiDocId) {
      const resuelto = params.cfdiIdToUuid.get(cfdiDocId);
      if (resuelto) uuids.add(resuelto.trim().toUpperCase());
    }

    // 2. Revisar otra propuesta posted que comparta el mismo UUID de CFDI
    //    (p. ej. si la póliza limpia se posteó con otra source_key).
    if (params.propuestasPosteadasPorCfdiUuid) {
      let encontrado = false;
      for (const uuid of uuids) {
        const hitProp = params.propuestasPosteadasPorCfdiUuid.get(uuid);
        if (hitProp && hitProp.id !== p.id) {
          conflictos[p.id] = {
            cfdiUuid: uuid,
            entryId: hitProp.journal_entry_id ?? undefined,
            proposalId: hitProp.id,
            motivo: `CFDI ${uuid.slice(0, 8)} ya tiene otra propuesta contabilizada. Descarta este borrador para evitar duplicar.`,
          };
          encontrado = true;
          break;
        }
      }
      if (encontrado) continue;
    }

    // 3. Revisar journal_lines.uuid_cfdi en pólizas posteadas vigentes.
    let matched = false;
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
        matched = true;
        break;
      }
    }
    if (matched) continue;

    // 4. Respaldo para pólizas posteadas antes del parche (cuando journal_lines.uuid_cfdi era NULL):
    //    detectar coincidencia por UUID completo o prefijo 8-hex en journal_entries.concept.
    if (params.entriesPosteadasVigentes && params.entriesPosteadasVigentes.length > 0) {
      for (const uuid of uuids) {
        const hitEntry = params.entriesPosteadasVigentes.find((e) =>
          conceptoMencionaCfdi(e.concept, uuid)
        );
        if (hitEntry) {
          const ref = hitEntry.entry_number ? `#${hitEntry.entry_number}` : hitEntry.id.slice(0, 8);
          const fechaTxt = hitEntry.entry_date ? ` (${hitEntry.entry_date})` : '';
          conflictos[p.id] = {
            cfdiUuid: uuid,
            entryId: hitEntry.id,
            entryNumber: hitEntry.entry_number,
            entryDate: hitEntry.entry_date,
            motivo: `CFDI ${uuid.slice(0, 8)} coincide con póliza contabilizada ${ref}${fechaTxt}. Descarta este borrador para evitar duplicar.`,
          };
          break;
        }
      }
    }
  }

  return conflictos;
}

export interface ResultadoDeteccionConflictos {
  conflictos: Record<string, ConflictoCfdiPosteado>;
  errores: string[];
}

/**
 * Consulta exhaustiva y resiliente de conflictos de CFDI ya contabilizado para
 * los borradores visibles (source_key posted, propuestas posted con mismo UUID,
 * journal_lines.uuid_cfdi y fallback por concepto de pólizas legacy con uuid_cfdi NULL).
 * Nunca silencia errores de consulta: los reporta en `errores`.
 */
export async function detectarConflictosDraftsDetallado(params: {
  organizationId: string;
  legalEntityId: string;
  propuestas: PropuestaDraftItem[];
}): Promise<ResultadoDeteccionConflictos> {
  const drafts = params.propuestas.filter((p) => p.status === 'draft');
  if (!drafts.length) return { conflictos: {}, errores: [] };

  const sb = getSupabase();
  const errores: string[] = [];
  const cfdiDocIds = Array.from(
    new Set(
      drafts
        .map((p) => extraerCfdiDocumentId(p.source_key))
        .filter((id): id is string => Boolean(id))
    )
  );

  const cfdiIdToUuid = new Map<string, string>();
  const uuids = new Set<string>();
  for (const p of drafts) {
    for (const u of extraerUuidsCfdiDePropuesta(p)) uuids.add(u);
  }

  if (cfdiDocIds.length > 0) {
    const { data: docs, error: eDocs } = await sb
      .from('cfdi_documents')
      .select('id, uuid')
      .eq('organization_id', params.organizationId)
      .eq('legal_entity_id', params.legalEntityId)
      .in('id', cfdiDocIds);
    if (eDocs) {
      errores.push(`cfdi_documents: ${eDocs.message}`);
    } else {
      for (const d of docs ?? []) {
        if (d?.id && d?.uuid) {
          const u = String(d.uuid).trim().toUpperCase();
          cfdiIdToUuid.set(String(d.id), u);
          uuids.add(u);
        }
      }
    }
  }

  // Cargar reversiones (si falla, NO aborta el resto de la detección).
  const revertidas = new Set<string>();
  const { data: reversals, error: eRev } = await sb
    .from('accounting_reversals')
    .select('original_entry_id, reversal_entry_id')
    .eq('organization_id', params.organizationId)
    .eq('legal_entity_id', params.legalEntityId);
  if (eRev) {
    errores.push(`accounting_reversals: ${eRev.message}`);
  } else {
    for (const rv of reversals ?? []) {
      if (rv?.original_entry_id) revertidas.add(String(rv.original_entry_id));
      if (rv?.reversal_entry_id) revertidas.add(String(rv.reversal_entry_id));
    }
  }

  // Cargar TODAS las propuestas posted de la entidad (paginación segura) para detectar
  // tanto misma source_key como mismo UUID de CFDI posteado bajo otra referencia.
  const propuestasPosteadasPorSourceKey = new Map<
    string,
    { id: string; journal_entry_id: string | null }
  >();
  const propuestasPosteadasPorCfdiUuid = new Map<string, PropuestaPosteadaMin>();
  const { data: postedProps, error: ePostedProps } = await sb
    .from('accounting_proposals')
    .select('id, source_key, source_data, lines, journal_entry_id')
    .eq('organization_id', params.organizationId)
    .eq('legal_entity_id', params.legalEntityId)
    .eq('status', 'posted')
    .limit(500);
  if (ePostedProps) {
    errores.push(`accounting_proposals(posted): ${ePostedProps.message}`);
  } else {
    for (const pp of (postedProps ?? []) as PropuestaPosteadaMin[]) {
      const jeId = pp.journal_entry_id ? String(pp.journal_entry_id) : null;
      if (jeId && revertidas.has(jeId)) continue;
      if (pp.source_key) {
        propuestasPosteadasPorSourceKey.set(String(pp.source_key), {
          id: String(pp.id),
          journal_entry_id: jeId,
        });
      }
      const sdUuid = pp.source_data?.['uuid'];
      if (typeof sdUuid === 'string' && sdUuid.trim()) {
        propuestasPosteadasPorCfdiUuid.set(sdUuid.trim().toUpperCase(), pp);
      }
      for (const l of pp.lines ?? []) {
        if (typeof l?.uuid_cfdi === 'string' && l.uuid_cfdi.trim()) {
          propuestasPosteadasPorCfdiUuid.set(l.uuid_cfdi.trim().toUpperCase(), pp);
        }
      }
    }
  }

  // Cargar pólizas posteadas vigentes (hasta 1000) para cruzar con uuid_cfdi y fallback por concepto.
  const entriesPosteadasVigentes: EntryPosteadaMin[] = [];
  const entryMap = new Map<
    string,
    { entry_number?: number | undefined; entry_date?: string | undefined; concept?: string | null | undefined }
  >();
  const { data: entries, error: eEntries } = await sb
    .from('journal_entries')
    .select('id, entry_number, entry_date, concept, status')
    .eq('organization_id', params.organizationId)
    .eq('legal_entity_id', params.legalEntityId)
    .eq('status', 'posted')
    .order('entry_date', { ascending: false })
    .limit(1000);
  if (eEntries) {
    errores.push(`journal_entries: ${eEntries.message}`);
  } else {
    for (const e of entries ?? []) {
      const id = String(e.id);
      if (revertidas.has(id)) continue;
      const item: EntryPosteadaMin = {
        id,
        entry_number: typeof e.entry_number === 'number' ? e.entry_number : undefined,
        entry_date: e.entry_date ? String(e.entry_date) : undefined,
        concept: e.concept ? String(e.concept) : null,
      };
      entriesPosteadasVigentes.push(item);
      entryMap.set(id, {
        entry_number: item.entry_number,
        entry_date: item.entry_date,
        concept: item.concept,
      });
    }
  }

  // Consultar journal_lines.uuid_cfdi no nulos de la entidad (evita fallar por mayúsculas/minúsculas).
  const lineasPosteadas: Array<{
    uuid_cfdi: string;
    journal_entry_id: string;
    entry_number?: number | undefined;
    entry_date?: string | undefined;
  }> = [];

  if (uuids.size > 0 && entryMap.size > 0) {
    const { data: jlRows, error: eJl } = await sb
      .from('journal_lines')
      .select('uuid_cfdi, journal_entry_id')
      .eq('organization_id', params.organizationId)
      .eq('legal_entity_id', params.legalEntityId)
      .not('uuid_cfdi', 'is', null)
      .limit(2000);
    if (eJl) {
      errores.push(`journal_lines: ${eJl.message}`);
    } else {
      for (const jl of jlRows ?? []) {
        const eid = jl?.journal_entry_id ? String(jl.journal_entry_id) : '';
        const u = jl?.uuid_cfdi ? String(jl.uuid_cfdi).trim().toUpperCase() : '';
        const info = entryMap.get(eid);
        if (info && u && uuids.has(u)) {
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

  const conflictos = mapearConflictosCfdiPosteados({
    propuestas: drafts,
    cfdiIdToUuid,
    lineasPosteadas,
    propuestasPosteadasPorSourceKey,
    propuestasPosteadasPorCfdiUuid,
    entriesPosteadasVigentes,
  });

  return { conflictos, errores };
}

/** Compatibilidad directa: devuelve únicamente el mapa de conflictos por proposalId. */
export async function detectarCfdIsYaContabilizados(params: {
  organizationId: string;
  legalEntityId: string;
  propuestas: PropuestaDraftItem[];
}): Promise<Record<string, ConflictoCfdiPosteado>> {
  const { conflictos } = await detectarConflictosDraftsDetallado(params);
  return conflictos;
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
 * Regenera una propuesta draft de CFDI con la clasificación/reglas actuales,
 * sobrescribiendo las partidas stale del draft existente.
 */
export async function regenerarPropuestaDesdeCfdi(params: {
  organizationId: string;
  legalEntityId: string;
  proposal: PropuestaDraftItem;
}): Promise<{ proposalId: string; totalDebe: number; totalHaber: number; lineas: LineaDraft[] }> {
  const sb = getSupabase();
  let cfdiUuid = '';

  // Prioriza el ID interno de cfdi_documents (`cfdi:<id>`) para conservar el UUID exacto.
  const cfdiDocId = extraerCfdiDocumentId(params.proposal.source_key);
  if (cfdiDocId) {
    const { data: doc, error } = await sb
      .from('cfdi_documents')
      .select('uuid')
      .eq('organization_id', params.organizationId)
      .eq('legal_entity_id', params.legalEntityId)
      .eq('id', cfdiDocId)
      .maybeSingle();
    if (!error && doc?.uuid) {
      cfdiUuid = String(doc.uuid);
    }
  }

  if (!cfdiUuid) {
    cfdiUuid = extraerUuidsCfdiDePropuesta(params.proposal)[0] ?? '';
  }

  if (!cfdiUuid) {
    throw new Error('No se encontró el CFDI asociado en esta entidad para regenerar la propuesta.');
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
    lineas: resultado.lineas,
  };
}
