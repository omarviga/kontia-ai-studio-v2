// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
import { useEffect, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { getSupabase } from '../lib/supabase';
import { cargarEmpresasYActiva } from '@/kontia/hooks/useActiveEntity';
import {
  cambiarEstadoPlantilla, crearPlantilla, generarPropuestaPlantilla, listarPlantillas,
  validarLineasPlantilla, type FrecuenciaPlantilla, type LineaPlantilla, type PlantillaPoliza,
} from '../services/plantillasService';

type Entidad = { id: string; rfc: string; legal_name: string | null };
type Cuenta = { id: string; code: string; name: string; type: string };
const INPUT = 'rounded-lg border border-outline-variant bg-surface-container-lowest p-2 text-sm';
const lineaVacia = (): LineaPlantilla => ({ account_id: '', concept: '', debit: '', credit: '' });

export function PlantillasPage() {
  const { activeOrganization } = useAuth();
  const org = activeOrganization?.id ?? '';
  const [entidades, setEntidades] = useState<Entidad[]>([]);
  const [entidad, setEntidad] = useState('');
  const [cuentas, setCuentas] = useState<Cuenta[]>([]);
  const [plantillas, setPlantillas] = useState<PlantillaPoliza[]>([]);
  const [mes, setMes] = useState(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit' }).format(new Date()).slice(0, 7) + '-01');
  const [lineas, setLineas] = useState<LineaPlantilla[]>([lineaVacia(), lineaVacia()]);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);

  useEffect(() => {
    if (!org) return;
    void cargarEmpresasYActiva(org).then(({ entities: lista, activa }) => {
      setEntidades(lista); setEntidad((prev) => prev || activa || lista[0]?.id || '');
    });
  }, [org]);

  useEffect(() => {
    if (!org || !entidad) return;
    let vivo = true;
    void Promise.all([
      listarPlantillas(org, entidad),
      getSupabase().from('chart_of_accounts').select('id,account_code,account_name,account_type').eq('organization_id', org).eq('legal_entity_id', entidad).eq('is_active', true).order('account_code'),
    ]).then(([p, c]) => {
      if (!vivo) return;
      setPlantillas(p);
      setCuentas(((c.data ?? []) as Array<Record<string, unknown>>).map((x) => ({ id: String(x.id), code: String(x.account_code), name: String(x.account_name), type: String(x.account_type) })));
    }).catch((e) => { if (vivo) setError((e as Error).message); });
    return () => { vivo = false; };
  }, [org, entidad]);

  const alta = async (form: FormData) => {
    if (!org || !entidad) return;
    setError(null); setAviso(null);
    try {
      const v = validarLineasPlantilla(lineas);
      if (!v.valido) throw new Error(v.errores.join(' '));
      await crearPlantilla({
        organizationId: org, legalEntityId: entidad,
        name: String(form.get('name') ?? ''), concept: String(form.get('concept') ?? ''),
        frequency: String(form.get('frequency') ?? 'monthly') as FrecuenciaPlantilla,
        dayOfMonth: Number(form.get('day') ?? 1), startDate: String(form.get('startDate') ?? ''),
        endDate: String(form.get('endDate') ?? '') || null, lines: lineas,
      });
      setAviso('Plantilla creada.');
      setLineas([lineaVacia(), lineaVacia()]);
      setPlantillas(await listarPlantillas(org, entidad));
    } catch (e) { setError((e as Error).message); }
  };

  const generar = async (p: PlantillaPoliza) => {
    if (!org) return;
    setError(null); setAviso(null);
    try {
      const r = await generarPropuestaPlantilla({ organizationId: org, plantillaId: p.id, periodo: mes });
      setAviso('Propuesta creada: ' + r.proposalId + ' para ' + r.periodo);
      setPlantillas(await listarPlantillas(org, entidad));
    } catch (e) { setError((e as Error).message); }
  };

  const editarLinea = (i: number, campo: keyof LineaPlantilla, valor: string) => {
    setLineas((prev) => prev.map((l, j) => j === i ? { ...l, [campo]: valor } : l));
  };

  return (
    <main className="mx-auto max-w-7xl space-y-5 p-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">Plantillas recurrentes</h1>
          <p className="mt-1 max-w-3xl text-sm text-on-surface-variant">
            Pólizas que se repiten: renta, servicios, depreciación o cualquier asiento periódico. Generar una propuesta no la postea.
          </p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-xs text-on-surface-variant">Entidad
            <select className={INPUT + ' ml-2'} value={entidad} onChange={(e) => setEntidad(e.target.value)}>
              {entidades.map((x) => <option key={x.id} value={x.id}>{x.legal_name || x.rfc} · {x.rfc}</option>)}
            </select>
          </label>
          <label className="text-xs text-on-surface-variant">Mes a generar
            <input type="month" className={INPUT + ' ml-2'} value={mes.slice(0, 7)} onChange={(e) => setMes(e.target.value + '-01')} />
          </label>
        </div>
      </header>

      {error && <p role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800">{error}</p>}
      {aviso && <p className="rounded-lg border border-emerald-300 bg-emerald-50 p-3 text-sm text-emerald-900">{aviso}</p>}

      <details className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4" open>
        <summary className="cursor-pointer font-semibold">Nueva plantilla</summary>
        <form className="mt-3 space-y-3" onSubmit={(e) => { e.preventDefault(); void alta(new FormData(e.currentTarget)); }}>
          <div className="grid gap-3 md:grid-cols-4">
            <label className="text-xs">Nombre<input name="name" required className={INPUT + ' w-full'} /></label>
            <label className="text-xs">Concepto<input name="concept" required className={INPUT + ' w-full'} placeholder="Renta oficina" /></label>
            <label className="text-xs">Frecuencia
              <select name="frequency" className={INPUT + ' w-full'}><option value="monthly">Mensual</option><option value="quarterly">Trimestral</option><option value="annual">Anual</option></select>
            </label>
            <label className="text-xs">Día del mes<input name="day" type="number" min="1" max="28" defaultValue="1" className={INPUT + ' w-full'} /></label>
            <label className="text-xs">Inicio<input name="startDate" type="date" required className={INPUT + ' w-full'} /></label>
            <label className="text-xs">Fin (opcional)<input name="endDate" type="date" className={INPUT + ' w-full'} /></label>
          </div>
          <div className="space-y-2">
            {lineas.map((l, i) => (
              <div key={i} className="grid gap-2 md:grid-cols-5">
                <select className={INPUT} value={l.account_id} onChange={(e) => editarLinea(i, 'account_id', e.target.value)}>
                  <option value="">Cuenta</option>{cuentas.map((c) => <option key={c.id} value={c.id}>{c.code} · {c.name}</option>)}
                </select>
                <input className={INPUT + ' md:col-span-2'} placeholder="Concepto" value={l.concept} onChange={(e) => editarLinea(i, 'concept', e.target.value)} />
                <input className={INPUT} placeholder="Debe" type="number" step="0.01" value={l.debit} onChange={(e) => editarLinea(i, 'debit', e.target.value)} />
                <input className={INPUT} placeholder="Haber" type="number" step="0.01" value={l.credit} onChange={(e) => editarLinea(i, 'credit', e.target.value)} />
              </div>
            ))}
            <button type="button" className={INPUT} onClick={() => setLineas((prev) => [...prev, lineaVacia()])}>+ Partida</button>
          </div>
          <div className="text-xs text-on-surface-variant">Debe y Haber deben cuadrar al centavo. Usa una sola columna por partida.</div>
          <button type="submit" className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-on-primary">Guardar plantilla</button>
        </form>
      </details>

      <section className="overflow-x-auto rounded-xl border border-outline-variant bg-surface-container-lowest">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-outline-variant text-xs uppercase tracking-wide text-on-surface-variant">
            <tr><th className="p-3">Plantilla</th><th className="p-3">Frecuencia</th><th className="p-3">Inicio / fin</th><th className="p-3">Último periodo</th><th className="p-3">Estado</th><th className="p-3">Acciones</th></tr>
          </thead>
          <tbody>
            {plantillas.map((p) => (
              <tr key={p.id} className="border-b border-outline-variant/60">
                <td className="p-3"><span className="block font-medium">{p.name}</span><span className="text-xs text-on-surface-variant">{p.concept}</span></td>
                <td className="p-3 text-xs">{p.frequency === 'monthly' ? 'Mensual' : p.frequency === 'quarterly' ? 'Trimestral' : 'Anual'} · día {p.dayOfMonth}</td>
                <td className="p-3 text-xs">{p.startDate} / {p.endDate || 'sin fin'}</td>
                <td className="p-3 text-xs">{p.lastGeneratedPeriod || '—'}</td>
                <td className="p-3 text-xs">{p.status === 'active' ? 'Activa' : 'Pausada'}</td>
                <td className="flex flex-wrap gap-2 p-3">
                  <button type="button" className="rounded-lg border border-outline-variant px-3 py-1.5 text-xs" onClick={() => void generar(p)}>Generar propuesta</button>
                  <button type="button" className="rounded-lg border border-outline-variant px-3 py-1.5 text-xs" onClick={() => void cambiarEstadoPlantilla(org, p.id, p.status === 'active' ? 'paused' : 'active').then(async () => setPlantillas(await listarPlantillas(org, entidad)))}>{p.status === 'active' ? 'Pausar' : 'Activar'}</button>
                </td>
              </tr>
            ))}
            {plantillas.length === 0 && <tr><td colSpan={6} className="p-4 text-sm text-on-surface-variant">Sin plantillas registradas.</td></tr>}
          </tbody>
        </table>
      </section>
      <p className="text-xs text-on-surface-variant">La generación es idempotente por plantilla y mes. La propuesta queda en Contabilidad electrónica para aprobación.</p>
    </main>
  );
}
