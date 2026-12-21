// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Activos fijos y depreciación
 * ---------------------------------------------------------------------------
 * El activo se registra una vez; la depreciación mensual se calcula con una tabla
 * determinista. Generar la póliza crea una PROPUESTA (no postea solo) con:
 *   Debe  Gasto por depreciación
 *   Haber Depreciación acumulada
 */
import { getSupabase } from '@/kontia/lib/supabase';
import { tablaDepreciacion, type MetodoDepreciacion } from './contabilidad/calculadoraFinanciera';

export type EstadoActivo = 'activo' | 'baja';
export interface ActivoFijo {
  id: string;
  organizationId: string;
  legalEntityId: string;
  name: string;
  description: string | null;
  category: string | null;
  acquisitionDate: string;
  cost: number;
  residual: number;
  usefulLifeYears: number;
  method: MetodoDepreciacion;
  expenseAccountId: string | null;
  accumulatedAccountId: string | null;
  assetAccountId: string | null;
  status: EstadoActivo;
}
export interface RenglonMensual {
  periodo: string;
  depreciacion: number;
  acumulada: number;
  valorLibros: number;
}
export interface LineaDepreciacion {
  account_id: string;
  concept: string;
  debit: string;
  credit: string;
}

const r2 = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100 + 0;
const inicioMes = (fecha: string): string => String(fecha).slice(0, 7) + '-01';
const sumaMes = (periodo: string, meses: number): string => {
  const d = new Date(periodo + 'T00:00:00Z');
  d.setUTCMonth(d.getUTCMonth() + meses);
  return d.toISOString().slice(0, 10);
};

/** Tabla mensual completa: reparte la depreciación anual en 12 meses. */
export function tablaMensual(activo: Pick<ActivoFijo, 'acquisitionDate' | 'cost' | 'residual' | 'usefulLifeYears' | 'method'>): RenglonMensual[] {
  const anual = tablaDepreciacion(activo.cost, activo.residual, activo.usefulLifeYears, activo.method);
  const inicio = inicioMes(activo.acquisitionDate);
  const filas: RenglonMensual[] = [];
  let acumulada = 0;
  let valorLibros = activo.cost;
  for (let anio = 0; anio < anual.tabla.length; anio++) {
    const depAnual = anual.tabla[anio].depreciacion;
    const mensual = r2(depAnual / 12);
    for (let mes = 0; mes < 12; mes++) {
      const esUltimo = mes === 11;
      const dep = esUltimo ? r2(depAnual - mensual * 11) : mensual;
      acumulada = r2(acumulada + dep);
      valorLibros = r2(activo.cost - acumulada);
      filas.push({ periodo: sumaMes(inicio, anio * 12 + mes), depreciacion: dep, acumulada, valorLibros });
    }
  }
  return filas;
}

/** Depreciación de un mes concreto (YYYY-MM-01). */
export function depreciacionDelPeriodo(activo: ActivoFijo, periodo: string): RenglonMensual | null {
  return tablaMensual(activo).find((x) => x.periodo === inicioMes(periodo)) ?? null;
}

export function construirLineasDepreciacion(entrada: {
  activoNombre: string;
  periodo: string;
  depreciacion: number;
  expenseAccountId: string;
  accumulatedAccountId: string;
}): LineaDepreciacion[] {
  const total = r2(entrada.depreciacion);
  if (total <= 0) throw new Error('La depreciación debe ser mayor a cero.');
  if (!entrada.expenseAccountId || !entrada.accumulatedAccountId) throw new Error('Selecciona las cuentas de gasto y depreciación acumulada.');
  if (entrada.expenseAccountId === entrada.accumulatedAccountId) throw new Error('Las cuentas deben ser distintas.');
  return [
    { account_id: entrada.expenseAccountId, concept: 'Depreciación ' + entrada.activoNombre + ' · ' + entrada.periodo, debit: total.toFixed(2), credit: '0.00' },
    { account_id: entrada.accumulatedAccountId, concept: 'Depreciación acumulada ' + entrada.activoNombre + ' · ' + entrada.periodo, debit: '0.00', credit: total.toFixed(2) },
  ];
}

function mapActivo(row: Record<string, unknown>): ActivoFijo {
  return {
    id: String(row.id), organizationId: String(row.organization_id), legalEntityId: String(row.legal_entity_id),
    name: String(row.name), description: row.description as string | null, category: row.category as string | null,
    acquisitionDate: String(row.acquisition_date), cost: Number(row.cost), residual: Number(row.residual),
    usefulLifeYears: Number(row.useful_life_years), method: String(row.depreciation_method) as MetodoDepreciacion,
    expenseAccountId: row.expense_account_id as string | null, accumulatedAccountId: row.accumulated_account_id as string | null,
    assetAccountId: row.asset_account_id as string | null, status: String(row.status) as EstadoActivo,
  };
}

