// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
import { getSupabase } from '@/kontia/lib/supabase';
import { generarUuid } from '@/kontia/lib/uuid';
export interface FacturaCobranza { id: string; uuid: string; rfc: string; nombre: string; fecha: string; totalCents: number; aplicadoCents: number; saldoCents: number; dueDate: string; }
export interface CollectionRun { id: string; runNumber: number; scheduledDate: string; status: string; totalCents: number; createdAt: string; items: number; }
export function saldoFactura(f: { totalCents: number; aplicadoCents: number }): number { return Math.max(0, Math.round(f.totalCents) - Math.round(f.aplicadoCents)); }
export function totalLote(items: Array<{ amountCents: number }>): number { return items.reduce((a, i) => a + (Number.isInteger(i.amountCents) && i.amountCents > 0 ? i.amountCents : 0), 0); }
export async function listarFacturasCobranza(entity: string): Promise<FacturaCobranza[]> {
  const { data, error } = await getSupabase().rpc('portfolio_invoices', { p_entity: entity, p_direction: 'issued' });
  if (error) throw new Error('Leyendo cartera: ' + error.message);
  const rows = Array.isArray(data) ? data : [];
  return rows.map((f: Record<string, unknown>) => ({ id: String(f.id), uuid: String(f.uuid), rfc: String(f.rfc), nombre: String(f.name), fecha: String(f.date), totalCents: Number(f.total_cents), aplicadoCents: Number(f.applied_cents), saldoCents: saldoFactura({ totalCents: Number(f.total_cents), aplicadoCents: Number(f.applied_cents) }), dueDate: String(f.due_date) })).filter((f) => f.saldoCents > 0 && f.totalCents > 0);
}
export async function listarCollectionRuns(organizationId: string, entity: string): Promise<CollectionRun[]> {
  const sb = getSupabase();
  const { data, error } = await sb.from('collection_runs').select('id,run_number,scheduled_date,status,total_cents,created_at').eq('organization_id', organizationId).eq('legal_entity_id', entity).order('created_at', { ascending: false });
  if (error) throw new Error('Leyendo lotes: ' + error.message);
  const ids = (data ?? []).map((r) => String(r.id));
  const items = ids.length ? await sb.from('collection_run_items').select('run_id').in('run_id', ids) : { data: [], error: null };
  if (items.error) throw new Error('Leyendo partidas: ' + items.error.message);
  const counts = new Map<string, number>();
  for (const i of items.data ?? []) counts.set(String(i.run_id), (counts.get(String(i.run_id)) ?? 0) + 1);
  return (data ?? []).map((r) => ({ id: String(r.id), runNumber: Number(r.run_number), scheduledDate: String(r.scheduled_date), status: String(r.status), totalCents: Number(r.total_cents), createdAt: String(r.created_at), items: counts.get(String(r.id)) ?? 0 }));
}
export async function crearCollectionRun(entity: string, items: Array<{ invoiceId: string; amountCents: number }>, date: string): Promise<string> {
  if (!items.length) throw new Error('Selecciona al menos una factura.');
  if (items.some((i) => !Number.isInteger(i.amountCents) || i.amountCents <= 0)) throw new Error('Importe inválido.');
  const { data, error } = await getSupabase().rpc('create_collection_run', { p_entity: entity, p_items: items.map((i) => ({ invoice_id: i.invoiceId, amount_cents: i.amountCents })), p_date: date, p_key: generarUuid() });
  if (error) throw new Error('Creando lote de cobranza: ' + error.message);
  return String(data);
}
export async function cancelarCollectionRun(runId: string): Promise<void> {
  const { error } = await getSupabase().rpc('cancel_collection_run', { p_run: runId });
  if (error) throw new Error('Cancelando lote: ' + error.message);
}

export interface RecordatorioCobranza { id: string; runId: string | null; cfdiDocumentId: string; dueDate: string; reminderDate: string; status: string; sentAt: string | null; }
export async function listarRecordatorios(organizationId: string, entity: string): Promise<RecordatorioCobranza[]> {
  const { data, error } = await getSupabase().from('collection_reminders').select('id,collection_run_id,cfdi_document_id,due_date,reminder_date,status,sent_at').eq('organization_id', organizationId).eq('legal_entity_id', entity).order('reminder_date', { ascending: false }).limit(200);
  if (error) throw new Error('Leyendo recordatorios: ' + error.message);
  return (data ?? []).map((r) => ({ id: String(r.id), runId: r.collection_run_id ? String(r.collection_run_id) : null, cfdiDocumentId: String(r.cfdi_document_id), dueDate: String(r.due_date), reminderDate: String(r.reminder_date), status: String(r.status), sentAt: r.sent_at ? String(r.sent_at) : null }));
}
export async function generarRecordatorios(runId: string): Promise<number> {
  const { data, error } = await getSupabase().rpc('generar_recordatorios_cobranza', { p_run: runId });
  if (error) throw new Error('Generando recordatorios: ' + error.message);
  return Number(data ?? 0);
}
export async function marcarRecordatorio(id: string, status: 'pending'|'sent'|'dismissed'): Promise<void> {
  const { error } = await getSupabase().rpc('marcar_recordatorio', { p_id: id, p_status: status });
  if (error) throw new Error('Actualizando recordatorio: ' + error.message);
}
