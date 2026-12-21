/**
 * KONTIA — Cliente del monitor automático de Complementos de Pago (REP 2.0) en el SAT
 * ---------------------------------------------------------------------------
 * Permite al despacho contable consultar estado, programar verificaciones periódicas
 * en segundo plano y ejecutar barridos de CFDIs PPD (recibidos y emitidos) con:
 *   - Plazo legal RMF 2.7.1.32 (día 5 natural del mes siguiente al pago).
 *   - Vigencia real en el SAT (ConsultaCFDIService.svc) para descartar CFDIs cancelados.
 *   - Validación Art. 69-B de contrapartes e impacto en IVA por acreditar / por causar.
 */
import { getSupabase } from "@/kontia/lib/supabase";
import type { EstatusValidacion69B } from "@/kontia/services/cobrosPpdMasivo";
import type { RenglonPpd } from "@/kontia/services/repMonitorService";
import type {
  CfdiSatConsultaResultado,
  FuenteVerificacionSat,
} from "@/kontia/services/satVerificacionService";
import type { Resultado69B } from "@/kontia/shared69b/listas69b";

export type IntervaloMonitorRepHoras = 6 | 12 | 24 | 168;
export type OrigenEjecucionMonitorRep = "automatico" | "cron" | "manual";
export type DireccionRepCfdi = "recibida" | "emitida" | "otra";
export type EstadoRepEvaluado =
  | "pagado_sin_rep_vencido"
  | "pagado_sin_rep_en_plazo"
  | "cancelado_en_sat"
  | "con_rep"
  | "sin_pago";

export interface CfdiPpdMonitorInput {
  uuid: string;
  fecha: string;
  direccion: DireccionRepCfdi;
  emisorRfc: string;
  emisorNombre?: string | undefined;
  receptorRfc: string;
  receptorNombre?: string | undefined;
  total: number;
  iva?: number | undefined;
  estadoBase: "con_rep" | "pagado_sin_rep" | "sin_pago" | "pue_no_aplica";
  fechaPago: string | null;
}

export interface CfdiPpdRepEvaluado {
  uuid: string;
  fechaEmision: string;
  fechaPago: string | null;
  fechaLimiteRep: string | null;
  plazoVencido: boolean;
  diasDesdePago: number;
  direccion: DireccionRepCfdi;
  emisorRfc: string;
  emisorNombre: string;
  receptorRfc: string;
  receptorNombre: string;
  contraparteRfc: string;
  contraparteNombre: string;
  total: number;
  ivaEstimado: number;
  estadoEvaluado: EstadoRepEvaluado;
  cfdiSat: CfdiSatConsultaResultado | null;
  canceladoEnSat: boolean;
  estado69b: Resultado69B;
  estatus69b: EstatusValidacion69B;
  accionRecomendada: string;
  verificadoEn: string;
}

export interface ResumenMonitorRep {
  ejecutadoEn: string;
  origen: OrigenEjecucionMonitorRep;
  duracionMs: number;
  fuenteListado69b: FuenteVerificacionSat;
  totalEvaluados: number;
  pagadosSinRepTotal: number;
  vencidosDia5: number;
  enPlazo: number;
  canceladosEnSat: number;
  recibidosPorSolicitar: number;
  emitidosPorEmitir: number;
  ivaPorAcreditarPendiente: number;
  ivaTrasladadoPorCausar: number;
  contrapartes69bRiesgo: number;
  alertasGeneradas: number;
  pendientes: CfdiPpdRepEvaluado[];
  resultados: CfdiPpdRepEvaluado[];
  advertencia?: string | undefined;
}

export interface HistorialMonitorRep {
  id: string;
  ejecutadoEn: string;
  origen: OrigenEjecucionMonitorRep;
  duracionMs: number;
  totalEvaluados: number;
  vencidosDia5: number;
  enPlazo: number;
  canceladosEnSat: number;
  ivaPorAcreditarPendiente: number;
  alertasGeneradas: number;
  advertencia?: string | undefined;
}

export interface ConfigMonitorRep {
  organizationId: string;
  legalEntityId: string;
  habilitado: boolean;
  intervaloHoras: IntervaloMonitorRepHoras;
  verificarSoapSat: boolean;
  actualizadoEn: string;
}

