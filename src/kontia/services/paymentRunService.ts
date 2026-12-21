import { getSupabase } from '@/kontia/lib/supabase';
import { generarUuid } from '@/kontia/lib/uuid';
export interface PagoProgramado { id: string; cfdiDocumentId: string; amountCents: number; scheduledDate: string; status: string; invoiceUuid: string; invoiceName: string; }
export interface PaymentRun { id: string; runNumber: number; scheduledDate: string; status: string; totalCents: number; createdAt: string; items: number; proposalId: string | null; proposalStatus: string | null; approvedAt: string | null; paidAt: string | null; }
export interface CreditoAplicado { id: string; creditCfdiId: string; invoiceCfdiId: string; amountCents: number; createdAt: string; }
export interface DocumentoElegible { id: string; uuid: string; rfc: string; nombre: string; total: number; fecha: string; }

export async function listarPagosProgramados(organizationId: string, legalEntityId: string): Promise<PagoProgramado[]> {
  const sb = getSupabase();
  const { data, error } = await sb.from('supplier_payments').select('id,cfdi_document_id,amount_cents,scheduled_date,status').eq('organization_id', organizationId).eq('legal_entity_id', legalEntityId).in('status', ['planned', 'approved']).order('scheduled_date');
  if (error) throw new Error('Leyendo pagos programados: ' + error.message);
  const ids = (data ?? []).map((p) => String(p.cfdi_document_id));
  const docs = ids.length ? await sb.from('cfdi_documents').select('id,uuid,issuer_name,issuer_rfc,total_amount').in('id', ids) : { data: [], error: null };
  if (docs.error) throw new Error('Leyendo facturas: ' + docs.error.message);
  const map = new Map((docs.data ?? []).map((d) => [String(d.id), d]));
  return (data ?? []).map((p) => { const d = map.get(String(p.cfdi_document_id)); return { id: String(p.id), cfdiDocumentId: String(p.cfdi_document_id), amountCents: Number(p.amount_cents), scheduledDate: String(p.scheduled_date), status: String(p.status), invoiceUuid: String(d?.uuid ?? ''), invoiceName: String(d?.issuer_name ?? 'Proveedor') }; });
}
export async function listarPaymentRuns(organizationId: string, legalEntityId: string): Promise<PaymentRun[]> {
  const sb = getSupabase();
  const { data, error } = await sb.from('supplier_payment_runs').select('id,run_number,scheduled_date,status,total_cents,created_at,proposal_id,approved_at,paid_at').eq('organization_id', organizationId).eq('legal_entity_id', legalEntityId).order('created_at', { ascending: false });
  if (error) throw new Error('Leyendo payment runs: ' + error.message);
  const ids = (data ?? []).map((r) => String(r.id));
  const items = ids.length ? await sb.from('supplier_payment_run_items').select('run_id').in('run_id', ids) : { data: [], error: null };
  if (items.error) throw new Error('Leyendo partidas: ' + items.error.message);
  const counts = new Map<string, number>();
  for (const i of items.data ?? []) counts.set(String(i.run_id), (counts.get(String(i.run_id)) ?? 0) + 1);
  const proposalIds = (data ?? []).map((r) => String(r.proposal_id ?? '')).filter(Boolean);
  const prop = proposalIds.length ? await sb.from('accounting_proposals').select('id,status').in('id', proposalIds) : { data: [], error: null };
  if (prop.error) throw new Error('Leyendo pólizas: ' + prop.error.message);
  const propMap = new Map((prop.data ?? []).map((p) => [String(p.id), String(p.status)]));
  return (data ?? []).map((r) => ({ id: String(r.id), runNumber: Number(r.run_number), scheduledDate: String(r.scheduled_date), status: String(r.status), totalCents: Number(r.total_cents), createdAt: String(r.created_at), items: counts.get(String(r.id)) ?? 0, proposalId: r.proposal_id ? String(r.proposal_id) : null, proposalStatus: r.proposal_id ? (propMap.get(String(r.proposal_id)) ?? null) : null, approvedAt: r.approved_at ? String(r.approved_at) : null, paidAt: r.paid_at ? String(r.paid_at) : null }));
}
export async function crearPaymentRun(organizationId: string, entity: string, paymentIds: string[], date: string): Promise<string> {
  if (!paymentIds.length) throw new Error('Selecciona al menos un pago.');
  const { data, error } = await getSupabase().rpc('create_supplier_payment_run', { p_entity: entity, p_payment_ids: paymentIds, p_date: date, p_key: generarUuid() });
  if (error) throw new Error('Creando payment run: ' + error.message);
  return String(data);
}
export async function cancelarPaymentRun(organizationId: string, runId: string): Promise<void> {
  const { error } = await getSupabase().rpc('cancel_supplier_payment_run', { p_run: runId });
  if (error) throw new Error('Cancelando payment run: ' + error.message);
}
export async function listarCreditosAplicados(organizationId: string, legalEntityId: string): Promise<CreditoAplicado[]> {
  const { data, error } = await getSupabase().from('credit_applications').select('id,credit_cfdi_id,invoice_cfdi_id,amount_cents,created_at').eq('organization_id', organizationId).eq('legal_entity_id', legalEntityId).order('created_at', { ascending: false }).limit(100);
  if (error) throw new Error('Leyendo notas de crédito: ' + error.message);
  return (data ?? []).map((c) => ({ id: String(c.id), creditCfdiId: String(c.credit_cfdi_id), invoiceCfdiId: String(c.invoice_cfdi_id), amountCents: Number(c.amount_cents), createdAt: String(c.created_at) }));
}
export async function listarDocumentosCredito(organizationId: string, legalEntityId: string, tipo: 'E' | 'I'): Promise<DocumentoElegible[]> {
  const { data, error } = await getSupabase().from('cfdi_documents').select('id,uuid,issuer_name,issuer_rfc,total_amount,issue_date').eq('organization_id', organizationId).eq('legal_entity_id', legalEntityId).eq('cfdi_type', tipo).eq('currency', 'MXN').order('issue_date', { ascending: false }).limit(100);
  if (error) throw new Error('Leyendo CFDI: ' + error.message);
  return (data ?? []).map((d) => ({ id: String(d.id), uuid: String(d.uuid), rfc: String(d.issuer_rfc), nombre: String(d.issuer_name), total: Number(d.total_amount), fecha: String(d.issue_date) }));
}
export async function aplicarNotaCredito(creditId: string, invoiceId: string, cents: number): Promise<void> {
  if (!Number.isInteger(cents) || cents <= 0) throw new Error('Importe inválido.');
  const { error } = await getSupabase().rpc('apply_credit_note', { p_credit: creditId, p_invoice: invoiceId, p_cents: cents });
  if (error) throw new Error('Aplicando nota de crédito: ' + error.message);
}

