// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Documentos extranjeros manuales
 * Proveedores/clientes del extranjero no emiten CFDI. Se captura el documento
 * (factura/PDF) con moneda y tipo de cambio; el equivalente MXN se guarda para
 * control y exposición. No crea asiento automáticamente.
 */
import { getSupabase } from '@/kontia/lib/supabase';
import { generarUuid } from '@/kontia/lib/uuid';
import { obtenerTipoCambio } from './tiposCambioService';
import { calcularTratamientoFiscal, type TratamientoFiscalExtranjero } from './fiscalExtranjeroService';

export type TipoDocumentoExtranjero = 'payable' | 'receivable';
export type EstadoDocumentoExtranjero = 'open' | 'paid' | 'cancelled';
export interface DocumentoExtranjero {
  id: string; organizationId: string; legalEntityId: string; kind: TipoDocumentoExtranjero;
  counterpartyName: string; country: string | null; taxId: string | null; documentNumber: string | null;
  issueDate: string; dueDate: string | null; currency: string; amountForeign: number;
  exchangeRate: number; amountMxn: number; status: EstadoDocumentoExtranjero; notes: string | null;
  storagePath: string | null; fileName: string | null; mimeType: string | null; fileSize: number | null;
  debitAccountId: string | null; creditAccountId: string | null; proposalId: string | null;
  carryingMxn: number; settledForeign: number; lastRevaluationDate: string | null;
  taxTreatment: TratamientoFiscalExtranjero; ivaRate: number; isrRate: number; taxBaseMxn: number; ivaAmountMxn: number; isrWithheldMxn: number; taxNotes: string | null;
  taxIvaCreditAccountId: string | null; taxIvaPayableAccountId: string | null; taxProposalId: string | null; taxIsrPayableAccountId: string | null; taxReversalProposalId: string | null; taxReversedAt: string | null;
}
const r2 = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100 + 0;
export function calcularMontoMxn(amountForeign: number, exchangeRate: number): number {
  if (!Number.isFinite(amountForeign) || amountForeign <= 0) throw new Error('El importe extranjero debe ser mayor a cero.');
  if (!Number.isFinite(exchangeRate) || exchangeRate <= 0) throw new Error('El tipo de cambio debe ser mayor a cero.');
  return r2(amountForeign * exchangeRate);
}
function map(row: Record<string, unknown>): DocumentoExtranjero {
  return {
    id: String(row.id), organizationId: String(row.organization_id), legalEntityId: String(row.legal_entity_id),
    kind: String(row.kind) as TipoDocumentoExtranjero, counterpartyName: String(row.counterparty_name),
    country: row.country as string | null, taxId: row.tax_id as string | null, documentNumber: row.document_number as string | null,
    issueDate: String(row.issue_date), dueDate: row.due_date ? String(row.due_date) : null,
    currency: String(row.currency), amountForeign: Number(row.amount_foreign), exchangeRate: Number(row.exchange_rate),
    amountMxn: Number(row.amount_mxn), status: String(row.status) as EstadoDocumentoExtranjero, notes: row.notes as string | null,
    storagePath: row.storage_path ? String(row.storage_path) : null, fileName: row.file_name ? String(row.file_name) : null,
    mimeType: row.mime_type ? String(row.mime_type) : null, fileSize: row.file_size === null || row.file_size === undefined ? null : Number(row.file_size),
    debitAccountId: row.debit_account_id ? String(row.debit_account_id) : null,
    creditAccountId: row.credit_account_id ? String(row.credit_account_id) : null,
    proposalId: row.proposal_id ? String(row.proposal_id) : null,
    carryingMxn: Number(row.carrying_mxn ?? row.amount_mxn), settledForeign: Number(row.settled_foreign ?? 0), lastRevaluationDate: row.last_revaluation_date ? String(row.last_revaluation_date) : null,
    taxTreatment: String(row.tax_treatment ?? 'none') as TratamientoFiscalExtranjero, ivaRate: Number(row.iva_rate ?? 0), isrRate: Number(row.isr_rate ?? 0),
    taxBaseMxn: Number(row.tax_base_mxn ?? 0), ivaAmountMxn: Number(row.iva_amount_mxn ?? 0), isrWithheldMxn: Number(row.isr_withheld_mxn ?? 0), taxNotes: row.tax_notes ? String(row.tax_notes) : null,
    taxIvaCreditAccountId: row.tax_iva_credit_account_id ? String(row.tax_iva_credit_account_id) : null, taxIvaPayableAccountId: row.tax_iva_payable_account_id ? String(row.tax_iva_payable_account_id) : null, taxProposalId: row.tax_proposal_id ? String(row.tax_proposal_id) : null, taxIsrPayableAccountId: row.tax_isr_payable_account_id ? String(row.tax_isr_payable_account_id) : null, taxReversalProposalId: row.tax_reversal_proposal_id ? String(row.tax_reversal_proposal_id) : null, taxReversedAt: row.tax_reversed_at ? String(row.tax_reversed_at) : null,
  };
}
export async function listarDocumentosExtranjeros(organizationId: string, legalEntityId: string): Promise<DocumentoExtranjero[]> {
  const { data, error } = await getSupabase().from('foreign_documents').select('*').eq('organization_id', organizationId).eq('legal_entity_id', legalEntityId).order('issue_date', { ascending: false });
  if (error) throw new Error('Leyendo compras en el extranjero: ' + error.message);
  return (data ?? []).map(map);
}
const MIMES = new Set(['application/pdf', 'image/png', 'image/jpeg', 'image/webp']);
export function rutaDocumentoExtranjero(org: string, entity: string, docId: string, fileName: string): string {
  const limpio = fileName.normalize('NFD').replace(/[^a-zA-Z0-9._-]/g, '_').replace(/_+/g, '_').slice(-80);
  return org + '/' + entity + '/' + docId + '-' + limpio;
}
async function hashArchivo(file: File): Promise<string | null> {
  try {
    const bytes = await file.arrayBuffer();
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  } catch { return null; }
}

