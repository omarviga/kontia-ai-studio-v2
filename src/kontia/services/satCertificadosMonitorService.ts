/**
 * KONTIA — Cliente del Monitor Programado de Vencimiento de CSD y e.firma
 * ---------------------------------------------------------------------------
 * Consume `/api/sat/certificados-monitor/*` para vigilar fechas de vencimiento
 * multiempresa y registrar vigencias públicas (.cer) sin llaves privadas.
 */
import { getSupabase } from "@/kontia/lib/supabase";

export type TipoCertificadoSat = "csd" | "efirma" | "sello_sat";
export type SemaforoCertificado = "vencido" | "critico" | "por_vencer" | "vigente" | "sin_registro";
export type IntervaloCertificadosHoras = 12 | 24 | 72 | 168;
export type OrigenBarridoCertificados = "automatico" | "cron" | "manual";

export interface CertificadoMultiempresaEvaluado {
  id: string;
  legalEntityId: string;
  rfc: string;
  empresaNombre: string;
  tipo: TipoCertificadoSat;
  noCertificado: string;
  validFrom: string | null;
  validTo: string | null;
  fuente: "sat_credentials" | "registro_cer" | "sat_certificates";
  diasRestantes: number | null;
  semaforo: SemaforoCertificado;
  accionSugerida: string;
}

export interface ResumenCertificadosMultiempresa {
  ejecutadoEn: string;
  origen: OrigenBarridoCertificados;
  duracionMs: number;
  fechaCorte: string;
  diasAnticipacion: number;
  diasCriticos: number;
  totalEmpresas: number;
  totalCertificados: number;
  vencidos: number;
  criticos: number;
  porVencer: number;
  vigentes: number;
  empresasSinRegistro: number;
  alertasGeneradas: number;
  certificados: CertificadoMultiempresaEvaluado[];
  empresasSinCertificado: Array<{ legalEntityId: string; rfc: string; nombre: string }>;
}

export interface HistorialMonitorCertificados {
  id: string;
  ejecutadoEn: string;
  origen: OrigenBarridoCertificados;
  duracionMs: number;
  totalCertificados: number;
  vencidos: number;
  criticos: number;
  porVencer: number;
  alertasGeneradas: number;
}

export interface ConfigMonitorCertificados {
  organizationId: string;
  habilitado: boolean;
  intervaloHoras: IntervaloCertificadosHoras;
  diasAnticipacion: number;
  diasCriticos: number;
  actualizadoEn: string;
}

export interface EstadoMonitorCertificados {
  ok: boolean;
  configuracion: ConfigMonitorCertificados;
  enEjecucion: boolean;
  ultimaEjecucionEn: string | null;
  proximaEjecucionEn: string | null;
  ultimoResumen: ResumenCertificadosMultiempresa | null;
  historial: HistorialMonitorCertificados[];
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
  if (token) headers["Authorization"] = `Bearer ${token}`;
  return headers;
}

export async function obtenerEstadoMonitorCertificados(
  organizationId: string,
): Promise<EstadoMonitorCertificados> {
  const qs = new URLSearchParams({ organizationId });
  const token = await obtenerTokenSesionOpcional();
  const headers: Record<string, string> = {};
  if (token) headers["Authorization"] = `Bearer ${token}`;

  const response = await fetch(`/api/sat/certificados-monitor/status?${qs.toString()}`, {
    method: "GET",
    headers,
  });
  const payload = (await response.json().catch(() => null)) as
    (EstadoMonitorCertificados & { error?: string }) | null;
  if (!response.ok || !payload?.ok || !payload?.configuracion) {
    throw new Error(
      payload?.error ??
        `No se pudo consultar el monitor de certificados (HTTP ${response.status}).`,
    );
  }
  return payload;
}

export async function configurarMonitorCertificados(params: {
  organizationId: string;
  habilitado: boolean;
  intervaloHoras: IntervaloCertificadosHoras;
  diasAnticipacion: number;
  diasCriticos: number;
}): Promise<EstadoMonitorCertificados> {
  const response = await fetch("/api/sat/certificados-monitor/config", {
    method: "POST",
    headers: await authHeadersJson(),
    body: JSON.stringify(params),
  });
  const payload = (await response.json().catch(() => null)) as
    (EstadoMonitorCertificados & { error?: string }) | null;
  if (!response.ok || !payload?.ok || !payload?.configuracion) {
    throw new Error(
      payload?.error ??
        `No se pudo guardar la programación de alertas de certificados (HTTP ${response.status}).`,
    );
  }
  return payload;
}

export async function ejecutarBarridoCertificadosAhora(params: {
  organizationId: string;
}): Promise<EstadoMonitorCertificados> {
  const response = await fetch("/api/sat/certificados-monitor/run", {
    method: "POST",
    headers: await authHeadersJson(),
    body: JSON.stringify(params),
  });
  const payload = (await response.json().catch(() => null)) as
    (EstadoMonitorCertificados & { error?: string }) | null;
  if (!response.ok || !payload?.ok || !payload?.configuracion) {
    throw new Error(
      payload?.error ??
        `No se pudo ejecutar la revisión de certificados multiempresa (HTTP ${response.status}).`,
    );
  }
  return payload;
}

export async function registrarCertificadoPublico(params: {
  organizationId: string;
  legalEntityId: string;
  rfc: string;
  empresaNombre: string;
  tipo: TipoCertificadoSat;
  nombreArchivo: string;
  base64?: string;
  validToManual?: string;
  noCertificadoManual?: string;
}): Promise<{ certificado: CertificadoMultiempresaEvaluado; estado: EstadoMonitorCertificados }> {
  const response = await fetch("/api/sat/certificados-monitor/registrar-cer", {
    method: "POST",
    headers: await authHeadersJson(),
    body: JSON.stringify(params),
  });
  const payload = (await response.json().catch(() => null)) as {
    ok?: boolean;
    certificado?: CertificadoMultiempresaEvaluado;
    estado?: EstadoMonitorCertificados;
    error?: string;
  } | null;
  if (!response.ok || !payload?.ok || !payload.certificado || !payload.estado) {
    throw new Error(
      payload?.error ?? `No se pudo registrar el certificado público (HTTP ${response.status}).`,
    );
  }
  return { certificado: payload.certificado, estado: payload.estado };
}

export function etiquetaTipoCertificado(tipo: TipoCertificadoSat): string {
  switch (tipo) {
    case "csd":
      return "CSD (Timbrado)";
    case "efirma":
      return "e.firma (FIEL)";
    default:
      return "Certificado SAT";
  }
}

export function etiquetaSemaforoCertificado(semaforo: SemaforoCertificado): string {
  switch (semaforo) {
    case "vencido":
      return "Vencido";
    case "critico":
      return "Crítico";
    case "por_vencer":
      return "Por vencer";
    case "vigente":
      return "Vigente";
    default:
      return "Sin registro";
  }
}
