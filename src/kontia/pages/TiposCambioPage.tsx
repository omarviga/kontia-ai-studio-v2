import { useEffect, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { getSupabase } from '../lib/supabase';
import { guardarTipoCambio, listarTiposCambio, type TipoCambio } from '../services/tiposCambioService';

const INPUT = 'w-full rounded-lg border border-outline-variant bg-surface-container-lowest p-2 text-sm';
export function TiposCambioPage() {
  const { activeRole, activeOrganization } = useAuth();
  const puede = ['owner', 'admin'].includes(activeRole ?? '');
  const [tasas, setTasas] = useState<TipoCambio[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [cargando, setCargando] = useState(false);
  const [sincronizando, setSincronizando] = useState(false);

  const cargar = async () => {
    setCargando(true); setError(null);
    try { setTasas(await listarTiposCambio()); }
    catch (e) { setError((e as Error).message); }
    finally { setCargando(false); }
  };
  useEffect(() => { void cargar(); }, []);

  const sincronizar = async () => {
    if (!activeOrganization?.id) return;
    setSincronizando(true); setError(null); setAviso(null);
    try {
      const { data: { session } } = await getSupabase().auth.getSession();
      if (!session?.access_token) throw new Error('Sesión expirada.');
      const response = await fetch('/api/exchange-rates/sync', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + session.access_token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ organization_id: activeOrganization.id }),
      });
      const payload = (await response.json().catch(() => null)) as { ok?: boolean; inserted?: number; message?: string; error?: string } | null;
      if (!response.ok) throw new Error(payload?.error ?? 'No se pudo sincronizar Banxico.');
      setAviso('Sincronización Banxico: ' + (payload?.inserted ?? 0) + ' tipo(s) de cambio. ' + (payload?.message ?? ''));
      await cargar();
    } catch (e) { setError((e as Error).message); }
    finally { setSincronizando(false); }
  };

  const alta = async (form: FormData) => {
    setError(null); setAviso(null);
    try {
      await guardarTipoCambio({
        rateDate: String(form.get('date') ?? ''),
        fromCurrency: String(form.get('currency') ?? ''),
        rateDof: Number(form.get('rate') ?? 0),
        rateSat: Number(form.get('rateSat') ?? 0) || null,
      });
      setAviso('Tipo de cambio guardado.');
      await cargar();
    } catch (e) { setError((e as Error).message); }
  };

  return (
    <main className="mx-auto max-w-5xl space-y-5 p-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
        <h1 className="text-2xl font-bold">Tipos de cambio</h1>
        <p className="mt-1 max-w-3xl text-sm text-on-surface-variant">
          Catálogo de tipos de cambio DOF/administrados por fecha y moneda. Se usa para sugerir el tipo de cambio
          en facturas extranjeras; el contador siempre puede corregirlo.
        </p>
        </div>
        {puede && <button type="button" className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-on-primary disabled:opacity-50" disabled={sincronizando} onClick={() => void sincronizar()}>{sincronizando ? 'Sincronizando…' : 'Sincronizar Banxico'}</button>}
      </header>
      {error && <p role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800">{error}</p>}
      {aviso && <p className="rounded-lg border border-emerald-300 bg-emerald-50 p-3 text-sm text-emerald-900">{aviso}</p>}

      {puede ? (
        <details className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4" open>
          <summary className="cursor-pointer font-semibold">Cargar tipo de cambio</summary>
          <form className="mt-3 grid gap-3 md:grid-cols-4" onSubmit={(e) => { e.preventDefault(); void alta(new FormData(e.currentTarget)); }}>
            <label className="text-xs">Fecha<input name="date" type="date" required className={INPUT} /></label>
            <label className="text-xs">Moneda<input name="currency" defaultValue="USD" maxLength={3} required className={INPUT} /></label>
            <label className="text-xs">Tipo DOF<input name="rate" type="number" min="0.000001" step="0.000001" required className={INPUT} /></label>
            <label className="text-xs">Tipo SAT (opcional)<input name="rateSat" type="number" min="0" step="0.000001" className={INPUT} /></label>
            <div className="md:col-span-4"><button type="submit" className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-on-primary">Guardar</button></div>
          </form>
        </details>
      ) : <p className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">Sólo owner/admin puede administrar el catálogo.</p>}

      <section className="overflow-x-auto rounded-xl border border-outline-variant bg-surface-container-lowest">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-outline-variant text-xs uppercase tracking-wide text-on-surface-variant"><tr><th className="p-3">Fecha</th><th className="p-3">Moneda</th><th className="p-3 text-right">DOF</th><th className="p-3 text-right">SAT</th><th className="p-3">Fuente</th></tr></thead>
          <tbody>
            {tasas.map((t) => <tr key={t.rateDate + t.fromCurrency} className="border-b border-outline-variant/60"><td className="p-3">{t.rateDate}</td><td className="p-3">{t.fromCurrency} → {t.toCurrency}</td><td className="p-3 text-right font-mono">{t.rateDof}</td><td className="p-3 text-right font-mono">{t.rateSat ?? '—'}</td><td className="p-3 text-xs">{t.source}</td></tr>)}
            {tasas.length === 0 && !cargando && <tr><td colSpan={5} className="p-4 text-sm text-on-surface-variant">Sin tipos de cambio cargados.</td></tr>}
          </tbody>
        </table>
      </section>
    </main>
  );
}