export async function crearDocumentoExtranjero(entrada: {
  organizationId: string; legalEntityId: string; kind: TipoDocumentoExtranjero; counterpartyName: string;
  country?: string; taxId?: string; documentNumber?: string; issueDate: string; dueDate?: string | null;
  currency: string; amountForeign: number; exchangeRate: number; notes?: string; file?: File;
  taxTreatment?: TratamientoFiscalExtranjero; ivaRate?: number; isrRate?: number; taxNotes?: string;
}): Promise<string> {
  if (!entrada.counterpartyName.trim()) throw new Error('La contraparte es obligatoria.');
  if (!/^[A-Z]{3}$/.test(entrada.currency.toUpperCase())) throw new Error('La moneda debe ser un código ISO de 3 letras.');
  if (entrada.currency.toUpperCase() === 'MXN') throw new Error('Este registro es para moneda distinta a MXN.');
  const amountMxn = calcularMontoMxn(entrada.amountForeign, entrada.exchangeRate);
  const tax = calcularTratamientoFiscal({ amountMxn, tratamiento: entrada.taxTreatment ?? 'none', ivaRate: Number(entrada.ivaRate ?? 0), isrRate: Number(entrada.isrRate ?? 0) });
  const sb = getSupabase();
  const docId = generarUuid();
  let storagePath: string | null = null;
  let fileName: string | null = null;
  let mimeType: string | null = null;
  let fileSize: number | null = null;
  let fileHash: string | null = null;
  if (entrada.file) {
    if (!MIMES.has(entrada.file.type)) throw new Error('El archivo debe ser PDF, PNG, JPG o WebP.');
    if (entrada.file.size > 15 * 1024 * 1024) throw new Error('El archivo supera 15 MB.');
    fileName = entrada.file.name;
    mimeType = entrada.file.type;
    fileSize = entrada.file.size;
    fileHash = await hashArchivo(entrada.file);
    storagePath = rutaDocumentoExtranjero(entrada.organizationId, entrada.legalEntityId, docId, entrada.file.name);
    const { error: uploadError } = await sb.storage.from('foreign-documents').upload(storagePath, entrada.file, { contentType: entrada.file.type, upsert: false });
    if (uploadError) throw new Error('Subiendo archivo original: ' + uploadError.message);
  }
  const { data, error } = await sb.from('foreign_documents').insert({
    id: docId, organization_id: entrada.organizationId, legal_entity_id: entrada.legalEntityId, kind: entrada.kind,
    counterparty_name: entrada.counterpartyName.trim(), country: entrada.country || null, tax_id: entrada.taxId || null,
    document_number: entrada.documentNumber || null, issue_date: entrada.issueDate, due_date: entrada.dueDate || null,
    currency: entrada.currency.toUpperCase(), amount_foreign: entrada.amountForeign, exchange_rate: entrada.exchangeRate,
    amount_mxn: amountMxn, carrying_mxn: amountMxn, notes: entrada.notes || null, storage_path: storagePath, file_name: fileName,
    tax_treatment: entrada.taxTreatment ?? 'none', iva_rate: Number(entrada.ivaRate ?? 0), isr_rate: Number(entrada.isrRate ?? 0), tax_base_mxn: tax.baseMxn, iva_amount_mxn: tax.iva, isr_withheld_mxn: tax.isr, tax_notes: entrada.taxNotes || null,
    mime_type: mimeType, file_size: fileSize, file_hash: fileHash,
  }).select('id').single();
  if (error) {
    if (storagePath) await sb.storage.from('foreign-documents').remove([storagePath]);
    throw new Error('Creando documento extranjero: ' + error.message);
  }
  return String(data.id);
}
export async function cambiarEstadoExtranjero(organizationId: string, id: string, status: EstadoDocumentoExtranjero): Promise<void> {
  const { error } = await getSupabase().from('foreign_documents').update({ status }).eq('organization_id', organizationId).eq('id', id);
  if (error) throw new Error('Cambiando estado: ' + error.message);
}
export interface CuentaExtranjera { id: string; code: string; name: string; type: string; }
export async function listarCuentasExtranjeras(organizationId: string, legalEntityId: string): Promise<CuentaExtranjera[]> {
  const { data, error } = await getSupabase().from('chart_of_accounts')
    .select('id,account_code,account_name,account_type')
    .eq('organization_id', organizationId).eq('legal_entity_id', legalEntityId).eq('is_active', true)
    .in('account_type', ['asset', 'liability', 'expense', 'revenue', 'cost']).order('account_code');
  if (error) throw new Error('Leyendo catálogo contable: ' + error.message);
  return (data ?? []).map((c) => ({ id: String(c.id), code: String(c.account_code), name: String(c.account_name), type: String(c.account_type) }));
}

export function construirLineasDocumentoExtranjero(entrada: {
  kind: TipoDocumentoExtranjero; amountMxn: number; debitAccountId: string; creditAccountId: string;
  debitType: string; creditType: string; counterparty: string; documentNumber?: string | null;
}): Array<{ account_id: string; concept: string; debit: string; credit: string }> {
  if (!(entrada.amountMxn > 0)) throw new Error('El importe MXN debe ser mayor a cero.');
  if (!entrada.debitAccountId || !entrada.creditAccountId) throw new Error('Selecciona las cuentas de debe y haber.');
  if (entrada.debitAccountId === entrada.creditAccountId) throw new Error('Las cuentas deben ser distintas.');
  if (entrada.kind === 'payable') {
    if (!['asset', 'expense', 'cost'].includes(entrada.debitType)) throw new Error('En una cuenta por pagar, el debe debe ser gasto, costo o activo.');
    if (entrada.creditType !== 'liability') throw new Error('En una cuenta por pagar, el haber debe ser pasivo (proveedor extranjero).');
  } else {
    if (entrada.debitType !== 'asset') throw new Error('En una cuenta por cobrar, el debe debe ser activo (cliente extranjero).');
    if (entrada.creditType !== 'revenue') throw new Error('En una cuenta por cobrar, el haber debe ser ingreso.');
  }
  const monto = entrada.amountMxn.toFixed(2);
  const ref = entrada.documentNumber ? ' (' + entrada.documentNumber + ')' : '';
  return [
    { account_id: entrada.debitAccountId, concept: entrada.kind === 'payable' ? 'Gasto/activo extranjero' + ref : 'Cliente extranjero' + ref, debit: monto, credit: '0.00' },
    { account_id: entrada.creditAccountId, concept: entrada.kind === 'payable' ? 'Proveedor extranjero' + ref : 'Ingreso extranjero' + ref, debit: '0.00', credit: monto },
  ];
}

export async function generarPropuestaDocumentoExtranjero(entrada: {
  organizationId: string; documentId: string; debitAccountId: string; creditAccountId: string;
  debitType: string; creditType: string;
}): Promise<string> {
  const { data: raw, error } = await getSupabase().from('foreign_documents').select('*').eq('organization_id', entrada.organizationId).eq('id', entrada.documentId).maybeSingle();
  if (error || !raw) throw new Error('Compra en el extranjero no encontrada.');
  const doc = map(raw as Record<string, unknown>);
  if (doc.status === 'cancelled') throw new Error('El documento está cancelado.');
  if (doc.proposalId) return doc.proposalId;
  const lineas = construirLineasDocumentoExtranjero({
    kind: doc.kind, amountMxn: doc.carryingMxn, debitAccountId: entrada.debitAccountId, creditAccountId: entrada.creditAccountId,
    debitType: entrada.debitType, creditType: entrada.creditType, counterparty: doc.counterpartyName, documentNumber: doc.documentNumber,
  });
  const { data, error: rpcError } = await getSupabase().rpc('save_accounting_proposal', {
    p_entity: doc.legalEntityId, p_key: 'foreign-doc:' + doc.id, p_date: doc.issueDate,
    p_concept: (doc.kind === 'payable' ? 'Documento extranjero por pagar · ' : 'Documento extranjero por cobrar · ') + doc.counterpartyName,
    p_lines: lineas,
  });
  if (rpcError) throw new Error('Creando propuesta contable: ' + rpcError.message);
  const proposalId = String(data);
  const { error: updateError } = await getSupabase().from('foreign_documents').update({
    debit_account_id: entrada.debitAccountId, credit_account_id: entrada.creditAccountId, proposal_id: proposalId,
  }).eq('organization_id', entrada.organizationId).eq('id', doc.id);
  if (updateError) throw new Error('Guardando vínculo de propuesta: ' + updateError.message);
  return proposalId;
}

