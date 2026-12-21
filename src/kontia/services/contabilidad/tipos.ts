/**
 * KONTIA — Contabilidad: tipos de la capa de cálculo
 * ---------------------------------------------------------------------------
 * POR QUÉ LOS CÁLCULOS SON FUNCIONES PURAS
 *
 * Reciben `{ cuentas, pólizas }` en lugar de consultar la base. Motivo: hoy no hay un
 * catálogo completo (faltan ingresos y capital) y no se pueden emitir estados reales. Con
 * datos inyectados, la lógica se prueba con fixtures que SÍ tienen todas las naturalezas, y
 * cuando exista el catálogo real se conecta sin cambiar el cálculo.
 */

export type TipoCuenta = 'asset' | 'liability' | 'equity' | 'revenue' | 'expense' | 'cost';

export type Naturaleza = 'deudora' | 'acreedora';

export interface CuentaContable {
  id: string;
  code: string;
  name: string;
  accountType: TipoCuenta | string;
  satGroupingCode?: string | null;
  /** Clasificación fiscal explícita (ver migración 0051); null = derivar del código agrupador. */
  taxRole?: string | null;
  /** La cuenta es efectivo o equivalente (configuración del flujo, migración 0167). */
  esEfectivo?: boolean;
  /** Actividad del flujo explícita (operación/inversión/financiamiento); null = derivar. */
  actividadFlujo?: string | null;
  /** Clasificación de la posición de balance (migración 0168); null = heurística. */
  clasificacionBalance?: string | null;
}

export interface PartidaContable {
  accountId: string;
  debit: number;
  credit: number;
  /** Concepto de la partida (el del asiento si la línea no trae uno propio). */
  concept?: string | null;
  /** UUID del CFDI soporte; lo usa el auxiliar de folios. */
  uuidCfdi?: string | null;
  /** RFC del tercero relacionado con la partida. */
  rfc?: string | null;
}

export interface PolizaContable {
  id: string;
  date: string;
  status: 'draft' | 'posted' | 'reversed' | string;
  /**
   * Tipo de póliza SAT. `'C'` = **cierre**: mueve el resultado del ejercicio a capital.
   *
   * Es la pieza que evita el bug clásico del estado de resultados: si el cierre se incluye,
   * las cuentas de ingreso y gasto quedan en cero y el reporte diría «utilidad = 0» aunque
   * la operación del período haya sido rentable. El E.R. excluye las pólizas de cierre; el
   * balance sí las incluye (ahí el resultado ya está en capital).
   */
  satPolizaType?: 'I' | 'E' | 'D' | 'A' | 'C' | string | null;
  /** Número de póliza (journal_entries.entry_number). */
  entryNumber?: number;
  /** Concepto del asiento. */
  concept?: string;
  lines: PartidaContable[];
}

export interface DatosContables {
  cuentas: CuentaContable[];
  polizas: PolizaContable[];
}

/**
 * Naturaleza contable.
 *
 * Activo y gasto (y costo) son deudoras: su saldo natural es `debe − haber`.
 * Pasivo, capital e ingreso son acreedoras: su saldo natural es `haber − debe`.
 * Invertirlo cambia el signo de todo el reporte, así que está centralizado aquí.
 */
export function naturalezaDe(accountType: string | null | undefined): Naturaleza {
  const t = String(accountType ?? '').toLowerCase();
  if (t === 'asset' || t === 'expense' || t === 'cost') return 'deudora';
  if (t === 'liability' || t === 'equity' || t === 'revenue') return 'acreedora';
  return 'deudora';
}

/** Importe en la naturaleza de la cuenta: positivo si el saldo es el natural. */
export function saldoNatural(naturaleza: Naturaleza, debit: number, credit: number): number {
  const saldo = naturaleza === 'deudora' ? debit - credit : credit - debit;
  return Math.round(saldo * 100) / 100 + 0;
}

// `+ 0` convierte -0 en 0: sin esto la balanza muestra "menos cero" (-$0.00).
export const redondear2 = (n: number): number => Math.round(n * 100) / 100 + 0;

/** Pólizas que entran al cálculo: sólo contabilizadas (nunca borradores ni reversadas). */
export function polizasContabilizadas(polizas: PolizaContable[]): PolizaContable[] {
  return polizas.filter((p) => String(p.status) === 'posted');
}

/** Póliza de apertura (tipo 'A'): saldos iniciales. Es posición, no flujo del período. */
export function esPolizaDeApertura(p: PolizaContable): boolean {
  return String(p.satPolizaType ?? '').toUpperCase() === 'A';
}

/** Póliza de cierre (tipo 'C'): mueve resultado a capital. */
export function esPolizaDeCierre(p: PolizaContable): boolean {
  return String(p.satPolizaType ?? '').toUpperCase() === 'C';
}

export function dentroDeRango(fecha: string, desde?: string, hasta?: string): boolean {
  const f = String(fecha).slice(0, 10);
  if (desde && f < desde) return false;
  if (hasta && f > hasta) return false;
  return true;
}
