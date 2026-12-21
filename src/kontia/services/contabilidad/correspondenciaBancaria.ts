/**
 * KONTIA — Correspondencia bancaria-contable
 * ---------------------------------------------------------------------------
 * Servicio sobre `bank_account_links` (migración 0169) y las RPC transaccionales (0170).
 * La atomicidad, el CAS y la integridad viven en la base; aquí sólo se orquesta y se mapean errores.
 */
import { getSupabase } from '@/kontia/lib/supabase';

export interface VinculoBancario {
  id: string;
  bankAccountId: string;
  accountId: string;
  currency: string;
  validFrom: string;
  validTo: string | null;
  bankName?: string;
  accountCode?: string;
  accountName?: string;
}

export interface CuentaBancariaSinVinculo {
  id: string;
  bankName: string;
  accountNumber: string;
  currency: string;
}

/** Vincula (o cambia) la cuenta contable de una cuenta bancaria. Atómico en la base. */
export async function vincularCuentaBancaria(input: {
  organizationId: string;
  legalEntityId: string;
  bankAccountId: string;
  accountId: string;
  motivo?: string;
  expectedLinkId?: string;
}): Promise<{ id: string; yaVinculado: boolean }> {
  const sb = getSupabase();
  const { data, error } = await sb.rpc('vincular_cuenta_bancaria', {
    p_organization_id: input.organizationId,
    p_legal_entity_id: input.legalEntityId,
    p_bank_account_id: input.bankAccountId,
    p_account_id: input.accountId,
    p_motivo: input.motivo ?? null,
    p_expected_link_id: input.expectedLinkId ?? null,
  });
  if (error) throw new Error(error.message);
  const res = data as { id: string; ya_vinculado: boolean };
  return { id: res.id, yaVinculado: res.ya_vinculado };
}

/** Cierra la correspondencia vigente de una cuenta bancaria (no la elimina). */
export async function desvincularCuentaBancaria(input: {
  organizationId: string;
  legalEntityId: string;
  bankAccountId: string;
  expectedLinkId?: string;
}): Promise<{ id: string }> {
  const sb = getSupabase();
  const { data, error } = await sb.rpc('desvincular_cuenta_bancaria', {
    p_organization_id: input.organizationId,
    p_legal_entity_id: input.legalEntityId,
    p_bank_account_id: input.bankAccountId,
    p_expected_link_id: input.expectedLinkId ?? null,
  });
  if (error) throw new Error(error.message);
  return data as { id: string };
}

/** Correspondencia vigente de una entidad legal (vínculos con valid_to = null). */
export async function correspondenciaActiva(legalEntityId: string): Promise<VinculoBancario[]> {
  const sb = getSupabase();
  const { data: links, error } = await sb
    .from('bank_account_links')
    .select('id, bank_account_id, account_id, currency, valid_from, valid_to')
    .eq('legal_entity_id', legalEntityId)
    .is('valid_to', null);
  if (error) throw new Error(`Leyendo correspondencia: ${error.message}`);

  const bancos = [...new Set((links ?? []).map((l) => String(l.bank_account_id)))];
  const cuentas = [...new Set((links ?? []).map((l) => String(l.account_id)))];
  const [bancosRes, cuentasRes] = await Promise.all([
    bancos.length ? sb.from('bank_accounts').select('id, bank_name, account_number').in('id', bancos) : { data: [] as Array<Record<string, unknown>>, error: null },
    cuentas.length ? sb.from('chart_of_accounts').select('id, account_code, account_name').in('id', cuentas) : { data: [] as Array<Record<string, unknown>>, error: null },
  ]);
  const bancoPorId = new Map<string, string>();
  const cuentaPorId = new Map<string, { code: string; name: string }>();
  for (const b of bancosRes.data ?? []) bancoPorId.set(String(b.id), String(b.bank_name ?? ''));
  for (const c of cuentasRes.data ?? []) cuentaPorId.set(String(c.id), { code: String(c.account_code ?? ''), name: String(c.account_name ?? '') });

  return (links ?? []).map((l) => ({
    id: String(l.id),
    bankAccountId: String(l.bank_account_id),
    accountId: String(l.account_id),
    currency: String(l.currency),
    validFrom: String(l.valid_from),
    validTo: l.valid_to ? String(l.valid_to) : null,
    bankName: bancoPorId.get(String(l.bank_account_id)) ?? '',
    accountCode: cuentaPorId.get(String(l.account_id))?.code ?? '',
    accountName: cuentaPorId.get(String(l.account_id))?.name ?? '',
  }));
}

/** Cuentas bancarias de una entidad legal sin correspondencia vigente. */
export async function cuentasSinCorrespondencia(legalEntityId: string): Promise<CuentaBancariaSinVinculo[]> {
  const sb = getSupabase();
  const [{ data: bancos, error: errorBancos }, { data: links, error: errorLinks }] = await Promise.all([
    sb.from('bank_accounts').select('id, bank_name, account_number, currency').eq('legal_entity_id', legalEntityId).eq('is_active', true),
    sb.from('bank_account_links').select('bank_account_id').eq('legal_entity_id', legalEntityId).is('valid_to', null),
  ]);
  if (errorBancos) throw new Error(`Leyendo cuentas bancarias: ${errorBancos.message}`);
  if (errorLinks) throw new Error(`Leyendo vínculos: ${errorLinks.message}`);
  const vinculados = new Set((links ?? []).map((l) => String(l.bank_account_id)));
  return (bancos ?? [])
    .filter((b) => !vinculados.has(String(b.id)))
    .map((b) => ({
      id: String(b.id),
      bankName: String(b.bank_name),
      accountNumber: String(b.account_number),
      currency: String(b.currency),
    }));
}