export interface BancoLiquidacion { id: string; bankName: string; accountNumber: string; currency: string; }
export function calcularPagoMxn(amountForeign: number, paymentRate: number): number {
  if (!Number.isFinite(amountForeign) || amountForeign <= 0) throw new Error('El importe extranjero debe ser mayor a cero.');
  if (!Number.isFinite(paymentRate) || paymentRate <= 0) throw new Error('El tipo de cambio de pago debe ser mayor a cero.');
  return r2(amountForeign * paymentRate);
}
export function construirLineasLiquidacion(entrada: {
  kind: TipoDocumentoExtranjero; originalMxn: number; paidMxn: number;
  debitAccountId: string; creditAccountId: string; bankAccountId: string;
  fxGainAccountId: string; fxLossAccountId: string; isrWithheld?: number; isrAccountId?: string | null;
}): Array<{ account_id: string; concept: string; debit: string; credit: string }> {
  const original = r2(entrada.originalMxn); const pagado = r2(entrada.paidMxn);
  const isr = r2(entrada.isrWithheld ?? 0);
  if (isr < 0 || isr >= pagado) throw new Error('El ISR retenido debe ser menor al importe bruto.');
  if (!(original > 0) || !(pagado > 0)) throw new Error('Los importes original y pagado deben ser mayores a cero.');
  if (!entrada.bankAccountId) throw new Error('Selecciona la cuenta bancaria.');
  if (!entrada.fxGainAccountId || !entrada.fxLossAccountId) throw new Error('Selecciona las cuentas de diferencia cambiaria.');
  const diff = r2(pagado - original);
  const lines: Array<{ account_id: string; concept: string; debit: string; credit: string }> = [];
  if (entrada.kind === 'payable') {
    lines.push({ account_id: entrada.creditAccountId, concept: 'Cancelación proveedor extranjero', debit: original.toFixed(2), credit: '0.00' });
    lines.push({ account_id: entrada.bankAccountId, concept: 'Pago proveedor extranjero', debit: '0.00', credit: (pagado - isr).toFixed(2) });
    if (isr > 0) {
      if (!entrada.isrAccountId) throw new Error('Selecciona la cuenta de ISR retenido por pagar.');
      lines.push({ account_id: entrada.isrAccountId, concept: 'ISR retenido proveedor extranjero', debit: '0.00', credit: isr.toFixed(2) });
    }
    if (diff > 0) lines.push({ account_id: entrada.fxLossAccountId, concept: 'Pérdida cambiaria', debit: diff.toFixed(2), credit: '0.00' });
    if (diff < 0) lines.push({ account_id: entrada.fxGainAccountId, concept: 'Ganancia cambiaria', debit: '0.00', credit: Math.abs(diff).toFixed(2) });
  } else {
    if (isr > 0) throw new Error('El ISR retenido no aplica a cuentas por cobrar.');
    lines.push({ account_id: entrada.bankAccountId, concept: 'Cobro cliente extranjero', debit: pagado.toFixed(2), credit: '0.00' });
    lines.push({ account_id: entrada.debitAccountId, concept: 'Cancelación cliente extranjero', debit: '0.00', credit: original.toFixed(2) });
    if (diff > 0) lines.push({ account_id: entrada.fxGainAccountId, concept: 'Ganancia cambiaria', debit: '0.00', credit: diff.toFixed(2) });
    if (diff < 0) lines.push({ account_id: entrada.fxLossAccountId, concept: 'Pérdida cambiaria', debit: Math.abs(diff).toFixed(2), credit: '0.00' });
  }
  const debe = lines.reduce((a, l) => a + Math.round(Number(l.debit) * 100), 0);
  const haber = lines.reduce((a, l) => a + Math.round(Number(l.credit) * 100), 0);
  if (debe !== haber) throw new Error('La liquidación no cuadra.');
  return lines;
}
export async function listarBancosLiquidacion(organizationId: string, legalEntityId: string): Promise<BancoLiquidacion[]> {
  const { data, error } = await getSupabase().from('bank_accounts').select('id,bank_name,account_number,currency').eq('organization_id', organizationId).eq('legal_entity_id', legalEntityId).eq('currency', 'MXN').order('bank_name');
  if (error) throw new Error('Leyendo bancos: ' + error.message);
  return (data ?? []).map((b) => ({ id: String(b.id), bankName: String(b.bank_name), accountNumber: String(b.account_number), currency: String(b.currency) }));
}
export interface PagoExtranjero {
  id: string; foreignDocumentId: string; paymentDate: string; amountForeign: number; paidMxn: number;
  bookMxnApplied: number; differenceMxn: number; isrWithheldMxn: number; cashMxn: number; bankTransactionId: string | null; proposalId: string | null; approvedAt: string | null;
  reversalProposalId: string | null; reversedAt: string | null;
}
export async function listarPagosExtranjeros(organizationId: string, legalEntityId: string): Promise<PagoExtranjero[]> {
  const { data, error } = await getSupabase().from('foreign_document_payments')
    .select('id,foreign_document_id,payment_date,amount_foreign,paid_mxn,book_mxn_applied,fx_difference_mxn,isr_withheld_mxn,cash_mxn,bank_transaction_id,proposal_id,approved_at,reversal_proposal_id,reversed_at')
    .eq('organization_id', organizationId).eq('legal_entity_id', legalEntityId).order('payment_date', { ascending: false });
  if (error) throw new Error('Leyendo pagos extranjeros: ' + error.message);
  return (data ?? []).map((r) => ({
    id: String(r.id), foreignDocumentId: String(r.foreign_document_id), paymentDate: String(r.payment_date),
    amountForeign: Number(r.amount_foreign), paidMxn: Number(r.paid_mxn), bookMxnApplied: Number(r.book_mxn_applied),
    differenceMxn: Number(r.fx_difference_mxn), isrWithheldMxn: Number(r.isr_withheld_mxn ?? 0), cashMxn: Number(r.cash_mxn ?? r.paid_mxn), bankTransactionId: r.bank_transaction_id ? String(r.bank_transaction_id) : null,
    proposalId: r.proposal_id ? String(r.proposal_id) : null, approvedAt: r.approved_at ? String(r.approved_at) : null,
    reversalProposalId: r.reversal_proposal_id ? String(r.reversal_proposal_id) : null, reversedAt: r.reversed_at ? String(r.reversed_at) : null,
  }));
}

export interface MovimientoBancario { id: string; transactionDate: string; description: string; amount: number; transactionType: 'credit' | 'debit'; status: string; }
export function validarMovimientoBancario(entrada: { kind: TipoDocumentoExtranjero; transactionType: string; amount: number; expectedMxn: number }): void {
  if (entrada.kind === 'payable' && entrada.transactionType !== 'debit') throw new Error('Una compra por pagar requiere un movimiento bancario de cargo (debit).');
  if (entrada.kind === 'receivable' && entrada.transactionType !== 'credit') throw new Error('Una compra por cobrar requiere un movimiento bancario de abono (credit).');
  if (Math.abs(Number(entrada.amount) - Number(entrada.expectedMxn)) > 0.01) throw new Error('El importe del movimiento bancario no coincide con el pago MXN (' + Number(entrada.expectedMxn).toFixed(2) + ').');
}
export async function listarMovimientosBancarios(organizationId: string, legalEntityId: string, bankAccountId: string): Promise<MovimientoBancario[]> {
  const sb = getSupabase();
  const { data, error } = await sb.from('bank_transactions').select('id,transaction_date,description,amount,transaction_type,status').eq('organization_id', organizationId).eq('legal_entity_id', legalEntityId).eq('bank_account_id', bankAccountId).eq('status', 'pending').order('transaction_date', { ascending: false }).limit(100);
  if (error) throw new Error('Leyendo movimientos bancarios: ' + error.message);
  const ids = (data ?? []).map((x) => String(x.id));
  let usados = new Set<string>();
  if (ids.length) {
    const link = await sb.from('foreign_document_payments').select('bank_transaction_id').in('bank_transaction_id', ids);
    if (!link.error) usados = new Set((link.data ?? []).map((x) => String(x.bank_transaction_id)));
  }
  return (data ?? []).filter((x) => !usados.has(String(x.id))).map((x) => ({
    id: String(x.id), transactionDate: String(x.transaction_date), description: String(x.description),
    amount: Number(x.amount), transactionType: String(x.transaction_type) as 'credit' | 'debit', status: String(x.status),
  }));
}

