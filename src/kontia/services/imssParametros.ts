// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — IMSS: parámetros fiscales por ejercicio (`imss_parametros`)
 * ---------------------------------------------------------------------------
 * La tabla es GLOBAL (sin organization_id): los valores UMA/SM/UMI y las
 * tablas CEAV y de primas medias son los mismos para todas las empresas.
 * Sólo se lee desde aquí; la escritura es de migración/service_role.
 *
 * UMA por fecha: la UMA 2026 rige del 1 feb 2026 al 31 ene 2027, así que un
 * período de ENERO 2026 usa la UMA 2025 (`uma_2025_diaria`). `umaParaPeriodo`
 * aplica esa regla; para otros ejercicios la fila trae su propia UMA 2025
 * equivalente en `uma_2025_diaria` (enero del ejercicio) o se usa la UMA
 * vigente si no hay valor previo.
 */
import { getSupabase } from '@/kontia/lib/supabase';
import type { TablaCEAV } from '@/kontia/services/imssCalculo';

export interface ParametrosIMSS {
  id: string;
  ejercicio: number;
  vigenciaDesde: string;
  vigenciaHasta: string;
  umaDiaria: number;
  uma2025Diaria: number | null;
  smGeneral: number;
  smZlfn: number;
  umi: number;
  tasaRecargoMensual: number;
  /** Tabla CEAV patrón por año: { 2026: [3.150, 3.676, …] }. Sólo 2026 verificado. */
  ceavTabla: TablaCEAV;
  /** Primas medias de riesgo por clase: { I: 0.54355, II: 1.13065, … } (porcentaje). */
  primasRtMedias: Record<string, number>;
  /** Días de vacaciones LFT por antigüedad: { "1": 12, "2": 14, …, "21_25": 28 }. 26+ pendiente. */
  factorIntegracion: Record<string, number>;
}

/** CEAV patrón 2026, espejo en TypeScript de la semilla de la migración 0159. */
export const CEAV_2026_SEMILLA: TablaCEAV = {
  2026: [3.15, 3.676, 4.851, 5.556, 6.026, 6.361, 6.613, 7.513],
};

/** Primas medias de riesgo por clase (porcentaje), espejo de la semilla 0159. */
export const PRIMAS_RT_MEDIAS_2026: Record<string, number> = {
  I: 0.54355,
  II: 1.13065,
  III: 2.5984,
  IV: 4.65325,
  V: 7.58875,
};

const mapear = (row: Record<string, unknown>): ParametrosIMSS => ({
  id: String(row.id),
  ejercicio: Number(row.ejercicio),
  vigenciaDesde: String(row.vigencia_desde),
  vigenciaHasta: String(row.vigencia_hasta),
  umaDiaria: Number(row.uma_diaria),
  uma2025Diaria: row.uma_2025_diaria === null ? null : Number(row.uma_2025_diaria),
  smGeneral: Number(row.sm_general),
  smZlfn: Number(row.sm_zlfn),
  umi: Number(row.umi),
  tasaRecargoMensual: Number(row.tasa_recargo_mensual),
  ceavTabla: (row.ceav_tabla ?? {}) as TablaCEAV,
  primasRtMedias: (row.primas_rt_medias ?? {}) as Record<string, number>,
  factorIntegracion: (row.factor_integracion ?? {}) as Record<string, number>,
});

/** Parámetros del ejercicio (2026 trae UMA, SM, UMI, CEAV y primas medias). */
export async function obtenerParametros(ejercicio: number): Promise<ParametrosIMSS> {
  const { data, error } = await getSupabase()
    .from('imss_parametros')
    .select('*')
    .eq('ejercicio', ejercicio)
    .maybeSingle();
  if (error) throw new Error('Leyendo parámetros IMSS: ' + error.message);
  if (!data) throw new Error(`No hay parámetros IMSS capturados para el ejercicio ${ejercicio}.`);
  return mapear(data as Record<string, unknown>);
}

/**
 * UMA diaria aplicable a un período (ISO YYYY-MM-DD, día 1 del mes).
 * Enero del ejercicio usa la UMA del año anterior (`uma_2025_diaria` en
 * 2026); el resto del ejercicio usa la UMA vigente.
 */
export function umaParaPeriodo(parametros: ParametrosIMSS, periodo: string): number {
  const [anio, mes] = periodo.slice(0, 7).split('-').map(Number);
  if (mes === 1 && anio === parametros.ejercicio && parametros.uma2025Diaria) {
    return parametros.uma2025Diaria;
  }
  return parametros.umaDiaria;
}
