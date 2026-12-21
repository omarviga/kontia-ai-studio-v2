// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Anticipos de cliente y movimientos bancarios cobrables
 * ---------------------------------------------------------------------------
 * Un depósito puede ser mayor que la suma aplicada a facturas. El REP debe sumar exactamente lo
 * aplicado; el excedente es saldo a favor del cliente (anticipo), no un importe fiscal.
 *
 * Reglas:
 *  · El cobro (payment_collections.amount_cents) se registra por el importe aplicado.
 *  · El anticipo se guarda aparte, ligado al mismo movimiento bancario, en customer_advances.
 *  · Estados: pending (creado, cobro sin confirmar) → available (cobro confirmado) →
 *    applied (aplicado a facturas futuras) · cancelled (con motivo).
 *  · Un anticipo por movimiento bancario (unique); reintentar es idempotente.
 *
 * La interfaz de anticipos necesita la migración 0109. Si la tabla no existe, el servicio lanza
 * un error con la instrucción exacta en lugar de fallar de forma opaca.
 */
import { getSupabase } from '@/kontia/lib/supabase';

export type EstadoAnticipo = 'pending' | 'available' | 'applied' | 'cancelled';

export interface MovimientoCobrable {
  id: string;
  fecha: string;
  amountCents: number;
  descripcion: string;
  referencia: string | null;
  cuenta: string | null;
}

export interface AnticipoCliente {
  id: string;
  customerRfc: string;
  customerName: string;
  amountCents: number;
  appliedCents: number;
  status: EstadoAnticipo;
  bankTransactionId: string;
  collectionId: string | null;
  createdAt: string;
}

export interface DiferenciaCobro {
  diferenciaCents: number;
  errores: string[];
}

export interface ValidacionCobroConMovimiento {
  ok: boolean;
  errores: string[];
  diferenciaCents: number;
  requiereAnticipo: boolean;
}

const centavos = (valor: unknown): number => {
  const n = Number(valor);
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
};
const entero = (valor: unknown): number => {
  const n = Number(valor);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
};

/** Diferencia entre el depósito bancario y lo aplicado a facturas. */
export function calcularDiferenciaCobro(entrada: {
  depositoCents: number;
  aplicadoCents: number;
}): DiferenciaCobro {
  const deposito = entero(entrada.depositoCents);
  const aplicado = entero(entrada.aplicadoCents);
  const errores: string[] = [];
  if (deposito <= 0) errores.push('El depósito debe ser mayor a cero.');
  if (aplicado < 0) errores.push('El importe aplicado no puede ser negativo.');
  if (aplicado > deposito) errores.push('La suma aplicada excede el depósito del cliente.');
  return { diferenciaCents: Math.max(0, deposito - aplicado), errores };
}

/**
 * Reglas compartidas por la UI y los candados: un cobro con movimiento bancario puede registrarse
 * si lo aplicado no excede el depósito y, cuando sobra dinero, el contador acepta registrarlo como
 * anticipo (lo que exige la migración 0109).
 */
export function validarCobroConMovimiento(entrada: {
  movimientoCents: number | null;
  aplicadoCents: number;
  aceptaAnticipo: boolean;
  anticipoDisponible: boolean;
}): ValidacionCobroConMovimiento {
  const errores: string[] = [];
  const aplicado = entero(entrada.aplicadoCents);
  if (entrada.movimientoCents === null) {
    return { ok: aplicado > 0, errores: aplicado > 0 ? [] : ['No hay facturas seleccionadas.'], diferenciaCents: 0, requiereAnticipo: false };
  }
  const movimiento = entero(entrada.movimientoCents);
  const diferencia = calcularDiferenciaCobro({ depositoCents: movimiento, aplicadoCents: aplicado });
  errores.push(...diferencia.errores);
  const requiereAnticipo = diferencia.diferenciaCents > 0 && diferencia.errores.length === 0;
  if (requiereAnticipo) {
    if (!entrada.aceptaAnticipo) {
      errores.push('El depósito excede lo aplicado: acepta registrar la diferencia como anticipo de cliente.');
    } else if (!entrada.anticipoDisponible) {
      errores.push('El anticipo requiere la migración 0109 (npm run db:push) antes de registrarse.');
    }
  }
  return { ok: errores.length === 0, errores, diferenciaCents: diferencia.diferenciaCents, requiereAnticipo };
}

