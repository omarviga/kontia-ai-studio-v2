// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Período contable por defecto
 * ---------------------------------------------------------------------------
 * Las pantallas deben abrir en el período en curso (no en un mes fijo histórico).
 */

/** Mes actual en formato YYYY-MM (hora local de Ciudad de México vía el navegador). */
export function mesActual(fecha: Date = new Date()): string {
  return `${fecha.getFullYear()}-${String(fecha.getMonth() + 1).padStart(2, '0')}`;
}

/** Primer día del mes actual en formato YYYY-MM-DD. */
export function primerDiaMesActual(fecha: Date = new Date()): string {
  return `${mesActual(fecha)}-01`;
}

/** Mes anterior a `mes` (YYYY-MM). */
export function mesAnterior(mes: string): string {
  const [a, m] = mes.split('-').map(Number);
  const d = new Date(a, m - 1, 1);
  d.setMonth(d.getMonth() - 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

/**
 * Día siguiente a una fecha sola (YYYY-MM-DD), también como YYYY-MM-DD.
 * La aritmética es en UTC para que el resultado no dependa de la zona
 * horaria del navegador.
 *
 * Se usa para el límite `hasta` de un período: en Postgres, comparar un
 * `timestamptz` con `<= '2026-01-31'` es `<= 2026-01-31 00:00:00` (medianoche
 * al inicio del día), por lo que un comprobante emitido ese día durante el
 * día queda fuera. Con `< diaSiguiente(hasta)` el día completo entra y el
 * día siguiente queda fuera.
 */
export function diaSiguiente(fecha: string): string {
  const partes = fecha.slice(0, 10).split('-');
  const a = Number(partes[0]);
  const m = Number(partes[1]);
  const d = Number(partes[2]);
  return new Date(Date.UTC(a, m - 1, d + 1)).toISOString().slice(0, 10);
}
