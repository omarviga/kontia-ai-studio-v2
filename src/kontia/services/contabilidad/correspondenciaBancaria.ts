/**
 * KONTIA — Correspondencia bancaria-contable
 * ---------------------------------------------------------------------------
 * Servicio sobre `bank_account_links` (migración 0169) y las RPC transaccionales (0170).
 * La atomicidad, el CAS y la integridad viven en la base; aquí sólo se orquesta y se mapean errores.
 */
import { getSupabase } from '@/kontia/lib/supabase';
import { CATALOGO_SEMILLA } from './catalogoSemilla';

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

export interface CuentaActivoBanco {
  id: string;
  code: string;
  name: string;
  type: string;
  satGroupingCode: string | null;
  esBanco: boolean;
}

export interface CatalogoActivoResult {
  cuentas: CuentaActivoBanco[];
  inactivasCount: number;
}

function esTipoActivo(accountType: unknown): boolean {
  const norm = String(accountType ?? '').trim().toLowerCase();
  return norm === 'asset' || norm === 'activo';
}

function esCuentaDeBancos(row: {
  account_code?: unknown;
  account_name?: unknown;
  sat_grouping_code?: unknown;
}): boolean {
  const sat = String(row.sat_grouping_code ?? '').trim();
  const code = String(row.account_code ?? '').trim();
  const name = String(row.account_name ?? '').trim();
  return (
    sat.startsWith('102') ||
    code.startsWith('102') ||
    code.startsWith('112') ||
    /bancos?/i.test(name)
  );
}

/**
 * Lista las cuentas contables de activo de la entidad (incluyendo filas con `is_active` null
 * y priorizando cuentas de Bancos / agrupador SAT 102.01).
 */
export async function listarCuentasActivoCatalogo(
  organizationId: string,
  legalEntityId: string,
): Promise<CatalogoActivoResult> {
  const sb = getSupabase();
  const { data, error } = await sb
    .from('chart_of_accounts')
    .select('id, account_code, account_name, account_type, sat_grouping_code, is_active')
    .eq('organization_id', organizationId)
    .eq('legal_entity_id', legalEntityId)
    .order('account_code');

  if (error) {
    throw new Error(`Leyendo el catálogo contable: ${error.message}`);
  }

  let inactivasCount = 0;
  const cuentas: CuentaActivoBanco[] = [];

  for (const row of data ?? []) {
    if (!esTipoActivo(row.account_type)) continue;
    if (row.is_active === false) {
      inactivasCount += 1;
      continue;
    }
    cuentas.push({
      id: String(row.id),
      code: String(row.account_code),
      name: String(row.account_name),
      type: String(row.account_type),
      satGroupingCode:
        row.sat_grouping_code === null || row.sat_grouping_code === undefined
          ? null
          : String(row.sat_grouping_code),
      esBanco: esCuentaDeBancos(row),
    });
  }

  cuentas.sort((a, b) => {
    if (a.esBanco !== b.esBanco) return a.esBanco ? -1 : 1;
    return a.code.localeCompare(b.code, 'es');
  });

  return { cuentas, inactivasCount };
}

function elegirCodigoBancoDisponible(codigosExistentes: Set<string>): string {
  for (let sufijo = 0; sufijo <= 99999; sufijo += 1) {
    const candidato = `1120001${String(sufijo).padStart(5, '0')}`;
    if (!codigosExistentes.has(candidato)) {
      return candidato;
    }
  }
  return `1120001${String(Date.now()).slice(-5)}`;
}

