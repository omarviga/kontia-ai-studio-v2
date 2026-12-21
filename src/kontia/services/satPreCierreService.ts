/**
 * KONTIA — Cliente del pre-cierre automático multiempresa antes del día 17
 * ---------------------------------------------------------------------------
 * Permite al despacho contable consultar, programar y ejecutar barridos
 * multiempresa rumbo a la fecha límite del día 17 (CFF art. 12, LISR 14, LIVA 5-D).
 */
import { getSupabase } from "@/kontia/lib/supabase";

export type IntervaloPreCierreHoras = 6 | 12 | 24 | 168;
export type OrigenEjecucionPreCierre = "automatico" | "cron" | "manual";
export type SemaforoPreCierre = "critico" | "atencion" | "en_camino" | "listo";

export interface EmpresaPreCierreInput {
  legalEntityId: string;
  rfc: string;
  nombre: string;
  regimen?: string | undefined;
  cfdiTotal: number;
  cfdiSinClasificar: number;
  cfdisCancelados?: number | undefined;
  efectivoMayor2000?: number | undefined;
  bancoPendiente: number;
  polizasBorrador: number;
  polizasContabilizadas: number;
  ppdSinRep?: number | undefined;
  obligacionesPendientes: number;
  obligacionesTotales?: number | undefined;
}

export interface EmpresaPreCierreEvaluada {
  legalEntityId: string;
  rfc: string;
  nombre: string;
  regimen: string;
  cfdiTotal: number;
  cfdiSinClasificar: number;
  cfdisCancelados: number;
  efectivoMayor2000: number;
  bancoPendiente: number;
  polizasBorrador: number;
  polizasContabilizadas: number;
  ppdSinRep: number;
  obligacionesPendientes: number;
  obligacionesTotales: number;
  semaforo: SemaforoPreCierre;
  puntajeListo: number;
  bloqueos: string[];
  accionPrioritaria: string;
  rutaAccion: string;
}

export interface ResumenPreCierreMultiempresa {
  ejecutadoEn: string;
  origen: OrigenEjecucionPreCierre;
  duracionMs: number;
  periodo: string;
  fechaLimiteDia17: string;
  diasRestantesDia17: number;
  ventanaAlertaActiva: boolean;
  totalEmpresas: number;
  empresasListas: number;
  empresasEnCamino: number;
  empresasAtencion: number;
  empresasCriticas: number;
  avanceGlobalPorcentaje: number;
  totalCfdiSinClasificar: number;
  totalBancoPendiente: number;
  totalPolizasBorrador: number;
  totalPpdSinRep: number;
  totalObligacionesPendientes: number;
  alertasGeneradas: number;
  empresas: EmpresaPreCierreEvaluada[];
  advertencia?: string | undefined;
}

export interface HistorialPreCierre {
  id: string;
  ejecutadoEn: string;
  origen: OrigenEjecucionPreCierre;
  periodo: string;
  duracionMs: number;
  totalEmpresas: number;
  empresasListas: number;
  empresasCriticas: number;
  avanceGlobalPorcentaje: number;
  alertasGeneradas: number;
}

export interface ConfigPreCierre {
  organizationId: string;
  habilitado: boolean;
  intervaloHoras: IntervaloPreCierreHoras;
  diasAnticipacionDia17: number;
  soloAlertarEnVentanaDia17: boolean;
  actualizadoEn: string;
}

