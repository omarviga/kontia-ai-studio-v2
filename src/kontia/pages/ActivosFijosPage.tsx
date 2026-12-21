// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
import { useEffect, useMemo, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { getSupabase } from '../lib/supabase';
import {
  crearActivo, depreciacionDelPeriodo, generarPropuestaDepreciacion, listarActivos,
  type ActivoFijo,
} from '../services/activosFijosService';
import type { MetodoDepreciacion } from '../services/contabilidad/calculadoraFinanciera';
import { cargarEmpresasYActiva } from '@/kontia/hooks/useActiveEntity';
import { PageHeader } from '@/kontia/components/ui/page';

type Entidad = { id: string; rfc: string; legal_name: string | null };
type Cuenta = { id: string; code: string; name: string; type: string };
const dinero = (n: number) => n.toLocaleString('es-MX', { style: 'currency', currency: 'MXN' });
const INPUT = 'w-full rounded-lg border border-outline-variant bg-surface-container-lowest p-2 text-sm';

export function ActivosFijosPage() {
  const { activeOrganization } = useAuth();
  const org = activeOrganization?.id ?? '';
  const [entidades, setEntidades] = useState<Entidad[]>([]);
  const [entidad, setEntidad] = useState('');
  const [cuentas, setCuentas] = useState<Cuenta[]>([]);
  const [activos, setActivos] = useState<ActivoFijo[]>([]);
  const [mes, setMes] = useState(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit' }).format(new Date()).slice(0, 7) + '-01');
  const [cargando, setCargando] = useState(false);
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
    setCargando(true); setError(null);
    void Promise.all([
      listarActivos(org, entidad),
      getSupabase().from('chart_of_accounts').select('id,account_code,account_name,account_type').eq('organization_id', org).eq('legal_entity_id', entidad).eq('is_active', true).in('account_type', ['asset', 'expense']).order('account_code'),
    ]).then(([a, c]) => {
      if (!vivo) return;
      setActivos(a);
      setCuentas(((c.data ?? []) as Array<Record<string, unknown>>).map((x) => ({ id: String(x.id), code: String(x.account_code), name: String(x.account_name), type: String(x.account_type) })));
    }).catch((e) => { if (vivo) setError((e as Error).message); }).finally(() => { if (vivo) setCargando(false); });
    return () => { vivo = false; };
  }, [org, entidad]);

  const filas = useMemo(() => activos.map((a) => {
    const r = depreciacionDelPeriodo(a, mes);
    return { activo: a, renglon: r, mensual: r?.depreciacion ?? 0, acumulada: r?.acumulada ?? 0, libros: r?.valorLibros ?? a.cost };
  }), [activos, mes]);

  const alta = async (form: FormData) => {
    if (!org || !entidad) return;
    setError(null);
    try {
      await crearActivo({
        organizationId: org, legalEntityId: entidad,
        name: String(form.get('name') ?? ''), description: String(form.get('description') ?? '') || undefined,
        category: String(form.get('category') ?? '') || undefined,
        acquisitionDate: String(form.get('acquisitionDate') ?? ''),
        cost: Number(form.get('cost') ?? 0), residual: Number(form.get('residual') ?? 0),
        usefulLifeYears: Number(form.get('life') ?? 1), method: String(form.get('method') ?? 'linea_recta') as MetodoDepreciacion,
        expenseAccountId: String(form.get('expenseAccount') ?? '') || undefined,
        accumulatedAccountId: String(form.get('accumulatedAccount') ?? '') || undefined,
        assetAccountId: String(form.get('assetAccount') ?? '') || undefined,
      });
      setAviso('Activo registrado.');
      setActivos(await listarActivos(org, entidad));
    } catch (e) { setError((e as Error).message); }
  };

  const depreciar = async (a: ActivoFijo) => {
    if (!org) return;
    setError(null); setAviso(null);
    try {
      const r = await generarPropuestaDepreciacion({ organizationId: org, assetId: a.id, periodo: mes });
      setAviso('Propuesta de depreciación creada: ' + r.proposalId + ' por ' + dinero(r.depreciation));
      setActivos(await listarActivos(org, entidad));
    } catch (e) { setError((e as Error).message); }
  };

  return (
    <main className="mx-auto max-w-7xl space-y-5 p-6">
      <PageHeader
        eyebrow="Contabilizar"
        title="Activos fijos"
        description="Registro, depreciación mensual y propuesta de póliza. La póliza queda en borrador y requiere aprobación humana."
        actions={
          <div className="flex flex-wrap items-end gap-2">
            <label className="text-xs text-on-surface-variant">Entidad
              <select className={INPUT + ' ml-2 inline-block w-auto'} value={entidad} onChange={(e) => setEntidad(e.target.value)}>
                {entidades.map((x) => <option key={x.id} value={x.id}>{x.legal_name || x.rfc} · {x.rfc}</option>)}
              </select>
            </label>
            <label className="text-xs text-on-surface-variant">Mes
              <input type="month" className={INPUT + ' ml-2 inline-block w-auto'} value={mes.slice(0, 7)} onChange={(e) => setMes(e.target.value + '-01')} />
            </label>
          </div>
        }
      />

      {error && <p role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800">{error}</p>}
      {aviso && <p className="rounded-lg border border-emerald-300 bg-emerald-50 p-3 text-sm text-emerald-900">{aviso}</p>}
      {cargando && <p className="text-sm text-on-surface-variant">Cargando activos…</p>}

      <details className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4">
        <summary className="cursor-pointer font-semibold">Registrar activo fijo</summary>
        <form className="mt-3 grid gap-3 md:grid-cols-3" onSubmit={(e) => { e.preventDefault(); void alta(new FormData(e.currentTarget)); }}>
          <label className="text-xs">Nombre<input name="name" required className={INPUT} /></label>
          <label className="text-xs">Categoría<input name="category" className={INPUT} placeholder="Equipo de transporte" /></label>
          <label className="text-xs">Fecha de adquisición<input name="acquisitionDate" type="date" required className={INPUT} /></label>
          <label className="text-xs">Costo<input name="cost" type="number" min="0" step="0.01" required className={INPUT} /></label>
          <label className="text-xs">Valor residual<input name="residual" type="number" min="0" step="0.01" defaultValue="0" className={INPUT} /></label>
          <label className="text-xs">Vida útil (años)<input name="life" type="number" min="1" step="1" defaultValue="5" required className={INPUT} /></label>
          <label className="text-xs">Método
            <select name="method" className={INPUT}><option value="linea_recta">Línea recta</option><option value="suma_anios">Suma de años</option><option value="saldo_decreciente">Saldo decreciente doble</option></select>
          </label>
          <label className="text-xs">Cuenta de gasto
            <select name="expenseAccount" className={INPUT}><option value="">Selecciona</option>{cuentas.filter((c) => c.type === 'expense').map((c) => <option key={c.id} value={c.id}>{c.code} · {c.name}</option>)}</select>
          </label>
          <label className="text-xs">Cuenta depreciación acumulada
            <select name="accumulatedAccount" className={INPUT}><option value="">Selecciona</option>{cuentas.filter((c) => c.type === 'asset').map((c) => <option key={c.id} value={c.id}>{c.code} · {c.name}</option>)}</select>
          </label>
          <label className="text-xs md:col-span-2">Descripción<input name="description" className={INPUT} /></label>
          <button type="submit" className="self-end rounded-lg bg-primary px-4 py-2 text-sm font-medium text-on-primary">Guardar activo</button>
        </form>
      </details>

      <section className="overflow-x-auto rounded-xl border border-outline-variant bg-surface-container-lowest">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-outline-variant text-xs uppercase tracking-wide text-on-surface-variant">
            <tr><th className="p-3">Activo</th><th className="p-3 text-right">Costo</th><th className="p-3 text-right">Depreciación mes</th><th className="p-3 text-right">Acumulada</th><th className="p-3 text-right">Valor libros</th><th className="p-3">Acción</th></tr>
          </thead>
          <tbody>
            {filas.map(({ activo: a, renglon, mensual, acumulada, libros }) => (
              <tr key={a.id} className="border-b border-outline-variant/60">
                <td className="p-3"><span className="block font-medium">{a.name}</span><span className="text-xs text-on-surface-variant">{a.category || 'Sin categoría'} · {a.method}</span></td>
                <td className="p-3 text-right font-mono">{dinero(a.cost)}</td>
                <td className="p-3 text-right font-mono">{renglon ? dinero(mensual) : '—'}</td>
                <td className="p-3 text-right font-mono">{renglon ? dinero(acumulada) : '—'}</td>
                <td className="p-3 text-right font-mono">{renglon ? dinero(libros) : dinero(a.cost)}</td>
                <td className="p-3">{renglon ? <button type="button" className="rounded-lg border border-outline-variant px-3 py-1.5 text-xs" onClick={() => void depreciar(a)}>Generar póliza</button> : <span className="text-xs text-on-surface-variant">Sin depreciación en el mes</span>}</td>
              </tr>
            ))}
            {filas.length === 0 && <tr><td colSpan={6} className="p-4 text-sm text-on-surface-variant">Sin activos registrados.</td></tr>}
          </tbody>
        </table>
      </section>

      <p className="text-xs text-on-surface-variant">
        La depreciación se calcula por mes completo desde el mes de adquisición. La propuesta usa Debe gasto por depreciación / Haber depreciación acumulada. No se postea automáticamente.
      </p>
    </main>
  );
}
