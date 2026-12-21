// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Modelo fiscal multi-actividad: lectura, confirmación y corrección
 * ---------------------------------------------------------------------------
 * El backfill nace `pendiente`; el contador confirma RFC/régimen/actividad o corrige con
 * supersesión. La corrección NO borra historia y marca `stale` solo las corridas afectadas.
 */
import { getSupabase } from '@/kontia/lib/supabase';
import { registrarDecisionAudit } from '@/kontia/services/auditDecision';
import {
  calcularCobertura,
  consolidarPorActividad,
  type CoberturaActividades,
  type LineaFiscal,
  type ResultadoConsolidado,
} from '@/kontia/services/fiscal/actividadAtribucion';

export const REGIMENES_SAT = [
  '601','603','605','606','607','608','609','610','611','612',
  '614','615','616','620','621','622','623','624','625','626',
] as const;

export type CodigoRegimen = (typeof REGIMENES_SAT)[number];

export interface ActividadFiscal {
  id: string;
  registrationId: string;
  code: string | null;
  name: string;
  validFrom: string;
  validTo: string | null;
  reviewStatus: 'pendiente' | 'confirmada' | 'rechazada';
}

export interface RegistroFiscal {
  id: string;
  regimeCode: string;
  validFrom: string;
  validTo: string | null;
  source: string;
  reviewStatus: 'pendiente' | 'confirmada' | 'rechazada';
  notes: string | null;
  supersedesId: string | null;
  actividades: ActividadFiscal[];
}

export interface CorridaCalculo {
  id: string;
  taxCode: string;
  runKind: string;
  periodYear: number;
  periodMonth: number | null;
  status: string;
  activityId: string | null;
  coverage: Record<string, unknown>;
}

export interface ModeloFiscal {
  entityId: string;
  entityRfc: string;
  registros: RegistroFiscal[];
  cobertura: CoberturaActividades;
  consolidado: ResultadoConsolidado;
  corridas: CorridaCalculo[];
}

export function validarRfc(rfc: string): boolean {
  const limpio = String(rfc ?? '').trim().toUpperCase();
  return /^[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}$/.test(limpio);
}

export function esRegimenValido(codigo: string): boolean {
  return (REGIMENES_SAT as readonly string[]).includes(String(codigo ?? '').trim());
}

export async function cargarModeloFiscal(
  organizationId: string,
  legalEntityId: string
): Promise<ModeloFiscal> {
  const sb = getSupabase();
  const [{ data: entidad, error: errEnt }, { data: regs, error: errReg }] = await Promise.all([
    sb.from('legal_entities').select('id, rfc').eq('id', legalEntityId).maybeSingle(),
    sb
      .from('tax_registrations')
      .select('id, regime_code, valid_from, valid_to, source, review_status, notes, supersedes_id')
      .eq('organization_id', organizationId)
      .eq('legal_entity_id', legalEntityId)
      .order('valid_from', { ascending: false }),
  ]);
  if (errEnt) throw new Error(errEnt.message);
  if (errReg) throw new Error(errReg.message);
  if (!entidad) throw new Error('Entidad legal no encontrada.');

  const registrationIds = (regs ?? []).map((r) => String(r.id));
  const { data: acts, error: errAct } = registrationIds.length
    ? await sb
        .from('economic_activities')
        .select('id, registration_id, activity_code, name, valid_from, valid_to, review_status')
        .in('registration_id', registrationIds)
        .order('valid_from', { ascending: false })
    : { data: [], error: null };
  if (errAct) throw new Error(errAct.message);

  const actividadesPorRegistro = new Map<string, ActividadFiscal[]>();
  for (const a of acts ?? []) {
    const lista = actividadesPorRegistro.get(String(a.registration_id)) ?? [];
    lista.push({
      id: String(a.id),
      registrationId: String(a.registration_id),
      code: a.activity_code === null ? null : String(a.activity_code),
      name: String(a.name),
      validFrom: String(a.valid_from),
      validTo: a.valid_to === null ? null : String(a.valid_to),
      reviewStatus: String(a.review_status) as ActividadFiscal['reviewStatus'],
    });
    actividadesPorRegistro.set(String(a.registration_id), lista);
  }

  const registros: RegistroFiscal[] = (regs ?? []).map((r) => ({
    id: String(r.id),
    regimeCode: String(r.regime_code),
    validFrom: String(r.valid_from),
    validTo: r.valid_to === null ? null : String(r.valid_to),
    source: String(r.source),
    reviewStatus: String(r.review_status) as RegistroFiscal['reviewStatus'],
    notes: r.notes === null ? null : String(r.notes),
    supersedesId: r.supersedes_id === null ? null : String(r.supersedes_id),
    actividades: actividadesPorRegistro.get(String(r.id)) ?? [],
  }));

  const [{ data: lineas, error: errLin }, { data: cuentas }, { data: corridas }] = await Promise.all([
    sb
      .from('journal_lines')
      .select('id, journal_entry_id, account_id, debit, credit, activity_id')
      .eq('organization_id', organizationId)
      .eq('legal_entity_id', legalEntityId),
    sb
      .from('chart_of_accounts')
      .select('id, account_type')
      .eq('legal_entity_id', legalEntityId),
    sb
      .from('tax_calculation_runs')
      .select('id, tax_code, run_kind, period_year, period_month, status, activity_id, coverage')
      .eq('organization_id', organizationId)
      .eq('legal_entity_id', legalEntityId)
      .order('created_at', { ascending: false })
      .limit(50),
  ]);
  if (errLin) throw new Error(errLin.message);

  const cuentaPorId = new Map((cuentas ?? []).map((c) => [String(c.id), String(c.account_type)]));
  const lineasFiscales: LineaFiscal[] = (lineas ?? []).map((l) => ({
    id: String(l.id),
    entryId: String(l.journal_entry_id),
    accountType: cuentaPorId.get(String(l.account_id)) ?? 'asset',
    debit: Number(l.debit ?? 0),
    credit: Number(l.credit ?? 0),
    activityId: l.activity_id === null ? null : String(l.activity_id),
  }));

  return {
    entityId: String(entidad.id),
    entityRfc: String(entidad.rfc ?? ''),
    registros,
    cobertura: calcularCobertura(lineasFiscales),
    consolidado: consolidarPorActividad(lineasFiscales),
    corridas: (corridas ?? []).map((c) => ({
      id: String(c.id),
      taxCode: String(c.tax_code),
      runKind: String(c.run_kind),
      periodYear: Number(c.period_year),
      periodMonth: c.period_month === null ? null : Number(c.period_month),
      status: String(c.status),
      activityId: c.activity_id === null ? null : String(c.activity_id),
      coverage: (c.coverage ?? {}) as Record<string, unknown>,
    })),
  };
}

