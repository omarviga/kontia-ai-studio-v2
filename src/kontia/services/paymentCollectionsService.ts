/**
 * KONTIA — Cobranza multi-factura.
 *
 * Separa tres hechos: el cobro operativo (`payment_collections`), la aplicación a facturas
 * (`payment_applications`) y el documento fiscal (`payment_complements`). Este servicio sólo
 * crea/consulta cobros y confirma aplicaciones; la importación fiscal va en otra rebanada.
 */
import { getSupabase } from '@/kontia/lib/supabase';
import { notificarActualizacionPpdRep } from '@/kontia/hooks/useRepRealtimeSync';

export type EstadoAplicacion = 'draft' | 'confirmed' | 'cancelled';
export type EstadoConciliacion = 'pending' | 'matched' | 'exception' | 'reconciled';
export type EstadoFiscal = 'draft' | 'exported' | 'imported' | 'validated' | 'rejected' | 'superseded';
export type TipoExcepcion = 'bank_missing' | 'amount_difference' | 'fiscal_mismatch' | 'provider_risk';

export interface FacturaElegible {
  id: string;
  uuid: string;
  serie: string;
  folio: string;
  clienteRfc: string;
  clienteNombre: string;
  fecha: string;
  moneda: string;
  totalCents: number;
  aplicadoCents: number;
  saldoCents: number;
  /** Siguiente número de parcialidad sugerido según aplicaciones confirmadas previas. */
  siguienteParcialidad?: number;
}

export interface AplicacionPropuesta {
  cfdiDocumentId: string;
  amountCents: number;
  previousBalanceCents: number;
  resultingBalanceCents: number;
  partialityNumber: number;
}

export interface CobroListado {
  id: string;
  collectionNumber: string;
  customerRfc: string;
  customerName: string;
  collectionDate: string;
  amountCents: number;
  applicationStatus: EstadoAplicacion;
  fiscalStatus: EstadoFiscal;
  conciliationStatus: EstadoConciliacion;
  createdAt: string;
}

export interface ReferenciaComplemento {
  id: string;
  uuid: string;
  status: 'provisional' | 'replaced' | 'rejected' | 'validated';
  note: string | null;
  createdAt: string;
  createdBy: string;
  replacedAt: string | null;
  replacementReason: string | null;
  supersedesId: string | null;
}

export interface AplicacionDetalle {
  id: string;
  cfdiDocumentId: string;
  cfdiUuid: string;
  amountCents: number;
  previousBalanceCents: number;
  resultingBalanceCents: number;
  /** Número de parcialidad de la aplicación (1 = primer pago de la factura). */
  partialityNumber: number;
  status: string;
}

export interface CobroDetalle {
  id: string;
  legalEntityId: string;
  collectionNumber: string;
  customerRfc: string;
  customerName: string;
  collectionDate: string;
  amountCents: number;
  currency: string;
  paymentForm: string | null;
  reference: string | null;
  applicationStatus: EstadoAplicacion;
  fiscalStatus: EstadoFiscal;
  conciliationStatus: EstadoConciliacion;
  aplicaciones: AplicacionDetalle[];
  referencias: ReferenciaComplemento[];
}

function aCentavos(valor: string | number, etiqueta: string): number {
  const texto = String(valor).trim();
  if (!/^\d+(\.\d{1,2})?$/.test(texto) && !/^\d+(\.\d+)?$/.test(texto)) {
    throw new Error(`${etiqueta} no es un importe válido.`);
  }
  const partes = texto.split('.');
  const enteros = Number(partes[0]);
  const decimales = (partes[1] ?? '').padEnd(2, '0');
  if (decimales.length > 2) {
    throw new Error(`${etiqueta} tiene más de dos decimales; el flujo MXN exige centavos.`);
  }
  const centavos = enteros * 100 + Number(decimales);
  if (!Number.isSafeInteger(centavos)) throw new Error(`${etiqueta} excede el rango permitido.`);
  return centavos;
}

export function centavosDesdeDecimal(valor: string | number, etiqueta = 'Importe'): number {
  return aCentavos(valor, etiqueta);
}

export function decimalDesdeCentavos(centavos: number): string {
  const signo = centavos < 0 ? '-' : '';
  const absoluto = Math.abs(Math.trunc(centavos));
  return `${signo}${Math.floor(absoluto / 100)}.${String(absoluto % 100).padStart(2, '0')}`;
}

