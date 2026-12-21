/**
 * KONTIA — Cuentas por defecto (configuración)
 * ---------------------------------------------------------------------------
 * El contador asigna, por tipo de operación, la cuenta que se propondrá al automatizar pólizas.
 */
import { useEffect, useMemo, useState } from 'react';
import { useAuth } from '@/kontia/contexts/AuthContext';
import { getSupabase } from '@/kontia/lib/supabase';
import {
  TIPOS_CUENTA_DEFECTO,
  obtenerCuentasPorDefecto,
  guardarCuentaPorDefecto,
  type MapaCuentaDefecto,
  type TipoCuentaDefecto,
} from '@/kontia/services/contabilidad/cuentaPorDefectoService';
import {
  eliminarReglaClasificacion,
  listarReglasClasificacion,
  type ReglaClasificacion,
} from '@/kontia/services/contabilidad/reglasClasificacionService';
import { cargarEmpresasYActiva } from '@/kontia/hooks/useActiveEntity';

const INPUT = 'rounded-lg border border-outline-variant bg-surface-container-lowest px-2 py-1.5 font-body-sm';

export default function CuentasPorDefectoPage() {
  const { activeOrganization } = useAuth();
  const orgId = activeOrganization?.id ?? null;
  const [entityId, setEntityId] = useState<string | null>(null);
  const [cuentas, setCuentas] = useState<Array<{ id: string; account_code: string; account_name: string }>>([]);
  const [mapa, setMapa] = useState<MapaCuentaDefecto | null>(null);
  const [reglas, setReglas] = useState<ReglaClasificacion[]>([]);
  const [cargando, setCargando] = useState(true);
  const [mensaje, setMensaje] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!orgId) return;
    let vivo = true;
    void (async () => {
      const sb = getSupabase();
      const { activa } = await cargarEmpresasYActiva(orgId);
      if (!vivo || !activa) return;
      const id = activa;
      setEntityId(id);
      const todos: typeof cuentas = [];
      for (let n = 0; ; n += 500) {
        const { data, error: err } = await sb.from('chart_of_accounts')
          .select('id, account_code, account_name')
          .eq('organization_id', orgId).eq('legal_entity_id', id).eq('is_active', true)
          .order('account_code').range(n, n + 499);
        if (err) { setError(err.message); break; }
        todos.push(...(data ?? []));
        if ((data ?? []).length < 500) break;
      }
      setCuentas(todos);
      setMapa(await obtenerCuentasPorDefecto(id));
      try {
        setReglas(await listarReglasClasificacion(orgId, id));
      } catch (e) {
        // La tabla de reglas puede no existir todavía (migración 0214 pendiente):
        // no se bloquea la configuración de cuentas por defecto por eso.
        setError((e as Error).message);
      }
      setCargando(false);
    })();
    return () => { vivo = false; };
  }, [orgId]);

  const seleccionadas = useMemo(() => {
    const m = new Map<string, string>();
    for (const c of cuentas) if (!m.has(c.id)) m.set(c.id, `${c.account_code} · ${c.account_name}`);
    return m;
  }, [cuentas]);

  const guardar = async (tipo: TipoCuentaDefecto, cuentaId: string) => {
    if (!orgId || !entityId) return;
    setMensaje(null);
    setError(null);
    try {
      await guardarCuentaPorDefecto({ organizationId: orgId, legalEntityId: entityId, tipo, cuentaId });
      setMapa((prev) => (prev ? { ...prev, [tipo]: cuentaId } : prev));
      setMensaje('Cuenta por defecto guardada.');
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const borrarRegla = async (id: string) => {
    if (!orgId) return;
    setMensaje(null);
    setError(null);
    try {
      await eliminarReglaClasificacion(orgId, id);
      setReglas((prev) => prev.filter((r) => r.id !== id));
      setMensaje('Regla eliminada.');
    } catch (e) {
      setError((e as Error).message);
    }
  };

  if (cargando) return <main className="portfolio-page"><p className="font-body-sm text-on-surface-variant">Cargando cuentas por defecto…</p></main>;

  return (
    <main className="portfolio-page space-y-5">
      <header className="portfolio-heading">
        <div>
          <p className="report-eyebrow">CONFIGURACIÓN</p>
          <h1>Cuentas por defecto</h1>
          <p className="font-body-sm text-on-surface-variant">Se proponen al automatizar pólizas desde CFDI. Sin asignar, no se propone cuenta.</p>
        </div>
      </header>

      {error && <p role="alert" className="rounded-lg bg-rose-50 p-2 font-body-sm text-rose-800">{error}</p>}
      {mensaje && <p className="rounded-lg bg-emerald-50 p-2 font-body-sm text-emerald-800">{mensaje}</p>}

      <section className="portfolio-panel p-5 space-y-3">
        {TIPOS_CUENTA_DEFECTO.map(({ tipo, nombre }) => (
          <div key={tipo} className="flex flex-wrap items-center gap-3">
            <span className="w-64 font-label-sm">{nombre}</span>
            <select
              className={INPUT}
              value={mapa?.[tipo] ?? ''}
              onChange={(e) => void guardar(tipo, e.target.value)}
            >
              <option value="">— sin asignar —</option>
              {cuentas.map((c) => (
                <option key={c.id} value={c.id}>{seleccionadas.get(c.id) ?? c.account_code}</option>
              ))}
            </select>
          </div>
        ))}
      </section>

      <section className="portfolio-panel p-5 space-y-3">
        <div>
          <h2 className="font-label-sm">Reglas por proveedor + clave</h2>
          <p className="font-body-sm text-on-surface-variant">
            Se crean al marcar «Regla …» al aplicar una clasificación en Facturas.
            Tienen prioridad sobre el historial y sobre la cuenta por defecto.
          </p>
        </div>
        {reglas.length === 0 ? (
          <p className="font-body-sm text-on-surface-variant">Aún no hay reglas aprendidas para esta empresa.</p>
        ) : (
          <ul className="divide-y divide-outline-variant">
            {reglas.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-3 py-2">
                <span className="font-mono text-xs">{r.contraparteRfc}</span>
                <span className="font-mono text-xs text-on-surface-variant">{r.claveProdserv}</span>
                <span className="flex-1 font-body-sm">{seleccionadas.get(r.cuentaId) ?? r.cuentaId}</span>
                <span className="font-label-xs text-on-surface-variant">
                  {r.origen === 'correccion_humana' ? 'corrección' : r.origen === 'manual' ? 'manual' : 'importación'}
                </span>
                <button
                  type="button"
                  className="rounded border border-rose-300 px-2 py-1 font-label-xs text-rose-700"
                  onClick={() => void borrarRegla(r.id)}
                >
                  Eliminar
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}
