// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Centro de operaciones multiempresa
 * ---------------------------------------------------------------------------
 * Responde "¿qué necesita atención?" por empresa, a partir de evidencias reales (un solo RPC).
 * No mide pantallas visitadas: mide CFDI, clasificación, pólizas y banco.
 */
import { getSupabase } from '@/kontia/lib/supabase';

export interface MetricasEmpresa {
  entityId: string;
  rfc: string;
  nombre: string;
  cfdiTotal: number;
  cfdiSinClasificar: number;
  polizasBorrador: number;
  polizasContabilizadas: number;
  bancoPendiente: number;
  obligacionesPendientes: number;
}

export type PrioridadEmpresa =
  | 'sin_datos'
  | 'por_clasificar'
  | 'por_contabilizar'
  | 'por_conciliar'
  | 'por_declarar'
  | 'al_corriente';

export const ETIQUETA_PRIORIDAD: Record<PrioridadEmpresa, string> = {
  sin_datos: 'Sin datos',
  por_clasificar: 'Clasificación pendiente',
  por_contabilizar: 'Por contabilizar',
  por_conciliar: 'Diferencias bancarias',
  por_declarar: 'Declaración pendiente',
  al_corriente: 'Al corriente',
};

/** Prioridad pura a partir de las métricas: mide evidencia, no pantallas. */
export function calcularPrioridad(m: MetricasEmpresa): PrioridadEmpresa {
  if (m.cfdiTotal === 0) return 'sin_datos';
  if (m.cfdiSinClasificar > 0) return 'por_clasificar';
  if (m.polizasBorrador > 0 || m.polizasContabilizadas === 0) return 'por_contabilizar';
  if (m.bancoPendiente > 0) return 'por_conciliar';
  if (m.obligacionesPendientes > 0) return 'por_declarar';
  return 'al_corriente';
}

export interface ResumenCentro {
  empresas: MetricasEmpresa[];
  total: number;
  alCorriente: number;
  conPendientes: number;
  avance: number; // 0–100 por evidencia
}

export function resumirCentro(empresas: MetricasEmpresa[]): ResumenCentro {
  const total = empresas.length;
  const alCorriente = empresas.filter((m) => calcularPrioridad(m) === 'al_corriente').length;
  const avance = total === 0 ? 0 : Math.round((alCorriente / total) * 100);
  return { empresas, total, alCorriente, conPendientes: total - alCorriente, avance };
}

/** Carga las métricas de todas las empresas de la organización (un solo RPC). */
export async function cargarCentroOperaciones(organizationId: string): Promise<ResumenCentro> {
  const sb = getSupabase();
  const { data, error } = await sb.rpc('centro_operaciones_metricas', { p_org: organizationId });
  if (error) throw new Error(`Cargando el centro de operaciones: ${error.message}`);
  const empresas: MetricasEmpresa[] = (data ?? []).map((r: Record<string, unknown>) => ({
    entityId: String(r.entity_id),
    rfc: String(r.rfc ?? ''),
    nombre: String(r.nombre ?? ''),
    cfdiTotal: Number(r.cfdi_total ?? 0),
    cfdiSinClasificar: Number(r.cfdi_sin_clasificar ?? 0),
    polizasBorrador: Number(r.polizas_borrador ?? 0),
    polizasContabilizadas: Number(r.polizas_contabilizadas ?? 0),
    bancoPendiente: Number(r.banco_pendiente ?? 0),
    obligacionesPendientes: Number(r.obligaciones_pendientes ?? 0),
  }));
  return resumirCentro(empresas);
}