/** Mapea una fila de bank_transactions a un movimiento cobrable; descarta lo que no aplica. */
export function mapearMovimientoCobrable(fila: Record<string, unknown>): MovimientoCobrable | null {
  const id = String(fila.id ?? '');
  const tipo = String(fila.transaction_type ?? '').toLowerCase();
  const estado = String(fila.status ?? '').toLowerCase();
  const monto = centavos(fila.amount);
  if (!id || tipo !== 'credit' || estado !== 'pending' || monto <= 0) return null;
  return {
    id,
    fecha: String(fila.transaction_date ?? '').slice(0, 10),
    amountCents: monto,
    descripcion: String(fila.description ?? '').trim() || 'Depósito sin descripción',
    referencia: fila.reference === null || fila.reference === undefined ? null : String(fila.reference),
    cuenta: fila.bank_account_id === null || fila.bank_account_id === undefined ? null : String(fila.bank_account_id),
  };
}

/** Detecta el error de tabla ausente para dar la instrucción de migración. */
export function esFaltaMigracionAnticipos(mensaje: string): boolean {
  const texto = String(mensaje ?? '');
  return /customer_advances/i.test(texto) && /(does not exist|no existe|PGRST205|42P01)/i.test(texto);
}

export function mensajeErrorAnticipos(mensaje: string): string {
  return esFaltaMigracionAnticipos(mensaje)
    ? 'Los anticipos de cliente requieren la migración 0109. Aplica npm run db:push y vuelve a intentar.'
    : mensaje;
}

/** Movimientos de crédito pendientes que aún no están vinculados a un cobro activo. */
export async function listarMovimientosCobrables(entrada: {
  organizationId: string;
  legalEntityId: string;
}): Promise<MovimientoCobrable[]> {
  const sb = getSupabase();
  const { data, error } = await sb
    .from('bank_transactions')
    .select('id, transaction_date, amount, transaction_type, status, description, reference, bank_account_id')
    .eq('organization_id', entrada.organizationId)
    .eq('legal_entity_id', entrada.legalEntityId)
    .eq('transaction_type', 'credit')
    .eq('status', 'pending')
    .order('transaction_date', { ascending: false })
    .limit(200);
  if (error) throw new Error('Leyendo movimientos bancarios: ' + error.message);
  const movimientos = (data ?? [])
    .map((fila) => mapearMovimientoCobrable(fila as Record<string, unknown>))
    .filter((m): m is MovimientoCobrable => m !== null);
  if (movimientos.length === 0) return [];

  const { data: vinculos } = await sb
    .from('payment_collection_bank_links')
    .select('bank_transaction_id')
    .eq('organization_id', entrada.organizationId)
    .eq('legal_entity_id', entrada.legalEntityId)
    .eq('status', 'active')
    .in('bank_transaction_id', movimientos.map((m) => m.id));
  const ocupados = new Set((vinculos ?? []).map((v) => String(v.bank_transaction_id)));
  return movimientos.filter((m) => !ocupados.has(m.id));
}

/** Registra el anticipo de la diferencia antes de confirmar el cobro (estado pending). */
export async function registrarAnticipoPendiente(entrada: {
  organizationId: string;
  legalEntityId: string;
  customerRfc: string;
  customerName: string;
  amountCents: number;
  bankTransactionId: string;
  collectionId?: string | null;
  notes?: string;
}): Promise<AnticipoCliente> {
  if (entrada.amountCents <= 0) throw new Error('El anticipo debe ser mayor a cero.');
  const sb = getSupabase();
  const { data: usuario } = await sb.auth.getUser();
  if (!usuario.user) throw new Error('Se requiere sesión para registrar el anticipo.');
  const { data, error } = await sb
    .from('customer_advances')
    .insert({
      organization_id: entrada.organizationId,
      legal_entity_id: entrada.legalEntityId,
      customer_rfc: entrada.customerRfc.toUpperCase(),
      customer_name: entrada.customerName,
      amount_cents: entrada.amountCents,
      status: 'pending',
      bank_transaction_id: entrada.bankTransactionId,
      collection_id: entrada.collectionId ?? null,
      notes: entrada.notes ?? null,
      created_by: usuario.user.id,
    })
    .select('*')
    .single();
  if (error) {
    if (esFaltaMigracionAnticipos(error.message)) {
      throw new Error(mensajeErrorAnticipos(error.message));
    }
    if (/duplicate|unique|23505/i.test(error.message)) {
      const existente = await obtenerAnticipoPorMovimiento(entrada);
      if (existente) return existente;
    }
    throw new Error('Registrando el anticipo: ' + error.message);
  }
  return mapearAnticipo(data as Record<string, unknown>);
}

async function obtenerAnticipoPorMovimiento(entrada: {
  legalEntityId: string;
  bankTransactionId: string;
}): Promise<AnticipoCliente | null> {
  const sb = getSupabase();
  const { data } = await sb
    .from('customer_advances')
    .select('*')
    .eq('legal_entity_id', entrada.legalEntityId)
    .eq('bank_transaction_id', entrada.bankTransactionId)
    .maybeSingle();
  return data ? mapearAnticipo(data as Record<string, unknown>) : null;
}

