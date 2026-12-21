// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
import { getSupabase } from '@/kontia/lib/supabase';
import { loadSatSetup, saveSatCredential } from './satOnboarding';

export type ClienteConfig = {
  commercialName: string;
  contactName: string;
  contactEmail: string;
  contactPhone: string;
  postalCode: string;
  street: string;
  colony: string;
  municipality: string;
  state: string;
  economicActivity: string;
  accountingStart: string;
  payroll: boolean;
  inventory: boolean;
  notes: string;
  pacProvider: string;
  pacAuthorizationRef: string;
  satNotes: string;
};

export const CONFIG_VACIA: ClienteConfig = {
  commercialName: '', contactName: '', contactEmail: '', contactPhone: '', postalCode: '',
  street: '', colony: '', municipality: '', state: '', economicActivity: '', accountingStart: '',
  payroll: false, inventory: false, notes: '', pacProvider: '', pacAuthorizationRef: '', satNotes: '',
};

export type CuentaBancaria = { id: string; bankName: string; accountNumber: string; clabe: string | null; currency: string; isActive: boolean };
export type CredencialSat = { id: string; type: string; stored: boolean };
export type ConfiguracionCliente = {
  entidad: { id: string; rfc: string; legalName: string; taxRegime: string; fiscalYear: number; latitud: number | null; longitud: number | null };
  perfil: ClienteConfig;
  cuentas: CuentaBancaria[];
  credenciales: CredencialSat[];
  perfilExiste: boolean;
};

export async function cargarConfiguracion(orgId: string, entityId: string): Promise<ConfiguracionCliente> {
  const sb = getSupabase();
  const [entidad, perfil, cuentas, sat] = await Promise.all([
    sb.from('legal_entities').select('id,rfc,legal_name,tax_regime,fiscal_year,latitud,longitud').eq('organization_id', orgId).eq('id', entityId).maybeSingle(),
    sb.from('client_profiles').select('*').eq('organization_id', orgId).eq('legal_entity_id', entityId).maybeSingle(),
    sb.from('bank_accounts').select('id,bank_name,account_number,clabe,currency,is_active').eq('organization_id', orgId).eq('legal_entity_id', entityId).eq('is_active', true).order('created_at'),
    loadSatSetup(orgId).catch(() => null),
  ]);
  if (entidad.error) throw new Error(entidad.error.message);
  if (!entidad.data) throw new Error('Cliente no encontrado en esta organización.');
  if (perfil.error && perfil.error.code !== 'PGRST116') throw new Error(perfil.error.message);
  if (cuentas.error) throw new Error(cuentas.error.message);
  const p = (perfil.data ?? {}) as Record<string, unknown>;
  const credenciales = ((sat?.entities ?? []).find((e) => e.id === entityId)?.credentials ?? []) as CredencialSat[];
  return {
    entidad: {
      id: String(entidad.data.id),
      rfc: String(entidad.data.rfc),
      legalName: String(entidad.data.legal_name),
      taxRegime: String(entidad.data.tax_regime),
      fiscalYear: Number(entidad.data.fiscal_year),
      latitud: entidad.data.latitud == null ? null : Number(entidad.data.latitud),
      longitud: entidad.data.longitud == null ? null : Number(entidad.data.longitud),
    },
    perfil: {
      commercialName: String(p.commercial_name ?? ''),
      contactName: String(p.contact_name ?? ''),
      contactEmail: String(p.contact_email ?? ''),
      contactPhone: String(p.contact_phone ?? ''),
      postalCode: String(p.postal_code ?? ''),
      street: String(p.street ?? ''),
      colony: String(p.colony ?? ''),
      municipality: String(p.municipality ?? ''),
      state: String(p.state ?? ''),
      economicActivity: String(p.economic_activity ?? ''),
      accountingStart: p.accounting_start ? String(p.accounting_start).slice(0, 10) : '',
      payroll: Boolean(p.payroll),
      inventory: Boolean(p.inventory),
      notes: String(p.notes ?? ''),
      pacProvider: String(p.pac_provider ?? ''),
      pacAuthorizationRef: String(p.pac_authorization_ref ?? ''),
      satNotes: String(p.sat_notes ?? ''),
    },
    cuentas: (cuentas.data ?? []).map((c) => ({ id: String(c.id), bankName: String(c.bank_name), accountNumber: String(c.account_number), clabe: c.clabe ? String(c.clabe) : null, currency: String(c.currency), isActive: Boolean(c.is_active) })),
    credenciales,
    perfilExiste: Boolean(perfil.data),
  };
}

export async function guardarConfiguracionCliente(entityId: string, config: ClienteConfig): Promise<void> {
  const { error } = await getSupabase().rpc('save_client_profile', {
    p_entity: entityId,
    p_payload: {
      commercial_name: config.commercialName,
      contact_name: config.contactName,
      contact_email: config.contactEmail,
      contact_phone: config.contactPhone,
      postal_code: config.postalCode,
      street: config.street,
      colony: config.colony,
      municipality: config.municipality,
      state: config.state,
      economic_activity: config.economicActivity,
      accounting_start: config.accountingStart,
      payroll: config.payroll,
      inventory: config.inventory,
      notes: config.notes,
      pac_provider: config.pacProvider,
      pac_authorization_ref: config.pacAuthorizationRef,
      sat_notes: config.satNotes,
      services: [],
      status: 'active',
    },
  });
  if (error) throw new Error(error.message);
}

export async function guardarUbicacionEmpresa(entityId: string, latitud: number, longitud: number): Promise<void> {
  const { error } = await getSupabase().from('legal_entities').update({ latitud, longitud }).eq('id', entityId);
  if (error) throw new Error(error.message);
}

export async function agregarCuentaBancaria(entityId: string, datos: { bankName: string; accountNumber: string; clabe: string; currency: string }): Promise<void> {
  const { error } = await getSupabase().rpc('create_client_bank_account', {
    p_entity: entityId,
    p_bank_name: datos.bankName,
    p_account_number: datos.accountNumber,
    p_clabe: datos.clabe || null,
    p_currency: datos.currency || 'MXN',
  });
  if (error) throw new Error(error.message);
}

export async function guardarCiec(orgId: string, entityId: string, rfc: string, password: string, consent: boolean): Promise<void> {
  if (!consent) throw new Error('Se requiere autorización expresa para guardar la CIEC.');
  if (password.trim().length < 8) throw new Error('La contraseña CIEC debe tener al menos 8 caracteres.');
  await saveSatCredential({ organization_id: orgId, legal_entity_id: entityId, rfc, credential_type: 'ciec', ciec: password, consent_given: true });
}
