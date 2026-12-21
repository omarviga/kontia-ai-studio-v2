/**
 * KONTIA — Estado de resultados
 * ---------------------------------------------------------------------------
 * Ingresos − costos − gastos = utilidad del período.
 *
 * EL CIERRE NO SE INCLUYE
 *
 * Una póliza de cierre (`sat_poliza_type = 'C'`) mueve el resultado del ejercicio a capital:
 * deja las cuentas de ingreso y gasto en cero. Si se incluyera en este cálculo, el estado de
 * resultados diría «utilidad = 0» en un período rentable. Por eso se excluye aquí y sí se
 * incluye en el balance general, donde el resultado ya vive en el capital.
 *
 * SIGNOS
 *
 * Ingresos son acreedores: `haber − debe`. Costos y gastos son deudores: `debe − haber`.
 * La utilidad es positiva cuando los ingresos superan costos y gastos; si es negativa es
 * pérdida y se reporta con su signo, sin maquillarla.
 */
import {
  esPolizaDeApertura,
  esPolizaDeCierre,
  naturalezaDe,
  polizasContabilizadas,
  redondear2,
  dentroDeRango,
  type DatosContables,
} from './tipos';
import { calcularBalanza, type ResultadoBalanza } from './calcularBalanza';

export interface LineaEstadoResultados {
  accountId: string;
  code: string;
  name: string;
  accountType: string;
  /** Importe en positivo dentro de su grupo (ingreso, costo o gasto). */
  importe: number;
}

export interface ResultadoEstadoResultados {
  desde: string | null;
  hasta: string | null;
  ingresos: number;
  costos: number;
  gastos: number;
  utilidadBruta: number;
  utilidadOperativa: number;
  /** utilidadOperativa / ingresos. `null` si no hay ingresos (no se divide por cero). */
  margen: number | null;
  detalle: {
    ingresos: LineaEstadoResultados[];
    costos: LineaEstadoResultados[];
    gastos: LineaEstadoResultados[];
  };
  polizasIncluidas: number;
  advertencias: string[];
}

/**
 * Estado de resultados del período.
 *
 * Nota: los saldos se toman como **movimiento del período**, no como saldo acumulado. Un
 * estado de resultados no arrastra saldos de períodos anteriores: eso lo hace el balance.
 */
export function calcularEstadoResultados(
  datos: DatosContables,
  periodo: { desde?: string; hasta?: string } = {}
): ResultadoEstadoResultados {
  const { desde, hasta } = periodo;
  const incluidas = polizasContabilizadas(datos.polizas).filter(
    (p) => !esPolizaDeCierre(p) && !esPolizaDeApertura(p) && dentroDeRango(p.date, desde, hasta)
  );

  const movimiento = new Map<string, { debit: number; credit: number }>();
  for (const p of incluidas) {
    for (const l of p.lines) {
      const k = String(l.accountId);
      const actual = movimiento.get(k) ?? { debit: 0, credit: 0 };
      actual.debit += Number(l.debit ?? 0);
      actual.credit += Number(l.credit ?? 0);
      movimiento.set(k, actual);
    }
  }

  const ingresos: LineaEstadoResultados[] = [];
  const costos: LineaEstadoResultados[] = [];
  const gastos: LineaEstadoResultados[] = [];

  for (const c of datos.cuentas) {
    const m = movimiento.get(String(c.id));
    if (!m) continue;
    const tipo = String(c.accountType ?? '').toLowerCase();
    const naturaleza = naturalezaDe(c.accountType);
    const saldo = redondear2(
      naturaleza === 'acreedora' ? m.credit - m.debit : m.debit - m.credit
    );
    if (saldo === 0) continue;

    const linea: LineaEstadoResultados = {
      accountId: String(c.id),
      code: String(c.code),
      name: String(c.name),
      accountType: tipo,
      importe: saldo,
    };
    if (tipo === 'revenue') ingresos.push(linea);
    else if (tipo === 'cost') costos.push(linea);
    else if (tipo === 'expense') gastos.push(linea);
  }

  const suma = (arr: LineaEstadoResultados[]) =>
    redondear2(arr.reduce((a, l) => a + l.importe, 0));
  const totalIngresos = suma(ingresos);
  const totalCostos = suma(costos);
  const totalGastos = suma(gastos);
  const utilidadBruta = redondear2(totalIngresos - totalCostos);
  const utilidadOperativa = redondear2(utilidadBruta - totalGastos);

  const advertencias: string[] = [];
  const tipos = new Set(datos.cuentas.map((c) => String(c.accountType ?? '').toLowerCase()));
  if (!tipos.has('revenue')) {
    advertencias.push(
      'No hay cuentas de INGRESOS en el catálogo: la utilidad calculada es en realidad ' +
        '«pérdida por gastos» y no representa el resultado del negocio.'
    );
  }
  if (incluidas.length === 0) {
    advertencias.push('Sin pólizas contabilizadas en el período no hay estado de resultados.');
  }

  return {
    desde: desde ?? null,
    hasta: hasta ?? null,
    ingresos: totalIngresos,
    costos: totalCostos,
    gastos: totalGastos,
    utilidadBruta,
    utilidadOperativa,
    // Preserve the ratio; rounding to cents here turned 99.689% into 100%.
    // Each view formats the percentage at its displayed precision.
    margen: totalIngresos === 0 ? null : utilidadOperativa / totalIngresos,
    detalle: {
      ingresos: ingresos.sort((a, b) => a.code.localeCompare(b.code)),
      costos: costos.sort((a, b) => a.code.localeCompare(b.code)),
      gastos: gastos.sort((a, b) => a.code.localeCompare(b.code)),
    },
    polizasIncluidas: incluidas.length,
    advertencias,
  };
}