export async function liquidarDocumentoExtranjero(entrada: {
  organizationId: string; documentId: string; paymentDate: string; paymentRate: number; amountForeign: number;
  bankAccountId: string; fxGainAccountId: string; fxLossAccountId: string; bankTransactionId?: string | null; isrAccountId?: string | null;
}): Promise<{ proposalId: string; paidMxn: number; difference: number; remainingForeign: number; status: EstadoDocumentoExtranjero; pending: boolean; isrWithheld: number; cashMxn: number }> {
  const sb = getSupabase();
  const { data: raw, error } = await sb.from('foreign_documents').select('*').eq('organization_id', entrada.organizationId).eq('id', entrada.documentId).maybeSingle();
  if (error || !raw) throw new Error('Compra en el extranjero no encontrada.');
  const doc = map(raw as Record<string, unknown>);
  if (doc.status !== 'open') throw new Error('La compra ya está pagada o cancelada.');
  if (!doc.proposalId) throw new Error('Primero genera la propuesta contable original.');
  const { data: propOriginal } = await sb.from('accounting_proposals').select('status').eq('id', doc.proposalId).maybeSingle();
  if (propOriginal?.status !== 'posted') throw new Error('Primero aprueba la propuesta original de la compra.');
  const pendientes = await sb.from('foreign_document_payments').select('id').eq('foreign_document_id', doc.id).is('approved_at', null).limit(1);
  if (pendientes.data?.length) throw new Error('Hay una liquidación pendiente de aprobación; apruébala o cancélala antes de registrar otra.');
  const revalPend = await sb.from('foreign_document_revaluations').select('id').eq('foreign_document_id', doc.id).eq('status', 'pending').limit(1);
  if (revalPend.data?.length) throw new Error('Hay una revaluación pendiente de aprobación; resuélvela antes de liquidar.');
  const remaining = r2(doc.amountForeign - doc.settledForeign);
  if (!(remaining > 0)) throw new Error('La compra no tiene saldo pendiente.');
  if (!(entrada.amountForeign > 0)) throw new Error('El importe a pagar/cobrar debe ser mayor a cero.');
  if (entrada.amountForeign > remaining + 0.005) throw new Error('El importe excede el saldo pendiente (' + remaining.toFixed(2) + ' ' + doc.currency + ').');
  const esFinal = remaining - entrada.amountForeign <= 0.005;
  const monto = esFinal ? remaining : r2(entrada.amountForeign);
  const paid = calcularPagoMxn(monto, entrada.paymentRate);
  const bookPortion = esFinal ? doc.carryingMxn : r2(doc.carryingMxn * monto / remaining);
  if (!(bookPortion > 0)) throw new Error('No hay valor en libros suficiente para aplicar el pago.');
  const approvedIsr = await sb.from('foreign_document_payments').select('isr_withheld_mxn').eq('foreign_document_id', doc.id).not('approved_at', 'is', null).is('reversed_at', null);
  const isrAplicado = (approvedIsr.data ?? []).reduce((a, r) => a + Number(r.isr_withheld_mxn ?? 0), 0);
  const totalIsr = doc.isrWithheldMxn;
  const isrRemaining = r2(totalIsr - isrAplicado);
  const isrPortion = esFinal ? isrRemaining : r2(totalIsr * monto / doc.amountForeign);
  if (isrPortion > 0) {
    if (doc.kind !== 'payable') throw new Error('El ISR retenido sólo aplica a compras por pagar.');
    if (!entrada.isrAccountId) throw new Error('Selecciona la cuenta de ISR retenido por pagar.');
  }
  const cash = r2(paid - isrPortion);
  if (!(cash > 0)) throw new Error('El neto bancario debe ser mayor a cero.');
  const diff = r2(paid - bookPortion);
  if (entrada.bankTransactionId) {
    const { data: tx, error: txError } = await sb.from('bank_transactions').select('id,organization_id,legal_entity_id,bank_account_id,transaction_type,amount,status').eq('organization_id', doc.organizationId).eq('legal_entity_id', doc.legalEntityId).eq('id', entrada.bankTransactionId).maybeSingle();
    if (txError || !tx) throw new Error('Movimiento bancario no encontrado.');
    if (String(tx.bank_account_id) !== entrada.bankAccountId) throw new Error('El movimiento no pertenece al banco seleccionado.');
    if (String(tx.status) !== 'pending') throw new Error('El movimiento bancario ya no está pendiente.');
    validarMovimientoBancario({ kind: doc.kind, transactionType: String(tx.transaction_type), amount: Number(tx.amount), expectedMxn: cash });
  }
  const lines = construirLineasLiquidacion({
    kind: doc.kind, originalMxn: bookPortion, paidMxn: paid,
    debitAccountId: doc.debitAccountId ?? '', creditAccountId: doc.creditAccountId ?? '',
    bankAccountId: entrada.bankAccountId, fxGainAccountId: entrada.fxGainAccountId, fxLossAccountId: entrada.fxLossAccountId, isrWithheld: isrPortion, isrAccountId: entrada.isrAccountId ?? null,
  });
  const paymentId = generarUuid();
  const { error: insError } = await sb.from('foreign_document_payments').insert({
    id: paymentId, organization_id: doc.organizationId, legal_entity_id: doc.legalEntityId, foreign_document_id: doc.id,
    payment_date: entrada.paymentDate, payment_exchange_rate: entrada.paymentRate, paid_mxn: paid, fx_difference_mxn: diff,
    amount_foreign: monto, book_mxn_applied: bookPortion, isr_withheld_mxn: isrPortion, cash_mxn: cash, isr_account_id: isrPortion > 0 ? entrada.isrAccountId : null, bank_account_id: entrada.bankAccountId,
    fx_gain_account_id: entrada.fxGainAccountId, fx_loss_account_id: entrada.fxLossAccountId,
    bank_transaction_id: entrada.bankTransactionId || null,
  });
  if (insError) throw new Error('Registrando pago: ' + insError.message);
  const { data, error: rpcError } = await sb.rpc('save_accounting_proposal', {
    p_entity: doc.legalEntityId, p_key: 'foreign-payment:' + paymentId, p_date: entrada.paymentDate,
    p_concept: (doc.kind === 'payable' ? 'Pago parcial extranjero · ' : 'Cobro parcial extranjero · ') + doc.counterpartyName,
    p_lines: lines,
  });
  if (rpcError) {
    await sb.from('foreign_document_payments').delete().eq('organization_id', doc.organizationId).eq('id', paymentId);
    throw new Error('Creando propuesta de liquidación: ' + rpcError.message);
  }
  const proposalId = String(data);
  const { error: rowError } = await sb.from('foreign_document_payments').update({ proposal_id: proposalId }).eq('organization_id', doc.organizationId).eq('id', paymentId);
  if (rowError) throw new Error('Vinculando propuesta al pago: ' + rowError.message);
  return { proposalId, paidMxn: paid, difference: diff, remainingForeign: remaining, status: doc.status, pending: true, isrWithheld: isrPortion, cashMxn: cash };
}

