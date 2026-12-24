// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { getSupabase } from '../lib/supabase';
import { evaluarCapacidadPlan } from '../lib/subscriptionPolicy';
import { loadSatSetup, type SatSetupStatus } from '../services/satOnboarding';
import { MODULOS, cargarPermisosMiembro, cargarPermisosEntidad, guardarPermisosMiembro, guardarPermisosEntidad, permisosPredeterminados, permisosEfectivos, permisosEntidadEfectivos, type PermisoModulo, type PermisoEntidad } from '../services/permisos';
type Miembro = { id: string; email: string; full_name: string; role: string };
const NOMBRES_ROL: Record<string, string> = {
  owner: 'Propietario', admin: 'Administrador', accountant: 'Contabilidad',
  treasury: 'Tesorería', auditor: 'Auditoría', viewer: 'Consulta',
};
const ROLES_INVITACION = ['accountant', 'treasury', 'auditor', 'viewer'];
type Entidad = { id: string; rfc: string; legal_name: string | null };
export function PermisosPage() {
  const { activeOrganization, activeRole } = useAuth();
  const org = activeOrganization?.id ?? '';
  const puede = ['owner','admin'].includes(activeRole ?? '');
  const [miembros, setMiembros] = useState<Miembro[]>([]);
  const [miembro, setMiembro] = useState('');
  const [custom, setCustom] = useState<PermisoModulo[]>([]);
  const [entidades, setEntidades] = useState<Entidad[]>([]);
  const [customEntidades, setCustomEntidades] = useState<PermisoEntidad[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [correo, setCorreo] = useState('');
  const [rolNuevo, setRolNuevo] = useState('accountant');
  const [invitando, setInvitando] = useState(false);
  const [satSetup, setSatSetup] = useState<SatSetupStatus | null>(null);
  useEffect(() => {
    setMiembros([]);
    setMiembro('');
    if (!org || !puede) return;
    let vigente = true;
    void getSupabase().functions.invoke('office-members', { body: { action: 'list', organizationId: org } })
      .then(({ data, error: fallo }) => {
        if (!vigente) return;
        if (fallo) { setError('No se pudo cargar el directorio del despacho.'); return; }
        const lista = data.members as Miembro[];
        setMiembros(lista);
        setMiembro(lista[0]?.id ?? '');
      });
    void getSupabase().from('legal_entities').select('id,rfc,legal_name').eq('organization_id', org).order('rfc')
      .then(({ data }) => { if (vigente) setEntidades((data ?? []) as Entidad[]); });
    void loadSatSetup(org)
      .then((res) => { if (vigente) setSatSetup(res); })
      .catch(() => { /* fallback transparente */ });
    return () => { vigente = false; };
  }, [org, puede, revision]);

  const capacidadPlan = useMemo(() => {
    const win = satSetup?.window;
    if (!win?.configured && !win?.subscription_status) return null;
    return evaluarCapacidadPlan({
      planCode: win?.plan_code,
      rfcLimitOverride: win?.rfc_limit,
      userLimitOverride: win?.user_limit,
      bankLimitOverride: win?.bank_limit,
      subscriptionStatus: win?.subscription_status,
      enabled: win?.configured,
      rfcsUsados: entidades.length,
      usuariosUsados: miembros.length,
    });
  }, [satSetup, entidades.length, miembros.length]);

  const invitar = async () => {
    setInvitando(true);
    setError(null);
    setAviso(null);
    try {
      const { data, error: fallo } = await getSupabase().functions.invoke('office-members', {
        body: { action: 'invite', organizationId: org, email: correo, role: rolNuevo },
      });
      if (fallo) {
        const detalle = await fallo.context?.json?.().catch(() => null);
        throw new Error(detalle?.error ?? 'No se pudo dar de alta al usuario.');
      }
      setCorreo('');
      setAviso(data.invited ? 'Invitación enviada por correo.' : 'La cuenta existente ya tiene acceso al despacho.');
      setRevision((valor) => valor + 1);
    } catch (fallo) {
      setError((fallo as Error).message);
    } finally {
      setInvitando(false);
    }
  };
  useEffect(() => {
    if (!org || !miembro) return;
    void Promise.all([cargarPermisosMiembro(org, miembro), cargarPermisosEntidad(org, miembro)]).then(([m,e]) => { setCustom(m); setCustomEntidades(e); }).catch((e) => setError((e as Error).message));
  }, [org, miembro]);
  const baseInvitacion = permisosPredeterminados(rolNuevo);
  const modulosEditables = MODULOS.filter((modulo) => baseInvitacion[modulo.id].canEdit);
  const modulosConsulta = MODULOS.filter((modulo) => baseInvitacion[modulo.id].canView && !baseInvitacion[modulo.id].canEdit);
  const seleccionado = miembros.find((m) => m.id === miembro);
  const permisos = useMemo(() => permisosEfectivos(seleccionado?.role ?? 'viewer', custom), [seleccionado, custom]);
  const permisosEntidad = useMemo(() => permisosEntidadEfectivos(seleccionado?.role ?? 'viewer', entidades.map((e) => e.id), customEntidades), [seleccionado, entidades, customEntidades]);
  const toggle = (module: string, campo: 'canView'|'canEdit') => {
    setCustom((prev) => {
      const base = permisos[module];
      const next = { module, canView: base?.canView ?? false, canEdit: base?.canEdit ?? false };
      if (campo === 'canView') { next.canView = !next.canView; if (!next.canView) next.canEdit = false; }
      else { next.canEdit = !next.canEdit; if (next.canEdit) next.canView = true; }
      return [...prev.filter((p) => p.module !== module), next];
    });
  };
  const toggleEntidad = (id: string, campo: 'canView'|'canEdit') => { setCustomEntidades((prev) => { const base = permisosEntidad[id]; const next = { legalEntityId: id, canView: base?.canView ?? true, canEdit: base?.canEdit ?? false }; if (campo === 'canView') { next.canView = !next.canView; if (!next.canView) next.canEdit = false; } else { next.canEdit = !next.canEdit; if (next.canEdit) next.canView = true; } return [...prev.filter((p) => p.legalEntityId !== id), next]; }); };
  const guardar = async () => { setError(null); setAviso(null); try { await Promise.all([guardarPermisosMiembro(org, miembro, custom), guardarPermisosEntidad(org, miembro, customEntidades)]); setAviso('Permisos guardados.'); } catch (e) { setError((e as Error).message); } };
  return (<main className="mx-auto max-w-5xl space-y-5 p-6"><header><h1 className="text-2xl font-bold">Permisos por módulo</h1><p className="mt-1 text-sm text-on-surface-variant">El rol base define los permisos iniciales. Después puedes ajustar qué módulos y empresas puede consultar o editar cada miembro.</p></header>{puede && <form className="flex flex-wrap items-end gap-3 rounded-xl border border-outline-variant p-4"
      onSubmit={(event) => { event.preventDefault(); if (!invitando && (!capacidadPlan || capacidadPlan.puedeInvitarUsuario)) void invitar(); }}>
      <div className="flex w-full flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">Invitar usuario al despacho</h2>
        {capacidadPlan && (
          <span className="rounded-full bg-surface-container-low px-2.5 py-0.5 text-xs text-on-surface-variant">
            {capacidadPlan.usuarios.usados} / {capacidadPlan.usuarios.limite} usuarios internos · Plan {capacidadPlan.planName}
          </span>
        )}
      </div>
      {capacidadPlan?.motivoBloqueoUsuario && (
        <div role="status" className="w-full flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900">
          <span>{capacidadPlan.motivoBloqueoUsuario}</span>
          <Link to="/configuracion/plan" className="font-semibold underline whitespace-nowrap">Ver planes</Link>
        </div>
      )}
      <label className="grid gap-1 text-sm">Correo electrónico
        <input className="rounded-lg border border-outline-variant p-2" type="email" required maxLength={254}
          value={correo} onChange={(event) => setCorreo(event.target.value)} />
      </label>
      <label className="grid gap-1 text-sm">Rol base
        <select className="rounded-lg border border-outline-variant p-2" value={rolNuevo} onChange={(event) => setRolNuevo(event.target.value)}>
          {ROLES_INVITACION.map((rol) => <option key={rol} value={rol}>{NOMBRES_ROL[rol]}</option>)}
        </select>
      </label>
      <button className="rounded-lg bg-primary px-4 py-2 text-sm text-on-primary disabled:opacity-40" disabled={invitando || !org || Boolean(capacidadPlan && !capacidadPlan.puedeInvitarUsuario)}>
        {invitando ? 'Enviando…' : 'Invitar usuario'}
      </button>
      <div aria-live="polite" className="basis-full space-y-1 rounded-lg bg-surface-container-low p-3 text-sm">
        <p className="font-semibold">Acceso inicial del rol</p>
        <p><strong>Puede editar</strong> · {modulosEditables.map((modulo) => modulo.label).join(', ') || 'Ningún módulo'}</p>
        <p><strong>Solo puede consultar</strong> · {modulosConsulta.map((modulo) => modulo.label).join(', ') || 'Ningún módulo adicional'}</p>
      </div>
    </form>}{!puede && <p className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">Solo el propietario y los administradores pueden gestionar el acceso del equipo.</p>}{error && <p role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800">{error}</p>}{aviso && <p className="rounded-lg border border-emerald-300 bg-emerald-50 p-3 text-sm text-emerald-900">{aviso}</p>}<section className="flex flex-wrap items-end gap-3 rounded-xl border border-outline-variant bg-surface-container-lowest p-4"><h2 className="basis-full font-semibold">Permisos individuales</h2><label className="text-xs">Miembro<select className="ml-2 rounded-lg border border-outline-variant p-2 text-sm" value={miembro} onChange={(e)=>setMiembro(e.target.value)}>{miembros.map((m)=><option key={m.id} value={m.id}>{m.full_name !== 'Usuario' ? m.full_name || m.email : m.email || m.full_name} · {NOMBRES_ROL[m.role] ?? m.role}</option>)}</select></label><button type="button" className="rounded-lg bg-primary px-4 py-2 text-sm text-on-primary" disabled={!puede||!miembro} onClick={()=>void guardar()}>Guardar ajustes</button>{seleccionado && <p className="basis-full text-sm text-on-surface-variant">Rol base: <strong>{NOMBRES_ROL[seleccionado.role] ?? seleccionado.role}</strong>. Las casillas ajustan el acceso de este miembro. Su rol base se conserva.</p>}</section><section className="overflow-x-auto rounded-xl border border-outline-variant bg-surface-container-lowest"><table className="w-full text-left text-sm"><thead className="border-b border-outline-variant text-xs uppercase text-on-surface-variant"><tr><th className="p-3">Módulo</th><th className="p-3">Descripción</th><th className="p-3 text-center">Ver</th><th className="p-3 text-center">Editar</th></tr></thead><tbody>{MODULOS.map((m)=>{const p=permisos[m.id];return <tr key={m.id} className="border-b border-outline-variant/60"><td className="p-3 font-medium">{m.label}</td><td className="p-3 text-xs text-on-surface-variant">{m.descripcion}</td><td className="p-3 text-center"><input type="checkbox" checked={p?.canView??false} disabled={!puede || !miembro} onChange={()=>toggle(m.id,'canView')} /></td><td className="p-3 text-center"><input type="checkbox" checked={p?.canEdit??false} disabled={!puede || !miembro} onChange={()=>toggle(m.id,'canEdit')} /></td></tr>;})}</tbody></table></section><section className="overflow-x-auto rounded-xl border border-outline-variant bg-surface-container-lowest"><h2 className="p-3 font-semibold">Acceso por empresa y RFC</h2><table className="w-full text-left text-sm"><thead className="border-b border-outline-variant text-xs uppercase text-on-surface-variant"><tr><th className="p-3">Entidad</th><th className="p-3">RFC</th><th className="p-3 text-center">Ver</th><th className="p-3 text-center">Editar</th></tr></thead><tbody>{entidades.map((e)=>{const p=permisosEntidad[e.id];return <tr key={e.id} className="border-b border-outline-variant/60"><td className="p-3">{e.legal_name||'—'}</td><td className="p-3 font-mono text-xs">{e.rfc}</td><td className="p-3 text-center"><input type="checkbox" checked={p?.canView??true} disabled={!puede || !miembro} onChange={()=>toggleEntidad(e.id,'canView')} /></td><td className="p-3 text-center"><input type="checkbox" checked={p?.canEdit??false} disabled={!puede || !miembro} onChange={()=>toggleEntidad(e.id,'canEdit')} /></td></tr>;})}</tbody></table></section>
      <p className="text-xs text-on-surface-variant">El permiso de edición también requiere ver. Los cambios se reflejan al recargar la sesión.</p></main>);
}
