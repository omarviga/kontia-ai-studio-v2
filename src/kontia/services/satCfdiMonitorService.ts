/**
 * KONTIA — Cliente del monitor automático de CFDIs recibidos en el SAT
 * ---------------------------------------------------------------------------
 * Permite a los despachos contables consultar estado, programar verificaciones
 * periódicas en segundo plano y ejecutar barridos de cancelación SAT + Art. 69-B
 * + reglas críticas de deducibilidad sobre comprobantes recibidos.
 */
import { getSupabase } from "@/kontia/lib/supabase";
import type { EstatusValidacion69B } from "@/kontia/services/cobrosPpdMasivo";
import type { IssuedInvoice } from "@/kontia/services/issuedInvoicesView";
import type {
  CfdiSatConsultaResultado,
  FuenteVerificacionSat,
} from "@/kontia/services/satVerificacionService";
import type { Resultado69B } from "@/kontia/shared69b/listas69b";

export type IntervaloMonitorCfdiHoras = 6 | 12 | 24 | 168;
export type OrigenEjecucionMonitor = "automatico" | "cron" | "manual";
export type SeveridadHallazgoCfdi = "critico" | "advertencia" | "ok";

export interface CfdiRecibidoInput {
  id: string;
  uuid: string;
  cfdiType?: string | undefined;
  series?: string | null | undefined;
  folio?: string | null | undefined;
  issueDate: string;
  issuerRfc: string;
  issuerName: string;
  receiverRfc: string;
  subtotalAmount: number;
  ivaAmount: number;
  totalAmount: number;
  currency?: string | undefined;
  paymentMethod?: string | null | undefined;
  paymentForm?: string | null | undefined;
  satStatus?: string | null | undefined;
}

export interface HallazgoCfdiRecibido {
  codigo:
    | "CANCELADO_EN_SAT"
    | "PROVEEDOR_69B_DEFINITIVO"
    | "PROVEEDOR_69B_PRESUNTO"
    | "EFOS_SOAP_SAT"
    | "EFECTIVO_MAYOR_2000"
    | "PUE_SIN_FORMA_PAGO";
  severidad: Exclude<SeveridadHallazgoCfdi, "ok">;
  titulo: string;
  accionCliente: string;
}

export interface CfdiRecibidoEvaluado {
  id: string;
  uuid: string;
  serieFolio: string;
  issueDate: string;
  issuerRfc: string;
  issuerName: string;
  receiverRfc: string;
  subtotalAmount: number;
  ivaAmount: number;
  totalAmount: number;
  currency: string;
  paymentMethod: string | null;
  paymentForm: string | null;
  satStatusLocal: string | null;
  cfdiSat: CfdiSatConsultaResultado | null;
  canceladoEnSat: boolean;
  canceladoPostEmision: boolean;
  estado69b: Resultado69B;
  estatus69b: EstatusValidacion69B;
  efectivoMayor2000: boolean;
  severidad: SeveridadHallazgoCfdi;
  deducibleFiscalmente: boolean;
  ivaEnRiesgo: number;
  subtotalEnRiesgo: number;
  hallazgos: HallazgoCfdiRecibido[];
  accionRecomendada: string;
  verificadoEn: string;
}

export interface ResumenMonitorCfdi {
  ejecutadoEn: string;
  origen: OrigenEjecucionMonitor;
  periodo: string | null;
  duracionMs: number;
  fuenteListado69b: FuenteVerificacionSat;
  fechaActualizacionSat: string | null;
  totalEvaluados: number;
  vigentesSinHallazgos: number;
  canceladosEnSat: number;
  canceladosPostEmision: number;
  proveedores69bDefinitivos: number;
  proveedores69bPresuntos: number;
  efectivoNoDeducible: number;
  conHallazgos: number;
  ivaEnRiesgoTotal: number;
  subtotalEnRiesgoTotal: number;
  alertasGeneradas: number;
  hallazgos: CfdiRecibidoEvaluado[];
  resultados: CfdiRecibidoEvaluado[];
  advertencia?: string | undefined;
}

export interface HistorialMonitorCfdi {
  id: string;
  ejecutadoEn: string;
  origen: OrigenEjecucionMonitor;
  periodo: string | null;
  duracionMs: number;
  totalEvaluados: number;
  canceladosEnSat: number;
  proveedores69b: number;
  efectivoNoDeducible: number;
  ivaEnRiesgoTotal: number;
  alertasGeneradas: number;
  advertencia?: string | undefined;
}

export interface ConfigMonitorCfdi {
  organizationId: string;
  legalEntityId: string;
  habilitado: boolean;
  intervaloHoras: IntervaloMonitorCfdiHoras;
  verificarSoapSat: boolean;
  actualizarEstadoSatDb: boolean;
  actualizadoEn: string;
}

