// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Tendencia del Estado de Resultados (F2)
 * ---------------------------------------------------------------------------
 * Capa fina sobre el motor contable: llama a `calcularEstadoResultados` una vez por
 * mes para armar la serie histórica de ingresos/costos/gastos/utilidad. No toca el
 * motor ni la base: recibe `DatosContables` ya cargados.
 *
 * Costo: N cálculos del ER (uno por mes). Para catálogos chicos es despreciable; si
 * crece, la optimización natural es calcular una sola pasada agrupando por mes.
 */
import type { DatosContables } from './tipos';
import { calcularEstadoResultados } from './calcularEstadoResultados';

export interface PuntoTendencia {
  /** Mes en formato 'YYYY-MM'. */
  mes: string;
  ingresos: number;
  costos: number;
  gastos: number;
  utilidadNeta: number;
}

/** Últimos `meses` meses (ascendente) terminando en `mesFinal` ('YYYY-MM'). */
export function ultimosMeses(mesFinal: string, meses: number): string[] {
  const [anio, m] = mesFinal.split('-').map(Number);
  const out: string[] = [];
  for (let i = meses - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(anio, m - 1 - i, 1));
    out.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
  }
  return out;
}

function rangoMes(mes: string): { desde: string; hasta: string } {
  const [anio, m] = mes.split('-').map(Number);
  return {
    desde: `${anio}-${String(m).padStart(2, '0')}-01`,
    hasta: new Date(Date.UTC(anio, m, 0)).toISOString().slice(0, 10),
  };
}

/** Serie histórica de los últimos `meses` meses terminando en `mesFinal`. */
export function calcularTendencia(
  datos: DatosContables,
  mesFinal: string,
  meses = 6
): PuntoTendencia[] {
  return ultimosMeses(mesFinal, meses).map((mes) => {
    const er = calcularEstadoResultados(datos, rangoMes(mes));
    return {
      mes,
      ingresos: er.ingresos,
      costos: er.costos,
      gastos: er.gastos,
      utilidadNeta: er.utilidadOperativa,
    };
  });
}

/** Meses de la serie que realmente tienen actividad de resultados. */
export function mesesConDatos(puntos: PuntoTendencia[]): PuntoTendencia[] {
  return puntos.filter((p) => p.ingresos !== 0 || p.costos !== 0 || p.gastos !== 0);
}
