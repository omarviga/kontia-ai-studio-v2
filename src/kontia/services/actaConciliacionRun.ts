import { getSupabase } from '@/kontia/lib/supabase';
export interface PagoActa { invoiceUuid: string; proveedor: string; rfc: string; amountCents: number; paymentDate: string | null; bankTransactionId: string | null; bankDate: string | null; bankDescription: string | null; }
export interface ActaConciliacionRun {
  runId: string; runNumber: number; scheduledDate: string; totalCents: number; runStatus: string;
  proposalId: string | null; proposalStatus: string | null; reconciliationId: string | null; reconciledAt: string | null;
  organizationName: string; entityName: string; entityRfc: string; pagos: PagoActa[];
}
export async function cargarActaConciliacionRun(organizationId: string, runId: string): Promise<ActaConciliacionRun> {
  const sb = getSupabase();
  const { data: run, error } = await sb.from('supplier_payment_runs').select('id,run_number,scheduled_date,total_cents,status,proposal_id,organization_id,legal_entity_id').eq('organization_id', organizationId).eq('id', runId).single();
  if (error || !run) throw new Error('Lote no encontrado: ' + (error?.message ?? ''));
  const [{ data: ent }, { data: org }, { data: rec }, { data: items }] = await Promise.all([
    sb.from('legal_entities').select('legal_name,rfc').eq('id', run.legal_entity_id).maybeSingle(),
    sb.from('organizations').select('name').eq('id', organizationId).maybeSingle(),
    sb.from('supplier_payment_run_reconciliations').select('id,reconciled_at,status').eq('run_id', runId).eq('status', 'reconciled').maybeSingle(),
    sb.from('supplier_payment_run_items').select('supplier_payment_id,amount_cents').eq('run_id', runId),
  ]);
  const payIds = (items ?? []).map((i) => String(i.supplier_payment_id));
  const { data: pagos } = payIds.length ? await sb.from('supplier_payments').select('id,cfdi_document_id,amount_cents,payment_date,bank_transaction_id').in('id', payIds) : { data: [] };
  const cfdiIds = (pagos ?? []).map((p) => String(p.cfdi_document_id));
  const { data: docs } = cfdiIds.length ? await sb.from('cfdi_documents').select('id,uuid,issuer_name,issuer_rfc').in('id', cfdiIds) : { data: [] };
  const bankIds = (pagos ?? []).map((p) => String(p.bank_transaction_id ?? '')).filter(Boolean);
  const { data: banks } = bankIds.length ? await sb.from('bank_transactions').select('id,transaction_date,description').in('id', bankIds) : { data: [] };
  const docMap = new Map((docs ?? []).map((d) => [String(d.id), d])); const bankMap = new Map((banks ?? []).map((b) => [String(b.id), b]));
  let proposalStatus: string | null = null;
  if (run.proposal_id) { const p = await sb.from('accounting_proposals').select('status').eq('id', run.proposal_id).maybeSingle(); proposalStatus = p.data?.status ? String(p.data.status) : null; }
  const pagosActa: PagoActa[] = (pagos ?? []).map((p) => { const d = docMap.get(String(p.cfdi_document_id)); const b = p.bank_transaction_id ? bankMap.get(String(p.bank_transaction_id)) : null; return { invoiceUuid: String(d?.uuid ?? ''), proveedor: String(d?.issuer_name ?? ''), rfc: String(d?.issuer_rfc ?? ''), amountCents: Number(p.amount_cents), paymentDate: p.payment_date ? String(p.payment_date) : null, bankTransactionId: p.bank_transaction_id ? String(p.bank_transaction_id) : null, bankDate: b?.transaction_date ? String(b.transaction_date) : null, bankDescription: b?.description ? String(b.description) : null }; });
  return { runId: String(run.id), runNumber: Number(run.run_number), scheduledDate: String(run.scheduled_date), totalCents: Number(run.total_cents), runStatus: String(run.status), proposalId: run.proposal_id ? String(run.proposal_id) : null, proposalStatus, reconciliationId: rec?.id ? String(rec.id) : null, reconciledAt: rec?.reconciled_at ? String(rec.reconciled_at) : null, organizationName: String(org?.name ?? ''), entityName: String(ent?.legal_name ?? ''), entityRfc: String(ent?.rfc ?? ''), pagos: pagosActa };
}
const money = (c: number) => new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(c / 100);
export function generarTextoActa(a: ActaConciliacionRun): string {
  const lineas = ['ACTA DE CONCILIACIÓN DE PAYMENT RUN', 'Vista informativa para revisión del despacho.', '', 'Organización: ' + a.organizationName, 'Entidad: ' + a.entityName + ' · ' + a.entityRfc, 'Lote: #' + a.runNumber + ' · ' + a.scheduledDate, 'Total: ' + money(a.totalCents), 'Estado del lote: ' + a.runStatus, 'Póliza: ' + (a.proposalId ?? '—') + ' · ' + (a.proposalStatus ?? 'sin estado'), 'Conciliación: ' + (a.reconciliationId ?? '—') + ' · ' + (a.reconciledAt ?? 'sin fecha'), '', 'DETALLE'];
  for (const p of a.pagos) lineas.push([p.invoiceUuid, p.proveedor, p.rfc, money(p.amountCents), p.bankDate ?? '—', p.bankDescription ?? '—'].join(' | '));
  lineas.push('', 'Responsable de revisión: ____________________', 'Fecha y firma: ____________________', 'No acredita presentación ante el SAT ni conciliación fiscal.');
  return lineas.join('\n');
}
export function generarCsvActa(a: ActaConciliacionRun): string {
  const esc = (v: string) => /[",;]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
  const lineas = ['Factura,Proveedor,RFC,Importe,Fecha banco,Descripción banco'];
  for (const p of a.pagos) lineas.push([p.invoiceUuid, p.proveedor, p.rfc, (p.amountCents / 100).toFixed(2), p.bankDate ?? '', p.bankDescription ?? ''].map(esc).join(','));
  lineas.push(['TOTAL', '', '', (a.totalCents / 100).toFixed(2), '', ''].join(','));
  return lineas.join('\n');
}
