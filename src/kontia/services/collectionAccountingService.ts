// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Póliza del cobro PPD con anticipo
 * ---------------------------------------------------------------------------
 * Cuando un cobro tiene anticipo, la póliza correcta es UNA sola:
 *
 *   Debe  Bancos            (importe aplicado + anticipo = depósito total)
 *   Haber Clientes          (importe aplicado)
 *   Haber Anticipos clientes (anticipo)
 *
 * Se reutiliza `save_accounting_proposal`: la póliza nace como **propuesta borrador** y el
 * contador la aprueba (`approve_accounting_proposal`), que crea el asiento posteado. KONTIA no
 * postea solo: una póliza sin revisión humana es un mal asiento esperando a pasar inadvertido.
 *
 * Las cuentas se eligen explícitamente en la UI a partir del catálogo de la entidad; aquí no se
 * adivinan ni se crean cuentas.
 */
import { getSupabase } from '@/kontia/lib/supabase';

export interface LineaPropuestaCobro {
  account_id: string;
  concept: string;
  debit: string;
  credit: string;
}

export interface CuentaPoliza {
  id: string;
  code: string;
  name: string;
  type: 'asset' | 'liability' | 'equity' | 'revenue' | 'cost' | 'expense';
}

export interface PropuestaCobro {
  id: string;
  status: 'draft' | 'posted';
  journalEntryId: string | null;
  lines: LineaPropuestaCobro[];
}

const dinero = (centavos: number): string => (Math.trunc(centavos) / 100).toFixed(2);
const entero = (v: unknown): number => (Number.isFinite(Number(v)) ? Math.trunc(Number(v)) : 0);

/** Construye las partidas equilibradas de la póliza del cobro (puro y testeable). */
export function construirLineasPropuestaCobro(entrada: {
  importeAplicadoCents: number;
  anticipoCents: number;
  bancoAccountId: string;
  clienteAccountId: string;
  anticipoAccountId: string | null;
  folio?: string;
}): LineaPropuestaCobro[] {
  const aplicado = entero(entrada.importeAplicadoCents);
  const anticipo = entero(entrada.anticipoCents);
  if (aplicado <= 0) throw new Error('El importe aplicado debe ser mayor a cero.');
  if (anticipo < 0) throw new Error('El anticipo no puede ser negativo.');
  if (!entrada.bancoAccountId) throw new Error('Selecciona la cuenta de bancos.');
  if (!entrada.clienteAccountId) throw new Error('Selecciona la cuenta de clientes.');
  if (anticipo > 0 && !entrada.anticipoAccountId) throw new Error('Selecciona la cuenta de anticipos de clientes.');
  const cuentas = [entrada.bancoAccountId, entrada.clienteAccountId, entrada.anticipoAccountId].filter(Boolean);
  if (new Set(cuentas).size !== cuentas.length) throw new Error('Las cuentas de la póliza deben ser distintas.');
  const totalBanco = aplicado + anticipo;
  const folio = entrada.folio ? ` (${entrada.folio})` : '';
  const lineas: LineaPropuestaCobro[] = [
    { account_id: entrada.bancoAccountId, concept: `Cobro PPD${folio} · depósito`, debit: dinero(totalBanco), credit: '0.00' },
    { account_id: entrada.clienteAccountId, concept: `Cobro PPD${folio} · aplicación a facturas`, debit: '0.00', credit: dinero(aplicado) },
  ];
  if (anticipo > 0) {
    lineas.push({
      account_id: entrada.anticipoAccountId as string,
      concept: `Cobro PPD${folio} · anticipo de cliente`,
      debit: '0.00',
      credit: dinero(anticipo),
    });
  }
  const debe = lineas.reduce((n, l) => n + Math.round(Number(l.debit) * 100), 0);
  const haber = lineas.reduce((n, l) => n + Math.round(Number(l.credit) * 100), 0);
  if (debe !== haber) throw new Error('La póliza no cuadra: Debe y Haber deben ser iguales.');
  return lineas;
}

/** Cuentas del catálogo de la entidad para armar la póliza. */
export async function listarCuentasPoliza(entrada: {
  organizationId: string;
  legalEntityId: string;
}): Promise<CuentaPoliza[]> {
  const sb = getSupabase();
  const { data, error } = await sb
    .from('chart_of_accounts')
    .select('id, account_code, account_name, account_type')
    .eq('organization_id', entrada.organizationId)
    .eq('legal_entity_id', entrada.legalEntityId)
    .eq('is_active', true)
    .in('account_type', ['asset', 'liability'])
    .order('account_code')	
    .limit(500);
  if (error) throw new Error('Leyendo el catálogo contable: ' + error.message);
  return (data ?? []).map((fila) => ({
    id: String(fila.id),
    code: String(fila.account_code),
    name: String(fila.account_name),
    type: String(fila.account_type) as CuentaPoliza['type'],
  }));
}