/** Anticipo por id dentro de la organización. */
export async function obtenerAnticipoPorId(entrada: {
  organizationId: string;
  advanceId: string;
}): Promise<AnticipoCliente | null> {
  const sb = getSupabase();
  const { data, error } = await sb
    .from('customer_advances')
    .select('*')
    .eq('organization_id', entrada.organizationId)
    .eq('id', entrada.advanceId)
    .maybeSingle();
  if (error) throw new Error('Leyendo el anticipo: ' + error.message);
  return data ? mapearAnticipo(data as Record<string, unknown>) : null;
}

/** Cancela un anticipo disponible (o pendiente) por corrección del cobro. */
export async function cancelarAnticipoDisponible(advanceId: string, motivo: string): Promise<void> {
  const sb = getSupabase();
  const { error } = await sb
    .from('customer_advances')
    .update({
      status: 'cancelled',
      cancelled_at: new Date().toISOString(),
      cancel_reason: motivo || 'Cancelado por corrección del cobro',
      updated_at: new Date().toISOString(),
    })
    .eq('id', advanceId)
    .in('status', ['pending', 'available']);
  if (error) throw new Error('Cancelando el anticipo: ' + error.message);
}

/** Asocia el anticipo al cobro creado. */
export async function vincularAnticipoACobro(anticipoId: string, collectionId: string): Promise<void> {
  const sb = getSupabase();
  const { error } = await sb.from('customer_advances').update({ collection_id: collectionId }).eq('id', anticipoId);
  if (error) throw new Error('Vinculando el anticipo al cobro: ' + error.message);
}

export async function activarAnticipo(anticipoId: string): Promise<void> {
  const sb = getSupabase();
  const { error } = await sb
    .from('customer_advances')
    .update({ status: 'available', confirmed_at: new Date().toISOString(), updated_at: new Date().toISOString() })
    .eq('id', anticipoId)
    .eq('status', 'pending');
  if (error) throw new Error('Activando el anticipo: ' + error.message);
}

export async function cancelarAnticipo(anticipoId: string, motivo: string): Promise<void> {
  const sb = getSupabase();
  const { error } = await sb
    .from('customer_advances')
    .update({
      status: 'cancelled',
      cancelled_at: new Date().toISOString(),
      cancel_reason: motivo || 'Cobro no confirmado',
      updated_at: new Date().toISOString(),
    })
    .eq('id', anticipoId)
    .eq('status', 'pending');
  if (error) throw new Error('Cancelando el anticipo: ' + error.message);
}

/** Anticipo ligado a un cobro (o null si no hay, incluida la tabla ausente). */
export async function obtenerAnticipoDeCobro(entrada: {
  organizationId: string;
  collectionId: string;
}): Promise<AnticipoCliente | null> {
  const sb = getSupabase();
  const { data, error } = await sb
    .from('customer_advances')
    .select('*')
    .eq('organization_id', entrada.organizationId)
    .eq('collection_id', entrada.collectionId)
    .maybeSingle();
  if (error) {
    if (esFaltaMigracionAnticipos(error.message)) return null;
    throw new Error('Leyendo el anticipo del cobro: ' + error.message);
  }
  return data ? mapearAnticipo(data as Record<string, unknown>) : null;
}

export async function listarAnticipos(entrada: {
  organizationId: string;
  legalEntityId: string;
  customerRfc?: string;
}): Promise<AnticipoCliente[]> {
  const sb = getSupabase();
  let query = sb
    .from('customer_advances')
    .select('*')
    .eq('organization_id', entrada.organizationId)
    .eq('legal_entity_id', entrada.legalEntityId)
    .in('status', ['pending', 'available'])
    .order('created_at', { ascending: false });
  if (entrada.customerRfc) query = query.eq('customer_rfc', entrada.customerRfc.toUpperCase());
  const { data, error } = await query;
  if (error) {
    if (esFaltaMigracionAnticipos(error.message)) throw new Error(mensajeErrorAnticipos(error.message));
    throw new Error('Leyendo anticipos: ' + error.message);
  }
  return (data ?? []).map((fila) => mapearAnticipo(fila as Record<string, unknown>));
}

function mapearAnticipo(fila: Record<string, unknown>): AnticipoCliente {
  return {
    id: String(fila.id),
    customerRfc: String(fila.customer_rfc),
    customerName: String(fila.customer_name),
    amountCents: entero(fila.amount_cents),
    appliedCents: entero(fila.applied_cents),
    status: String(fila.status) as EstadoAnticipo,
    bankTransactionId: String(fila.bank_transaction_id),
    collectionId: fila.collection_id === null || fila.collection_id === undefined ? null : String(fila.collection_id),
    createdAt: String(fila.created_at),
  };
}