export function totalPaymentRun(pagos: Array<{ amountCents: number; id: string }>, ids: string[]): number {
  return pagos.filter((p) => ids.includes(p.id)).reduce((a, p) => a + (Number.isInteger(p.amountCents) && p.amountCents > 0 ? p.amountCents : 0), 0);
}
export function centavosDesdeTexto(texto: string): number {
  const limpio = texto.replace(/,/g, '').trim();
  if (!/^\d+(\.\d{1,2})?$/.test(limpio)) throw new Error('Importe inválido; usa hasta dos decimales.');
  const cents = Math.round(Number(limpio) * 100);
  if (!Number.isInteger(cents) || cents <= 0) throw new Error('El importe debe ser mayor a cero.');
  return cents;
}

export function construirLineasLotePago(totalCents: number, payableAccountId: string, bankAccountId: string): Array<{ account_id: string; concept: string; debit: string; credit: string }> {
  if (!Number.isInteger(totalCents) || totalCents <= 0) throw new Error('Total del lote inválido.');
  if (!payableAccountId || !bankAccountId) throw new Error('Selecciona cuenta de proveedores y cuenta de banco.');
  if (payableAccountId === bankAccountId) throw new Error('Las cuentas deben ser distintas.');
  const total = (totalCents / 100).toFixed(2);
  return [
    { account_id: payableAccountId, concept: 'Pago a proveedores · lote', debit: total, credit: '0.00' },
    { account_id: bankAccountId, concept: 'Pago a proveedores · lote', debit: '0.00', credit: total },
  ];
}
export async function aprobarPaymentRun(runId: string, payableAccountId: string, bankAccountId: string): Promise<string> {
  const { data, error } = await getSupabase().rpc('approve_supplier_payment_run', { p_run: runId, p_payable_account: payableAccountId, p_bank_account: bankAccountId });
  if (error) throw new Error('Aprobando payment run: ' + error.message);
  return String(data);
}