export interface EstadoMonitorRep {
  ok: boolean;
  configuracion: ConfigMonitorRep;
  enEjecucion: boolean;
  ultimaEjecucionEn: string | null;
  proximaEjecucionEn: string | null;
  ultimoResumen: ResumenMonitorRep | null;
  historial: HistorialMonitorRep[];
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

export function ppdMonitorInputDesdeRenglones(
  renglones: RenglonPpd[],
  rfcPropio?: string,
): CfdiPpdMonitorInput[] {
  const rfcNorm = (rfcPropio ?? "").trim().toUpperCase();
  return renglones.map((r) => {
    const emisor = String(r.emisorRfc ?? "")
      .trim()
      .toUpperCase();
    const receptor = String(r.receptorRfc ?? "")
      .trim()
      .toUpperCase();
    const direccion: DireccionRepCfdi =
      r.direccion === "recibida" || r.direccion === "emitida"
        ? r.direccion
        : rfcNorm && emisor === rfcNorm
          ? "emitida"
          : rfcNorm && receptor === rfcNorm
            ? "recibida"
            : "otra";

    return {
      uuid: String(r.uuid ?? "")
        .trim()
        .toUpperCase(),
      fecha: String(r.fecha ?? "").slice(0, 10),
      direccion,
      emisorRfc: emisor,
      receptorRfc: receptor,
      total: Number(r.total ?? 0),
      estadoBase: r.estado,
      fechaPago: r.fechaPago ? String(r.fechaPago).slice(0, 10) : null,
    };
  });
}

export async function obtenerEstadoMonitorRep(params: {
  organizationId: string;
  legalEntityId: string;
}): Promise<EstadoMonitorRep> {
  const qs = new URLSearchParams({
    organizationId: params.organizationId,
    legalEntityId: params.legalEntityId,
  });
  const token = await obtenerTokenSesionOpcional();
  const headers: Record<string, string> = {};
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }

  const response = await fetch(`/api/sat/rep-monitor/status?${qs.toString()}`, {
    method: "GET",
    headers,
  });
  const payload = (await response.json().catch(() => null)) as
    (EstadoMonitorRep & { error?: string }) | null;
  if (!response.ok || !payload?.ok || !payload?.configuracion) {
    throw new Error(
      payload?.error ??
        `No se pudo consultar el estado del monitor automático de REPs (HTTP ${response.status}).`,
    );
  }
  return payload;
}

export async function configurarMonitorRep(params: {
  organizationId: string;
  legalEntityId: string;
  habilitado: boolean;
  intervaloHoras: IntervaloMonitorRepHoras;
  verificarSoapSat?: boolean;
  ppdFallback?: CfdiPpdMonitorInput[];
}): Promise<EstadoMonitorRep> {
  const response = await fetch("/api/sat/rep-monitor/config", {
    method: "POST",
    headers: await authHeadersJson(),
    body: JSON.stringify({
      organizationId: params.organizationId,
      legalEntityId: params.legalEntityId,
      habilitado: params.habilitado,
      intervaloHoras: params.intervaloHoras,
      verificarSoapSat: params.verificarSoapSat !== false,
      ...(params.ppdFallback ? { ppdFallback: params.ppdFallback } : {}),
    }),
  });
  const payload = (await response.json().catch(() => null)) as
    (EstadoMonitorRep & { error?: string }) | null;
  if (!response.ok || !payload?.ok || !payload?.configuracion) {
    throw new Error(
      payload?.error ??
        `No se pudo guardar la programación del monitor REP en el SAT (HTTP ${response.status}).`,
    );
  }
  return payload;
}

export async function ejecutarMonitorRepAhora(params: {
  organizationId: string;
  legalEntityId: string;
  verificarSoapSat?: boolean;
  forzarDescargaSat?: boolean;
  ppdFallback?: CfdiPpdMonitorInput[];
}): Promise<EstadoMonitorRep> {
  const response = await fetch("/api/sat/rep-monitor/run", {
    method: "POST",
    headers: await authHeadersJson(),
    body: JSON.stringify({
      organizationId: params.organizationId,
      legalEntityId: params.legalEntityId,
      ...(params.verificarSoapSat !== undefined
        ? { verificarSoapSat: params.verificarSoapSat }
        : {}),
      forzarDescargaSat: params.forzarDescargaSat === true,
      ...(params.ppdFallback ? { ppdFallback: params.ppdFallback } : {}),
    }),
  });
  const payload = (await response.json().catch(() => null)) as
    (EstadoMonitorRep & { error?: string }) | null;
  if (!response.ok || !payload?.ok || !payload?.configuracion) {
    throw new Error(
      payload?.error ??
        `No se pudo ejecutar la verificación de Complementos de Pago en el SAT (HTTP ${response.status}).`,
    );
  }
  return payload;
}

export function etiquetaEstadoRepEvaluado(estado: EstadoRepEvaluado): string {
  switch (estado) {
    case "pagado_sin_rep_vencido":
      return "Vencido (RMF día 5)";
    case "pagado_sin_rep_en_plazo":
      return "En plazo sin REP";
    case "cancelado_en_sat":
      return "Cancelado en SAT";
    case "con_rep":
      return "Con REP vinculado";
    default:
      return "Sin pago conciliado";
  }
}

export function etiquetaOrigenMonitorRep(origen: OrigenEjecucionMonitorRep): string {
  switch (origen) {
    case "cron":
      return "Cron programado";
    case "automatico":
      return "Segundo plano";
    default:
      return "Revisión manual";
  }
}
