/**
 * KONTIA — Catálogo de cuentas (encargo 2026-12-11)
 * ---------------------------------------------------------------------------
 * Pantalla de administración de `chart_of_accounts` para la empresa activa.
 * Reemplaza la redirección placeholder que dejó el PR #126.
 *
 * Esquema real (verificado en migraciones y en el resto de la app):
 *   id, organization_id, legal_entity_id, account_code, account_name,
 *   account_type (asset|liability|revenue|expense|cost|equity), sat_grouping_code,
 *   parent_account_id, is_active, tax_role, es_efectivo, actividad_flujo,
 *   clasificacion_balance
 *
 * Naturaleza: no hay columna `nature`; se deriva de `account_type`
 * (asset/expense/cost = deudora; liability/revenue/equity = acreedora).
 * Nivel: no hay columna `level`; se deriva de la profundidad de `parent_account_id`.
 *
 * Nada se borra: desactivar pone `is_active = false`. Las pólizas ya
 * contabilizadas apuntan por `journal_lines.account_id`, así que desactivar no
 * altera ningún asiento histórico ni el CATALOGO.XML ya generado.
 */
import { useEffect, useMemo, useState } from 'react';
import { useAuth } from '@/kontia/contexts/AuthContext';
import { getSupabase } from '@/kontia/lib/supabase';
import { Page, PageHeader } from '@/kontia/components/ui/page';
import { Panel, PanelHeader } from '@/kontia/components/ui/panel';
import { Button } from '@/kontia/components/ui/button';
import { ErrorAmigable } from '@/kontia/components/ui/error-amigable';
import { errorParaUsuario, registrarError } from '@/kontia/lib/erroresUsuario';
import { Badge } from '@/kontia/components/ui/badge';
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@/kontia/components/ui/table';
import { SAT_CATALOGO_MAP, SAT_CATALOGO_POSTABLES } from '@/kontia/data/satCatalogoAnexo24';

interface Cuenta {
  id: string;
  account_code: string;
  account_name: string;
  account_type: string;
  sat_grouping_code: string | null;
  parent_account_id: string | null;
  is_active: boolean;
}
interface GrupoSat { code: string; name: string; level: number }

const NATURALEZA: Record<string, 'deudora' | 'acreedora'> = {
  asset: 'deudora', expense: 'deudora', cost: 'deudora',
  liability: 'acreedora', revenue: 'acreedora', equity: 'acreedora',
};
const TIPO_LABEL: Record<string, string> = {
  asset: 'Activo', liability: 'Pasivo', revenue: 'Ingreso',
  expense: 'Gasto', cost: 'Costo', equity: 'Capital',
};
const inputCls = 'h-9 w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-3 font-body-sm text-on-surface';

const nivelDe = (c: Cuenta, porId: Map<string, Cuenta>): number => {
  let n = 1; let actual: Cuenta | undefined = c; const visto = new Set<string>();
  while (actual?.parent_account_id && !visto.has(actual.id)) {
    visto.add(actual.id);
    const padre: Cuenta | undefined = porId.get(actual.parent_account_id);
    if (!padre) break;
    actual = padre; n++;
    if (n > 20) break;
  }
  return n;
};

