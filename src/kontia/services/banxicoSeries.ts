/** Series oficiales de Banxico SIE para tipos de cambio. */
export const SERIES_BANXICO: Record<string, { serie: string; nombre: string }> = {
  USD: { serie: 'SF43718', nombre: 'Pesos por dólar FIX' },
  EUR: { serie: 'SF46410', nombre: 'Euro' },
  GBP: { serie: 'SF46407', nombre: 'Libra esterlina' },
  CAD: { serie: 'SF60632', nombre: 'Dólar canadiense' },
  JPY: { serie: 'SF46406', nombre: 'Yen japonés' },
};
export interface DatoBanxico { fecha: string; dato: string; }
export interface TipoCambioBanxico { rateDate: string; fromCurrency: string; rateDof: number; }
const fechaIso = (ddmmyyyy: string): string | null => {
  const m = String(ddmmyyyy).match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!m) return null;
  return m[3] + '-' + m[2] + '-' + m[1];
};
/** Convierte la respuesta de Banxico para una serie a tipos de cambio MXN. */
export function parsearSerieBanxico(currency: string, datos: DatoBanxico[]): TipoCambioBanxico[] {
  const moneda = String(currency).toUpperCase();
  return (datos ?? []).flatMap((d) => {
    const fecha = fechaIso(d.fecha);
    const rate = Number(String(d.dato ?? '').replace(/,/g, ''));
    if (!fecha || !(rate > 0)) return [];
    return [{ rateDate: fecha, fromCurrency: moneda, rateDof: Math.round(rate * 1e6) / 1e6 }];
  });
}
