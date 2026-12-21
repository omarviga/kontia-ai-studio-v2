import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { RefreshCw, CheckCircle2, AlertTriangle, CloudOff } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { getSupabase, supabaseConfig } from '../../lib/supabase';
import { EVENTO_CFDI_ACTUALIZADO } from '../../lib/invalidarCfdi';
import {
  derivarEstadoSalud,
  formatearHace,
  verificarSaludSupabase,
  type RealtimeChannelState,
  type SupabaseHealthSnapshot,
  type SupabaseHealthStatus,
} from '../../services/supabaseHealth';

const INTERVALO_SONDEO_MS = 30_000;

const ESTILOS_ESTADO: Record<
  SupabaseHealthStatus,
  { pill: string; dot: string; label: string; headline: string }
> = {
  connected: {
    pill: 'border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100',
    dot: 'bg-emerald-500',
    label: 'Supabase en línea',
    headline: 'Sincronización en la nube activa',
  },
  degraded: {
    pill: 'border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100',
    dot: 'bg-amber-500',
    label: 'Sync degradada',
    headline: 'Conexión lenta o parcial',
  },
  offline: {
    pill: 'border-rose-200 bg-rose-50 text-rose-800 hover:bg-rose-100',
    dot: 'bg-rose-500',
    label: 'Sin conexión',
    headline: 'Sin enlace con Supabase',
  },
  unconfigured: {
    pill: 'border-slate-200 bg-slate-100 text-slate-700 hover:bg-slate-200',
    dot: 'bg-slate-400',
    label: 'Cloud pendiente',
    headline: 'Supabase sin configurar',
  },
  checking: {
    pill: 'border-sky-200 bg-sky-50 text-sky-800 hover:bg-sky-100',
    dot: 'bg-sky-500 animate-pulse',
    label: 'Verificando…',
    headline: 'Comprobando conexión…',
  },
};

const ETIQUETA_REALTIME: Record<RealtimeChannelState, string> = {
  SUBSCRIBED: 'Activo',
  CONNECTING: 'Conectando…',
  CHANNEL_ERROR: 'Error de canal',
  TIMED_OUT: 'Tiempo agotado',
  CLOSED: 'Cerrado',
  UNCONFIGURED: 'Sin configurar',
};

function EstadoTablaIcono({ ok }: { ok: boolean }) {
  return ok ? (
    <CheckCircle2 size={14} className="shrink-0 text-emerald-600" aria-hidden="true" />
  ) : (
    <AlertTriangle size={14} className="shrink-0 text-amber-600" aria-hidden="true" />
  );
}

