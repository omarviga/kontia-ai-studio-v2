/**
 * KONTIA — Cálculo fiscal de compras extranjeras
 * Cálculo informativo y revisable. No sustituye la determinación fiscal del despacho
 * ni modela tratados para evitar doble tributación, importación temporal o exenciones.
 */
export type TratamientoFiscalExtranjero = 'none' | 'iva_servicios' | 'iva_isr_servicios' | 'iva_bienes';
export interface CalculoFiscalExtranjero {
  baseMxn: number;
  iva: number;
  isr: number;
  totalImpuestos: number;
  pagoNetoProveedor: number;
  aviso: string;
}
const r2 = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100 + 0;
export function calcularTratamientoFiscal(entrada: { amountMxn: number; tratamiento: TratamientoFiscalExtranjero; ivaRate: number; isrRate: number }): CalculoFiscalExtranjero {
  const base = r2(Number(entrada.amountMxn));
  if (!(base > 0)) throw new Error('La base MXN debe ser mayor a cero.');
  if (entrada.ivaRate < 0 || entrada.ivaRate > 100 || entrada.isrRate < 0 || entrada.isrRate > 100) throw new Error('Las tasas deben estar entre 0 y 100.');
  const aplicaIva = entrada.tratamiento !== 'none';
  const aplicaIsr = entrada.tratamiento === 'iva_isr_servicios';
  const iva = aplicaIva ? r2(base * entrada.ivaRate / 100) : 0;
  const isr = aplicaIsr ? r2(base * entrada.isrRate / 100) : 0;
  return {
    baseMxn: base, iva, isr, totalImpuestos: r2(iva + isr),
    pagoNetoProveedor: r2(base - isr),
    aviso: 'Cálculo informativo. Revisa tratado fiscal, retenciones, importación y acreditamiento con tu asesor.',
  };
}
export function etiquetaTratamiento(t: TratamientoFiscalExtranjero): string {
  if (t === 'iva_servicios') return 'IVA servicios';
  if (t === 'iva_isr_servicios') return 'IVA + ISR servicios';
  if (t === 'iva_bienes') return 'IVA importación de bienes';
  return 'Sin impuestos';
}
