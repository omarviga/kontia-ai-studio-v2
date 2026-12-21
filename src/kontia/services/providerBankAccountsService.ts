import { getSupabase } from '@/kontia/lib/supabase';
import { validarClabe } from './bankValidation';
export interface ProveedorResumen { id: string; rfc: string; nombre: string; }
export interface CuentaProveedor { id: string; providerId: string; providerRfc: string; providerName: string; alias: string | null; bankName: string | null; clabe: string; beneficiaryName: string; isActive: boolean; }
export async function listarProveedores(organizationId: string, entity: string): Promise<ProveedorResumen[]> {
  const { data, error } = await getSupabase().from('providers').select('id,rfc,legal_name').eq('organization_id', organizationId).eq('legal_entity_id', entity).order('legal_name');
  if (error) throw new Error('Leyendo proveedores: ' + error.message);
  return (data ?? []).map((p) => ({ id: String(p.id), rfc: String(p.rfc), nombre: String(p.legal_name) }));
}
export async function listarCuentasProveedor(organizationId: string, entity: string): Promise<CuentaProveedor[]> {
  const sb = getSupabase();
  const { data, error } = await sb.from('provider_bank_accounts').select('id,provider_id,alias,bank_name,clabe,beneficiary_name,is_active,providers!inner(rfc,legal_name)').eq('organization_id', organizationId).eq('legal_entity_id', entity).order('created_at', { ascending: false });
  if (error) throw new Error('Leyendo cuentas de proveedor: ' + error.message);
  return (data ?? []).map((c) => { const p = Array.isArray(c.providers) ? c.providers[0] : c.providers; return { id: String(c.id), providerId: String(c.provider_id), providerRfc: String(p?.rfc ?? ''), providerName: String(p?.legal_name ?? ''), alias: c.alias ? String(c.alias) : null, bankName: c.bank_name ? String(c.bank_name) : null, clabe: String(c.clabe), beneficiaryName: String(c.beneficiary_name), isActive: Boolean(c.is_active) }; });
}
export async function guardarCuentaProveedor(entrada: { organizationId: string; entity: string; providerId: string; alias?: string; bankName?: string; clabe: string; beneficiaryName: string }): Promise<void> {
  const clabe = entrada.clabe.replace(/\s/g, '');
  if (!validarClabe(clabe)) throw new Error('La CLABE no pasa el dígito verificador.');
  if (!entrada.beneficiaryName.trim()) throw new Error('El beneficiario es obligatorio.');
  const { error } = await getSupabase().from('provider_bank_accounts').upsert({ organization_id: entrada.organizationId, legal_entity_id: entrada.entity, provider_id: entrada.providerId, alias: entrada.alias || null, bank_name: entrada.bankName || null, clabe, beneficiary_name: entrada.beneficiaryName.trim(), is_active: true }, { onConflict: 'provider_id,clabe' });
  if (error) throw new Error('Guardando cuenta: ' + error.message);
}
export async function desactivarCuentaProveedor(id: string): Promise<void> {
  const { error } = await getSupabase().from('provider_bank_accounts').update({ is_active: false }).eq('id', id);
  if (error) throw new Error('Desactivando cuenta: ' + error.message);
}