export interface EstadoPreCierre {
  ok: boolean;
  configuracion: ConfigPreCierre;
  enEjecucion: boolean;
  ultimaEjecucionEn: string | null;
  proximaEjecucionEn: string | null;
  ultimoResumen: ResumenPreCierreMultiempresa | null;
  historial: HistorialPreCierre[];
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

export function periodoSugeridoPreCierre(hoyIso?: string): string {
  const corte = (
    hoyIso && /^\d{4}-\d{2}-\d{2}/.test(hoyIso) ? hoyIso : new Date().toISOString()
  ).slice(0, 10);
  const anio = Number(corte.slice(0, 4));
  const mes = Number(corte.slice(5, 7));
  const dia = Number(corte.slice(8, 10));
  if (dia <= 22) {
    const a = mes === 1 ? anio - 1 : anio;
    const m = mes === 1 ? 12 : mes - 1;
    return `${a}-${String(m).padStart(2, "0")}`;
  }
  return `${anio}-${String(mes).padStart(2, "0")}`;
}

export async function obtenerEstadoPreCierre(organizationId: string): Promise<EstadoPreCierre> {
  const qs = new URLSearchParams({ organizationId });
  const token = await obtenerTokenSesionOpcional();
  const headers: Record<string, string> = {};
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }
  const response = await fetch(`/api/sat/pre-cierre/status?${qs.toString()}`, {
    method: "GET",
    headers,
  });
  const payload = (await response.json().catch(() => null)) as
    (EstadoPreCierre & { error?: string }) | null;
  if (!response.ok || !payload?.ok || !payload?.configuracion) {
    throw new Error(
      payload?.error ??
        `No se pudo consultar el estado del pre-cierre multiempresa (HTTP ${response.status}).`,
    );
  }
  return payload;
}

export async function configurarPreCierre(params: {
  organizationId: string;
  habilitado: boolean;
  intervaloHoras: IntervaloPreCierreHoras;
  diasAnticipacionDia17?: number;
  soloAlertarEnVentanaDia17?: boolean;
  empresasFallback?: EmpresaPreCierreInput[];
}): Promise<EstadoPreCierre> {
  const response = await fetch("/api/sat/pre-cierre/config", {
    method: "POST",
    headers: await authHeadersJson(),
    body: JSON.stringify({
      organizationId: params.organizationId,
      habilitado: params.habilitado,
      intervaloHoras: params.intervaloHoras,
      diasAnticipacionDia17: params.diasAnticipacionDia17 ?? 7,
      soloAlertarEnVentanaDia17: params.soloAlertarEnVentanaDia17 === true,
      ...(params.empresasFallback ? { empresasFallback: params.empresasFallback } : {}),
    }),
  });
  const payload = (await response.json().catch(() => null)) as
    (EstadoPreCierre & { error?: string }) | null;
  if (!response.ok || !payload?.ok || !payload?.configuracion) {
    throw new Error(
      payload?.error ??
        `No se pudo guardar la programación del pre-cierre multiempresa (HTTP ${response.status}).`,
    );
  }
  return payload;
}

export async function ejecutarPreCierreAhora(params: {
  organizationId: string;
  periodo?: string;
  empresasFallback?: EmpresaPreCierreInput[];
}): Promise<EstadoPreCierre> {
  const response = await fetch("/api/sat/pre-cierre/run", {
    method: "POST",
    headers: await authHeadersJson(),
    body: JSON.stringify({
      organizationId: params.organizationId,
      ...(params.periodo ? { periodo: params.periodo } : {}),
      ...(params.empresasFallback ? { empresasFallback: params.empresasFallback } : {}),
    }),
  });
  const payload = (await response.json().catch(() => null)) as
    (EstadoPreCierre & { error?: string }) | null;
  if (!response.ok || !payload?.ok || !payload?.configuracion) {
    throw new Error(
      payload?.error ?? `No se pudo ejecutar el pre-cierre multiempresa (HTTP ${response.status}).`,
    );
  }
  return payload;
}

export function etiquetaSemaforoPreCierre(semaforo: SemaforoPreCierre): string {
  switch (semaforo) {
    case "critico":
      return "Crítico · Bloqueado";
    case "atencion":
      return "Atención prioritaria";
    case "en_camino":
      return "En proceso";
    default:
      return "Listo para día 17";
  }
}

export function etiquetaOrigenPreCierre(origen: OrigenEjecucionPreCierre): string {
  switch (origen) {
    case "cron":
      return "Cron programado";
    case "automatico":
      return "Segundo plano";
    default:
      return "Revisión manual";
  }
}