export interface ResultadoRevision {
  ok: boolean;
  error?: string;
  auditWarning?: string;
  staleRuns?: number;
  nuevoRegistroId?: string;
}

export async function confirmarModeloFiscal(entrada: {
  organizationId: string;
  legalEntityId: string;
  registrationId: string;
  activityId: string;
  entityRfc: string;
  regimeCode: string;
  activityName: string;
  activityCode?: string;
  note?: string;
}): Promise<ResultadoRevision> {
  if (!validarRfc(entrada.entityRfc)) return { ok: false, error: 'El RFC de la entidad no es válido.' };
  if (!esRegimenValido(entrada.regimeCode)) return { ok: false, error: 'El código de régimen no es válido.' };
  if (!entrada.activityName.trim()) return { ok: false, error: 'La actividad económica es obligatoria.' };

  const sb = getSupabase();
  const { data, error } = await sb.rpc('confirm_tax_registration', {
    p_registration_id: entrada.registrationId,
    p_activity_id: entrada.activityId,
    p_activity_name: entrada.activityName.trim(),
    p_activity_code: entrada.activityCode?.trim() || null,
    p_note: entrada.note?.trim() || null,
  });
  if (error) return { ok: false, error: error.message };

  const audit = await registrarDecisionAudit({
    organizationId: entrada.organizationId,
    legalEntityId: entrada.legalEntityId,
    eventType: 'fiscal_registration_confirmed',
    entityType: 'tax_registration',
    entityId: entrada.registrationId,
    payload: {
      regime_code: entrada.regimeCode,
      activity_name: entrada.activityName.trim(),
      entity_rfc: validarRfc(entrada.entityRfc),
      result: data,
    },
  });
  return {
    ok: true,
    auditWarning: audit.ok ? undefined : audit.error,
  };
}

export async function corregirModeloFiscal(entrada: {
  organizationId: string;
  legalEntityId: string;
  registrationId: string;
  newRegimeCode: string;
  activityName: string;
  activityCode?: string;
  reason: string;
  entityRfc: string;
}): Promise<ResultadoRevision> {
  if (!validarRfc(entrada.entityRfc)) return { ok: false, error: 'El RFC de la entidad no es válido.' };
  if (!esRegimenValido(entrada.newRegimeCode)) return { ok: false, error: 'El código de régimen no es válido.' };
  if (!entrada.reason.trim()) return { ok: false, error: 'La corrección exige motivo.' };
  if (!entrada.activityName.trim()) return { ok: false, error: 'La actividad económica es obligatoria.' };

  const sb = getSupabase();
  const { data, error } = await sb.rpc('supersede_tax_registration', {
    p_registration_id: entrada.registrationId,
    p_new_regime_code: entrada.newRegimeCode,
    p_activity_name: entrada.activityName.trim(),
    p_activity_code: entrada.activityCode?.trim() || null,
    p_reason: entrada.reason.trim(),
  });
  if (error) return { ok: false, error: error.message };
  const resultado = data as { stale_runs?: number; new_registration_id?: string } | null;

  const audit = await registrarDecisionAudit({
    organizationId: entrada.organizationId,
    legalEntityId: entrada.legalEntityId,
    eventType: 'fiscal_registration_superseded',
    entityType: 'tax_registration',
    entityId: entrada.registrationId,
    payload: {
      old_registration_id: entrada.registrationId,
      new_regime_code: entrada.newRegimeCode,
      new_registration_id: resultado?.new_registration_id,
      stale_runs: resultado?.stale_runs ?? 0,
      reason: entrada.reason.trim(),
    },
  });
  return {
    ok: true,
    staleRuns: resultado?.stale_runs ?? 0,
    nuevoRegistroId: resultado?.new_registration_id,
    auditWarning: audit.ok ? undefined : audit.error,
  };
}