export default function CatalogoCuentasPage() {
  const { activeOrganization, activeLegalEntity, activeRole } = useAuth();
  const org = activeOrganization?.id ?? '';
  const ent = activeLegalEntity?.id ?? '';
  const puedeEditar = ['owner', 'admin', 'accountant'].includes(activeRole ?? '');

  const [cuentas, setCuentas] = useState<Cuenta[]>([]);
  const [grupos, setGrupos] = useState<GrupoSat[]>([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState('');
  const [aviso, setAviso] = useState('');
  const [busqueda, setBusqueda] = useState('');
  const [filtroTipo, setFiltroTipo] = useState('all');
  const [filtroEstado, setFiltroEstado] = useState('all');
  const [editando, setEditando] = useState<Cuenta | null>(null);
  const [creando, setCreando] = useState(false);
  const [copiarOpen, setCopiarOpen] = useState(false);
  const [guardando, setGuardando] = useState(false);

  const [form, setForm] = useState({ code: '', name: '', type: 'expense', sat: '', parent: '' });
  const [copiarDe, setCopiarDe] = useState('');
  const [empresas, setEmpresas] = useState<Array<{ id: string; legal_name: string }>>([]);

  async function cargar() {
    if (!org || !ent) { setCargando(false); return; }
    setCargando(true); setError('');
    try {
      const sb = getSupabase();
      const [cuentasRes, gruposRes] = await Promise.all([
        sb.from('chart_of_accounts')
          .select('id,account_code,account_name,account_type,sat_grouping_code,parent_account_id,is_active')
          .eq('organization_id', org).eq('legal_entity_id', ent)
          .order('account_code').limit(5000),
        sb.from('sat_account_groups').select('code,name,level').eq('is_postable', true).order('code').limit(2000),
      ]);
      let cuentasData = cuentasRes.data as Array<Partial<Cuenta>> | null;
      if (cuentasRes.error) {
        if (/column .*is_active.* does not exist|schema cache/i.test(cuentasRes.error.message)) {
          const retry = await sb.from('chart_of_accounts')
            .select('id,account_code,account_name,account_type,sat_grouping_code,parent_account_id')
            .eq('organization_id', org).eq('legal_entity_id', ent)
            .order('account_code').limit(5000);
          if (retry.error) throw new Error(retry.error.message);
          cuentasData = (retry.data ?? []).map((c) => ({ ...c, is_active: true }));
        } else {
          throw new Error(cuentasRes.error.message);
        }
      }
      setCuentas((cuentasData ?? []).map((c) => ({ ...(c as Cuenta), is_active: c.is_active !== false })));
      const dbGrupos = (gruposRes.data ?? []) as GrupoSat[];
      if (dbGrupos.length > 0) {
        setGrupos(
          dbGrupos.map((g) => {
            const oficial = SAT_CATALOGO_MAP.get(g.code);
            const esPlaceholder = !g.name || g.name.trim() === g.code.trim();
            return esPlaceholder && oficial ? { ...g, name: oficial.name } : g;
          }),
        );
      } else {
        setGrupos(SAT_CATALOGO_POSTABLES.map((g) => ({ code: g.code, name: g.name, level: g.level })));
      }
    } catch (e) {
      // El detalle técnico (p. ej. «column … does not exist») solo va al registro;
      // el usuario ve «No se pudo cargar el catálogo de cuentas» + Reintentar.
      const amigable = errorParaUsuario(e, 'No se pudo cargar el catálogo de cuentas.');
      registrarError('catalogo/cargar', amigable.tecnico);
      setError(amigable.mensaje);
    } finally {
      setCargando(false);
    }
  }

  useEffect(() => { void cargar(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [org, ent]);

  const porId = useMemo(() => new Map(cuentas.map((c) => [c.id, c])), [cuentas]);

  const visibles = useMemo(() => {
    const t = busqueda.trim().toUpperCase();
    return cuentas.filter((c) => {
      if (filtroTipo !== 'all' && c.account_type !== filtroTipo) return false;
      if (filtroEstado === 'activa' && !c.is_active) return false;
      if (filtroEstado === 'inactiva' && c.is_active) return false;
      if (!t) return true;
      return [c.account_code, c.account_name, c.sat_grouping_code ?? ''].some((v) => v.toUpperCase().includes(t));
    });
  }, [cuentas, busqueda, filtroTipo, filtroEstado]);

  function abrirAlta() {
    setEditando(null);
    setForm({ code: '', name: '', type: 'expense', sat: '', parent: '' });
    setCreando(true);
  }
  function abrirEdicion(c: Cuenta) {
    setCreando(false);
    setEditando(c);
    setForm({
      code: c.account_code, name: c.account_name, type: c.account_type,
      sat: c.sat_grouping_code ?? '', parent: c.parent_account_id ?? '',
    });
  }

  async function guardar() {
    setGuardando(true); setError(''); setAviso('');
    try {
      const sb = getSupabase();
      const code = form.code.trim();
      const name = form.name.trim();
      if (!code || !name) throw new Error('Código y nombre son obligatorios.');
      if (!form.sat) throw new Error('Selecciona el código agrupador SAT.');
      const grupo = grupos.find((g) => g.code === form.sat);
      if (!grupo) throw new Error(`El agrupador ${form.sat} no existe en el catálogo SAT.`);

      if (editando) {
        const { error: e } = await sb.from('chart_of_accounts').update({
          account_name: name,
          account_type: form.type,
          sat_grouping_code: form.sat,
          parent_account_id: form.parent || null,
        }).eq('id', editando.id).eq('organization_id', org).eq('legal_entity_id', ent);
        if (e) throw new Error(e.message);
        setAviso('Cuenta actualizada.');
      } else {
        const repetida = cuentas.some((c) => c.account_code === code);
        if (repetida) throw new Error(`El código ${code} ya existe en esta empresa.`);
        const { error: e } = await sb.from('chart_of_accounts').insert({
          organization_id: org, legal_entity_id: ent,
          account_code: code, account_name: name, account_type: form.type,
          sat_grouping_code: form.sat, parent_account_id: form.parent || null,
          is_active: true,
        });
        if (e) throw new Error(e.message);
        setAviso('Cuenta creada.');
      }
      setCreando(false); setEditando(null);
      await cargar();
    } catch (e) {
      const amigable = errorParaUsuario(e, 'No se pudo guardar la cuenta.');
      registrarError('catalogo/guardar', amigable.tecnico);
      setError(amigable.mensaje);
    } finally {
      setGuardando(false);
    }
  }

  async function alternarActiva(c: Cuenta) {
    setGuardando(true); setError(''); setAviso('');
    try {
      const { error: e } = await getSupabase().from('chart_of_accounts')
        .update({ is_active: !c.is_active })
        .eq('id', c.id).eq('organization_id', org).eq('legal_entity_id', ent);
      if (e) throw new Error(e.message);
      setAviso(c.is_active ? 'Cuenta desactivada. Las pólizas existentes no cambian.' : 'Cuenta reactivada.');
      await cargar();
    } catch (e) {
      const amigable = errorParaUsuario(e, 'No se pudo cambiar el estado de la cuenta.');
      registrarError('catalogo/alternar-activa', amigable.tecnico);
      setError(amigable.mensaje);
    } finally {
      setGuardando(false);
    }
  }

  async function abrirCopiar() {
    setCopiarOpen(true); setError('');
    if (empresas.length > 0 || !org) return;
    try {
      const { data, error: e } = await getSupabase().from('legal_entities')
        .select('id,legal_name').eq('organization_id', org).neq('id', ent).order('legal_name');
      if (e) throw new Error(e.message);
      setEmpresas((data ?? []) as Array<{ id: string; legal_name: string }>);
    } catch (e) {
      const amigable = errorParaUsuario(e, 'No se pudieron listar las empresas.');
      registrarError('catalogo/listar-empresas', amigable.tecnico);
      setError(amigable.mensaje);
    }
  }

  async function copiarCatalogo() {
    if (!copiarDe) return;
    setGuardando(true); setError(''); setAviso('');
    try {
      const sb = getSupabase();
      const { data, error: e } = await sb.from('chart_of_accounts')
        .select('account_code,account_name,account_type,sat_grouping_code,parent_account_id')
        .eq('organization_id', org).eq('legal_entity_id', copiarDe).eq('is_active', true);
      if (e) throw new Error(e.message);
      const origen = (data ?? []) as Array<Omit<Cuenta, 'id' | 'is_active'>>;
      if (origen.length === 0) throw new Error('La empresa de origen no tiene cuentas activas.');
      const existentes = new Set(cuentas.map((c) => c.account_code));
      const nuevas = origen.filter((c) => !existentes.has(c.account_code));
      if (nuevas.length === 0) { setAviso('No hay cuentas nuevas por copiar.'); return; }
      // parent_account_id no se copia: apunta a ids de la otra empresa.
      const { error: eIns } = await sb.from('chart_of_accounts').insert(
        nuevas.map((c) => ({
          organization_id: org, legal_entity_id: ent,
          account_code: c.account_code, account_name: c.account_name,
          account_type: c.account_type, sat_grouping_code: c.sat_grouping_code,
          is_active: true,
        })),
      );
      if (eIns) throw new Error(eIns.message);
      setAviso(`${nuevas.length} cuenta(s) copiadas desde la otra empresa. La jerarquía no se copia.`);
      setCopiarOpen(false);
      await cargar();
    } catch (e) {
      const amigable = errorParaUsuario(e, 'No se pudo copiar el catálogo.');
      registrarError('catalogo/copiar', amigable.tecnico);
      setError(amigable.mensaje);
    } finally {
      setGuardando(false);
    }
  }

  async function cargarCatalogoSat() {
    if (!org || !ent) return;
    setGuardando(true); setError(''); setAviso('');
    try {
      const sb = getSupabase();
      const existentes = new Set(cuentas.map((c) => c.account_code));
      const faltantes = SAT_CATALOGO_POSTABLES.filter((c) => !existentes.has(c.code));
      if (faltantes.length === 0) {
        setAviso(`El catálogo SAT Anexo 24 ya está completo (${cuentas.length} cuentas registradas).`);
        return;
      }
      const rpcRes = await sb.rpc('cargar_catalogo_sat_entidad', {
        p_organization_id: org,
        p_legal_entity_id: ent,
        p_solo_postables: true,
      });
      if (!rpcRes.error && rpcRes.data) {
        const res = rpcRes.data as { insertadas?: number; total_entidad?: number };
        setAviso(`Catálogo SAT cargado: ${res.insertadas ?? 0} cuenta(s) nuevas (${res.total_entidad ?? cuentas.length} en total).`);
        await cargar();
        return;
      }
      // Respaldo cliente en lotes (si el RPC seed_sat_catalogo_anexo24.sql aún no se ejecuta en prod).
      let insertadas = 0;
      const chunkSize = 200;
      for (let i = 0; i < faltantes.length; i += chunkSize) {
        const slice = faltantes.slice(i, i + chunkSize).map((c) => ({
          organization_id: org,
          legal_entity_id: ent,
          account_code: c.code,
          account_name: c.name,
          account_type: c.accountType,
          sat_grouping_code: c.code,
          is_active: true,
        }));
        const ins = await sb.from('chart_of_accounts').insert(slice);
        if (ins.error) {
          if (/column .*is_active.* does not exist/i.test(ins.error.message)) {
            const retry = await sb.from('chart_of_accounts').insert(
              slice.map(({ is_active: _omit, ...rest }) => rest),
            );
            if (retry.error) throw new Error(retry.error.message);
          } else {
            throw new Error(ins.error.message);
          }
        }
        insertadas += slice.length;
      }
      setAviso(`Catálogo SAT Anexo 24 cargado: ${insertadas} cuenta(s) nuevas sin duplicar existentes.`);
      await cargar();
    } catch (e) {
      const amigable = errorParaUsuario(e, 'No se pudo cargar el catálogo SAT Anexo 24.');
      registrarError('catalogo/cargar-sat', amigable.tecnico);
      setError(amigable.mensaje);
    } finally {
      setGuardando(false);
    }
  }

  return (
    <Page>
      <PageHeader
        eyebrow="Contabilidad · Catálogo"
        title="Catálogo de cuentas"
        description={`${activeLegalEntity?.legal_name ?? 'Empresa'} · ${cuentas.length} cuentas · cada cuenta lleva su código agrupador SAT (Anexo 24).`}
        actions={<>
          <Button variant="secondary" disabled={!puedeEditar || !ent || guardando} onClick={() => void cargarCatalogoSat()}>
            {guardando ? 'Cargando…' : `Cargar catálogo SAT (${SAT_CATALOGO_POSTABLES.length})`}
          </Button>
          <Button variant="secondary" onClick={() => void abrirCopiar()}>Copiar de otra empresa</Button>
          <Button variant="primary" disabled={!puedeEditar || !ent} onClick={abrirAlta}>Nueva cuenta</Button>
        </>}
      />

      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4" aria-label="Filtros">
        <label className="flex flex-col gap-1 font-label-xs">Buscar<input className={inputCls} placeholder="Código, nombre o agrupador…" value={busqueda} onChange={(e) => setBusqueda(e.target.value)} /></label>
        <label className="flex flex-col gap-1 font-label-xs">Tipo<select className={inputCls} value={filtroTipo} onChange={(e) => setFiltroTipo(e.target.value)}><option value="all">Todos</option>{Object.entries(TIPO_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
        <label className="flex flex-col gap-1 font-label-xs">Estado<select className={inputCls} value={filtroEstado} onChange={(e) => setFiltroEstado(e.target.value)}><option value="all">Todas</option><option value="activa">Activas</option><option value="inactiva">Inactivas</option></select></label>
        <div className="flex items-end"><p className="font-body-sm text-on-surface-variant" role="status">{visibles.length} de {cuentas.length}</p></div>
      </div>

      {error && <ErrorAmigable compacto mensaje={error} onRetry={() => void cargar()} />}
      {aviso && <p role="status" className="rounded-lg bg-success-container/40 p-2 font-body-sm text-success">{aviso}</p>}
      {cargando && <p role="status" className="font-body-sm text-on-surface-variant">Cargando catálogo…</p>}

      <Panel>
        <PanelHeader title="Cuentas" description="El código agrupador alimenta el CATALOGO.XML del Anexo 24" />
        <div className="overflow-x-auto">
          <Table>
            <TableHeader><TableRow>
              <TableHead>Código</TableHead><TableHead>Nombre</TableHead><TableHead>Tipo</TableHead>
              <TableHead>Agrupador SAT</TableHead><TableHead>Naturaleza</TableHead><TableHead>Nivel</TableHead>
              <TableHead>Estado</TableHead><TableHead>Acciones</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {visibles.map((c) => (
                <TableRow key={c.id}>
                  <TableCell className="font-mono text-[12px]">{c.account_code}</TableCell>
                  <TableCell>{c.account_name}</TableCell>
                  <TableCell>{TIPO_LABEL[c.account_type] ?? c.account_type}</TableCell>
                  <TableCell className="font-mono text-[12px]">{c.sat_grouping_code ?? '—'}</TableCell>
                  <TableCell>{NATURALEZA[c.account_type] ?? '—'}</TableCell>
                  <TableCell className="tabular-nums">{nivelDe(c, porId)}</TableCell>
                  <TableCell><Badge variant={c.is_active ? 'success' : 'neutral'}>{c.is_active ? 'Activa' : 'Inactiva'}</Badge></TableCell>
                  <TableCell>
                    <div className="flex gap-1">
                      <Button size="sm" variant="ghost" disabled={!puedeEditar} onClick={() => abrirEdicion(c)}>Editar</Button>
                      <Button size="sm" variant="ghost" disabled={!puedeEditar || guardando} onClick={() => void alternarActiva(c)}>{c.is_active ? 'Desactivar' : 'Reactivar'}</Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
        {!cargando && visibles.length === 0 && <p className="px-5 py-6 font-body-sm text-on-surface-variant">Sin cuentas con estos filtros.</p>}
      </Panel>

      {(creando || editando) && (
        <Panel>
          <PanelHeader title={editando ? `Editar ${editando.account_code}` : 'Nueva cuenta'} description="El agrupador se elige del catálogo SAT; no se inventa." />
          <div className="grid gap-3 px-5 py-4 sm:grid-cols-2">
            <label className="flex flex-col gap-1 font-label-xs">Código<input className={inputCls} value={form.code} disabled={Boolean(editando)} onChange={(e) => setForm({ ...form, code: e.target.value })} /></label>
            <label className="flex flex-col gap-1 font-label-xs">Nombre<input className={inputCls} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
            <label className="flex flex-col gap-1 font-label-xs">Tipo<select className={inputCls} value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>{Object.entries(TIPO_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
            <label className="flex flex-col gap-1 font-label-xs">Agrupador SAT<select className={inputCls} value={form.sat} onChange={(e) => setForm({ ...form, sat: e.target.value })}><option value="">Selecciona…</option>{grupos.map((g) => <option key={g.code} value={g.code}>{g.code} · {g.name}</option>)}</select></label>
            <label className="flex flex-col gap-1 font-label-xs sm:col-span-2">Cuenta padre (opcional)<select className={inputCls} value={form.parent} onChange={(e) => setForm({ ...form, parent: e.target.value })}><option value="">Sin padre (nivel 1)</option>{cuentas.filter((c) => c.id !== editando?.id).map((c) => <option key={c.id} value={c.id}>{c.account_code} · {c.account_name}</option>)}</select></label>
            <div className="flex gap-2 sm:col-span-2">
              <Button variant="primary" disabled={guardando || !puedeEditar} onClick={() => void guardar()}>{guardando ? 'Guardando…' : 'Guardar'}</Button>
              <Button variant="secondary" onClick={() => { setCreando(false); setEditando(null); }}>Cancelar</Button>
            </div>
          </div>
        </Panel>
      )}

      {copiarOpen && (
        <Panel>
          <PanelHeader title="Copiar catálogo de otra empresa" description="Copia cuentas activas que aún no existan aquí. La jerarquía no se copia." />
          <div className="grid gap-3 px-5 py-4">
            <label className="flex flex-col gap-1 font-label-xs">Empresa de origen<select className={inputCls} value={copiarDe} onChange={(e) => setCopiarDe(e.target.value)}><option value="">Selecciona…</option>{empresas.map((e) => <option key={e.id} value={e.id}>{e.legal_name}</option>)}</select></label>
            <div className="flex gap-2">
              <Button variant="primary" disabled={!copiarDe || guardando || !puedeEditar} onClick={() => void copiarCatalogo()}>{guardando ? 'Copiando…' : 'Copiar cuentas'}</Button>
              <Button variant="secondary" onClick={() => setCopiarOpen(false)}>Cancelar</Button>
            </div>
          </div>
        </Panel>
      )}
    </Page>
  );
}
