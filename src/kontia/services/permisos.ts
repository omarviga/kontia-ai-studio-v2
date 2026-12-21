// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
import { getSupabase } from '@/kontia/lib/supabase';
export interface ModuloPermiso { id: string; label: string; descripcion: string; }
export const MODULOS: ModuloPermiso[] = [
  { id: 'general', label: 'Resumen', descripcion: 'Dashboard y guía de operación.' },
  { id: 'contabilidad', label: 'Contabilidad', descripcion: 'Pólizas, catálogo, balances, cierres y reportes contables.' },
  { id: 'fiscal', label: 'Fiscal / SAT', descripcion: 'CFDI, DIOT, obligaciones, Anexo 24 y calculo 601.' },
  { id: 'compras', label: 'Compras y proveedores', descripcion: 'Gastos, CxP, payment run, proveedores y compras extranjeras.' },
  { id: 'cobranza', label: 'Cobranza', descripcion: 'CxC, cobros, PUE/PPD, lotes y recordatorios.' },
  { id: 'tesoreria', label: 'Tesorería', descripcion: 'Bancos, conciliación y flujo de efectivo.' },
  { id: 'personal', label: 'Personal / nómina', descripcion: 'Nómina, asistencia e integración Chekador.' },
  { id: 'configuracion', label: 'Configuración', descripcion: 'Usuarios, permisos, importación, monitoreo y seguridad.' },
];
export interface PermisoModulo { module: string; canView: boolean; canEdit: boolean; }
const TODOS = MODULOS.map((m) => m.id);
const porRol = (role: string, view: string[], edit: string[]): Record<string, PermisoModulo> => Object.fromEntries(TODOS.map((module) => [module, { module, canView: view.includes(module), canEdit: edit.includes(module) }]));
export function permisosPredeterminados(role: string): Record<string, PermisoModulo> {
  switch (role) {
    case 'owner':
    case 'admin': return porRol(role, TODOS, TODOS);
    case 'accountant': return porRol(role, TODOS, ['general','contabilidad','fiscal','compras','cobranza','tesoreria','configuracion']);
    case 'treasury': return porRol(role, ['general','compras','cobranza','tesoreria'], ['general','compras','cobranza','tesoreria']);
    case 'auditor':
    case 'viewer': return porRol(role, TODOS, []);
    default: return porRol(role, ['general'], []);
  }
}
export function permisosEfectivos(role: string, custom: PermisoModulo[]): Record<string, PermisoModulo> {
  const base = permisosPredeterminados(role);
  for (const p of custom) base[p.module] = p;
  return base;
}
export function moduloDeRuta(ruta: string): string {
  const r = ruta.split('?')[0];
  if (r.startsWith('/compras') || r.startsWith('/proveedores') || r.startsWith('/gastos')) return 'compras';
  if (/^\/clientes\/[^/]+\/configuracion(\/|$)/.test(r)) return 'configuracion';
  if (r.startsWith('/cobranza') || r.startsWith('/ventas') || r.startsWith('/clientes')) return 'cobranza';
  if (r.startsWith('/tesoreria') || r.startsWith('/conciliacion') || r.startsWith('/cuentas') || r.startsWith('/bancos')) return 'tesoreria';
  if (r.startsWith('/contabilidad') || r.startsWith('/polizas') || r.startsWith('/reportes') || r.startsWith('/clasificacion') || r.startsWith('/calculo-601') || r.startsWith('/declaraciones') || r.startsWith('/inicio/operacion')) return 'contabilidad';
  if (r.startsWith('/fiscal') || r.startsWith('/sat') || r.startsWith('/cfdi') || r.startsWith('/diot') || r.startsWith('/obligaciones')) return 'fiscal';
  if (r.startsWith('/personal') || r.startsWith('/nomina')) return 'personal';
  if (r.startsWith('/configuracion') || r.startsWith('/inicio/configuracion-sat')) return 'configuracion';
  return 'general';
}
export async function cargarPermisosMiembro(organizationId: string, membershipId: string): Promise<PermisoModulo[]> {
  const { data, error } = await getSupabase().from('membership_module_permissions').select('module,can_view,can_edit').eq('organization_id', organizationId).eq('membership_id', membershipId);
  if (error) throw new Error('Leyendo permisos: ' + error.message);
  return (data ?? []).map((p) => ({ module: String(p.module), canView: Boolean(p.can_view), canEdit: Boolean(p.can_edit) }));
}
export async function guardarPermisosMiembro(organizationId: string, membershipId: string, permisos: PermisoModulo[]): Promise<void> {
  const sb = getSupabase();
  const { error: delError } = await sb.from('membership_module_permissions').delete().eq('organization_id', organizationId).eq('membership_id', membershipId);
  if (delError) throw new Error('Limpiando permisos: ' + delError.message);
  if (!permisos.length) return;
  const { error } = await sb.from('membership_module_permissions').insert(permisos.map((p) => ({ organization_id: organizationId, membership_id: membershipId, module: p.module, can_view: p.canView, can_edit: p.canEdit })));
  if (error) throw new Error('Guardando permisos: ' + error.message);
}

export interface PermisoEntidad { legalEntityId: string; canView: boolean; canEdit: boolean; }
export function permisoEntidadPredeterminado(role: string, entityId: string): PermisoEntidad {
  const edita = ['owner','admin','accountant','treasury'].includes(role);
  return { legalEntityId: entityId, canView: true, canEdit: edita };
}
export function permisosEntidadEfectivos(role: string, entityIds: string[], custom: PermisoEntidad[]): Record<string, PermisoEntidad> {
  const base: Record<string, PermisoEntidad> = Object.fromEntries(entityIds.map((id) => [id, permisoEntidadPredeterminado(role, id)]));
  for (const p of custom) base[p.legalEntityId] = p;
  return base;
}
export async function cargarPermisosEntidad(organizationId: string, membershipId: string): Promise<PermisoEntidad[]> {
  const { data, error } = await getSupabase().from('membership_entity_permissions').select('legal_entity_id,can_view,can_edit').eq('organization_id', organizationId).eq('membership_id', membershipId);
  if (error) throw new Error('Leyendo permisos de entidad: ' + error.message);
  return (data ?? []).map((p) => ({ legalEntityId: String(p.legal_entity_id), canView: Boolean(p.can_view), canEdit: Boolean(p.can_edit) }));
}
export async function guardarPermisosEntidad(organizationId: string, membershipId: string, permisos: PermisoEntidad[]): Promise<void> {
  const sb = getSupabase();
  const { error: delError } = await sb.from('membership_entity_permissions').delete().eq('organization_id', organizationId).eq('membership_id', membershipId);
  if (delError) throw new Error('Limpiando permisos de entidad: ' + delError.message);
  if (!permisos.length) return;
  const { error } = await sb.from('membership_entity_permissions').insert(permisos.map((p) => ({ organization_id: organizationId, membership_id: membershipId, legal_entity_id: p.legalEntityId, can_view: p.canView, can_edit: p.canEdit })));
  if (error) throw new Error('Guardando permisos de entidad: ' + error.message);
}
