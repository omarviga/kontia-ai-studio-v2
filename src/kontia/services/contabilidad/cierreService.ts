/**
 * KONTIA — Cierre y reapertura de período
 * ---------------------------------------------------------------------------
 * La atomicidad vive en PL/pgSQL (`cerrar_periodo`, migración 0041): las cuatro operaciones
 * (póliza de cierre, materialización de saldos, bloqueo y validaciones) se confirman o se
 * revierten juntas. Aquí sólo se orquesta la llamada y se audita.
 *
 * LA AUDITORÍA SE ESCRIBE AQUÍ, NO EN SQL
 *
 * `append_audit_event` exige el hash de la cadena, que se calcula en un solo lugar
 * (`auditService`). Duplicar ese algoritmo en SQL crearía dos fuentes que se divergen y
 * romperían `verify_audit_chain()`.
 */
import { getSupabase } from '@/kontia/lib/supabase';
import { registrarDecisionAudit } from '@/kontia/services/auditDecision';
import { conCompatSatPolizaType } from './journalPolizaCompat';

export type EstadoPeriodo = 'open' | 'review' | 'closed' | 'reopened' | string;

export interface PeriodoFiscal {
  id: string;
  anio: number;
  mes: number;
  status: EstadoPeriodo;
  polizas: number;
  borradores: number;
  contabilizadas: number;
}

export interface ItemChecklist {
  clave: string;
  titulo: string;
  ok: boolean;
  detalle: string;
  /** true si impide cerrar (todo lo que no es informativo). */
  bloquea: boolean;
}

export interface ResultadoCierre {
  periodo_id: string;
  anio: number;
  mes: number;
  poliza_cierre_id: string | null;
  poliza_cierre_numero: number | null;
  utilidad: number;
  ingresos: number;
  costos: number;
  gastos: number;
  saldos_materializados: number;
  periodos_autocerrados: Array<{ periodo_id: string; anio: number; mes: number }>;
}

/** Lista los períodos con su estado y cuántas pólizas tienen. */
export async function listarPeriodos(legalEntityId: string): Promise<PeriodoFiscal[]> {
  const sb = getSupabase();
  const [{ data: periodos, error }, { data: entries }] = await Promise.all([
    sb
      .from('fiscal_periods')
      .select('id, fiscal_year, month, status')
      .eq('legal_entity_id', legalEntityId)
      .order('fiscal_year', { ascending: true })
      .order('month', { ascending: true }),
    sb.from('journal_entries').select('fiscal_period_id, status').eq('legal_entity_id', legalEntityId),
  ]);
  if (error) throw new Error(`Leyendo períodos: ${error.message}`);

  const conteo = new Map<string, { polizas: number; borradores: number; contabilizadas: number }>();
  for (const e of entries ?? []) {
    const k = String(e.fiscal_period_id);
    const c = conteo.get(k) ?? { polizas: 0, borradores: 0, contabilizadas: 0 };
    c.polizas++;
    if (String(e.status) === 'posted') c.contabilizadas++;
    else c.borradores++;
    conteo.set(k, c);
  }

  return (periodos ?? []).map((p) => {
    const c = conteo.get(String(p.id)) ?? { polizas: 0, borradores: 0, contabilizadas: 0 };
    return {
      id: String(p.id),
      anio: Number(p.fiscal_year),
      mes: Number(p.month),
      status: String(p.status) as EstadoPeriodo,
      polizas: c.polizas,
      borradores: c.borradores,
      contabilizadas: c.contabilizadas,
    };
  });
}

/**
 * Checklist previo al cierre.
 *
 * Reproduce en TypeScript las verificaciones de la función SQL para MOSTRARLAS antes de
 * pulsar el botón. La función SQL sigue siendo la autoridad (valida dentro de la transacción);
 * esto sólo evita que el usuario descubra el problema con un error después de confirmar.
 */
