/**
 * KONTIA — Propuesta de póliza de costo de ventas
 * ---------------------------------------------------------------------------
 * El costo de ventas se calcula con el método del producto (promedio/PEPS/UEPS).
 * No se postea solo: se crea una propuesta borrador con save_accounting_proposal y
 * el contador la aprueba con approve_accounting_proposal.
 *
 * Partidas:
 *   Debe  Costo de ventas
 *   Haber Inventarios
 */
import { getSupabase } from '@/kontia/lib/supabase';

export interface LineaCostoVentas {
  account_id: string;
  concept: string;
  debit: string;
  credit: string;
}
export interface CuentaCostoVentas {
  id: string;
  code: string;
  name: string;
  type: 'asset' | 'expense';
}

const dinero = (n: number): string => (Math.round(n * 100) / 100).toFixed(2);

export function construirLineasCostoVentas(entrada: {
  costoVentas: number;
  inventarioAccountId: string;
  costoAccountId: string;
  folio?: string;
}): LineaCostoVentas[] {
  const total = Number(entrada.costoVentas);
  if (!Number.isFinite(total) || total <= 0) throw new Error('El costo de ventas debe ser mayor a cero.');
  if (!entrada.inventarioAccountId || !entrada.costoAccountId) throw new Error('Selecciona las cuentas de inventario y costo de ventas.');
  if (entrada.inventarioAccountId === entrada.costoAccountId) throw new Error('Las cuentas de inventario y costo deben ser distintas.');
  const folio = entrada.folio ? ' (' + entrada.folio + ')' : '';
  return [
    { account_id: entrada.costoAccountId, concept: 'Costo de ventas' + folio, debit: dinero(total), credit: '0.00' },
    { account_id: entrada.inventarioAccountId, concept: 'Salida de inventario' + folio, debit: '0.00', credit: dinero(total) },
  ];
}

export async function listarCuentasCostoVentas(entrada: {
  organizationId: string;
  legalEntityId: string;
}): Promise<CuentaCostoVentas[]> {
  const sb = getSupabase();
  const { data, error } = await sb
    .from('chart_of_accounts')
    .select('id,account_code,account_name,account_type')
    .eq('organization_id', entrada.organizationId)
    .eq('legal_entity_id', entrada.legalEntityId)
    .eq('is_active', true)
    .in('account_type', ['asset', 'expense'])
    .order('account_code');
  if (error) throw new Error('Leyendo catálogo contable: ' + error.message);
  return (data ?? []).map((c) => ({
    id: String(c.id), code: String(c.account_code), name: String(c.account_name),
    type: String(c.account_type) as 'asset' | 'expense',
  }));
}

export async function generarPropuestaCostoVentas(entrada: {
  organizationId: string;
  legalEntityId: string;
  fecha: string;
  costoVentas: number;
  inventarioAccountId: string;
  costoAccountId: string;
  folio?: string;
}): Promise<string> {
  const lineas = construirLineasCostoVentas(entrada);
  const key = 'inventory-cogs:' + entrada.legalEntityId + ':' + entrada.fecha + ':' + dinero(entrada.costoVentas);
  const sb = getSupabase();
  const { data, error } = await sb.rpc('save_accounting_proposal', {
    p_entity: entrada.legalEntityId,
    p_key: key,
    p_date: entrada.fecha,
    p_concept: 'Costo de ventas de inventarios' + (entrada.folio ? ' (' + entrada.folio + ')' : ''),
    p_lines: lineas,
  });
  if (error) throw new Error('Creando propuesta de costo de ventas: ' + error.message);
  return String(data);
}
