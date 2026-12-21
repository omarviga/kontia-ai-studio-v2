/**
 * KONTIA — Balanza de comprobación
 * ---------------------------------------------------------------------------
 * Por cada cuenta: saldo inicial, cargos, abonos y saldo final del período.
 *
 * QUÉ ES EL SALDO INICIAL
 *
 * El saldo natural acumulado de todas las pólizas **contabilizadas** anteriores al período.
 * No hay saldos materializados (ningún período está cerrado), así que se recalcula. Es
 * correcto y es lento a escala: la materialización llega con el cierre de período (Fase 11.5).
 *
 * CUADRE
 *
 * En una contabilidad de partida doble, `total cargos = total abonos` siempre. La balanza
 * devuelve el descuadre en lugar de esconderlo: si hay una póliza rota, el reporte lo dice.
 */
import {
  naturalezaDe,
  polizasContabilizadas,
  redondear2,
  saldoNatural,
  dentroDeRango,
  type DatosContables,
  type Naturaleza,
  type TipoCuenta,
} from './tipos.ts';

export interface FilaBalanza {
  accountId: string;
  code: string;
  name: string;
  accountType: TipoCuenta | string;
  naturaleza: Naturaleza;
  /** Código agrupador SAT de la cuenta (si existe); sirve para clasificación fiscal. */
  satGroupingCode?: string | null;
  /** Clasificación fiscal explícita (migración 0051); si es null se deriva del agrupador. */
  taxRole?: string | null;
  saldoInicial: number;
  cargos: number;
  abonos: number;
  saldoFinal: number;
}

export interface ResultadoBalanza {
  desde: string | null;
  hasta: string | null;
  filas: FilaBalanza[];
  totalCargos: number;
  totalAbonos: number;
  /** cargos − abonos. Debe ser 0 en un libro con partida doble sana. */
  descuadre: number;
  cuadra: boolean;
  /** Pólizas que entraron y pólizas ignoradas por estar en borrador. */
  polizasIncluidas: number;
  polizasIgnoradas: number;
  advertencias: string[];
}

/**
 * Calcula la balanza de comprobación del período.
 *
 * @param desde inicio inclusive (AAAA-MM-DD). Si se omite, no hay límite inferior.
 * @param hasta fin inclusive (AAAA-MM-DD). Si se omite, no hay límite superior.
 */
export function calcularBalanza(
  datos: DatosContables,
  periodo: { desde?: string; hasta?: string } = {}
): ResultadoBalanza {
  const { desde, hasta } = periodo;
  const incluidas = polizasContabilizadas(datos.polizas);
  const enRango = incluidas.filter((p) => dentroDeRango(p.date, desde, hasta));
  const anteriores = incluidas.filter((p) => desde !== undefined && String(p.date).slice(0, 10) < desde);

  const acumulado = new Map<string, { inicial: number; cargos: number; abonos: number }>();
  const tocar = (accountId: string) => {
    const actual = acumulado.get(accountId) ?? { inicial: 0, cargos: 0, abonos: 0 };
    acumulado.set(accountId, actual);
    return actual;
  };

  for (const p of anteriores) {
    for (const l of p.lines) {
      const a = tocar(String(l.accountId));
      a.inicial = redondear2(a.inicial + (Number(l.debit ?? 0) - Number(l.credit ?? 0)));
    }
  }
  for (const p of enRango) {
    for (const l of p.lines) {
      const a = tocar(String(l.accountId));
      a.cargos = redondear2(a.cargos + Number(l.debit ?? 0));
      a.abonos = redondear2(a.abonos + Number(l.credit ?? 0));
    }
  }

  const filas: FilaBalanza[] = datos.cuentas
    .map((c) => {
      const a = acumulado.get(String(c.id)) ?? { inicial: 0, cargos: 0, abonos: 0 };
      const naturaleza = naturalezaDe(c.accountType);
      // El saldo inicial se guarda como `debe − haber`; se expresa en naturaleza natural.
      const inicialNatural = naturaleza === 'deudora' ? a.inicial : -a.inicial;
      const saldoFinal = redondear2(inicialNatural + saldoNatural(naturaleza, a.cargos, a.abonos));
      return {
        accountId: String(c.id),
        code: String(c.code),
        name: String(c.name),
        accountType: c.accountType,
        naturaleza,
        satGroupingCode: c.satGroupingCode ?? null,
        taxRole: c.taxRole ?? null,
        saldoInicial: redondear2(inicialNatural),
        cargos: redondear2(a.cargos),
        abonos: redondear2(a.abonos),
        saldoFinal,
      };
    })
    // Sólo cuentas con actividad (o con saldo inicial) evitan ruido en la balanza.
    .filter((f) => f.saldoInicial !== 0 || f.cargos !== 0 || f.abonos !== 0 || f.saldoFinal !== 0)
    .sort((a, b) => a.code.localeCompare(b.code));

  const totalCargos = redondear2(enRango.reduce(
    (acc, p) => acc + p.lines.reduce((s, l) => s + Number(l.debit ?? 0), 0),
    0
  ));
  const totalAbonos = redondear2(enRango.reduce(
    (acc, p) => acc + p.lines.reduce((s, l) => s + Number(l.credit ?? 0), 0),
    0
  ));
  const descuadre = redondear2(totalCargos - totalAbonos);

  const advertencias: string[] = [];
  if (Math.round(descuadre * 100) !== 0) {
    advertencias.push(
      `El libro no cuadra: cargos ${totalCargos.toFixed(2)} vs abonos ${totalAbonos.toFixed(2)} ` +
        `(diferencia ${descuadre.toFixed(2)}). Hay al menos una póliza descuadrada.`
    );
  }
  if (enRango.length === 0) {
    advertencias.push('No hay pólizas contabilizadas en el período: la balanza sale vacía.');
  }

  return {
    desde: desde ?? null,
    hasta: hasta ?? null,
    filas,
    totalCargos,
    totalAbonos,
    descuadre,
    cuadra: Math.round(descuadre * 100) === 0,
    polizasIncluidas: enRango.length,
    polizasIgnoradas: datos.polizas.length - incluidas.length,
    advertencias,
  };
}
