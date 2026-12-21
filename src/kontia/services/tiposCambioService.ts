// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/** Catálogo de tipos de cambio DOF/administrados. */
import { getSupabase } from '@/kontia/lib/supabase';
export interface TipoCambio { rateDate: string; fromCurrency: string; toCurrency: string; rateDof: number; rateSat: number | null; source: string; }
const r6 = (n: number): number => Math.round(n * 1e6) / 1e6;
export function seleccionarTipoCambio(rows: TipoCambio[], fecha: string): TipoCambio | null {
  return [...rows].filter((r) => r.rateDate <= fecha).sort((a, b) => b.rateDate.localeCompare(a.rateDate))[0] ?? null;
}
function map(row: Record<string, unknown>): TipoCambio {
  return { rateDate: String(row.rate_date), fromCurrency: String(row.from_currency), toCurrency: String(row.to_currency ?? 'MXN'), rateDof: Number(row.rate_dof), rateSat: row.rate_sat === null || row.rate_sat === undefined ? null : Number(row.rate_sat), source: String(row.source ?? 'DOF') };
}
export async function listarTiposCambio(): Promise<TipoCambio[]> {
  const { data, error } = await getSupabase().from('exchange_rates').select('rate_date,from_currency,to_currency,rate_dof,rate_sat,source').order('rate_date', { ascending: false }).limit(100);
  if (error) throw new Error('Leyendo tipos de cambio: ' + error.message);
  return (data ?? []).map(map);
}
export async function obtenerTipoCambio(currency: string, fecha: string): Promise<TipoCambio | null> {
  const moneda = String(currency ?? '').toUpperCase().trim();
  if (!/^[A-Z]{3}$/.test(moneda) || !/^\d{4}-\d{2}-\d{2}$/.test(fecha)) return null;
  const { data, error } = await getSupabase().from('exchange_rates').select('rate_date,from_currency,to_currency,rate_dof,rate_sat,source').eq('from_currency', moneda).eq('to_currency', 'MXN').lte('rate_date', fecha).order('rate_date', { ascending: false }).limit(10);
  if (error) throw new Error('Leyendo tipo de cambio: ' + error.message);
  return seleccionarTipoCambio((data ?? []).map(map), fecha);
}
export async function guardarTipoCambio(entrada: { rateDate: string; fromCurrency: string; rateDof: number; rateSat?: number | null; source?: string }): Promise<void> {
  const moneda = entrada.fromCurrency.toUpperCase().trim();
  if (!/^[A-Z]{3}$/.test(moneda) || moneda === 'MXN') throw new Error('Moneda inválida.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(entrada.rateDate)) throw new Error('Fecha inválida.');
  if (!(entrada.rateDof > 0)) throw new Error('El tipo de cambio debe ser mayor a cero.');
  const { error } = await getSupabase().from('exchange_rates').upsert({
    rate_date: entrada.rateDate, from_currency: moneda, to_currency: 'MXN', rate_dof: r6(entrada.rateDof),
    rate_sat: entrada.rateSat && entrada.rateSat > 0 ? r6(entrada.rateSat) : null, source: entrada.source ?? 'DOF',
  }, { onConflict: 'rate_date,from_currency,to_currency,source' });
  if (error) throw new Error('Guardando tipo de cambio: ' + error.message);
}
