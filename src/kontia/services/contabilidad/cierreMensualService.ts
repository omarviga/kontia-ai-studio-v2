// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Cierre mensual guiado
 * ---------------------------------------------------------------------------
 * Conecta el contrato de las 3 dimensiones (contratoCierre.ts) con la evidencia del período de
 * UNA empresa: CFDI, clasificación, pólizas, banco y obligaciones. El avance se deriva de estados
 * (evidencia), nunca de pantallas visitadas.
 */
import { getSupabase } from '@/kontia/lib/supabase';
import { avanceCierre, type EstadoCierreDocumento } from './contratoCierre';

export interface MetricasCierrePeriodo {
  cfdiTotal: number;
  cfdiSinClasificar: number;
  polizasBorrador: number;
  polizasContabilizadas: number;
  bancoPendiente: number;
  obligacionesPendientes: number;
  /** Documentos DFN pendientes de clasificación, observación o aprobación. */
  dfnPendientes: number;
  /** Facturas PPD emitidas/recibidas del período sin complemento REP completo. */
  ppdSinRep: number;
}

export interface EstadoCierrePeriodo {
  operativo: EstadoCierreDocumento['operativo'];
  contable: EstadoCierreDocumento['contable'];
  fiscal: EstadoCierreDocumento['fiscal'];
}

/** Deriva el estado de cada dimensión a partir de la evidencia del período. */
export function derivarEstadoPeriodo(m: MetricasCierrePeriodo): EstadoCierrePeriodo {
  let operativo: EstadoCierrePeriodo['operativo'];
  if (m.cfdiTotal === 0) operativo = 'no_descargado';
  else if (m.cfdiSinClasificar > 0 || m.dfnPendientes > 0 || m.ppdSinRep > 0) operativo = 'importado';
  else if (m.bancoPendiente > 0) operativo = 'clasificado';
  else operativo = 'conciliado';

  let contable: EstadoCierrePeriodo['contable'];
  if (m.polizasContabilizadas === 0 && m.polizasBorrador === 0) contable = 'sin_poliza';
  else if (m.polizasBorrador > 0) contable = 'poliza_propuesta';
  else contable = 'contabilizada';

  const fiscal: EstadoCierrePeriodo['fiscal'] =
    m.obligacionesPendientes > 0 ? 'pendiente_validacion' : 'determinado';

  return { operativo, contable, fiscal };
}

/** Porcentaje de avance 0–100 (mismo peso del contrato). */
export function avancePeriodo(estado: EstadoCierrePeriodo): number {
  return avanceCierre({ uuid: '', ...estado });
}

export interface CierreMensual {
  metricas: MetricasCierrePeriodo;
  estado: EstadoCierrePeriodo;
  avance: number;
}

async function contarPendientesCierreCruzado(opts: {
  organizationId: string;
  legalEntityId: string;
  year: number;
  month: number;
}): Promise<{ dfnPendientes: number; ppdSinRep: number }> {
  const sb = getSupabase();
  const desde = `${opts.year}-${String(opts.month).padStart(2, '0')}-01`;
  const nextYear = opts.month === 12 ? opts.year + 1 : opts.year;
  const nextMonth = opts.month === 12 ? 1 : opts.month + 1;
  const hasta = `${nextYear}-${String(nextMonth).padStart(2, '0')}-01`;

  let dfnPendientes = 0;
  let ppdSinRep = 0;

  try {
    const { count } = await sb
      .from('fiscal_documents')
      .select('id', { count: 'exact', head: true })
      .eq('tenant_id', opts.organizationId)
      .eq('legal_entity_id', opts.legalEntityId)
      .in('workflow_status', ['NEW', 'CLASSIFIED', 'DEDUCTIBILITY_EVALUATED', 'POLICY_DRAFTED'])
      .gte('issue_date', desde)
      .lt('issue_date', hasta);
    dfnPendientes = Number(count ?? 0);
  } catch {
    dfnPendientes = 0;
  }

  try {
    const { count } = await sb
      .from('cfdi_documents')
      .select('id', { count: 'exact', head: true })
      .eq('organization_id', opts.organizationId)
      .eq('legal_entity_id', opts.legalEntityId)
      .eq('payment_method', 'PPD')
      .neq('sat_status', 'cancelado')
      .neq('rep_status', 'complete')
      .gte('issue_date', desde)
      .lt('issue_date', hasta);
    ppdSinRep = Number(count ?? 0);
  } catch {
    ppdSinRep = 0;
  }

  return { dfnPendientes, ppdSinRep };
}

export async function cargarCierreMensual(opts: {
  organizationId: string;
  legalEntityId: string;
  year: number;
  month: number;
}): Promise<CierreMensual> {
  const sb = getSupabase();
  const [rpcRes, cruzado] = await Promise.all([
    sb.rpc('cierre_mensual_estado', {
      p_org: opts.organizationId,
      p_entity: opts.legalEntityId,
      p_year: opts.year,
      p_month: opts.month,
    }),
    contarPendientesCierreCruzado(opts),
  ]);
  if (rpcRes.error) throw new Error(`Cargando el cierre mensual: ${rpcRes.error.message}`);
  const r = (rpcRes.data ?? {}) as Record<string, unknown>;
  const metricas: MetricasCierrePeriodo = {
    cfdiTotal: Number(r.cfdi_total ?? 0),
    cfdiSinClasificar: Number(r.cfdi_sin_clasificar ?? 0),
    polizasBorrador: Number(r.polizas_borrador ?? 0),
    polizasContabilizadas: Number(r.polizas_contabilizadas ?? 0),
    bancoPendiente: Number(r.banco_pendiente ?? 0),
    obligacionesPendientes: Number(r.obligaciones_pendientes ?? 0),
    dfnPendientes: cruzado.dfnPendientes,
    ppdSinRep: cruzado.ppdSinRep,
  };
  const estado = derivarEstadoPeriodo(metricas);
  return { metricas, estado, avance: avancePeriodo(estado) };
}
