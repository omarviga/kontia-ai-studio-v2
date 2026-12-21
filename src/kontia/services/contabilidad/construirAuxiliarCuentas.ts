/**
 * KONTIA — Auxiliar de cuentas (Anexo 24, AuxiliarCtas 1.3)
 * ---------------------------------------------------------------------------
 * Una `Cuenta` por cuenta contable con movimientos en el período, con saldos inicial/final y el
 * detalle de cada partida (`DetalleAux`).
 *
 * SALDOS
 *
 *  · `SaldoIni` = movimientos contabilizados ANTERIORES al período (incluye pólizas de apertura y
 *    períodos previos aunque no estén cerrados; el SAT no pide que estén cerrados, pide que sean
 *    anteriores).
 *  · `SaldoFin` = SaldoIni ± movimientos del período, en la naturaleza de la cuenta (deudora:
 *    debe−haber; acreedora: haber−debe), igual que la balanza.
 *
 * ERRORES BLOQUEANTES (no se debe generar el XML si existen):
 *  · Póliza descuadrada (ΣDebe ≠ ΣHaber, cuadre exacto en centavos).
 *  · Línea con cuenta inexistente (integridad del catálogo).
 *
 * LÍMITES
 *  · Sólo pólizas contabilizadas (`posted`).
 *  · Sólo pólizas con fecha dentro del período para el detalle; las anteriores sólo alimentan saldos.
 */
import {
  dentroDeRango,
  naturalezaDe,
  polizasContabilizadas,
  redondear2,
  type DatosContables,
  type PolizaContable,
} from './tipos.ts';

export interface DetalleAuxiliarCuenta {
  fecha: string;
  numUnIdenPol: string;
  concepto: string;
  debe: number;
  haber: number;
}

export interface CuentaAuxiliar {
  numCta: string;
  desCta: string;
  saldoIni: number;
  saldoFin: number;
  detalles: DetalleAuxiliarCuenta[];
}

export interface ResultadoAuxiliarCuentas {
  cuentas: CuentaAuxiliar[];
  advertencias: string[];
  /** Problemas que impiden presentar el auxiliar. */
  errores: string[];
  polizasIncluidas: number;
  lineasHuerfanas: number;
}

/** Identificador de póliza para el SAT: `[tipo]-[número con 4 dígitos]` (ej. `I-0241`). */
export function numeroPoliza(poliza: PolizaContable): string {
  const tipo = String(poliza.satPolizaType ?? 'D').trim() || 'D';
  const numero = String(poliza.entryNumber ?? 0).padStart(4, '0');
  return `${tipo}-${numero}`;
}

export function construirAuxiliarCuentas(
  datos: DatosContables,
  periodo: { desde: string; hasta: string }
): ResultadoAuxiliarCuentas {
  const { desde, hasta } = periodo;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(desde) || !/^\d{4}-\d{2}-\d{2}$/.test(hasta)) {
    throw new Error('El período del auxiliar requiere fechas AAAA-MM-DD.');
  }
  if (desde > hasta) throw new Error('La fecha inicial no puede ser posterior a la final.');

  const cuentasPorId = new Map(datos.cuentas.map((c) => [String(c.id), c]));
  const incluidas = polizasContabilizadas(datos.polizas);
  const anteriores = incluidas.filter((p) => String(p.date).slice(0, 10) < desde);
  const delPeriodo = incluidas.filter((p) => dentroDeRango(String(p.date).slice(0, 10), desde, hasta));

  const advertencias: string[] = [];
  const errores: string[] = [];
  let lineasHuerfanas = 0;

  // Integridad y partida doble: cualquier póliza hasta el final del período afecta saldos o detalle.
  for (const poliza of incluidas) {
    if (String(poliza.date).slice(0, 10) > hasta) continue;
    const debe = redondear2(poliza.lines.reduce((acc, l) => acc + Number(l.debit ?? 0), 0));
    const haber = redondear2(poliza.lines.reduce((acc, l) => acc + Number(l.credit ?? 0), 0));
    if (Math.round(debe * 100) !== Math.round(haber * 100)) {
      errores.push(
        `Póliza ${numeroPoliza(poliza)} descuadrada: debe ${debe.toFixed(2)} vs haber ${haber.toFixed(2)}.`
      );
    }
  }

  type Acumulado = {
    cuenta: (typeof datos.cuentas)[number];
    previoNeto: number;
    detalles: DetalleAuxiliarCuenta[];
    periodoNeto: number;
  };
  const acumulados = new Map<string, Acumulado>();
  const tocar = (accountId: string) => {
    const cuenta = cuentasPorId.get(accountId);
    if (!cuenta) {
      lineasHuerfanas++;
      return null;
    }
    const actual =
      acumulados.get(accountId) ??
      { cuenta, previoNeto: 0, detalles: [], periodoNeto: 0 };
    acumulados.set(accountId, actual);
    return actual;
  };

  for (const poliza of anteriores) {
    for (const linea of poliza.lines) {
      const acumulado = tocar(String(linea.accountId));
      if (!acumulado) continue;
      acumulado.previoNeto = redondear2(
        acumulado.previoNeto + Number(linea.debit ?? 0) - Number(linea.credit ?? 0)
      );
    }
  }

  for (const poliza of delPeriodo) {
    for (const linea of poliza.lines) {
      const acumulado = tocar(String(linea.accountId));
      if (!acumulado) continue;
      const debe = redondear2(Number(linea.debit ?? 0));
      const haber = redondear2(Number(linea.credit ?? 0));
      acumulado.periodoNeto = redondear2(acumulado.periodoNeto + debe - haber);
      const concepto = String(linea.concept ?? poliza.concept ?? '').trim();
      if (!concepto) {
        advertencias.push(
          `Póliza ${numeroPoliza(poliza)} sin concepto en una partida; se reporta «Sin concepto».`
        );
      }
      acumulado.detalles.push({
        fecha: String(poliza.date).slice(0, 10),
        numUnIdenPol: numeroPoliza(poliza),
        concepto: concepto || 'Sin concepto',
        debe,
        haber,
      });
    }
  }

  if (lineasHuerfanas > 0) {
    errores.push(
      `${lineasHuerfanas} línea(s) contables apuntan a cuentas que no existen en el catálogo.`
    );
  }

  const cuentas: CuentaAuxiliar[] = [];
  for (const acumulado of acumulados.values()) {
    const { cuenta, previoNeto, periodoNeto, detalles } = acumulado;
    if (detalles.length === 0) continue;
    const naturaleza = naturalezaDe(cuenta.accountType);
    const saldoIni = redondear2(naturaleza === 'deudora' ? previoNeto : -previoNeto);
    const saldoFin = redondear2(
      saldoIni + (naturaleza === 'deudora' ? periodoNeto : -periodoNeto)
    );
    detalles.sort((a, b) =>
      a.fecha === b.fecha
        ? a.numUnIdenPol.localeCompare(b.numUnIdenPol)
        : a.fecha.localeCompare(b.fecha)
    );
    cuentas.push({
      numCta: String(cuenta.code),
      desCta: String(cuenta.name),
      saldoIni,
      saldoFin,
      detalles,
    });
  }
  cuentas.sort((a, b) => a.numCta.localeCompare(b.numCta));

  if (delPeriodo.length === 0) {
    advertencias.push('No hay pólizas contabilizadas en el período: el auxiliar saldría vacío.');
  }

  return {
    cuentas,
    advertencias,
    errores,
    polizasIncluidas: delPeriodo.length,
    lineasHuerfanas,
  };
}
