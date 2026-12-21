/**
 * KONTIA — Cliente de verificación fiscal interactiva vía API del SAT
 * ---------------------------------------------------------------------------
 * Invoca al endpoint del servidor `/api/sat/verificar-contribuyente` para consultar
 * en tiempo real la situación fiscal de contribuyentes (RFC, Art. 69-B SAT en vivo
 * y vigencia/EFOS en ConsultaCFDIService.svc) y actualiza el lote PPD sin REP.
 */
import { getSupabase } from "@/kontia/lib/supabase";
import {
  evaluarLoteCobrosPpdSinRep,
  type EstatusValidacion69B,
  type ResumenLoteCobrosPpd,
} from "@/kontia/services/cobrosPpdMasivo";
import type { Resultado69B } from "@/kontia/shared69b/listas69b";

export type TipoPersonaRfc = "persona_moral" | "persona_fisica" | "generico" | "invalido";
export type SemaforoFiscalSat = "cumple" | "precaucion" | "bloqueado";
export type FuenteVerificacionSat = "sat_api_en_vivo" | "sat_cache_servidor" | "base_local_69b";

export interface CfdiSatConsultaResultado {
  uuid: string;
  estado: string;
  codigoEstatus: string;
  esCancelable: string;
  estatusCancelacion: string;
  validacionEfos: string;
  efosDetectado: boolean;
  error?: string;
}

export interface VerificacionSatContribuyente {
  rfc: string;
  collectionId?: string | undefined;
  razonSocialSat: string | null;
  tipoPersona: TipoPersonaRfc;
  estructuraRfcValida: boolean;
  detalleEstructura: string;
  estado69b: Resultado69B;
  estatus69b: EstatusValidacion69B;
  cfdiSat: CfdiSatConsultaResultado | null;
  semaforoFiscal: SemaforoFiscalSat;
  resumenFiscal: string;
  fuente: FuenteVerificacionSat;
  fechaActualizacionSat: string | null;
  verificadoEn: string;
}

export interface RespuestaVerificacionSat {
  ok: boolean;
  resultados: VerificacionSatContribuyente[];
  metadata: {
    fuentePrincipal: FuenteVerificacionSat;
    fechaActualizacionSat: string | null;
    totalRegistros69bSat: number;
    consultadoEn: string;
    advertencia?: string;
  };
}

export interface ContribuyenteConsultaInput {
  rfc: string;
  collectionId?: string | undefined;
  nombre?: string | undefined;
  cfdi?:
    | {
        uuid: string;
        emisorRfc: string;
        receptorRfc: string;
        total: string;
      }
    | undefined;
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

export async function verificarContribuyentesEnSat(params: {
  organizationId?: string | undefined;
  legalEntityId?: string | undefined;
  contribuyentes: ContribuyenteConsultaInput[];
  forzarActualizacion?: boolean;
}): Promise<RespuestaVerificacionSat> {
  if (params.contribuyentes.length === 0) {
    throw new Error("No hay contribuyentes seleccionados para verificar en el SAT.");
  }

  const token = await obtenerTokenSesionOpcional();
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }

  const response = await fetch("/api/sat/verificar-contribuyente", {
    method: "POST",
    headers,
    body: JSON.stringify({
      ...(params.organizationId ? { organizationId: params.organizationId } : {}),
      ...(params.legalEntityId ? { legalEntityId: params.legalEntityId } : {}),
      forzarActualizacion: params.forzarActualizacion === true,
      contribuyentes: params.contribuyentes,
    }),
  });

  const payload = (await response.json().catch(() => null)) as
    (RespuestaVerificacionSat & { error?: string }) | null;

  if (!response.ok || !payload?.ok) {
    throw new Error(
      payload?.error ??
        `No se pudo verificar el estatus fiscal en el SAT (HTTP ${response.status}).`,
    );
  }

  return payload;
}

/**
 * Re-evalúa el lote de cobros PPD aplicando los resultados recibidos desde el API del SAT.
 */
export function aplicarVerificacionSatALote(
  resumen: ResumenLoteCobrosPpd,
  verificaciones: VerificacionSatContribuyente[],
): ResumenLoteCobrosPpd {
  if (verificaciones.length === 0) return resumen;

  const porCobro = new Map<string, VerificacionSatContribuyente>();
  const porRfc = new Map<string, VerificacionSatContribuyente>();
  for (const v of verificaciones) {
    if (v.collectionId) porCobro.set(v.collectionId, v);
    if (v.rfc) porRfc.set(v.rfc.trim().toUpperCase(), v);
  }

  const actualizados = resumen.todos.map((item) => {
    const rfc = item.cobro.customerRfc.trim().toUpperCase();
    const ver = porCobro.get(item.cobro.id) ?? porRfc.get(rfc);
    if (!ver) return item.cobro;
    return {
      ...item.cobro,
      estado69b: ver.estado69b,
    };
  });

  return evaluarLoteCobrosPpdSinRep(actualizados);
}

export function etiquetaFuenteSat(fuente: FuenteVerificacionSat): string {
  switch (fuente) {
    case "sat_api_en_vivo":
      return "SAT en vivo";
    case "sat_cache_servidor":
      return "SAT (caché reciente)";
    default:
      return "Respaldo local 69-B";
  }
}