function seleccionarCuentaSugerida(
  cuentas: CuentaActivoBanco[],
  bankAccountLabel?: string,
): string | null {
  if (cuentas.length === 0) return null;
  if (bankAccountLabel) {
    const limpio = bankAccountLabel
      .replace(/[·•]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
    const tokens = limpio.split(' ').filter((t) => t.length >= 3);
    if (tokens.length > 0) {
      const exacta = cuentas.find((c) => {
        const nombre = c.name.toLowerCase();
        return tokens.every((t) => nombre.includes(t));
      });
      if (exacta) return exacta.id;
    }
  }
  const banco = cuentas.find((c) => c.esBanco);
  return banco?.id ?? cuentas[0]?.id ?? null;
}

/**
 * Inicializa el catálogo base (vía RPC `seed_standard_chart_of_accounts` con respaldo
 * de inserción directa para roles contador/tesorería) y/o crea una cuenta específica de
 * Bancos (`102.01`) para la cuenta bancaria indicada.
 */
export async function inicializarCuentasBancoCatalogo(input: {
  organizationId: string;
  legalEntityId: string;
  bankAccountLabel?: string;
  soloNuevaCuentaBanco?: boolean;
}): Promise<{
  cuentas: CuentaActivoBanco[];
  inactivasCount: number;
  cuentaSugeridaId: string | null;
  creadas: number;
}> {
  const sb = getSupabase();
  const { organizationId, legalEntityId, bankAccountLabel, soloNuevaCuentaBanco } = input;

  let creadas = 0;

  if (!soloNuevaCuentaBanco) {
    const { error: rpcError } = await sb.rpc('seed_standard_chart_of_accounts', {
      p_organization_id: organizationId,
      p_legal_entity_id: legalEntityId,
    });
    if (!rpcError) {
      creadas += 1;
    }
  }

  // Verificar cuentas actuales tras RPC (o si solo se pidió nueva cuenta bancaria)
  const { data: existentesRaw, error: errExist } = await sb
    .from('chart_of_accounts')
    .select('id, account_code, account_name, account_type, sat_grouping_code, is_active')
    .eq('organization_id', organizationId)
    .eq('legal_entity_id', legalEntityId);

  if (errExist) {
    throw new Error(`Verificando catálogo contable: ${errExist.message}`);
  }

  const existentes = existentesRaw ?? [];
  const codigosUsados = new Set(existentes.map((r) => String(r.account_code)));
  const activosActivos = existentes.filter(
    (r) => esTipoActivo(r.account_type) && r.is_active !== false,
  );

  // Si la RPC no creó cuentas (p.ej. rol contador sin permiso owner/admin), insertar semilla segura.
  if (!soloNuevaCuentaBanco && activosActivos.length === 0) {
    const inactivosActivosIds = existentes
      .filter((r) => esTipoActivo(r.account_type) && r.is_active === false)
      .map((r) => String(r.id));

    if (inactivosActivosIds.length > 0) {
      const { error: reactErr } = await sb
        .from('chart_of_accounts')
        .update({ is_active: true })
        .eq('organization_id', organizationId)
        .eq('legal_entity_id', legalEntityId)
        .in('id', inactivosActivosIds);
      if (reactErr) {
        throw new Error(`Reactivando cuentas de activo: ${reactErr.message}`);
      }
      creadas += inactivosActivosIds.length;
    } else {
      const etiqueta = (bankAccountLabel ?? '').replace(/[·•]+/g, ' ').replace(/\s+/g, ' ').trim();
      const semillaBase = CATALOGO_SEMILLA.filter(
        (c) => c.accountType !== 'cost' && !codigosUsados.has(c.code),
      ).map((c) => ({
        organization_id: organizationId,
        legal_entity_id: legalEntityId,
        account_code: c.code,
        account_name:
          c.satGroupingCode === '102.01' && etiqueta
            ? `Bancos Nacionales - ${etiqueta}`
            : c.name,
        account_type: c.accountType,
        sat_grouping_code: c.satGroupingCode,
        is_active: true,
      }));

      if (semillaBase.length > 0) {
        const { error: insErr } = await sb.from('chart_of_accounts').insert(semillaBase);
        if (insErr) {
          throw new Error(`Creando catálogo base de cuentas: ${insErr.message}`);
        }
        creadas += semillaBase.length;
      }
    }
  } else if (soloNuevaCuentaBanco) {
    const etiqueta = (bankAccountLabel ?? 'Cuenta operativa')
      .replace(/[·•]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const codigoNuevo = elegirCodigoBancoDisponible(codigosUsados);
    const { data: insertada, error: insBancoErr } = await sb
      .from('chart_of_accounts')
      .insert({
        organization_id: organizationId,
        legal_entity_id: legalEntityId,
        account_code: codigoNuevo,
        account_name: `Bancos Nacionales - ${etiqueta}`,
        account_type: 'asset',
        sat_grouping_code: '102.01',
        is_active: true,
      })
      .select('id')
      .single();

    if (insBancoErr) {
      throw new Error(`Creando cuenta contable de bancos: ${insBancoErr.message}`);
    }

    const refresco = await listarCuentasActivoCatalogo(organizationId, legalEntityId);
    return {
      cuentas: refresco.cuentas,
      inactivasCount: refresco.inactivasCount,
      cuentaSugeridaId: insertada?.id ? String(insertada.id) : seleccionarCuentaSugerida(refresco.cuentas, bankAccountLabel),
      creadas: 1,
    };
  }

  const refresco = await listarCuentasActivoCatalogo(organizationId, legalEntityId);
  return {
    cuentas: refresco.cuentas,
    inactivasCount: refresco.inactivasCount,
    cuentaSugeridaId: seleccionarCuentaSugerida(refresco.cuentas, bankAccountLabel),
    creadas,
  };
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
  for (const b of bancosRes.data ?? []) bancoPorId.set(String(b['id']), String(b['bank_name'] ?? ''));
  for (const c of cuentasRes.data ?? []) cuentaPorId.set(String(c['id']), { code: String(c['account_code'] ?? ''), name: String(c['account_name'] ?? '') });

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
