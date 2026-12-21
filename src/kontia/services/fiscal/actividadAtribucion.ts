// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Atribución de partidas a actividades y consolidación fiscal
 * ---------------------------------------------------------------------------
 * REGLA CENTRAL
 *  · Solo las partidas de RESULTADO (ingreso, gasto, costo) se asignan a actividad y suman
 *    al consolidado de esa actividad.
 *  · Las partidas de BALANCE (banco, clientes, proveedores, IVA, capital) son contrapartida:
 *    pueden heredar la actividad para trazabilidad, pero NUNCA suman al resultado.
 *
 * COBERTURA
 *  · Una partida de resultado sin actividad deja el cálculo "incompleto". No se reparte en
 *    silencio ni se asume la actividad principal.
 *
 * CONTRAPARTIDAS
 *  · Si una póliza tiene una sola actividad en sus partidas de resultado, las de balance pueden
 *    heredarla.
 *  · Si tiene varias actividades, la contrapartida es ambigua: se deja sin asignar y se advierte.
 *    No se inventa un prorrateo.
 */

export type TipoCuentaFiscal = 'revenue' | 'expense' | 'cost' | string;

export interface LineaFiscal {
  id: string;
  entryId?: string;
  accountType: TipoCuentaFiscal;
  debit: number;
  credit: number;
  activityId: string | null;
  cfdiUuid?: string | null;
}

export interface CoberturaActividades {
  partidasResultado: number;
  asignadas: number;
  sinActividad: number;
  partidasBalance: number;
  porcentaje: number;
  estado: 'completa' | 'incompleta';
  /** Partidas de resultado sin actividad, con póliza/línea para que el contador las ubique. */
  pendientes: Array<{ lineaId: string; entryId?: string; cfdiUuid?: string | null }>;
}

export interface TotalesActividad {
  ingresos: number;
  gastos: number;
  resultado: number;
  partidas: number;
}

export interface ResultadoConsolidado {
  actividades: Record<string, TotalesActividad>;
  /** Suma de las actividades (control de no duplicación). */
  sumaActividades: TotalesActividad;
  /** Consolidado del contribuyente: debe ser igual a sumaActividades por construcción. */
  consolidado: TotalesActividad;
  sinActividad: TotalesActividad;
  cobertura: CoberturaActividades;
  partidasBalanceExcluidas: number;
  consistente: boolean;
}

const r2 = (n: number): number => Math.round(n * 100) / 100;

export function esPartidaResultado(accountType: TipoCuentaFiscal): boolean {
  const tipo = String(accountType ?? '').toLowerCase();
  return tipo === 'revenue' || tipo === 'expense' || tipo === 'cost';
}

const vacio = (): TotalesActividad => ({ ingresos: 0, gastos: 0, resultado: 0, partidas: 0 });

const sumarLinea = (totales: TotalesActividad, linea: LineaFiscal): void => {
  const tipo = String(linea.accountType ?? '').toLowerCase();
  const debe = Number(linea.debit ?? 0);
  const haber = Number(linea.credit ?? 0);
  if (tipo === 'revenue') {
    // Ingreso: saldo acreedor (haber − debe).
    totales.ingresos = r2(totales.ingresos + haber - debe);
  } else {
    // Gasto/costo: saldo deudor (debe − haber).
    totales.gastos = r2(totales.gastos + debe - haber);
  }
  totales.resultado = r2(totales.ingresos - totales.gastos);
  totales.partidas += 1;
};

/** Cobertura de actividad: solo cuentan partidas de resultado. */
export function calcularCobertura(lineas: LineaFiscal[]): CoberturaActividades {
  const resultado = lineas.filter((l) => esPartidaResultado(l.accountType));
  const asignadas = resultado.filter((l) => Boolean(l.activityId)).length;
  const pendientes = resultado
    .filter((l) => !l.activityId)
    .map((l) => ({ lineaId: l.id, entryId: l.entryId, cfdiUuid: l.cfdiUuid }));
  const total = resultado.length;
  return {
    partidasResultado: total,
    asignadas,
    sinActividad: total - asignadas,
    partidasBalance: lineas.length - total,
    porcentaje: total === 0 ? 100 : r2((asignadas / total) * 100),
    estado: total === 0 || asignadas === total ? 'completa' : 'incompleta',
    pendientes,
  };
}

/**
 * Consolida por actividad. Excluye partidas de balance y partidas de resultado sin actividad
 * del consolidado principal, pero las reporta separadas para no ocultar la deuda.
 */
export function consolidarPorActividad(lineas: LineaFiscal[]): ResultadoConsolidado {
  const actividades: Record<string, TotalesActividad> = {};
  const sinActividad = vacio();
  let partidasBalanceExcluidas = 0;

  for (const linea of lineas) {
    if (!esPartidaResultado(linea.accountType)) {
      partidasBalanceExcluidas += 1;
      continue;
    }
    if (!linea.activityId) {
      sumarLinea(sinActividad, linea);
      continue;
    }
    const actual = actividades[linea.activityId] ?? vacio();
    sumarLinea(actual, linea);
    actividades[linea.activityId] = actual;
  }

  const sumaActividades = Object.values(actividades).reduce((acc, a) => {
    acc.ingresos = r2(acc.ingresos + a.ingresos);
    acc.gastos = r2(acc.gastos + a.gastos);
    acc.resultado = r2(acc.resultado + a.resultado);
    acc.partidas += a.partidas;
    return acc;
  }, vacio());

  const cobertura = calcularCobertura(lineas);
  const consistente =
    r2(sumaActividades.ingresos - sumaActividades.gastos) === r2(sumaActividades.resultado) &&
    Object.values(actividades).every((a) => r2(a.ingresos - a.gastos) === a.resultado);
  return {
    actividades,
    sumaActividades,
    consolidado: { ...sumaActividades },
    sinActividad,
    cobertura,
    partidasBalanceExcluidas,
    consistente,
  };
}

export interface ResultadoContrapartidas {
  /** activityId que debe heredar cada línea de balance; null = ambigua/sin actividad. */
  asignaciones: Record<string, string | null>;
  advertencias: string[];
}

/**
 * Resuelve la actividad de las partidas de balance por contrapartida DENTRO de cada póliza.
 * Solo hereda si hay exactamente una actividad distinta entre las partidas de resultado.
 */
export function resolverContrapartidas(lineas: LineaFiscal[]): ResultadoContrapartidas {
  const asignaciones: Record<string, string | null> = {};
  const advertencias: string[] = [];
  const porPoliza = new Map<string, LineaFiscal[]>();
  lineas.forEach((linea, indice) => {
    const llave = linea.entryId ?? `sin-poliza-${indice}`;
    const actual = porPoliza.get(llave) ?? [];
    actual.push(linea);
    porPoliza.set(llave, actual);
  });

  for (const [poliza, conjunto] of porPoliza) {
    const actividades = new Set(
      conjunto
        .filter((l) => esPartidaResultado(l.accountType))
        .map((l) => l.activityId)
        .filter((id): id is string => Boolean(id))
    );
    for (const linea of conjunto) {
      if (esPartidaResultado(linea.accountType)) continue;
      if (linea.activityId) continue;
      if (actividades.size === 1) {
        asignaciones[linea.id] = [...actividades][0];
      } else {
        asignaciones[linea.id] = null;
        advertencias.push(
          actividades.size === 0
            ? `Póliza ${poliza}: partida de balance sin actividad porque no hay partidas de resultado asignadas.`
            : `Póliza ${poliza}: partida de balance ambigua (${actividades.size} actividades); requiere asignación explícita.`
        );
      }
    }
  }
  return { asignaciones, advertencias };
}