export function construirLineasRevaluacion(entrada: {
  kind: TipoDocumentoExtranjero; bookBefore: number; bookAfter: number;
  liabilityOrAssetAccountId: string; fxGainAccountId: string; fxLossAccountId: string;
}): Array<{ account_id: string; concept: string; debit: string; credit: string }> {
  const antes = r2(entrada.bookBefore); const despues = r2(entrada.bookAfter);
  if (!(antes > 0) || !(despues > 0)) throw new Error('Los valores en libros deben ser mayores a cero.');
  if (!entrada.liabilityOrAssetAccountId || !entrada.fxGainAccountId || !entrada.fxLossAccountId) throw new Error('Faltan cuentas para la revaluación.');
  const diff = r2(despues - antes);
  if (diff === 0) return [];
  const lines: Array<{ account_id: string; concept: string; debit: string; credit: string }> = [];
  if (entrada.kind === 'payable') {
    if (diff > 0) {
      lines.push({ account_id: entrada.fxLossAccountId, concept: 'Pérdida cambiaria no realizada', debit: diff.toFixed(2), credit: '0.00' });
      lines.push({ account_id: entrada.liabilityOrAssetAccountId, concept: 'Revaluación proveedor extranjero', debit: '0.00', credit: diff.toFixed(2) });
    } else {
      lines.push({ account_id: entrada.liabilityOrAssetAccountId, concept: 'Revaluación proveedor extranjero', debit: Math.abs(diff).toFixed(2), credit: '0.00' });
      lines.push({ account_id: entrada.fxGainAccountId, concept: 'Ganancia cambiaria no realizada', debit: '0.00', credit: Math.abs(diff).toFixed(2) });
    }
  } else {
    if (diff > 0) {
      lines.push({ account_id: entrada.liabilityOrAssetAccountId, concept: 'Revaluación cliente extranjero', debit: diff.toFixed(2), credit: '0.00' });
      lines.push({ account_id: entrada.fxGainAccountId, concept: 'Ganancia cambiaria no realizada', debit: '0.00', credit: diff.toFixed(2) });
    } else {
      lines.push({ account_id: entrada.fxLossAccountId, concept: 'Pérdida cambiaria no realizada', debit: Math.abs(diff).toFixed(2), credit: '0.00' });
      lines.push({ account_id: entrada.liabilityOrAssetAccountId, concept: 'Revaluación cliente extranjero', debit: '0.00', credit: Math.abs(diff).toFixed(2) });
    }
  }
  return lines;
}
export async function revaluarDocumentoExtranjero(entrada: {
  organizationId: string; documentId: string; cutoffDate: string; fxGainAccountId: string; fxLossAccountId: string;
}): Promise<{ proposalId: string | null; bookBefore: number; bookAfter: number; difference: number; pending?: boolean }> {
  const sb = getSupabase();
  const { data: raw, error } = await sb.from('foreign_documents').select('*').eq('organization_id', entrada.organizationId).eq('id', entrada.documentId).maybeSingle();
  if (error || !raw) throw new Error('Compra en el extranjero no encontrada.');
  const doc = map(raw as Record<string, unknown>);
  if (doc.status !== 'open') throw new Error('La compra no está abierta.');
  if (!doc.proposalId) throw new Error('Primero genera la propuesta original.');
  const { data: propOriginal } = await sb.from('accounting_proposals').select('status').eq('id', doc.proposalId).maybeSingle();
  if (propOriginal?.status !== 'posted') throw new Error('Primero aprueba la propuesta original de la compra.');
  const pendientes = await sb.from('foreign_document_payments').select('id').eq('foreign_document_id', doc.id).is('approved_at', null).limit(1);
  if (pendientes.data?.length) throw new Error('Hay una liquidación pendiente; apruébala antes de revaluar.');
  const revalPend = await sb.from('foreign_document_revaluations').select('id').eq('foreign_document_id', doc.id).eq('status', 'pending').limit(1);
  if (revalPend.data?.length) throw new Error('Ya hay una revaluación pendiente para esta compra.');
  const fx = await obtenerTipoCambio(doc.currency, entrada.cutoffDate);
  if (!fx) throw new Error('No hay tipo de cambio para ' + doc.currency + ' al ' + entrada.cutoffDate + '.');
  const before = doc.carryingMxn;
  const remainingForeign = r2(doc.amountForeign - doc.settledForeign);
  if (!(remainingForeign > 0)) throw new Error('La compra no tiene saldo extranjero pendiente.');
  const after = r2(remainingForeign * fx.rateDof);
  const diff = r2(after - before);
  if (diff === 0) return { proposalId: null, bookBefore: before, bookAfter: after, difference: 0 };
  const existing = await sb.from('foreign_document_revaluations').select('proposal_id').eq('foreign_document_id', doc.id).eq('cutoff_date', entrada.cutoffDate).maybeSingle();
  if (existing.data?.proposal_id) return { proposalId: String(existing.data.proposal_id), bookBefore: before, bookAfter: after, difference: diff };
  const account = doc.kind === 'payable' ? doc.creditAccountId : doc.debitAccountId;
  if (!account) throw new Error('La propuesta original no tiene cuenta de pasivo/activo vinculada.');
  const lines = construirLineasRevaluacion({ kind: doc.kind, bookBefore: before, bookAfter: after, liabilityOrAssetAccountId: account, fxGainAccountId: entrada.fxGainAccountId, fxLossAccountId: entrada.fxLossAccountId });
  const { data, error: rpcError } = await sb.rpc('save_accounting_proposal', {
    p_entity: doc.legalEntityId, p_key: 'foreign-reval:' + doc.id + ':' + entrada.cutoffDate, p_date: entrada.cutoffDate,
    p_concept: 'Revaluación cambiaria · ' + doc.counterpartyName, p_lines: lines,
  });
  if (rpcError) throw new Error('Creando propuesta de revaluación: ' + rpcError.message);
  const proposalId = String(data);
  const { error: insertError } = await sb.from('foreign_document_revaluations').insert({
    organization_id: doc.organizationId, legal_entity_id: doc.legalEntityId, foreign_document_id: doc.id,
    cutoff_date: entrada.cutoffDate, exchange_rate: fx.rateDof, book_before_mxn: before, revalued_mxn: after, difference_mxn: diff, proposal_id: proposalId, fx_gain_account_id: entrada.fxGainAccountId, fx_loss_account_id: entrada.fxLossAccountId,
  });
  if (insertError) throw new Error('Registrando revaluación: ' + insertError.message);
  return { proposalId, bookBefore: before, bookAfter: after, difference: diff, pending: true };
}

