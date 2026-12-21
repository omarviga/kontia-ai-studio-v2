/**
 * KONTIA — Indicadores del Estado de Resultados V2 (F1)
 * ---------------------------------------------------------------------------
 * Capa fina sobre el objeto de reporte existente. NO modifica el motor de cálculo:
 * recibe el estado de resultados del período actual y el del período anterior (ambos
 * `ResultadoEstadoResultados`) y deriva los ratios y variaciones.
 *
 * Casos límite fijados en el diseño (docs/estado-resultados-v2.md §6):
 *   - ingresos === 0            -> márgenes `null` (no se divide por cero).
 *   - anterior en cero          -> crecimiento `null` (se muestra "—", no ∞).
 *   - utilidad negativa         -> ratios negativos, variación con su signo.
 *   - precisión                 -> los ratios NO se redondean; se formatean al presentar.
 */
import type { ResultadoEstadoResultados } from './calcularEstadoResultados';

export interface IndicadoresEstadoResultados {
  /** utilidadBruta / ingresos. `null` si no hay ingresos. */
  margenBruto: number | null;
  /** utilidadOperativa / ingresos (equivale a `estado.margen`). */
  margenNeto: number | null;
  /** (ingresos − ingresosAnterior) / |ingresosAnterior|. */
  crecimientoIngresos: number | null;
  /** (utilidadNeta − utilidadNetaAnterior) / |utilidadNetaAnterior|. */
  crecimientoUtilidadNeta: number | null;
}

export function calcularIndicadores(
  actual: ResultadoEstadoResultados,
  anterior: ResultadoEstadoResultados
): IndicadoresEstadoResultados {
  const margenBruto = actual.ingresos === 0 ? null : actual.utilidadBruta / actual.ingresos;
  const margenNeto = actual.margen ?? (actual.ingresos === 0 ? null : actual.utilidadOperativa / actual.ingresos);
  const crecimientoIngresos =
    anterior.ingresos === 0 ? null : (actual.ingresos - anterior.ingresos) / Math.abs(anterior.ingresos);
  const crecimientoUtilidadNeta =
    anterior.utilidadOperativa === 0
      ? null
      : (actual.utilidadOperativa - anterior.utilidadOperativa) / Math.abs(anterior.utilidadOperativa);
  return { margenBruto, margenNeto, crecimientoIngresos, crecimientoUtilidadNeta };
}

/**
 * Paquete completo para los exports (F1): el estado actual, el anterior y los ratios.
 * La UI/PDF usan `indicadores`; el XLSX usa además `actual`/`anterior` para las fórmulas.
 */
export interface IndicadoresReporte {
  actual: ResultadoEstadoResultados;
  anterior: ResultadoEstadoResultados;
  indicadores: IndicadoresEstadoResultados;
}

export function construirIndicadoresReporte(
  actual: ResultadoEstadoResultados,
  anterior: ResultadoEstadoResultados
): IndicadoresReporte {
  return { actual, anterior, indicadores: calcularIndicadores(actual, anterior) };
}

/** "39.49%" o "—". Dos decimales, sin signo. */
export const formatoPorcentaje = (x: number | null): string =>
  x === null ? '—' : `${(x * 100).toFixed(2)}%`;

/** "+6.42%", "-3.21%" o "—". Dos decimales, con signo explícito para positivos. */
export const formatoCambio = (x: number | null): string =>
  x === null ? '—' : `${x >= 0 ? '+' : ''}${(x * 100).toFixed(2)}%`;