export async function verificarCierre(entrada: {
  legalEntityId: string;
  periodo: PeriodoFiscal;
}): Promise<{ items: ItemChecklist[]; puedeCerrar: boolean }> {
  const sb = getSupabase();
  const { periodo, legalEntityId } = entrada;
  const items: ItemChecklist[] = [];

  // 1. Período abierto.
  items.push({
    clave: 'abierto',
    titulo: 'El período está abierto',
    ok: periodo.status !== 'closed',
    detalle:
      periodo.status === 'closed'
        ? 'Ya está cerrado. Usa «Reabrir» si necesitas corregirlo.'
        : 'Listo para cerrar.',
    bloquea: true,
  });

  // 2. Sin borradores.
  const drafts = periodo.borradores;
  items.push({
    clave: 'borradores',
    titulo: 'Sin pólizas en borrador',
    ok: drafts === 0,
    detalle:
      drafts === 0
        ? 'Todas las pólizas del período están contabilizadas.'
        : `Hay ${drafts} póliza(s) en borrador. Contabilízalas o elimínalas antes de cerrar.`,
    bloquea: true,
  });

  // 3. Apertura cuando hay actividad.
  const aperturaRes = await conCompatSatPolizaType(
    () =>
      sb
        .from('journal_entries')
        .select('id', { count: 'exact', head: true })
        .eq('legal_entity_id', legalEntityId)
        .eq('sat_poliza_type', 'A')
        .eq('status', 'posted'),
    async () => {
      const r = await sb
        .from('journal_entries')
        .select('id, concept')
        .eq('legal_entity_id', legalEntityId)
        .eq('entry_type', 'diario')
        .eq('status', 'posted')
        .limit(50);
      if (r.error) return { count: null, error: r.error };
      const total = (r.data ?? []).filter((row) =>
        /p[oó]liza de apertura|saldos iniciales/i.test(String(row.concept ?? '')),
      ).length;
      return { count: total, error: null };
    },
  );
  const aperturas = aperturaRes.count;
  const tieneActividad = periodo.contabilizadas > 0;
  items.push({
    clave: 'apertura',
    titulo: 'Existe póliza de apertura',
    ok: (aperturas ?? 0) > 0 || !tieneActividad,
    detalle:
      (aperturas ?? 0) > 0
        ? 'Los saldos iniciales están registrados.'
        : tieneActividad
          ? 'El período tiene pólizas contabilizadas y no hay apertura. Sin saldos iniciales el balance no es confiable.'
          : 'El período no tiene actividad: no requiere apertura.',
    bloquea: true,
  });

  // 4. Períodos anteriores cerrados (los vacíos se autocierran al cerrar).
  const numero = periodo.anio * 12 + periodo.mes;
  const { data: anteriores } = await sb
    .from('fiscal_periods')
    .select('id, fiscal_year, month, status')
    .eq('legal_entity_id', legalEntityId)
    .neq('status', 'closed');
  const abiertosConPolizas: string[] = [];
  for (const a of anteriores ?? []) {
    if (Number(a.fiscal_year) * 12 + Number(a.month) >= numero) continue;
    const { count } = await sb
      .from('journal_entries')
      .select('id', { count: 'exact', head: true })
      .eq('fiscal_period_id', String(a.id));
    if ((count ?? 0) > 0) abiertosConPolizas.push(`${a.fiscal_year}-${String(a.month).padStart(2, '0')}`);
  }
  items.push({
    clave: 'anteriores',
    titulo: 'Sin períodos anteriores abiertos con pólizas',
    ok: abiertosConPolizas.length === 0,
    detalle:
      abiertosConPolizas.length === 0
        ? 'Los períodos previos con actividad están cerrados.'
        : `Abiertos con pólizas: ${abiertosConPolizas.join(', ')}. Ciérralos primero.`,
    bloquea: true,
  });

  // 5. Siguiente período sin pólizas.
  const { data: siguiente } = await sb
    .from('fiscal_periods')
    .select('id, fiscal_year, month')
    .eq('legal_entity_id', legalEntityId)
    .eq('fiscal_year', periodo.mes === 12 ? periodo.anio + 1 : periodo.anio)
    .eq('month', periodo.mes === 12 ? 1 : periodo.mes + 1)
    .maybeSingle();
  let polizasSiguiente = 0;
  if (siguiente?.id) {
    const { count } = await sb
      .from('journal_entries')
      .select('id', { count: 'exact', head: true })
      .eq('fiscal_period_id', String(siguiente.id));
    polizasSiguiente = count ?? 0;
  }
  items.push({
    clave: 'siguiente',
    titulo: 'El período siguiente no tiene pólizas',
    ok: polizasSiguiente === 0,
    detalle:
      polizasSiguiente === 0
        ? 'No hay actividad posterior que quedaría huérfana.'
        : `El período siguiente tiene ${polizasSiguiente} póliza(s). Ciérralo primero para no dejar saldos huérfanos.`,
    bloquea: true,
  });

  return { items, puedeCerrar: items.every((i) => !i.bloquea || i.ok) };
}