export function construirLineasIvaExtranjero(entrada: { iva: number; creditAccountId: string; payableAccountId: string }): Array<{ account_id: string; concept: string; debit: string; credit: string }> {
  const iva = r2(entrada.iva);
  if (!(iva > 0)) throw new Error('La compra no tiene IVA calculado.');
  if (!entrada.creditAccountId || !entrada.payableAccountId) throw new Error('Selecciona las cuentas de IVA acreditable e IVA por pagar.');
  if (entrada.creditAccountId === entrada.payableAccountId) throw new Error('Las cuentas de IVA deben ser distintas.');
  return [
    { account_id: entrada.creditAccountId, concept: 'IVA acreditable compra extranjera', debit: iva.toFixed(2), credit: '0.00' },
    { account_id: entrada.payableAccountId, concept: 'IVA por pagar compra extranjera', debit: '0.00', credit: iva.toFixed(2) },
  ];
}
export async function generarPropuestaFiscalIva(entrada: { organizationId: string; documentId: string; creditAccountId: string; payableAccountId: string }): Promise<string> {
  const sb = getSupabase();
  const { data: raw, error } = await sb.from('foreign_documents').select('*').eq('organization_id', entrada.organizationId).eq('id', entrada.documentId).maybeSingle();
  if (error || !raw) throw new Error('Compra en el extranjero no encontrada.');
  const doc = map(raw as Record<string, unknown>);
  if (doc.taxTreatment === 'none' || !(doc.ivaAmountMxn > 0)) throw new Error('La compra no tiene IVA calculado.');
  if (doc.taxProposalId) return doc.taxProposalId;
  const lines = construirLineasIvaExtranjero({ iva: doc.ivaAmountMxn, creditAccountId: entrada.creditAccountId, payableAccountId: entrada.payableAccountId });
  const { data, error: rpcError } = await sb.rpc('save_accounting_proposal', { p_entity: doc.legalEntityId, p_key: 'foreign-tax-iva:' + doc.id, p_date: doc.issueDate, p_concept: 'IVA compra extranjera · ' + doc.counterpartyName, p_lines: lines });
  if (rpcError) throw new Error('Creando propuesta de IVA: ' + rpcError.message);
  const proposalId = String(data);
  const { error: updError } = await sb.from('foreign_documents').update({ tax_iva_credit_account_id: entrada.creditAccountId, tax_iva_payable_account_id: entrada.payableAccountId, tax_proposal_id: proposalId }).eq('organization_id', entrada.organizationId).eq('id', doc.id);
  if (updError) throw new Error('Guardando propuesta fiscal: ' + updError.message);
  return proposalId;
}

export function construirLineasReversoIva(entrada: { iva: number; creditAccountId: string; payableAccountId: string }): Array<{ account_id: string; concept: string; debit: string; credit: string }> {
  const iva = r2(entrada.iva);
  if (!(iva > 0)) throw new Error('La compra no tiene IVA calculado.');
  if (!entrada.creditAccountId || !entrada.payableAccountId) throw new Error('Faltan las cuentas de IVA para el reverso.');
  return [
    { account_id: entrada.payableAccountId, concept: 'Reverso IVA por pagar compra extranjera', debit: iva.toFixed(2), credit: '0.00' },
    { account_id: entrada.creditAccountId, concept: 'Reverso IVA acreditable compra extranjera', debit: '0.00', credit: iva.toFixed(2) },
  ];
}
export async function reversarPropuestaFiscalIva(organizationId: string, documentId: string): Promise<string> {
  const sb = getSupabase();
  const { data: raw, error } = await sb.from('foreign_documents').select('*').eq('organization_id', organizationId).eq('id', documentId).maybeSingle();
  if (error || !raw) throw new Error('Compra en el extranjero no encontrada.');
  const doc = map(raw as Record<string, unknown>);
  if (!doc.taxProposalId) throw new Error('La compra no tiene propuesta de IVA.');
  if (doc.taxReversedAt) throw new Error('La propuesta de IVA ya está reversada.');
  if (doc.taxReversalProposalId) throw new Error('Ya existe un reverso de IVA pendiente.');
  if (!doc.taxIvaCreditAccountId || !doc.taxIvaPayableAccountId) throw new Error('Faltan las cuentas de IVA de la propuesta original.');
  const { data: prop } = await sb.from('accounting_proposals').select('status').eq('id', doc.taxProposalId).maybeSingle();
  if (prop?.status !== 'posted') throw new Error('Primero aprueba la propuesta de IVA original.');
  const lines = construirLineasReversoIva({ iva: doc.ivaAmountMxn, creditAccountId: doc.taxIvaCreditAccountId, payableAccountId: doc.taxIvaPayableAccountId });
  const { data, error: rpcError } = await sb.rpc('save_accounting_proposal', { p_entity: doc.legalEntityId, p_key: 'foreign-tax-iva-reversal:' + doc.id, p_date: new Date().toISOString().slice(0, 10), p_concept: 'Reverso IVA compra extranjera · ' + doc.counterpartyName, p_lines: lines });
  if (rpcError) throw new Error('Creando reverso de IVA: ' + rpcError.message);
  const proposalId = String(data);
  const { error: updError } = await sb.from('foreign_documents').update({ tax_reversal_proposal_id: proposalId }).eq('organization_id', organizationId).eq('id', doc.id);
  if (updError) throw new Error('Marcando reverso de IVA: ' + updError.message);
  return proposalId;
}

export async function cancelarReversoIva(organizationId: string, documentId: string): Promise<void> {
  const { error } = await getSupabase().rpc('cancel_foreign_iva_reversal', { p_doc: documentId });
  if (error) throw new Error('Cancelando reverso de IVA: ' + error.message);
}
export async function cancelarReversoPago(organizationId: string, paymentId: string): Promise<void> {
  const { error } = await getSupabase().rpc('cancel_foreign_payment_reversal', { p_payment: paymentId });
  if (error) throw new Error('Cancelando reverso de pago: ' + error.message);
}
export interface CancelacionReversoExtranjero { id: string; kind: 'iva'|'payment'|'revaluation'; foreignDocumentId: string | null; proposalId: string | null; cancelledAt: string; }
export async function listarCancelacionesReversos(organizationId: string, legalEntityId: string): Promise<CancelacionReversoExtranjero[]> {
  const { data, error } = await getSupabase().from('foreign_reversal_cancellations').select('id,kind,foreign_document_id,proposal_id,cancelled_at').eq('organization_id', organizationId).eq('legal_entity_id', legalEntityId).order('cancelled_at', { ascending: false }).limit(50);
  if (error) throw new Error('Leyendo cancelaciones: ' + error.message);
  return (data ?? []).map((r) => ({ id: String(r.id), kind: String(r.kind) as CancelacionReversoExtranjero['kind'], foreignDocumentId: r.foreign_document_id ? String(r.foreign_document_id) : null, proposalId: r.proposal_id ? String(r.proposal_id) : null, cancelledAt: String(r.cancelled_at) }));
}

