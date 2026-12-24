import { getSupabase } from '../lib/supabase';

type Contexto = { organizationId: string; legalEntityId?: string | null };
let contexto: Contexto | null = null;
let instalado = false;
let fetchOriginal: typeof window.fetch | null = null;

function rutaLimpia(input: RequestInfo | URL): string {
  try {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const u = new URL(raw, window.location.origin);
    return u.pathname;
  } catch { return '/desconocido'; }
}
async function enviar(payload: Record<string, unknown>): Promise<void> {
  const fetcher =
    fetchOriginal ?? (typeof window !== 'undefined' && typeof window.fetch === 'function' ? window.fetch.bind(window) : null);
  if (!contexto || !fetcher) return;
  try {
    const { data } = await getSupabase().auth.getSession();
    const token = data.session?.access_token;
    if (!token) return;
    await fetcher('/api/monitoring/event', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        organization_id: contexto.organizationId,
        legal_entity_id: contexto.legalEntityId ?? null,
        ...payload,
      }),
      keepalive: true,
    });
  } catch { /* noop */ }
}
function reportarError(mensaje: string, route: string, extra?: Record<string, unknown>): void {
  void enviar({ kind: 'error', route, message: mensaje.slice(0, 500), context: extra ?? {} });
}
export function reportarErrorCliente(
  mensaje: string,
  route = typeof window !== 'undefined' ? window.location.pathname : '/',
  extra?: Record<string, unknown>,
): void {
  reportarError(mensaje, route, extra);
}
export function iniciarMonitoreo(org: string, entity?: string | null): void {
  contexto = { organizationId: org, legalEntityId: entity ?? null };
  if (instalado || typeof window === 'undefined') return;
  instalado = true;
  if (typeof window.fetch === 'function') {
    fetchOriginal = window.fetch.bind(window);
  }
  window.addEventListener('error', (event) => {
    reportarError(event.message || 'Error global', window.location.pathname, { source: event.filename ?? '', line: event.lineno ?? 0 });
  });
  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason;
    reportarError(reason instanceof Error ? reason.message : String(reason ?? 'Promesa rechazada'), window.location.pathname, { type: 'unhandledrejection' });
  });
  if (!fetchOriginal) return;
  const wrappedFetch: typeof window.fetch = async (input, init) => {
    const route = rutaLimpia(input);
    const inicio = performance.now();
    const respuesta = await fetchOriginal!(input, init);
    const duracion = performance.now() - inicio;
    if (route.startsWith('/api/') && !route.startsWith('/api/monitoring/')) {
      void enviar({ kind: 'latency', route, duration_ms: Math.round(duracion), status_code: respuesta.status, context: { method: (init?.method ?? 'GET').toUpperCase() } });
      if (respuesta.status >= 500) reportarError('API HTTP ' + respuesta.status, route, { status_code: respuesta.status, duration_ms: Math.round(duracion) });
    }
    return respuesta;
  };
  try {
    const desc = Object.getOwnPropertyDescriptor(window, 'fetch');
    if (!desc || desc.writable || desc.set) {
      window.fetch = wrappedFetch;
    } else if (desc.configurable) {
      Object.defineProperty(window, 'fetch', {
        value: wrappedFetch,
        writable: true,
        configurable: true,
      });
    }
  } catch {
    // En entornos donde window.fetch es solo lectura (getter-only), conservar listeners sin interceptar fetch.
  }
}
export function detenerMonitoreo(): void { contexto = null; }