export async function listarActivos(organizationId: string, legalEntityId: string): Promise<ActivoFijo[]> {
  const { data, error } = await getSupabase().from('fixed_assets').select('*').eq('organization_id', organizationId).eq('legal_entity_id', legalEntityId).order('name');
  if (error) throw new Error('Leyendo activos fijos: ' + error.message);
  return (data ?? []).map(mapActivo);
}

export async function crearActivo(entrada: {
  organizationId: string; legalEntityId: string; name: string; description?: string; category?: string;
  acquisitionDate: string; cost: number; residual: number; usefulLifeYears: number;
  method: MetodoDepreciacion; expenseAccountId?: string; accumulatedAccountId?: string; assetAccountId?: string;
}): Promise<string> {
  if (!entrada.name.trim()) throw new Error('El nombre del activo es obligatorio.');
  if (entrada.cost < 0 || entrada.residual < 0) throw new Error('Costo y residual no pueden ser negativos.');
  if (entrada.residual > entrada.cost) throw new Error('El residual no puede ser mayor al costo.');
  if (entrada.usefulLifeYears <= 0) throw new Error('La vida útil debe ser mayor a cero.');
  const { data, error } = await getSupabase().from('fixed_assets').insert({
    organization_id: entrada.organizationId, legal_entity_id: entrada.legalEntityId,
    name: entrada.name.trim(), description: entrada.description ?? null, category: entrada.category ?? null,
    acquisition_date: entrada.acquisitionDate, cost: entrada.cost, residual: entrada.residual,
    useful_life_years: Math.floor(entrada.usefulLifeYears), depreciation_method: entrada.method,
    expense_account_id: entrada.expenseAccountId ?? null, accumulated_account_id: entrada.accumulatedAccountId ?? null,
    asset_account_id: entrada.assetAccountId ?? null,
  }).select('id').single();
  if (error) throw new Error('Creando activo fijo: ' + error.message);
  return String(data.id);
}

/** Crea la propuesta de póliza de la depreciación de un activo/mes. Idempotente. */
export async function generarPropuestaDepreciacion(entrada: {
  organizationId: string; assetId: string; periodo: string;
  expenseAccountId?: string | null; accumulatedAccountId?: string | null;
}): Promise<{ proposalId: string; depreciation: number }> {
  const { data: raw, error } = await getSupabase().from('fixed_assets').select('*').eq('id', entrada.assetId).eq('organization_id', entrada.organizationId).maybeSingle();
  if (error || !raw) throw new Error('Activo no encontrado en la organización.');
  const activo = mapActivo(raw as Record<string, unknown>);
  if (activo.status !== 'activo') throw new Error('El activo está dado de baja.');
  const periodo = inicioMes(entrada.periodo);
  const renglon = depreciacionDelPeriodo(activo, periodo);
  if (!renglon || renglon.depreciacion <= 0) throw new Error('Ese activo no tiene depreciación en el período.');
  const expense = entrada.expenseAccountId || activo.expenseAccountId;
  const accumulated = entrada.accumulatedAccountId || activo.accumulatedAccountId;
  if (!expense || !accumulated) throw new Error('Configura las cuentas de gasto y depreciación acumulada del activo.');
  const sb = getSupabase();
  const existente = await sb.from('fixed_asset_depreciations').select('id,proposal_id').eq('asset_id', activo.id).eq('periodo', periodo).maybeSingle();
  if (existente.data?.proposal_id) return { proposalId: String(existente.data.proposal_id), depreciation: renglon.depreciacion };
  const lineas = construirLineasDepreciacion({ activoNombre: activo.name, periodo, depreciacion: renglon.depreciacion, expenseAccountId: expense, accumulatedAccountId: accumulated });
  const { data, error: rpcError } = await sb.rpc('save_accounting_proposal', {
    p_entity: activo.legalEntityId, p_key: 'fixed-asset:' + activo.id + ':' + periodo, p_date: periodo,
    p_concept: 'Depreciación ' + activo.name + ' · ' + periodo, p_lines: lineas,
  });
  if (rpcError) throw new Error('Creando propuesta de depreciación: ' + rpcError.message);
  const proposalId = String(data);
  if (existente.data) await sb.from('fixed_asset_depreciations').update({ proposal_id: proposalId }).eq('id', existente.data.id);
  else {
    const { error: insError } = await sb.from('fixed_asset_depreciations').insert({
      organization_id: activo.organizationId, legal_entity_id: activo.legalEntityId, asset_id: activo.id,
      periodo, depreciation: renglon.depreciacion, accumulated: renglon.acumulada, book_value: renglon.valorLibros, proposal_id: proposalId,
    });
    if (insError) throw new Error('Registrando depreciación: ' + insError.message);
  }
  return { proposalId, depreciation: renglon.depreciacion };
}