export interface ConciliacionPagoExtranjero { id: string; paymentId: string; bankTransactionId: string; status: 'reconciled' | 'reversed'; reconciledAt: string; reversedAt: string | null; }
export async function listarConciliacionesPago(organizationId: string, legalEntityId: string): Promise<ConciliacionPagoExtranjero[]> {
  const { data, error } = await getSupabase().from('foreign_payment_reconciliations').select('id,payment_id,bank_transaction_id,status,reconciled_at,reversed_at').eq('organization_id', organizationId).eq('legal_entity_id', legalEntityId).order('reconciled_at', { ascending: false });
  if (error) throw new Error('Leyendo conciliaciones: ' + error.message);
  return (data ?? []).map((r) => ({ id: String(r.id), paymentId: String(r.payment_id), bankTransactionId: String(r.bank_transaction_id), status: String(r.status) as ConciliacionPagoExtranjero['status'], reconciledAt: String(r.reconciled_at), reversedAt: r.reversed_at ? String(r.reversed_at) : null }));
}
export async function conciliarPagoExtranjero(organizationId: string, paymentId: string): Promise<string> {
  const sb = getSupabase();
  const { data: pago, error } = await sb.from('foreign_document_payments').select('id,organization_id,legal_entity_id,approved_at,reversed_at,bank_transaction_id').eq('organization_id', organizationId).eq('id', paymentId).maybeSingle();
  if (error || !pago) throw new Error('Pago extranjero no encontrado.');
  if (!pago.approved_at) throw new Error('Primero aprueba la póliza del pago.');
  if (pago.reversed_at) throw new Error('El pago está reversado.');
  if (!pago.bank_transaction_id) throw new Error('El pago no tiene movimiento bancario vinculado.');
  const activa = await sb.from('foreign_payment_reconciliations').select('id').eq('payment_id', paymentId).eq('status', 'reconciled').maybeSingle();
  if (activa.data) throw new Error('El pago ya está conciliado.');
  const { data: tx } = await sb.from('bank_transactions').select('id,status').eq('organization_id', organizationId).eq('id', pago.bank_transaction_id).maybeSingle();
  if (!tx) throw new Error('Movimiento bancario no encontrado.');
  if (String(tx.status) !== 'matched') throw new Error('El movimiento bancario debe estar vinculado/aprobado antes de conciliar.');
  const { data: user } = await sb.auth.getUser();
  const { data, error: insError } = await sb.from('foreign_payment_reconciliations').insert({ organization_id: organizationId, legal_entity_id: pago.legal_entity_id, payment_id: paymentId, bank_transaction_id: pago.bank_transaction_id, reconciled_by: user.user?.id ?? null }).select('id').single();
  if (insError) throw new Error('Registrando conciliación: ' + insError.message);
  const { error: txError } = await sb.from('bank_transactions').update({ status: 'reconciled' }).eq('organization_id', organizationId).eq('id', pago.bank_transaction_id);
  if (txError) throw new Error('Actualizando banco: ' + txError.message);
  return String(data.id);
}
export async function desconciliarPagoExtranjero(organizationId: string, reconciliationId: string): Promise<void> {
  const sb = getSupabase();
  const { data: rec, error } = await sb.from('foreign_payment_reconciliations').select('id,bank_transaction_id,status').eq('organization_id', organizationId).eq('id', reconciliationId).maybeSingle();
  if (error || !rec) throw new Error('Conciliación no encontrada.');
  if (String(rec.status) !== 'reconciled') throw new Error('La conciliación ya está deshecha.');
  const { error: updError } = await sb.from('foreign_payment_reconciliations').update({ status: 'reversed', reversed_at: new Date().toISOString() }).eq('organization_id', organizationId).eq('id', reconciliationId);
  if (updError) throw new Error('Desconciliando: ' + updError.message);
  const { error: txError } = await sb.from('bank_transactions').update({ status: 'matched' }).eq('organization_id', organizationId).eq('id', rec.bank_transaction_id).eq('status', 'reconciled');
  if (txError) throw new Error('Restaurando banco: ' + txError.message);
}

export function construirLineasReversoPago(entrada: {
  kind: TipoDocumentoExtranjero; bookMxn: number; paidMxn: number; differenceMxn: number;
  bankAccountId: string; fxGainAccountId: string; fxLossAccountId: string;
  liabilityOrAssetAccountId: string; isrWithheld?: number; isrAccountId?: string | null;
}): Array<{ account_id: string; concept: string; debit: string; credit: string }> {
  const book = r2(entrada.bookMxn); const paid = r2(entrada.paidMxn); const isr = r2(entrada.isrWithheld ?? 0); const diff = r2(entrada.differenceMxn);
  if (!(book > 0) || !(paid > 0)) throw new Error('Los importes del reverso deben ser mayores a cero.');
  if (!entrada.bankAccountId || !entrada.fxGainAccountId || !entrada.fxLossAccountId || !entrada.liabilityOrAssetAccountId) throw new Error('Faltan cuentas para el reverso del pago.');
  if (isr < 0 || isr >= paid) throw new Error('El ISR del reverso no es válido.');
  if (isr > 0 && !entrada.isrAccountId) throw new Error('Falta la cuenta de ISR para el reverso.');
  const lines: Array<{ account_id: string; concept: string; debit: string; credit: string }> = [];
  if (entrada.kind === 'payable') {
    lines.push({ account_id: entrada.bankAccountId, concept: 'Reverso pago proveedor extranjero', debit: (paid - isr).toFixed(2), credit: '0.00' });
    if (isr > 0) lines.push({ account_id: entrada.isrAccountId!, concept: 'Reverso ISR retenido', debit: isr.toFixed(2), credit: '0.00' });
    lines.push({ account_id: entrada.liabilityOrAssetAccountId, concept: 'Reverso cancelación proveedor extranjero', debit: '0.00', credit: book.toFixed(2) });
    if (diff > 0) lines.push({ account_id: entrada.fxLossAccountId, concept: 'Reverso pérdida cambiaria', debit: '0.00', credit: diff.toFixed(2) });
    if (diff < 0) lines.push({ account_id: entrada.fxGainAccountId, concept: 'Reverso ganancia cambiaria', debit: Math.abs(diff).toFixed(2), credit: '0.00' });
  } else {
    lines.push({ account_id: entrada.liabilityOrAssetAccountId, concept: 'Reverso cancelación cliente extranjero', debit: book.toFixed(2), credit: '0.00' });
    lines.push({ account_id: entrada.bankAccountId, concept: 'Reverso cobro cliente extranjero', debit: '0.00', credit: paid.toFixed(2) });
    if (diff > 0) lines.push({ account_id: entrada.fxGainAccountId, concept: 'Reverso ganancia cambiaria', debit: diff.toFixed(2), credit: '0.00' });
    if (diff < 0) lines.push({ account_id: entrada.fxLossAccountId, concept: 'Reverso pérdida cambiaria', debit: '0.00', credit: Math.abs(diff).toFixed(2) });
  }
  const debe = lines.reduce((a, l) => a + Math.round(Number(l.debit) * 100), 0);
  const haber = lines.reduce((a, l) => a + Math.round(Number(l.credit) * 100), 0);
  if (debe !== haber) throw new Error('El reverso no cuadra.');
  return lines;
}
export async function reversarPagoAprobado(organizationId: string, paymentId: string): Promise<string> {
  const sb = getSupabase();
  const { data: raw, error } = await sb.from('foreign_document_payments').select('*').eq('organization_id', organizationId).eq('id', paymentId).maybeSingle();
  if (error || !raw) throw new Error('Pago extranjero no encontrado.');
  if (!raw.approved_at) throw new Error('Sólo se puede reversar un pago aprobado.');
  if (raw.reversed_at) throw new Error('El pago ya está reversado.');
  if (raw.reversal_proposal_id) throw new Error('Ya existe un reverso pendiente para este pago.');
  const { data: docRaw, error: docError } = await sb.from('foreign_documents').select('*').eq('organization_id', organizationId).eq('id', raw.foreign_document_id).maybeSingle();
  if (docError || !docRaw) throw new Error('Compra relacionada no encontrada.');
  const doc = map(docRaw as Record<string, unknown>);
  const pendientes = await sb.from('foreign_document_payments').select('id').eq('foreign_document_id', doc.id).is('approved_at', null).limit(1);
  if (pendientes.data?.length) throw new Error('Hay pagos pendientes de aprobación; resuélvelos antes de reversar.');
  const revalPend = await sb.from('foreign_document_revaluations').select('id').eq('foreign_document_id', doc.id).eq('status', 'pending').limit(1);
  if (revalPend.data?.length) throw new Error('Hay una revaluación pendiente; resuélvela antes de reversar.');
  const { data: ultimos } = await sb.from('foreign_document_payments').select('id').eq('foreign_document_id', doc.id).not('approved_at', 'is', null).is('reversed_at', null).order('payment_date', { ascending: false }).limit(1);
  if (!ultimos?.length || String(ultimos[0].id) !== paymentId) throw new Error('Sólo se puede reversar la última liquidación aprobada de la compra.');
  if (doc.lastRevaluationDate && doc.lastRevaluationDate > String(raw.payment_date)) throw new Error('Hay una revaluación posterior al pago; revíertela primero.');
  const account = doc.kind === 'payable' ? doc.creditAccountId : doc.debitAccountId;
  if (!account) throw new Error('La compra no tiene cuenta de pasivo/activo vinculada.');
  const lines = construirLineasReversoPago({
    kind: doc.kind, bookMxn: Number(raw.book_mxn_applied), paidMxn: Number(raw.paid_mxn), differenceMxn: Number(raw.fx_difference_mxn),
    bankAccountId: String(raw.bank_account_id), fxGainAccountId: String(raw.fx_gain_account_id), fxLossAccountId: String(raw.fx_loss_account_id), liabilityOrAssetAccountId: account, isrWithheld: Number(raw.isr_withheld_mxn ?? 0), isrAccountId: raw.isr_account_id ? String(raw.isr_account_id) : null,
  });
  const { data, error: rpcError } = await sb.rpc('save_accounting_proposal', { p_entity: doc.legalEntityId, p_key: 'foreign-payment-reversal:' + paymentId, p_date: new Date().toISOString().slice(0, 10), p_concept: 'Reverso pago extranjero · ' + doc.counterpartyName, p_lines: lines });
  if (rpcError) throw new Error('Creando propuesta de reverso de pago: ' + rpcError.message);
  const proposalId = String(data);
  const { error: updError } = await sb.from('foreign_document_payments').update({ reversal_proposal_id: proposalId }).eq('organization_id', organizationId).eq('id', paymentId);
  if (updError) throw new Error('Marcando reverso pendiente: ' + updError.message);
  return proposalId;
}