/** Cierra el período. Lanza con el mensaje accionable de la función SQL si no procede. */
export async function cerrarPeriodo(entrada: {
  organizationId: string;
  legalEntityId: string;
  periodoId: string;
}): Promise<ResultadoCierre> {
  const sb = getSupabase();
  const { data, error } = await sb.rpc('cerrar_periodo', {
    p_organization_id: entrada.organizationId,
    p_legal_entity_id: entrada.legalEntityId,
    p_period_id: entrada.periodoId,
  });
  if (error) throw new Error(error.message);
  const res = data as ResultadoCierre;

  await registrarDecisionAudit({
    organizationId: entrada.organizationId,
    legalEntityId: entrada.legalEntityId,
    eventType: 'period_closed',
    entityType: 'fiscal_period',
    entityId: entrada.periodoId,
    payload: {
      anio: res.anio,
      mes: res.mes,
      utilidad: res.utilidad,
      poliza_cierre_numero: res.poliza_cierre_numero,
      saldos_materializados: res.saldos_materializados,
      periodos_autocerrados: res.periodos_autocerrados?.length ?? 0,
    },
  });

  if ((res.periodos_autocerrados?.length ?? 0) > 0) {
    await registrarDecisionAudit({
      organizationId: entrada.organizationId,
      legalEntityId: entrada.legalEntityId,
      eventType: 'period_auto_closed',
      entityType: 'fiscal_period',
      entityId: null,
      payload: { periodos: res.periodos_autocerrados, motivo: 'vacíos anteriores al cierre' },
    });
  }

  return res;
}

/** Reabre el período. Falla si el siguiente tiene pólizas. */
export async function reabrirPeriodo(entrada: {
  organizationId: string;
  legalEntityId: string;
  periodoId: string;
}): Promise<{ periodo_id: string; polizas_cierre_revertidas: number }> {
  const sb = getSupabase();
  const { data, error } = await sb.rpc('reabrir_periodo', {
    p_organization_id: entrada.organizationId,
    p_legal_entity_id: entrada.legalEntityId,
    p_period_id: entrada.periodoId,
  });
  if (error) throw new Error(error.message);

  await registrarDecisionAudit({
    organizationId: entrada.organizationId,
    legalEntityId: entrada.legalEntityId,
    eventType: 'period_reopened',
    entityType: 'fiscal_period',
    entityId: entrada.periodoId,
    payload: data as Record<string, unknown>,
  });

  return data as { periodo_id: string; polizas_cierre_revertidas: number };
}

/** Cierra períodos vacíos anteriores a (año, mes). No toca períodos con pólizas. */
export async function autocerrarPeriodosVacios(entrada: {
  organizationId: string;
  legalEntityId: string;
  hastaAnio: number;
  hastaMes: number;
}): Promise<{ total: number; cerrados: Array<{ periodo_id: string; anio: number; mes: number }> }> {
  const sb = getSupabase();
  const { data, error } = await sb.rpc('cerrar_periodos_vacios', {
    p_organization_id: entrada.organizationId,
    p_legal_entity_id: entrada.legalEntityId,
    p_hasta_anio: entrada.hastaAnio,
    p_hasta_mes: entrada.hastaMes,
  });
  if (error) throw new Error(error.message);
  const res = data as { total: number; cerrados: Array<{ periodo_id: string; anio: number; mes: number }> };

  if (res.total > 0) {
    await registrarDecisionAudit({
      organizationId: entrada.organizationId,
      legalEntityId: entrada.legalEntityId,
      eventType: 'period_auto_closed',
      entityType: 'fiscal_period',
      entityId: null,
      payload: { ...res, motivo: 'autocierre de períodos vacíos' },
    });
  }
  return res;
}

/** Saldos iniciales materializados de un período (los que dejó el cierre anterior). */
export async function listarSaldosIniciales(
  legalEntityId: string,
  periodoId: string
): Promise<Array<{ accountId: string; saldo: number }>> {
  const sb = getSupabase();
  const { data } = await sb
    .from('period_opening_balances')
    .select('account_id, saldo')
    .eq('legal_entity_id', legalEntityId)
    .eq('fiscal_period_id', periodoId);
  return (data ?? []).map((r) => ({ accountId: String(r.account_id), saldo: Number(r.saldo) }));
}