export function SupabaseHealthBadge() {
  const { activeOrganization, activeLegalEntityId } = useAuth();
  const orgId = activeOrganization?.id ?? null;
  const entityId = activeLegalEntityId ?? null;
  const isConfigured = supabaseConfig.isConfigured;

  const [abierto, setAbierto] = useState(false);
  const [verificando, setVerificando] = useState(false);
  const [lastSyncAt, setLastSyncAt] = useState<number | null>(null);
  const [realtimeState, setRealtimeState] = useState<RealtimeChannelState>(
    isConfigured ? 'CONNECTING' : 'UNCONFIGURED',
  );
  const [snapshot, setSnapshot] = useState<SupabaseHealthSnapshot>(() => ({
    status: isConfigured ? 'checking' : 'unconfigured',
    latencyMs: null,
    checkedAt: null,
    realtimeState: isConfigured ? 'CONNECTING' : 'UNCONFIGURED',
    cfdi: { ok: false, latencyMs: null },
    reconciliation: { ok: false, latencyMs: null },
    missingEnv: [...supabaseConfig.missing],
  }));

  const contenedorRef = useRef<HTMLDivElement>(null);
  const realtimeRef = useRef<RealtimeChannelState>(realtimeState);
  realtimeRef.current = realtimeState;

  const ejecutarSondeo = useCallback(async () => {
    setVerificando(true);
    try {
      const next = await verificarSaludSupabase({
        organizationId: orgId,
        legalEntityId: entityId,
        realtimeState: realtimeRef.current,
      });
      setSnapshot(next);
    } finally {
      setVerificando(false);
    }
  }, [orgId, entityId]);

  useEffect(() => {
    void ejecutarSondeo();
    if (!isConfigured) return;

    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void ejecutarSondeo();
      }
    }, INTERVALO_SONDEO_MS);

    const onOnline = () => void ejecutarSondeo();
    const onOffline = () => {
      setSnapshot((prev) => ({
        ...prev,
        status: 'offline',
        checkedAt: Date.now(),
      }));
    };
    const onCfdiUpdated = (event: Event) => {
      const detail = (event as CustomEvent<{ at?: number }>).detail;
      setLastSyncAt(typeof detail?.at === 'number' ? detail.at : Date.now());
      void ejecutarSondeo();
    };

    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    window.addEventListener(EVENTO_CFDI_ACTUALIZADO, onCfdiUpdated);

    return () => {
      window.clearInterval(timer);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener(EVENTO_CFDI_ACTUALIZADO, onCfdiUpdated);
    };
  }, [isConfigured, ejecutarSondeo]);

  useEffect(() => {
    if (!isConfigured) return;
    let activo = true;
    const sb = getSupabase();
    const channelName = `kontia-cloud-health:${orgId ?? 'global'}`;
    const filter = orgId ? `organization_id=eq.${orgId}` : undefined;

    const channel = sb
      .channel(channelName)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'cfdi_documents', ...(filter ? { filter } : {}) },
        () => {
          if (!activo) return;
          setLastSyncAt(Date.now());
          void ejecutarSondeo();
        },
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'reconciliation_sessions',
          ...(filter ? { filter } : {}),
        },
        () => {
          if (!activo) return;
          setLastSyncAt(Date.now());
          void ejecutarSondeo();
        },
      )
      .subscribe((state) => {
        if (!activo) return;
        const mapped: RealtimeChannelState =
          state === 'SUBSCRIBED' ||
          state === 'CHANNEL_ERROR' ||
          state === 'TIMED_OUT' ||
          state === 'CLOSED'
            ? state
            : 'CONNECTING';
        setRealtimeState((prev) => (prev === mapped ? prev : mapped));
        setSnapshot((prev) => {
          const nextStatus =
            prev.checkedAt === null
              ? prev.status
              : derivarEstadoSalud({
                  isConfigured: true,
                  isOnline: typeof navigator !== 'undefined' ? navigator.onLine : true,
                  cfdi: prev.cfdi,
                  reconciliation: prev.reconciliation,
                  latencyMs: prev.latencyMs,
                  realtimeState: mapped,
                });
          if (prev.realtimeState === mapped && prev.status === nextStatus) {
            return prev;
          }
          return {
            ...prev,
            realtimeState: mapped,
            status: nextStatus,
          };
        });
      });

    return () => {
      activo = false;
      void sb.removeChannel(channel);
    };
  }, [isConfigured, orgId, ejecutarSondeo]);

  useEffect(() => {
    if (!abierto) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setAbierto(false);
    };
    const onClickOutside = (e: MouseEvent) => {
      if (contenedorRef.current && !contenedorRef.current.contains(e.target as Node)) {
        setAbierto(false);
      }
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onClickOutside);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onClickOutside);
    };
  }, [abierto]);

  const estilo = ESTILOS_ESTADO[snapshot.status];

  return (
    <div ref={contenedorRef} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setAbierto((v) => !v)}
        aria-expanded={abierto}
        aria-haspopup="dialog"
        aria-label={`Estado de Supabase: ${estilo.label}`}
        title={estilo.headline}
        className={`inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 text-xs font-medium transition-colors ${estilo.pill}`}
      >
        <span className={`h-2 w-2 rounded-full ${estilo.dot}`} aria-hidden="true" />
        <span className="hidden sm:inline">{estilo.label}</span>
        {snapshot.status === 'connected' && snapshot.latencyMs !== null && (
          <span className="hidden font-mono text-[10px] opacity-80 xl:inline">
            {snapshot.latencyMs}ms
          </span>
        )}
      </button>

      {abierto && (
        <section
          role="dialog"
          aria-label="Estado de sincronización con Supabase"
          className="absolute right-0 top-10 z-50 w-80 rounded-xl border border-outline-variant bg-surface-container-lowest p-4 text-left shadow-lg"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2">
              {snapshot.status === 'offline' || snapshot.status === 'unconfigured' ? (
                <CloudOff size={16} className="shrink-0 text-on-surface-variant" aria-hidden="true" />
              ) : (
                <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${estilo.dot}`} aria-hidden="true" />
              )}
              <div>
                <p className="text-xs font-semibold text-on-surface">{estilo.headline}</p>
                <p className="text-[11px] text-on-surface-variant">
                  Última revisión: {formatearHace(snapshot.checkedAt)}
                  {snapshot.latencyMs !== null ? ` · ${snapshot.latencyMs} ms` : ''}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void ejecutarSondeo()}
              disabled={verificando}
              aria-label="Verificar conexión ahora"
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-outline-variant text-on-surface hover:bg-surface-container-low disabled:opacity-50"
            >
              <RefreshCw size={13} className={verificando ? 'animate-spin' : ''} aria-hidden="true" />
            </button>
          </div>

          <dl className="mt-3 space-y-2 border-t border-outline-variant/60 pt-3 text-xs">
            <div className="flex items-center justify-between gap-2">
              <dt className="flex items-center gap-1.5 text-on-surface">
                <EstadoTablaIcono ok={snapshot.cfdi.ok} />
                <span>Importación CFDI</span>
              </dt>
              <dd className="font-mono text-[11px] text-on-surface-variant">
                {snapshot.cfdi.ok
                  ? `${snapshot.cfdi.latencyMs ?? 0} ms`
                  : snapshot.cfdi.error ?? 'Error'}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-2">
              <dt className="flex items-center gap-1.5 text-on-surface">
                <EstadoTablaIcono ok={snapshot.reconciliation.ok} />
                <span>Conciliación bancaria</span>
              </dt>
              <dd className="font-mono text-[11px] text-on-surface-variant">
                {snapshot.reconciliation.ok
                  ? `${snapshot.reconciliation.latencyMs ?? 0} ms`
                  : snapshot.reconciliation.error ?? 'Error'}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-2">
              <dt className="text-on-surface-variant">Canal en tiempo real</dt>
              <dd className="font-medium text-on-surface">{ETIQUETA_REALTIME[snapshot.realtimeState]}</dd>
            </div>
            <div className="flex items-center justify-between gap-2">
              <dt className="text-on-surface-variant">Última sincronización</dt>
              <dd className="text-on-surface">{formatearHace(lastSyncAt)}</dd>
            </div>
          </dl>

          {snapshot.status === 'unconfigured' && snapshot.missingEnv.length > 0 && (
            <p className="mt-3 rounded-lg border border-outline-variant bg-surface-container-low px-2.5 py-2 text-[11px] text-on-surface-variant">
              Define <span className="font-mono">{snapshot.missingEnv.join(', ')}</span> para activar la sincronización en la nube.
            </p>
          )}

          <div className="mt-3 flex items-center justify-between gap-2 border-t border-outline-variant/60 pt-2.5 text-[11px] font-medium">
            <Link
              to="/facturas"
              onClick={() => setAbierto(false)}
              className="text-primary hover:underline"
            >
              Ver facturas →
            </Link>
            <Link
              to="/conciliacion"
              onClick={() => setAbierto(false)}
              className="text-primary hover:underline"
            >
              Ver conciliación →
            </Link>
          </div>
        </section>
      )}
    </div>
  );
}