export interface RevaluacionExtranjera {
  id: string; foreignDocumentId: string; cutoffDate: string; exchangeRate: number; bookBeforeMxn: number;
  revaluedMxn: number; differenceMxn: number; proposalId: string | null; status: 'pending' | 'applied' | 'reversal_pending' | 'reversed' | 'cancelled';
  reversalProposalId: string | null; reversedAt: string | null;
}
export async function listarRevaluaciones(organizationId: string, legalEntityId: string): Promise<RevaluacionExtranjera[]> {
  const { data, error } = await getSupabase().from('foreign_document_revaluations').select('id,foreign_document_id,cutoff_date,exchange_rate,book_before_mxn,revalued_mxn,difference_mxn,proposal_id,status,reversal_proposal_id,reversed_at').eq('organization_id', organizationId).eq('legal_entity_id', legalEntityId).order('cutoff_date', { ascending: false });
  if (error) throw new Error('Leyendo revaluaciones: ' + error.message);
  return (data ?? []).map((r) => ({ id: String(r.id), foreignDocumentId: String(r.foreign_document_id), cutoffDate: String(r.cutoff_date), exchangeRate: Number(r.exchange_rate), bookBeforeMxn: Number(r.book_before_mxn), revaluedMxn: Number(r.revalued_mxn), differenceMxn: Number(r.difference_mxn), proposalId: r.proposal_id ? String(r.proposal_id) : null, status: String(r.status) as RevaluacionExtranjera['status'], reversalProposalId: r.reversal_proposal_id ? String(r.reversal_proposal_id) : null, reversedAt: r.reversed_at ? String(r.reversed_at) : null }));
}
export async function cancelarRevaluacionPendiente(organizationId: string, id: string): Promise<void> {
  const { error } = await getSupabase().rpc('cancel_foreign_revaluation', { p_id: id });
  if (error) throw new Error('Cancelando revaluación: ' + error.message);
}
export async function reversarRevaluacionAprobada(organizationId: string, id: string): Promise<string> {
  const sb = getSupabase();
  const { data: raw, error } = await sb.from('foreign_document_revaluations').select('*').eq('organization_id', organizationId).eq('id', id).maybeSingle();
  if (error || !raw) throw new Error('Revaluación no encontrada.');
  if (String(raw.status) !== 'applied') throw new Error('Sólo se puede reversar una revaluación aplicada.');
  const { data: docRaw, error: docError } = await sb.from('foreign_documents').select('*').eq('organization_id', organizationId).eq('id', raw.foreign_document_id).maybeSingle();
  if (docError || !docRaw) throw new Error('Compra relacionada no encontrada.');
  const doc = map(docRaw as Record<string, unknown>);
  if (doc.lastRevaluationDate !== String(raw.cutoff_date)) throw new Error('Sólo se puede reversar la última revaluación aplicada de la compra.');
  const account = doc.kind === 'payable' ? doc.creditAccountId : doc.debitAccountId;
  if (!account || !raw.fx_gain_account_id || !raw.fx_loss_account_id) throw new Error('Faltan cuentas para el reverso.');
  const lines = construirLineasRevaluacion({ kind: doc.kind, bookBefore: Number(raw.revalued_mxn), bookAfter: Number(raw.book_before_mxn), liabilityOrAssetAccountId: account, fxGainAccountId: String(raw.fx_gain_account_id), fxLossAccountId: String(raw.fx_loss_account_id) });
  const { data, error: rpcError } = await sb.rpc('save_accounting_proposal', { p_entity: doc.legalEntityId, p_key: 'foreign-reval-reversal:' + id, p_date: new Date().toISOString().slice(0, 10), p_concept: 'Reverso revaluación cambiaria · ' + doc.counterpartyName, p_lines: lines });
  if (rpcError) throw new Error('Creando propuesta de reverso: ' + rpcError.message);
  const proposalId = String(data);
  const { error: updError } = await sb.from('foreign_document_revaluations').update({ status: 'reversal_pending', reversal_proposal_id: proposalId }).eq('organization_id', organizationId).eq('id', id);
  if (updError) throw new Error('Marcando reverso pendiente: ' + updError.message);
  return proposalId;
}

export async function abrirArchivoExtranjero(path: string): Promise<string> {
  if (!path) throw new Error('El documento no tiene archivo original.');
  const { data, error } = await getSupabase().storage.from('foreign-documents').createSignedUrl(path, 120);
  if (error || !data?.signedUrl) throw new Error('No se pudo abrir el archivo original: ' + (error?.message ?? 'sin URL'));
  return data.signedUrl;
}

export function resumenExtranjero(documentos: DocumentoExtranjero[]): { abiertos: number; mxn: number; porMoneda: Array<{ moneda: string; mxn: number; documentos: number }> } {
  const abiertos = documentos.filter((d) => d.status === 'open');
  const porMoneda = new Map<string, { moneda: string; mxn: number; documentos: number }>();
  for (const d of abiertos) {
    const g = porMoneda.get(d.currency) ?? { moneda: d.currency, mxn: 0, documentos: 0 };
    g.mxn = r2(g.mxn + d.amountMxn); g.documentos += 1; porMoneda.set(d.currency, g);
  }
  return { abiertos: abiertos.length, mxn: r2(abiertos.reduce((a, d) => a + d.amountMxn, 0)), porMoneda: [...porMoneda.values()] };
}