export interface ItemPaymentRun { paymentId: string; amountCents: number; invoiceUuid: string; invoiceName: string; issuerRfc: string; }
export interface BancoPago { id: string; transactionDate: string; description: string; amountCents: number; }
export async function listarItemsPaymentRun(runId: string): Promise<ItemPaymentRun[]> {
  const sb = getSupabase();
  const { data, error } = await sb.from('supplier_payment_run_items').select('supplier_payment_id,amount_cents').eq('run_id', runId);
  if (error) throw new Error('Leyendo partidas: ' + error.message);
  const ids = (data ?? []).map((i) => String(i.supplier_payment_id));
  const pagos = ids.length ? await sb.from('supplier_payments').select('id,cfdi_document_id').in('id', ids) : { data: [], error: null };
  if (pagos.error) throw new Error('Leyendo pagos: ' + pagos.error.message);
  const cfdiIds = (pagos.data ?? []).map((p) => String(p.cfdi_document_id));
  const docs = cfdiIds.length ? await sb.from('cfdi_documents').select('id,uuid,issuer_name,issuer_rfc').in('id', cfdiIds) : { data: [], error: null };
  if (docs.error) throw new Error('Leyendo facturas: ' + docs.error.message);
  const pagoMap = new Map((pagos.data ?? []).map((p) => [String(p.id), p])); const docMap = new Map((docs.data ?? []).map((d) => [String(d.id), d]));
  return (data ?? []).map((i) => { const p = pagoMap.get(String(i.supplier_payment_id)); const d = docMap.get(String(p?.cfdi_document_id)); return { paymentId: String(i.supplier_payment_id), amountCents: Number(i.amount_cents), invoiceUuid: String(d?.uuid ?? ''), invoiceName: String(d?.issuer_name ?? ''), issuerRfc: String(d?.issuer_rfc ?? '') }; });
}
export async function listarBancosPago(organizationId: string, entity: string): Promise<BancoPago[]> {
  const { data, error } = await getSupabase().from('bank_transactions').select('id,transaction_date,description,amount,bank_accounts!inner(currency)').eq('organization_id', organizationId).eq('legal_entity_id', entity).eq('transaction_type', 'debit').eq('bank_accounts.currency', 'MXN').eq('status', 'pending').order('transaction_date', { ascending: false }).limit(200);
  if (error) throw new Error('Leyendo banco: ' + error.message);
  return (data ?? []).map((b) => ({ id: String(b.id), transactionDate: String(b.transaction_date), description: String(b.description), amountCents: Math.round(Number(b.amount) * 100) }));
}
export function emparejarPagosBancos(items: ItemPaymentRun[], bancos: BancoPago[]): { matches: Record<string, string>; faltantes: ItemPaymentRun[] } {
  const usados = new Set<string>(); const matches: Record<string, string> = {}; const faltantes: ItemPaymentRun[] = [];
  for (const item of items) {
    const banco = bancos.find((b) => !usados.has(b.id) && b.amountCents === item.amountCents);
    if (banco) { matches[item.paymentId] = banco.id; usados.add(banco.id); } else faltantes.push(item);
  }
  return { matches, faltantes };
}
export async function ejecutarPaymentRun(runId: string, bancos: Record<string, string>): Promise<number> {
  const { data, error } = await getSupabase().rpc('pay_supplier_payment_run', { p_run: runId, p_banks: bancos });
  if (error) throw new Error('Ejecutando payment run: ' + error.message);
  return Number(data ?? 0);
}

export interface ConciliacionRun { id: string; runId: string; status: 'reconciled'|'reversed'; reconciledAt: string; reversedAt: string | null; }
export async function listarConciliacionesRun(organizationId: string, entity: string): Promise<ConciliacionRun[]> {
  const { data, error } = await getSupabase().from('supplier_payment_run_reconciliations').select('id,run_id,status,reconciled_at,reversed_at').eq('organization_id', organizationId).eq('legal_entity_id', entity).order('reconciled_at', { ascending: false }).limit(100);
  if (error) throw new Error('Leyendo conciliaciones: ' + error.message);
  return (data ?? []).map((c) => ({ id: String(c.id), runId: String(c.run_id), status: String(c.status) as ConciliacionRun['status'], reconciledAt: String(c.reconciled_at), reversedAt: c.reversed_at ? String(c.reversed_at) : null }));
}
export async function conciliarPaymentRun(runId: string): Promise<string> {
  const { data, error } = await getSupabase().rpc('reconcile_supplier_payment_run', { p_run: runId });
  if (error) throw new Error('Conciliando lote: ' + error.message);
  return String(data);
}
export async function desconciliarPaymentRun(reconciliationId: string): Promise<void> {
  const { error } = await getSupabase().rpc('unreconcile_supplier_payment_run', { p_recon: reconciliationId });
  if (error) throw new Error('Desconciliando lote: ' + error.message);
}