async function hashContenido(valor: string): Promise<string> {
  const bytes = new TextEncoder().encode(valor);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function listarFacturasElegibles(entrada: {
  organizationId: string;
  legalEntityId: string;
  clienteRfc?: string;
}): Promise<FacturaElegible[]> {
  const sb = getSupabase();
  let query = sb
    .from('cfdi_documents')
    .select('id, uuid, issue_date, receiver_rfc, receiver_name, total_amount, currency, payment_method, sat_status')
    .eq('organization_id', entrada.organizationId)
    .eq('legal_entity_id', entrada.legalEntityId)
    .eq('cfdi_type', 'I')
    .eq('payment_method', 'PPD')
    .eq('currency', 'MXN')
    .order('issue_date', { ascending: true })
    .limit(500);
  if (entrada.clienteRfc) query = query.eq('receiver_rfc', entrada.clienteRfc);
  const { data: cfdis, error } = await query;
  if (error) throw new Error(`Leyendo facturas PPD: ${error.message}`);
  const filas = (cfdis ?? []).filter((c) => !/cancel/i.test(String(c.sat_status ?? '')));
  if (filas.length === 0) return [];

  const ids = filas.map((f) => String(f.id));
  const aplicadoPorFactura = new Map<string, number>();
  const maxParcialidadPorFactura = new Map<string, number>();
  for (let i = 0; i < ids.length; i += 150) {
    const lote = ids.slice(i, i + 150);
    const { data: aplicaciones, error: errApps } = await sb
      .from('payment_applications')
      .select('cfdi_document_id, amount_cents, partiality_number')
      .in('cfdi_document_id', lote)
      .eq('status', 'confirmed');
    if (errApps) throw new Error(`Leyendo aplicaciones confirmadas: ${errApps.message}`);
    for (const a of aplicaciones ?? []) {
      const id = String(a.cfdi_document_id);
      aplicadoPorFactura.set(id, (aplicadoPorFactura.get(id) ?? 0) + Number(a.amount_cents));
      const p = Number(a.partiality_number ?? 0);
      if (Number.isInteger(p) && p > (maxParcialidadPorFactura.get(id) ?? 0)) {
        maxParcialidadPorFactura.set(id, p);
      }
    }
    const creditos = await sb
      .from('credit_applications')
      .select('invoice_cfdi_id,amount_cents')
      .in('invoice_cfdi_id', lote);
    if (creditos.error) throw new Error(`Leyendo notas de crédito: ${creditos.error.message}`);
    for (const a of creditos.data ?? []) {
      const id = String(a.invoice_cfdi_id);
      aplicadoPorFactura.set(id, (aplicadoPorFactura.get(id) ?? 0) + Number(a.amount_cents));
    }
  }
  return filas.map((c) => {
    const id = String(c.id);
    const totalCents = Math.round(Number(c.total_amount) * 100);
    const aplicadoCents = aplicadoPorFactura.get(id) ?? 0;
    return {
      id,
      uuid: String(c.uuid),
      serie: '',
      folio: '',
      clienteRfc: String(c.receiver_rfc),
      clienteNombre: String(c.receiver_name),
      fecha: String(c.issue_date).slice(0, 10),
      moneda: String(c.currency),
      totalCents,
      aplicadoCents,
      saldoCents: totalCents - aplicadoCents,
      siguienteParcialidad: (maxParcialidadPorFactura.get(id) ?? 0) + 1,
    };
  }).filter((f) => f.saldoCents > 0);
}

/**
 * Sugerencia FIFO para distribuir un depósito entre facturas del mismo cliente.
 * Ordena por fecha de emisión (más antigua primero) y por UUID para ser determinista, y aplica
 * el monto a cada saldo hasta agotarlo. No modifica nada: devuelve la selección sugerida.
 */
export function sugerirAplicacionFifo(entrada: {
  montoCents: number;
  facturas: FacturaElegible[];
  /** Facturas ya seleccionadas que no deben re-sugerirse. */
  excluir?: string[];
}): Record<string, number> {
  const monto = Math.max(0, Math.trunc(Number(entrada.montoCents) || 0));
  const excluidas = new Set((entrada.excluir ?? []).map(String));
  const ordenadas = [...entrada.facturas]
    .filter((f) => !excluidas.has(f.id) && f.saldoCents > 0)
    .sort((a, b) => a.fecha.localeCompare(b.fecha) || a.uuid.localeCompare(b.uuid));
  const asignacion: Record<string, number> = {};
  let resto = monto;
  for (const factura of ordenadas) {
    if (resto <= 0) break;
    const aplicar = Math.min(resto, Math.trunc(factura.saldoCents));
    if (aplicar > 0) {
      asignacion[factura.id] = aplicar;
      resto -= aplicar;
    }
  }
  return asignacion;
}

export async function crearCobro(entrada: {
  organizationId: string;
  legalEntityId: string;
  customerRfc: string;
  customerName: string;
  collectionDate: string;
  amountCents: number;
  paymentForm?: string;
  reference?: string;
  idempotencyKey: string;
  aplicaciones: AplicacionPropuesta[];
  bankTransactionId?: string;
}): Promise<{ id: string }> {
  if (!entrada.customerRfc.trim()) throw new Error('Falta el RFC del cliente.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(entrada.collectionDate.trim())) {
    throw new Error('La fecha de cobro no es válida (usa formato AAAA-MM-DD).');
  }
  if (!Number.isSafeInteger(entrada.amountCents) || entrada.amountCents <= 0) {
    throw new Error('El importe del cobro debe ser un entero positivo en centavos.');
  }
  if (entrada.aplicaciones.length === 0) throw new Error('El cobro necesita al menos una factura.');
  const idsVistos = new Set<string>();
  const suma = entrada.aplicaciones.reduce((n, a) => n + a.amountCents, 0);
  if (suma !== entrada.amountCents) throw new Error('La suma aplicada no coincide con el cobro.');
  for (const a of entrada.aplicaciones) {
    if (!a.cfdiDocumentId) throw new Error('Cada aplicación debe referenciar un CFDI.');
    if (idsVistos.has(a.cfdiDocumentId)) {
      throw new Error('La misma factura está repetida en el cobro.');
    }
    idsVistos.add(a.cfdiDocumentId);
    if (!Number.isSafeInteger(a.amountCents) || a.amountCents <= 0) {
      throw new Error('Cada aplicación debe ser mayor a cero.');
    }
    if (!Number.isSafeInteger(a.previousBalanceCents) || !Number.isSafeInteger(a.resultingBalanceCents)) {
      throw new Error('Los saldos de una aplicación no son válidos.');
    }
    if (!Number.isInteger(a.partialityNumber) || a.partialityNumber < 1) {
      throw new Error('El número de parcialidad debe ser un entero mayor o igual a 1.');
    }
    if (a.amountCents > a.previousBalanceCents) throw new Error('Una aplicación excede el saldo disponible.');
    if (a.resultingBalanceCents !== a.previousBalanceCents - a.amountCents) {
      throw new Error('El saldo resultante de una aplicación es inconsistente.');
    }
  }

  const sb = getSupabase();
  const { data: usuario } = await sb.auth.getUser();
  if (!usuario.user) throw new Error('Se requiere sesión para crear el cobro.');
  const huella = await hashContenido(JSON.stringify({
    org: entrada.organizationId,
    entity: entrada.legalEntityId,
    key: entrada.idempotencyKey,
    amount: entrada.amountCents,
    apps: entrada.aplicaciones,
  }));

  const { data: cobro, error: errCobro } = await sb
    .from('payment_collections')
    .insert({
      organization_id: entrada.organizationId,
      legal_entity_id: entrada.legalEntityId,
      customer_rfc: entrada.customerRfc.toUpperCase(),
      customer_name: entrada.customerName,
      collection_date: entrada.collectionDate,
      amount_cents: entrada.amountCents,
      currency: 'MXN',
      payment_form: entrada.paymentForm ?? null,
      reference: entrada.reference ?? null,
      idempotency_key: entrada.idempotencyKey,
      content_hash: huella,
      created_by: usuario.user.id,
    })
    .select('id')
    .single();
  if (errCobro || !cobro) throw new Error(`Creando el cobro: ${errCobro?.message}`);

  const collectionId = String(cobro.id);
  const filas = entrada.aplicaciones.map((a) => ({
    organization_id: entrada.organizationId,
    legal_entity_id: entrada.legalEntityId,
    collection_id: collectionId,
    cfdi_document_id: a.cfdiDocumentId,
    amount_cents: a.amountCents,
    previous_balance_cents: a.previousBalanceCents,
    resulting_balance_cents: a.resultingBalanceCents,
    partiality_number: a.partialityNumber,
    status: 'draft',
    created_by: usuario.user.id,
  }));
  const { error: errApps } = await sb.from('payment_applications').insert(filas);
  if (errApps) {
    await sb.from('payment_collections').update({
      application_status: 'cancelled',
      cancel_reason: `Error al guardar aplicaciones: ${errApps.message}`,
      cancelled_at: new Date().toISOString(),
      cancelled_by: usuario.user.id,
    }).eq('id', collectionId);
    throw new Error(`Guardando aplicaciones: ${errApps.message}`);
  }

  if (entrada.bankTransactionId) {
    const { error: errBanco } = await sb.from('payment_collection_bank_links').insert({
      organization_id: entrada.organizationId,
      legal_entity_id: entrada.legalEntityId,
      collection_id: collectionId,
      bank_transaction_id: entrada.bankTransactionId,
      link_type: 'primary',
      status: 'active',
      linked_by: usuario.user.id,
    });
    if (errBanco) {
      await sb.from('payment_collections').update({
        application_status: 'cancelled',
        cancel_reason: `Error al vincular movimiento bancario: ${errBanco.message}`,
        cancelled_at: new Date().toISOString(),
        cancelled_by: usuario.user.id,
      }).eq('id', collectionId);
      throw new Error(`Vinculando el movimiento bancario: ${errBanco.message}`);
    }
  }

  notificarActualizacionPpdRep({
    organizationId: entrada.organizationId,
    legalEntityId: entrada.legalEntityId,
    collectionId,
    motivo: 'collection_created',
  });

  return { id: collectionId };
}

export async function confirmarCobro(collectionId: string): Promise<void> {
  const { error } = await getSupabase().rpc('confirm_payment_collection', { p_collection_id: collectionId });
  if (error) throw new Error(error.message);
  notificarActualizacionPpdRep({ collectionId, motivo: 'collection_confirmed' });
}

export async function solicitarExcepcion(entrada: {
  organizationId: string;
  legalEntityId: string;
  collectionId: string;
  exceptionType: TipoExcepcion;
  reason: string;
  evidence?: Record<string, unknown>;
  applicationId?: string;
}): Promise<{ id: string }> {
  const sb = getSupabase();
  const { data: usuario } = await sb.auth.getUser();
  if (!usuario.user) throw new Error('Se requiere sesión.');
  const { data, error } = await sb.from('payment_exceptions').insert({
    organization_id: entrada.organizationId,
    legal_entity_id: entrada.legalEntityId,
    collection_id: entrada.collectionId,
    application_id: entrada.applicationId ?? null,
    exception_type: entrada.exceptionType,
    status: 'requested',
    reason: entrada.reason,
    evidence: entrada.evidence ?? {},
    requested_by: usuario.user.id,
  }).select('id').single();
  if (error || !data) throw new Error(`Solicitando excepción: ${error?.message}`);
  return { id: String(data.id) };
}

export async function autorizarExcepcion(exceptionId: string, aprobar: boolean, resolucion?: string): Promise<void> {
  const { error } = await getSupabase().rpc('authorize_payment_exception', {
    p_exception_id: exceptionId,
    p_approve: aprobar,
    p_resolution: resolucion ?? null,
  });
  if (error) throw new Error(error.message);
}

export async function listarCobros(entrada: {
  organizationId: string;
  legalEntityId: string;
  limite?: number;
}): Promise<CobroListado[]> {
  const { data, error } = await getSupabase()
    .from('payment_collections')
    .select('id, collection_number, customer_rfc, customer_name, collection_date, amount_cents, application_status, fiscal_status, conciliation_status, created_at')
    .eq('organization_id', entrada.organizationId)
    .eq('legal_entity_id', entrada.legalEntityId)
    .eq('collection_kind', 'PPD')
    .order('collection_date', { ascending: false })
    .limit(entrada.limite ?? 100);
  if (error) throw new Error(`Leyendo cobros: ${error.message}`);
  return (data ?? []).map((c) => ({
    id: String(c.id),
    collectionNumber: String(c.collection_number),
    customerRfc: String(c.customer_rfc),
    customerName: String(c.customer_name),
    collectionDate: String(c.collection_date).slice(0, 10),
    amountCents: Number(c.amount_cents),
    applicationStatus: String(c.application_status) as EstadoAplicacion,
    fiscalStatus: String(c.fiscal_status) as EstadoFiscal,
    conciliationStatus: String(c.conciliation_status) as EstadoConciliacion,
    createdAt: String(c.created_at),
  }));
}

export async function obtenerCobroDetalle(collectionId: string, organizationId?: string): Promise<CobroDetalle> {
  const sb = getSupabase();
  let query = sb
    .from('payment_collections')
    .select('id, legal_entity_id, collection_number, customer_rfc, customer_name, collection_date, amount_cents, currency, payment_form, reference, application_status, fiscal_status, conciliation_status')
    .eq('id', collectionId);
  if(organizationId)query=query.eq('organization_id',organizationId);
  const {data:c,error}=await query.single();
  if (error || !c) throw new Error(`Leyendo cobro: ${error?.message ?? 'no encontrado'}`);

  const { data: apps, error: errApps } = await sb
    .from('payment_applications')
    .select('id, cfdi_document_id, amount_cents, previous_balance_cents, resulting_balance_cents, partiality_number, status')
    .eq('collection_id', collectionId)
    .order('created_at');
  if (errApps) throw new Error(`Leyendo aplicaciones: ${errApps.message}`);

  const ids = (apps ?? []).map((a) => String(a.cfdi_document_id));
  const uuidPorId = new Map<string, string>();
  if (ids.length > 0) {
    const { data: cfdis } = await sb.from('cfdi_documents').select('id, uuid').in('id', ids);
    for (const f of cfdis ?? []) uuidPorId.set(String(f.id), String(f.uuid));
  }

  const { data: refs, error: errRefs } = await sb
    .from('payment_complement_references')
    .select('id, uuid, status, note, created_at, created_by, replaced_at, replacement_reason, supersedes_id')
    .eq('collection_id', collectionId)
    .order('created_at', { ascending: false });
  if (errRefs) throw new Error(`Leyendo referencias: ${errRefs.message}`);

  return {
    id: String(c.id),
    legalEntityId: String(c.legal_entity_id),
    collectionNumber: String(c.collection_number),
    customerRfc: String(c.customer_rfc),
    customerName: String(c.customer_name),
    collectionDate: String(c.collection_date).slice(0, 10),
    amountCents: Number(c.amount_cents),
    currency: String(c.currency),
    paymentForm: c.payment_form === null ? null : String(c.payment_form),
    reference: c.reference === null ? null : String(c.reference),
    applicationStatus: String(c.application_status) as EstadoAplicacion,
    fiscalStatus: String(c.fiscal_status) as EstadoFiscal,
    conciliationStatus: String(c.conciliation_status) as EstadoConciliacion,
    aplicaciones: (apps ?? []).map((a) => ({
      id: String(a.id),
      cfdiDocumentId: String(a.cfdi_document_id),
      cfdiUuid: uuidPorId.get(String(a.cfdi_document_id)) ?? '',
      amountCents: Number(a.amount_cents),
      previousBalanceCents: Number(a.previous_balance_cents),
      resultingBalanceCents: Number(a.resulting_balance_cents),
      partialityNumber: Number(a.partiality_number ?? 1),
      status: String(a.status),
    })),
    referencias: (refs ?? []).map((r) => ({
      id: String(r.id),
      uuid: String(r.uuid),
      status: String(r.status) as ReferenciaComplemento['status'],
      note: r.note === null ? null : String(r.note),
      createdAt: String(r.created_at),
      createdBy: String(r.created_by),
      replacedAt: r.replaced_at === null ? null : String(r.replaced_at),
      replacementReason: r.replacement_reason === null ? null : String(r.replacement_reason),
      supersedesId: r.supersedes_id === null ? null : String(r.supersedes_id),
    })),
  };
}

export async function registrarReferenciaProvisional(entrada: {
  collectionId: string;
  uuid: string;
  note?: string;
  replacementReason?: string;
}): Promise<{ id: string; status: string; idempotent: boolean }> {
  const { data, error } = await getSupabase().rpc('register_payment_complement_reference', {
    p_collection_id: entrada.collectionId,
    p_uuid: entrada.uuid,
    p_note: entrada.note ?? null,
    p_replacement_reason: entrada.replacementReason ?? null,
  });
  if (error) throw new Error(error.message);
  const r = data as { id?: string; status?: string; idempotent?: boolean };
  notificarActualizacionPpdRep({ collectionId: entrada.collectionId, motivo: 'reference_registered' });
  return { id: String(r.id), status: String(r.status), idempotent: Boolean(r.idempotent) };
}
