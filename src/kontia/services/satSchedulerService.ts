/**
 * KONTIA — Cliente del programador automático Art. 69-B del SAT
 * ---------------------------------------------------------------------------
 * Permite consultar estado, activar/pausar la programación en segundo plano
 * y disparar barridos manuales sobre todos los clientes activos.
 */
import { getSupabase } from "@/kontia/lib/supabase";
import type { EstatusValidacion69B } from "@/kontia/services/cobrosPpdMasivo";
import type { FuenteVerificacionSat } from "@/kontia/services/satVerificacionService";
import type { Resultado69B } from "@/kontia/shared69b/listas69b";

export type IntervaloProgramadorHoras = 6 | 12 | 24 | 168;
export type OrigenEjecucionProgramador = "automatico" | "cron" | "manual";

export interface ClienteActivoInput {
  rfc: string;
  nombre?: string | undefined;
}

export interface ClienteActivoEvaluado {
  rfc: string;
  nombre: string;
  fuente: "customers" | "cobros_ppd" | "cfdi_emitidos" | "cola_actual";
  estructuraRfcValida: boolean;
  estado69b: Resultado69B;
  estatus69b: EstatusValidacion69B;
  riesgoAlto: boolean;
  alertaEmitida: boolean;
  verificadoEn: string;
}

export interface ResumenEjecucionProgramador69b {
  ejecutadoEn: string;
  origen: OrigenEjecucionProgramador;
  duracionMs: number;
  fuenteListado: FuenteVerificacionSat;
  fechaActualizacionSat: string | null;
  totalClientesEvaluados: number;
  limpios: number;
  definitivos: number;
  presuntos: number;
  desvirtuadosOSentencia: number;
  alertasGeneradas: number;
  clientesConRiesgo: ClienteActivoEvaluado[];
  clientesEvaluados: ClienteActivoEvaluado[];
  advertencia?: string | undefined;
}

export interface HistorialEjecucion69b {
  id: string;
  ejecutadoEn: string;
  origen: OrigenEjecucionProgramador;
  duracionMs: number;
  fuenteListado: FuenteVerificacionSat;
  totalClientesEvaluados: number;
  definitivos: number;
  presuntos: number;
  alertasGeneradas: number;
  advertencia?: string | undefined;
}

export interface ConfigProgramador69b {
  organizationId: string;
  legalEntityId: string;
  habilitado: boolean;
  intervaloHoras: IntervaloProgramadorHoras;
  forzarDescargaSat: boolean;
  actualizadoEn: string;
}

export interface EstadoProgramador69b {
  ok: boolean;
  configuracion: ConfigProgramador69b;
  enEjecucion: boolean;
  ultimaEjecucionEn: string | null;
  proximaEjecucionEn: string | null;
  ultimoResumen: ResumenEjecucionProgramador69b | null;
  historial: HistorialEjecucion69b[];
}

async function obtenerTokenSesionOpcional(): Promise<string | null> {
  try {
    const sb = getSupabase() as unknown as {
      auth?: { getSession?: () => Promise<{ data?: { session?: { access_token?: string } } }> };
    };
    const res = await sb?.auth?.getSession?.();
    return res?.data?.session?.access_token ?? null;
  } catch {
    return null;
  }
}

async function authHeadersJson(): Promise<Record<string, string>> {
  const token = await obtenerTokenSesionOpcional();
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }
  return headers;
}

export async function obtenerEstadoProgramador69b(params: {
  organizationId: string;
  legalEntityId: string;
}): Promise<EstadoProgramador69b> {
  const qs = new URLSearchParams({
    organizationId: params.organizationId,
    legalEntityId: params.legalEntityId,
  });
  const token = await obtenerTokenSesionOpcional();
  const headers: Record<string, string> = {};
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }

  const response = await fetch(`/api/sat/69b-scheduler/status?${qs.toString()}`, {
    method: "GET",
    headers,
  });
  const payload = (await response.json().catch(() => null)) as
    (EstadoProgramador69b & { error?: string }) | null;
  if (!response.ok || !payload?.ok || !payload?.configuracion) {
    throw new Error(
      payload?.error ??
        `No se pudo consultar el estado del programador 69-B (HTTP ${response.status}).`,
    );
  }
  return payload;
}

export async function configurarProgramador69b(params: {
  organizationId: string;
  legalEntityId: string;
  habilitado: boolean;
  intervaloHoras: IntervaloProgramadorHoras;
  forzarDescargaSat?: boolean;
  ejecutarInmediatamente?: boolean;
  clientesFallback?: ClienteActivoInput[];
}): Promise<EstadoProgramador69b> {
  const response = await fetch("/api/sat/69b-scheduler/config", {
    method: "POST",
    headers: await authHeadersJson(),
    body: JSON.stringify({
      organizationId: params.organizationId,
      legalEntityId: params.legalEntityId,
      habilitado: params.habilitado,
      intervaloHoras: params.intervaloHoras,
      forzarDescargaSat: params.forzarDescargaSat === true,
      ejecutarInmediatamente: params.ejecutarInmediatamente === true,
      ...(params.clientesFallback ? { clientesFallback: params.clientesFallback } : {}),
    }),
  });
  const payload = (await response.json().catch(() => null)) as
    (EstadoProgramador69b & { error?: string }) | null;
  if (!response.ok || !payload?.ok) {
    throw new Error(
      payload?.error ??
        `No se pudo guardar la programación 69-B del SAT (HTTP ${response.status}).`,
    );
  }
  return payload;
}

export async function ejecutarVerificacionProgramada69b(params: {
  organizationId: string;
  legalEntityId: string;
  forzarDescargaSat?: boolean;
  clientesFallback?: ClienteActivoInput[];
}): Promise<EstadoProgramador69b> {
  const response = await fetch("/api/sat/69b-scheduler/run", {
    method: "POST",
    headers: await authHeadersJson(),
    body: JSON.stringify({
      organizationId: params.organizationId,
      legalEntityId: params.legalEntityId,
      forzarDescargaSat: params.forzarDescargaSat === true,
      ...(params.clientesFallback ? { clientesFallback: params.clientesFallback } : {}),
    }),
  });
  const payload = (await response.json().catch(() => null)) as
    (EstadoProgramador69b & { error?: string }) | null;
  if (!response.ok || !payload?.ok) {
    throw new Error(
      payload?.error ??
        `No se pudo ejecutar la verificación programada 69-B (HTTP ${response.status}).`,
    );
  }
  return payload;
}

export function etiquetaIntervalo69b(horas: IntervaloProgramadorHoras): string {
  switch (horas) {
    case 6:
      return "Cada 6 horas";
    case 12:
      return "Cada 12 horas";
    case 168:
      return "Semanal (7 días)";
    default:
      return "Diario (24 horas)";
  }
}

export function etiquetaOrigenEjecucion(origen: OrigenEjecucionProgramador): string {
  switch (origen) {
    case "cron":
      return "Cron programado";
    case "automatico":
      return "Segundo plano";
    default:
      return "Ejecución manual";
  }
}
