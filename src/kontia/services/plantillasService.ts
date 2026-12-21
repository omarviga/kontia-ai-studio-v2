// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
import { getSupabase } from '@/kontia/lib/supabase';

export type FrecuenciaPlantilla = 'monthly' | 'quarterly' | 'annual';
export type EstadoPlantilla = 'active' | 'paused';
export interface LineaPlantilla { account_id: string; concept: string; debit: string; credit: string; }
export interface PlantillaPoliza {
  id: string; organizationId: string; legalEntityId: string; name: string; concept: string;
  frequency: FrecuenciaPlantilla; dayOfMonth: number; startDate: string; endDate: string | null;
  status: EstadoPlantilla; lines: LineaPlantilla[]; lastGeneratedPeriod: string | null;
}
const centavos = (v: unknown): number => Math.round(Number(v ?? 0) * 100);
const primerDia = (v: string): string => String(v).slice(0, 7) + '-01';

export function validarLineasPlantilla(lines: LineaPlantilla[]): { valido: boolean; errores: string[] } {
  const errores: string[] = [];
  if (!Array.isArray(lines) || lines.length < 2) errores.push('Se requieren al menos dos partidas.');
  let debe = 0; let haber = 0;
  for (const [i, l] of (lines ?? []).entries()) {
    if (!l.account_id) errores.push('Partida ' + (i + 1) + ': falta la cuenta.');
    const d = centavos(l.debit); const h = centavos(l.credit);
    if (d < 0 || h < 0) errores.push('Partida ' + (i + 1) + ': no se permiten importes negativos.');
    if (d > 0 && h > 0) errores.push('Partida ' + (i + 1) + ': debe tener debe o haber, no ambos.');
    if (d === 0 && h === 0) errores.push('Partida ' + (i + 1) + ': importe en cero.');
    debe += d; haber += h;
  }
  if (debe !== haber) errores.push('La plantilla no cuadra: Debe y Haber deben ser iguales.');
  return { valido: errores.length === 0, errores };
}
export function periodoPlantilla(mes: string): string { return primerDia(mes); }
export function puedeGenerar(plantilla: PlantillaPoliza, periodo: string): { puede: boolean; motivo?: string } {
  if (plantilla.status !== 'active') return { puede: false, motivo: 'La plantilla está pausada.' };
  const p = primerDia(periodo);
  if (p < primerDia(plantilla.startDate)) return { puede: false, motivo: 'El periodo es anterior al inicio de la plantilla.' };
  if (plantilla.endDate && p > primerDia(plantilla.endDate)) return { puede: false, motivo: 'El periodo es posterior al fin de la plantilla.' };
  const inicio = new Date(primerDia(plantilla.startDate) + 'T00:00:00Z');
  const actual = new Date(p + 'T00:00:00Z');
  const meses = (actual.getUTCFullYear() - inicio.getUTCFullYear()) * 12 + (actual.getUTCMonth() - inicio.getUTCMonth());
  if (plantilla.frequency === 'quarterly' && meses % 3 !== 0) return { puede: false, motivo: 'La plantilla es trimestral y este mes no corresponde a su ciclo.' };
  if (plantilla.frequency === 'annual' && meses % 12 !== 0) return { puede: false, motivo: 'La plantilla es anual y este mes no corresponde a su ciclo.' };
  return { puede: true };
}
function mapPlantilla(row: Record<string, unknown>): PlantillaPoliza {
  return {
    id: String(row.id), organizationId: String(row.organization_id), legalEntityId: String(row.legal_entity_id),
    name: String(row.name), concept: String(row.concept), frequency: String(row.frequency) as FrecuenciaPlantilla,
    dayOfMonth: Number(row.day_of_month), startDate: String(row.start_date), endDate: row.end_date ? String(row.end_date) : null,
    status: String(row.status) as EstadoPlantilla,
    lines: Array.isArray(row.lines) ? (row.lines as LineaPlantilla[]) : [],
    lastGeneratedPeriod: row.last_generated_period ? String(row.last_generated_period) : null,
  };
}
export async function listarPlantillas(organizationId: string, legalEntityId: string): Promise<PlantillaPoliza[]> {
  const { data, error } = await getSupabase().from('journal_templates').select('*').eq('organization_id', organizationId).eq('legal_entity_id', legalEntityId).order('name');
  if (error) throw new Error('Leyendo plantillas: ' + error.message);
  return (data ?? []).map(mapPlantilla);
}
export async function crearPlantilla(entrada: {
  organizationId: string; legalEntityId: string; name: string; concept: string;
  frequency: FrecuenciaPlantilla; dayOfMonth: number; startDate: string; endDate?: string | null; lines: LineaPlantilla[];
}): Promise<string> {
  if (!entrada.name.trim() || !entrada.concept.trim()) throw new Error('Nombre y concepto son obligatorios.');
  const v = validarLineasPlantilla(entrada.lines);
  if (!v.valido) throw new Error(v.errores.join(' '));
  const { data, error } = await getSupabase().from('journal_templates').insert({
    organization_id: entrada.organizationId, legal_entity_id: entrada.legalEntityId,
    name: entrada.name.trim(), concept: entrada.concept.trim(), frequency: entrada.frequency,
    day_of_month: Math.min(28, Math.max(1, entrada.dayOfMonth)), start_date: entrada.startDate,
    end_date: entrada.endDate || null, lines: entrada.lines,
  }).select('id').single();
  if (error) throw new Error('Creando plantilla: ' + error.message);
  return String(data.id);
}
export async function cambiarEstadoPlantilla(organizationId: string, id: string, status: EstadoPlantilla): Promise<void> {
  const { error } = await getSupabase().from('journal_templates').update({ status }).eq('organization_id', organizationId).eq('id', id);
  if (error) throw new Error('Cambiando estado de plantilla: ' + error.message);
}
export async function generarPropuestaPlantilla(entrada: { organizationId: string; plantillaId: string; periodo: string }): Promise<{ proposalId: string; periodo: string }> {
  const { data: raw, error } = await getSupabase().from('journal_templates').select('*').eq('organization_id', entrada.organizationId).eq('id', entrada.plantillaId).maybeSingle();
  if (error || !raw) throw new Error('Plantilla no encontrada.');
  const plantilla = mapPlantilla(raw as Record<string, unknown>);
  const periodo = primerDia(entrada.periodo);
  const permiso = puedeGenerar(plantilla, periodo);
  if (!permiso.puede) throw new Error(permiso.motivo ?? 'No se puede generar.');
  const v = validarLineasPlantilla(plantilla.lines);
  if (!v.valido) throw new Error(v.errores.join(' '));
  const { data, error: rpcError } = await getSupabase().rpc('save_accounting_proposal', {
    p_entity: plantilla.legalEntityId,
    p_key: 'template:' + plantilla.id + ':' + periodo,
    p_date: periodo,
    p_concept: plantilla.concept,
    p_lines: plantilla.lines,
  });
  if (rpcError) throw new Error('Generando propuesta de plantilla: ' + rpcError.message);
  await getSupabase().from('journal_templates').update({ last_generated_period: periodo }).eq('organization_id', entrada.organizationId).eq('id', plantilla.id);
  return { proposalId: String(data), periodo };
}
