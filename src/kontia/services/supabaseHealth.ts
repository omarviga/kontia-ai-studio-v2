import { getSupabase, supabaseConfig } from '../lib/supabase';

export type SupabaseHealthStatus = 'connected' | 'degraded' | 'offline' | 'unconfigured' | 'checking';

export type RealtimeChannelState =
  | 'SUBSCRIBED'
  | 'CHANNEL_ERROR'
  | 'TIMED_OUT'
  | 'CLOSED'
  | 'CONNECTING'
  | 'UNCONFIGURED';

export interface SupabaseTableCheck {
  ok: boolean;
  latencyMs: number | null;
  error?: string;
}

export interface SupabaseHealthSnapshot {
  status: SupabaseHealthStatus;
  latencyMs: number | null;
  checkedAt: number | null;
  realtimeState: RealtimeChannelState;
  cfdi: SupabaseTableCheck;
  reconciliation: SupabaseTableCheck;
  missingEnv: string[];
}

export interface SupabaseProbeClient {
  from(table: string): {
    select(cols: string, opts?: { count?: 'exact'; head?: boolean }): any;
  };
}

export const UMBRAL_LATENCIA_DEGRADADA_MS = 1500;
const PROBE_TIMEOUT_MS = 8000;

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

export function derivarEstadoSalud(input: {
  isConfigured: boolean;
  isOnline: boolean;
  cfdi: SupabaseTableCheck;
  reconciliation: SupabaseTableCheck;
  latencyMs: number | null;
  realtimeState: RealtimeChannelState;
}): SupabaseHealthStatus {
  if (!input.isConfigured) return 'unconfigured';
  if (!input.isOnline) return 'offline';
  if (!input.cfdi.ok && !input.reconciliation.ok) return 'offline';
  if (
    !input.cfdi.ok ||
    !input.reconciliation.ok ||
    (input.latencyMs !== null && input.latencyMs >= UMBRAL_LATENCIA_DEGRADADA_MS) ||
    input.realtimeState === 'CHANNEL_ERROR' ||
    input.realtimeState === 'TIMED_OUT'
  ) {
    return 'degraded';
  }
  return 'connected';
}

export function formatearHace(timestamp: number | null, ahora = Date.now()): string {
  if (!timestamp) return 'Sin registros';
  const diffSec = Math.max(0, Math.floor((ahora - timestamp) / 1000));
  if (diffSec < 10) return 'Hace un momento';
  if (diffSec < 60) return `Hace ${diffSec} s`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `Hace ${diffMin} min`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `Hace ${diffHr} h`;
  return new Date(timestamp).toLocaleDateString('es-MX');
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Tiempo agotado (${Math.round(ms / 1000)} s)`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function probeTable(
  client: SupabaseProbeClient,
  table: string,
  organizationId?: string | null,
  legalEntityId?: string | null,
): Promise<SupabaseTableCheck> {
  const start = nowMs();
  try {
    let query = client.from(table).select('id', { count: 'exact', head: true });
    if (organizationId && typeof query.eq === 'function') {
      query = query.eq('organization_id', organizationId);
    }
    if (legalEntityId && typeof query.eq === 'function') {
      query = query.eq('legal_entity_id', legalEntityId);
    }
    if (typeof query.limit === 'function') {
      query = query.limit(1);
    }
    const res = await withTimeout(Promise.resolve(query), PROBE_TIMEOUT_MS);
    const latencyMs = Math.max(0, Math.round(nowMs() - start));
    if (res?.error) {
      return { ok: false, latencyMs, error: res.error.message || 'Error de consulta' };
    }
    return { ok: true, latencyMs };
  } catch (err) {
    const latencyMs = Math.max(0, Math.round(nowMs() - start));
    return {
      ok: false,
      latencyMs,
      error: err instanceof Error ? err.message : 'No disponible',
    };
  }
}

export async function verificarSaludSupabase(opts: {
  organizationId?: string | null;
  legalEntityId?: string | null;
  realtimeState?: RealtimeChannelState;
  isConfigured?: boolean;
  isOnline?: boolean;
  missingEnv?: string[];
  client?: SupabaseProbeClient;
}): Promise<SupabaseHealthSnapshot> {
  const isConfigured = opts.isConfigured ?? supabaseConfig.isConfigured;
  const missingEnv = opts.missingEnv ?? [...supabaseConfig.missing];
  const isOnline =
    opts.isOnline ?? (typeof navigator !== 'undefined' ? navigator.onLine : true);
  const checkedAt = Date.now();

  if (!isConfigured) {
    return {
      status: 'unconfigured',
      latencyMs: null,
      checkedAt,
      realtimeState: 'UNCONFIGURED',
      cfdi: { ok: false, latencyMs: null, error: 'Credenciales pendientes' },
      reconciliation: { ok: false, latencyMs: null, error: 'Credenciales pendientes' },
      missingEnv,
    };
  }

  const realtimeState = opts.realtimeState ?? 'CONNECTING';

  if (!isOnline) {
    return {
      status: 'offline',
      latencyMs: null,
      checkedAt,
      realtimeState,
      cfdi: { ok: false, latencyMs: null, error: 'Sin conexión de red' },
      reconciliation: { ok: false, latencyMs: null, error: 'Sin conexión de red' },
      missingEnv,
    };
  }

  const sb = opts.client ?? (getSupabase() as unknown as SupabaseProbeClient);
  const [cfdi, reconciliation] = await Promise.all([
    probeTable(sb, 'cfdi_documents', opts.organizationId, opts.legalEntityId),
    probeTable(sb, 'reconciliation_sessions', opts.organizationId, opts.legalEntityId),
  ]);

  const latencies = [cfdi.latencyMs, reconciliation.latencyMs].filter(
    (v): v is number => v !== null,
  );
  const latencyMs = latencies.length > 0 ? Math.max(...latencies) : null;

  const status = derivarEstadoSalud({
    isConfigured,
    isOnline,
    cfdi,
    reconciliation,
    latencyMs,
    realtimeState,
  });

  return {
    status,
    latencyMs,
    checkedAt,
    realtimeState,
    cfdi,
    reconciliation,
    missingEnv,
  };
}