export interface EstadoMonitorCfdi {
  ok: boolean;
  configuracion: ConfigMonitorCfdi;
  enEjecucion: boolean;
  ultimaEjecucionEn: string | null;
  proximaEjecucionEn: string | null;
  ultimoResumen: ResumenMonitorCfdi | null;
  historial: HistorialMonitorCfdi[];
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

export function cfdisInputDesdeIssuedInvoices(rows: IssuedInvoice[]): CfdiRecibidoInput[] {
  return rows.map((r) => ({
    id: r.id,
    uuid: r.uuid,
    cfdiType: r.cfdi_type,
    series: r.series ?? null,
    folio: r.folio ?? null,
    issueDate: String(r.issue_date ?? "").slice(0, 10),
    issuerRfc: String(r.issuer_rfc ?? "").toUpperCase(),
    issuerName: String(r.issuer_name ?? r.issuer_rfc ?? ""),
    receiverRfc: String(r.receiver_rfc ?? "").toUpperCase(),
    subtotalAmount: Number(r.subtotal_amount ?? 0),
    ivaAmount: Number(r.iva_amount ?? 0),
    totalAmount: Number(r.total_amount ?? 0),
    currency: String(r.currency ?? "MXN"),
    paymentMethod: r.payment_method ?? null,
    paymentForm: r.payment_form ?? null,
    satStatus: r.sat_status ?? null,
  }));
}

export async function obtenerEstadoMonitorCfdi(params: {
  organizationId: string;
  legalEntityId: string;
}): Promise<EstadoMonitorCfdi> {
  const qs = new URLSearchParams({
    organizationId: params.organizationId,
    legalEntityId: params.legalEntityId,
  });
  const token = await obtenerTokenSesionOpcional();
  const headers: Record<string, string> = {};
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }

  const response = await fetch(`/api/sat/cfdi-monitor/status?${qs.toString()}`, {
    method: "GET",
    headers,
  });
  const payload = (await response.json().catch(() => null)) as
    (EstadoMonitorCfdi & { error?: string }) | null;
  if (!response.ok || !payload?.ok || !payload?.configuracion) {
    throw new Error(
      payload?.error ??
        `No se pudo consultar el estado del monitor de CFDIs recibidos (HTTP ${response.status}).`,
    );
  }
  return payload;
}

export async function configurarMonitorCfdi(params: {
  organizationId: string;
  legalEntityId: string;
  habilitado: boolean;
  intervaloHoras: IntervaloMonitorCfdiHoras;
  verificarSoapSat?: boolean;
  actualizarEstadoSatDb?: boolean;
  periodo?: string | null;
  cfdisFallback?: CfdiRecibidoInput[];
}): Promise<EstadoMonitorCfdi> {
  const response = await fetch("/api/sat/cfdi-monitor/config", {
    method: "POST",
    headers: await authHeadersJson(),
    body: JSON.stringify({
      organizationId: params.organizationId,
      legalEntityId: params.legalEntityId,
      habilitado: params.habilitado,
      intervaloHoras: params.intervaloHoras,
      verificarSoapSat: params.verificarSoapSat !== false,
      actualizarEstadoSatDb: params.actualizarEstadoSatDb === true,
      ...(params.periodo ? { periodo: params.periodo } : {}),
      ...(params.cfdisFallback ? { cfdisFallback: params.cfdisFallback } : {}),
    }),
  });
  const payload = (await response.json().catch(() => null)) as
    (EstadoMonitorCfdi & { error?: string }) | null;
  if (!response.ok || !payload?.ok || !payload?.configuracion) {
    throw new Error(
      payload?.error ??
        `No se pudo guardar la programación del monitor CFDI SAT (HTTP ${response.status}).`,
    );
  }
  return payload;
}

export async function ejecutarMonitorCfdiAhora(params: {
  organizationId: string;
  legalEntityId: string;
  periodo?: string | null;
  verificarSoapSat?: boolean;
  actualizarEstadoSatDb?: boolean;
  forzarDescargaSat?: boolean;
  cfdisFallback?: CfdiRecibidoInput[];
}): Promise<EstadoMonitorCfdi> {
  const response = await fetch("/api/sat/cfdi-monitor/run", {
    method: "POST",
    headers: await authHeadersJson(),
    body: JSON.stringify({
      organizationId: params.organizationId,
      legalEntityId: params.legalEntityId,
      ...(params.periodo ? { periodo: params.periodo } : {}),
      ...(params.verificarSoapSat !== undefined
        ? { verificarSoapSat: params.verificarSoapSat }
        : {}),
      ...(params.actualizarEstadoSatDb !== undefined
        ? { actualizarEstadoSatDb: params.actualizarEstadoSatDb }
        : {}),
      forzarDescargaSat: params.forzarDescargaSat === true,
      ...(params.cfdisFallback ? { cfdisFallback: params.cfdisFallback } : {}),
    }),
  });
  const payload = (await response.json().catch(() => null)) as
    (EstadoMonitorCfdi & { error?: string }) | null;
  if (!response.ok || !payload?.ok || !payload?.configuracion) {
    throw new Error(
      payload?.error ??
        `No se pudo ejecutar la verificación de CFDIs recibidos en el SAT (HTTP ${response.status}).`,
    );
  }
  return payload;
}

export function etiquetaOrigenMonitor(origen: OrigenEjecucionMonitor): string {
  switch (origen) {
    case "cron":
      return "Cron programado";
    case "automatico":
      return "Segundo plano";
    default:
      return "Revisión manual";
  }
}