/**
 * Verifica que el estado de resultados sea consistente con la balanza del mismo período.
 *
 * Señal de humo: si en la balanza las cuentas de resultado (ingreso + costo + gasto) no
 * explican la utilidad, hay una cuenta sin clasificar o un signo invertido. Es un candado
 * cruzado, no una comprobación obvia: dos cálculos independientes deben coincidir.
 */
export function verificarConsistenciaConBalanza(
  estado: ResultadoEstadoResultados,
  balanza: ResultadoBalanza
): { consistente: boolean; diferencia: number; explicacion: string } {
  const enBalanza = balanza.filas
    .filter((f) => ['revenue', 'cost', 'expense'].includes(String(f.accountType)))
    .reduce((a, f) => {
      const natural = f.naturaleza === 'acreedora' ? f.saldoFinal : -f.saldoFinal;
      return a + natural;
    }, 0);
  const diferencia = redondear2(enBalanza - estado.utilidadOperativa);
  return {
    consistente: Math.abs(diferencia) <= 0.01,
    diferencia,
    explicacion:
      Math.abs(diferencia) <= 0.01
        ? 'La balanza y el estado de resultados explican la misma utilidad.'
        : `Diferencia de ${diferencia.toFixed(2)}: hay cuentas de resultado que la balanza ` +
          'incluye y el estado de resultados no, o al revés.',
  };
}

/** Estado de resultados calculado a partir de la balanza (evita duplicar la lógica). */
export function estadoResultadosDesdeBalanza(
  balanza: ResultadoBalanza
): Pick<ResultadoEstadoResultados, 'ingresos' | 'costos' | 'gastos' | 'utilidadOperativa'> {
  let ingresos = 0;
  let costos = 0;
  let gastos = 0;
  for (const f of balanza.filas) {
    const tipo = String(f.accountType ?? '').toLowerCase();
    const natural = f.naturaleza === 'acreedora' ? f.saldoFinal : -f.saldoFinal;
    if (tipo === 'revenue') ingresos += natural;
    else if (tipo === 'cost') costos += -natural;
    else if (tipo === 'expense') gastos += -natural;
  }
  return {
    ingresos: redondear2(ingresos),
    costos: redondear2(costos),
    gastos: redondear2(gastos),
    utilidadOperativa: redondear2(ingresos - costos - gastos),
  };
}

/** Reexporta para que un llamador pueda pedir ambos reportes con una sola importación. */
export { calcularBalanza };