/** Crea (idempotente) la propuesta de póliza del cobro. */
export async function prepararPropuestaCobro(entrada: {
  organizationId: string;
  legalEntityId: string;
  collectionId: string;
  collectionNumber: string;
  collectionDate: string;
  importeAplicadoCents: number;
  anticipoCents: number;
  bancoAccountId: string;
  clienteAccountId: string;
  anticipoAccountId: string | null;
}): Promise<{ proposalId: string }> {
  const lineas = construirLineasPropuestaCobro({
    importeAplicadoCents: entrada.importeAplicadoCents,
    anticipoCents: entrada.anticipoCents,
    bancoAccountId: entrada.bancoAccountId,
    clienteAccountId: entrada.clienteAccountId,
    anticipoAccountId: entrada.anticipoAccountId,
    folio: entrada.collectionNumber,
  });
  const clave = `ppd-${entrada.collectionId}`;
  const concepto =
    'Cobro PPD ' + entrada.collectionNumber +
    (entrada.anticipoCents > 0 ? ' · incluye anticipo de cliente' : '');
  // El servidor arma las partidas y las guarda bajo la clave canónica 'collection:<id>' para que
  // el guard contable reclame 'bank:<movimiento>' al aprobarla. La validación previa de líneas
  // queda para dar errores claros antes de tocar la base.
  const sb = getSupabase();
  const { data, error } = await sb.rpc('prepare_collection_proposal', {
    p_collection: entrada.collectionId,
    p_bank_account: entrada.bancoAccountId,
    p_customer_account: entrada.clienteAccountId,
    p_advance_account: entrada.anticipoCents > 0 ? entrada.anticipoAccountId : null,
  });
  if (error) {
    if (/prepare_collection_proposal/i.test(error.message) && /(PGRST202|does not exist|no existe|schema cache)/i.test(error.message)) {
      throw new Error('Falta la migración 0111: aplica npm run db:push para consolidar la póliza del cobro.');
    }
    throw new Error('Preparando la póliza del cobro: ' + error.message);
  }
  const fila = (data ?? {}) as Record<string, unknown>;
  return { proposalId: String(fila.proposal_id ?? '') };
}

/** Propuesta de póliza del cobro, si ya existe. */
export async function obtenerPropuestaCobro(entrada: {
  organizationId: string;
  collectionId: string;
}): Promise<PropuestaCobro | null> {
  const sb = getSupabase();
  const leer = async (sourceKey: string) => {
    const { data, error } = await sb
      .from('accounting_proposals')
      .select('id, status, journal_entry_id, lines')
      .eq('organization_id', entrada.organizationId)
      .eq('source_key', sourceKey)
      .maybeSingle();
    if (error) throw new Error('Leyendo la póliza del cobro: ' + error.message);
    return data;
  };
  // Clave canónica (0111) y compatibilidad con propuestas creadas antes bajo manual:ppd-…
  const data = (await leer(`collection:${entrada.collectionId}`)) ?? (await leer(`manual:ppd-${entrada.collectionId}`));
  if (!data) return null;
  return {
    id: String(data.id),
    status: String(data.status) as 'draft' | 'posted',
    journalEntryId: data.journal_entry_id === null || data.journal_entry_id === undefined ? null : String(data.journal_entry_id),
    lines: (Array.isArray(data.lines) ? data.lines : []) as LineaPropuestaCobro[],
  };
}

/** Cancela la propuesta en borrador (RPC 0111). Falla si ya está contabilizada. */
export async function cancelarPropuestaBorrador(entrada: {
  collectionId: string;
  motivo: string;
}): Promise<boolean> {
  const sb = getSupabase();
  const { data, error } = await sb.rpc('cancel_collection_proposal', {
    p_collection: entrada.collectionId,
    p_reason: entrada.motivo,
  });
  if (error) {
    if (/cancel_collection_proposal/i.test(error.message) && /(PGRST202|does not exist|no existe|schema cache)/i.test(error.message)) {
      throw new Error('Falta la migración 0111: aplica npm run db:push para cancelar propuestas.');
    }
    throw new Error('Cancelando la propuesta del cobro: ' + error.message);
  }
  return Boolean(data);
}

/** Cuentas inferidas de las partidas de una propuesta (para corregir sólo el anticipo). */
export function cuentasDesdePropuesta(lines: LineaPropuestaCobro[]): {
  banco: string | null;
  cliente: string | null;
  anticipo: string | null;
} {
  const banco = lines.find((l) => Number(l.debit) > 0)?.account_id ?? null;
  const creditos = lines.filter((l) => Number(l.credit) > 0);
  const anticipo = creditos.find((l) => /anticipo/i.test(l.concept))?.account_id ?? null;
  const cliente = creditos.find((l) => l.account_id !== anticipo)?.account_id ?? null;
  return { banco, cliente, anticipo };
}

/** Aprueba la propuesta: crea el asiento posteado (control contable humano). */
export async function aprobarPropuestaCobro(proposalId: string): Promise<void> {
  const sb = getSupabase();
  const { error } = await sb.rpc('approve_accounting_proposal', { p_id: proposalId });
  if (error) throw new Error('Aprobando la póliza: ' + error.message);
}
