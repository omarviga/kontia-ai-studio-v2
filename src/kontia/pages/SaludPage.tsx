import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { getSupabase } from '../lib/supabase';

type Check = { key: string; label: string; value: number | null; tone: 'ok' | 'warn' | 'error' | 'muted'; detail?: string; to?: string };
const card = 'rounded-xl border border-outline-variant bg-surface-container-lowest p-4';

export function SaludPage() {
  const { activeOrganization } = useAuth();
  const org = activeOrganization?.id ?? '';
  const [checks, setChecks] = useState<Check[]>([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actualizado, setActualizado] = useState<string>('');

  const cargar = async () => {
    if (!org) return;
    setCargando(true); setError(null);
    const sb = getSupabase();
    const pendientes = async (table: string, filter: (q: any) => any, label: string, detail: string, to: string): Promise<Check> => {
      try {
        let q = sb.from(table).select('*', { count: 'exact', head: true }).eq('organization_id', org);
        q = filter(q);
        const { count, error: e } = await q;
        if (e) throw new Error(e.message);
        return { key: table + label, label, value: count ?? 0, tone: (count ?? 0) > 0 ? 'warn' : 'ok', detail, to };
      } catch (e) {
        return { key: table + label, label, value: null, tone: 'error', detail: 'Sin acceso o error: ' + (e as Error).message };
      }
    };
    try {
      const audit = await sb.from('audit_events').select('*', { count: 'exact', head: true }).eq('organization_id', org);
      const resultado = await Promise.all([
        pendientes('accounting_proposals', (q) => q.eq('status', 'draft'), 'Propuestas contables pendientes', 'Pólizas propuestas sin aprobar.', '/contabilidad/electronica'),
        pendientes('bank_transactions', (q) => q.eq('status', 'pending'), 'Movimientos bancarios pendientes', 'Movimientos sin conciliar.', '/conciliacion'),
        pendientes('payment_collections', (q) => q.eq('conciliation_status', 'pending'), 'Cobros sin conciliar', 'Cobros confirmados sin evidencia bancaria.', '/cobranza'),
        pendientes('fixed_asset_depreciations', (q) => q.is('proposal_id', null), 'Depreciaciones sin propuesta', 'Filas de depreciación sin póliza propuesta.', '/contabilidad/activos-fijos'),
        pendientes('journal_templates', (q) => q.eq('status', 'active'), 'Plantillas activas', 'Revisar que se generen en su ciclo.', '/contabilidad/plantillas'),
      ]);
      const auditCount = audit.error ? null : audit.count ?? 0;
      setChecks([
        { key: 'db', label: 'Conexión Supabase', value: 1, tone: 'ok', detail: 'Consulta respondida correctamente.' },
        { key: 'audit', label: 'Eventos de auditoría', value: auditCount, tone: audit.error ? 'error' : 'ok', detail: audit.error ? 'No se pudo leer la auditoría.' : 'Tabla append-only; sólo lectura.', to: '/configuracion/auditoria' },
        ...resultado.map((c): Check => c.label === 'Plantillas activas' ? { ...c, tone: 'ok' } : c),
      ]);
      setActualizado(new Date().toLocaleString('es-MX'));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCargando(false);
    }
  };

  useEffect(() => { void cargar(); }, [org]);

  return (
    <main className="mx-auto max-w-6xl space-y-5 p-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">Salud operativa</h1>
          <p className="mt-1 max-w-3xl text-sm text-on-surface-variant">
            Diagnóstico de la organización: pendientes contables, bancarios y de activos. No sustituye un sistema
            de monitoreo externo ni una revisión de respaldos.
          </p>
        </div>
        <button type="button" className="rounded-lg border border-outline-variant px-4 py-2 text-sm" onClick={() => void cargar()} disabled={cargando}>
          {cargando ? 'Actualizando…' : 'Actualizar'}
        </button>
      </header>

      {error && <p role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800">{error}</p>}
      <p className="text-xs text-on-surface-variant">Actualizado: {actualizado || '—'}</p>

      <section className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
        {checks.map((c) => (
          <div key={c.key} className={card}>
            <p className="text-xs uppercase tracking-wide text-on-surface-variant">{c.label}</p>
            <p className="mt-1 text-2xl font-bold">{c.value === null ? '—' : c.value}</p>
            <p className={'mt-1 text-xs ' + (c.tone === 'error' ? 'text-red-700' : c.tone === 'warn' ? 'text-amber-800' : 'text-on-surface-variant')}>{c.detail}</p>
            {c.to && <Link to={c.to} className="mt-2 inline-block text-xs underline">Abrir módulo</Link>}
          </div>
        ))}
      </section>

      <section className={card}>
        <h2 className="font-semibold">Qué revisar</h2>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-on-surface-variant">
          <li>Propuestas en borrador: requieren aprobación humana antes de contabilizar.</li>
          <li>Movimientos y cobros pendientes: no son errores por sí solos; son trabajo de conciliación.</li>
          <li>Depreciaciones sin propuesta: activos del mes que aún no generan póliza.</li>
          <li>La auditoría es append-only; si la lectura falla, revisa permisos o migración 0118.</li>
        </ul>
      </section>
    </main>
  );
}
