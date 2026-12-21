/**
 * KONTIA — Cliente del Pre-validador Fiscal DIOT y Anexo 24
 * ---------------------------------------------------------------------------
 * Consume `/api/sat/pre-validador/*` para ejecutar auditorías previas a la
 * generación de XML Anexo 24 y carga masiva DIOT (54 campos) con cruce 69-B SAT.
 */
import { getSupabase } from "@/kontia/lib/supabase";
import type { TipoArchivoSat } from "@/kontia/services/contabilidad/paqueteAnexo24";

export type ModuloPreValidacion = "anexo24" | "diot" | "cruce_fiscal";
export type SeveridadHallazgo = "bloqueante" | "advertencia" | "informativo";
export type EstadoGlobalPreValidacion = "listo_para_sat" | "con_advertencias" | "bloqueado";

export interface HallazgoPreValidacion {
  id: string;
  modulo: ModuloPreValidacion;
  severidad: SeveridadHallazgo;
  codigo: string;
  titulo: string;
  detalle: string;
  referencia?: string | undefined;
  montoRiesgoMxn?: number | undefined;
  accionSugerida: string;
}

export interface ProveedorDiotPreValidado {
  rfc: string;
  nombre: string;
  tipoTercero: string;
  tipoOperacion: string;
  base16: number;
  iva16Acreditable: number;
  base0: number;
  baseNoClasificada: number;
  retIvaRetenido: number;
  retIsrRetenido: number;
  notasNetea: number;
  pagosPpd: number;
  estatus69b:
    | "sin_antecedentes"
    | "definitivo"
    | "presunto"
    | "desvirtuado"
    | "sentencia_favorable"
    | "no_verificado";
  etiqueta69b: string;
  semaforo69b: "cumple" | "precaucion" | "bloqueado";
  advertencias: string[];
}

export interface EstadoArchivoAnexo24 {
  tipo: TipoArchivoSat;
  nombreArchivo: string;
  listo: boolean;
  advertencias: string[];
}

export interface ResultadoPreValidacionFiscal {
  ok: boolean;
  ejecutadoEn: string;
  duracionMs: number;
  organizationId: string;
  legalEntityId: string;
  entidadRfc: string;
  entidadNombre: string;
  periodo: string;
  estadoGlobal: EstadoGlobalPreValidacion;
  resumen: {
    bloqueantes: number;
    advertencias: number;
    informativos: number;
    anexo24Listo: boolean;
    diotListo: boolean;
    cuentasTotales: number;
    cuentasSinAgrupador: number;
    polizasContabilizadas: number;
    polizasBorrador: number;
    balanzaCuadra: boolean;
    diferenciaBalanzaMxn: number;
    diotProveedores: number;
    diotBase16Mxn: number;
    diotIvaAcreditableMxn: number;
    diotRetIvaMxn: number;
    diotRetIsrExcluidoMxn: number;
    ivaContablePeriodoMxn: number | null;
    proveedores69bDefinitivos: number;
    proveedores69bPresuntos: number;
    ivaRiesgo69bMxn: number;
    efectivoMayor2000Count: number;
  };
  archivosAnexo24: EstadoArchivoAnexo24[];
  proveedoresDiot: ProveedorDiotPreValidado[];
  hallazgos: HallazgoPreValidacion[];
  txtDiotGenerado: string | null;
  advertenciaFuente69b?: string | undefined;
}

export interface ResultadoValidacionTxtDiotCon69b {
  valido: boolean;
  registros: number;
  errores: string[];
  nombreArchivo: string;
  proveedoresDefinitivos69b: number;
  proveedoresPresuntos69b: number;
  ivaEnRiesgo69bMxn: number;
  proveedores: Array<{
    fila: number;
    rfc: string;
    tipoTercero: string;
    tipoOperacion: string;
    base16: number;
    iva16: number;
    retIva: number;
    base0: number;
    estatus69b: string;
    semaforo69b: "cumple" | "precaucion" | "bloqueado";
    erroresFila: string[];
  }>;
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

export async function obtenerUltimoPreValidador(params: {
  organizationId: string;
  legalEntityId: string;
}): Promise<Partial<ResultadoPreValidacionFiscal> | null> {
  const qs = new URLSearchParams({
    organizationId: params.organizationId,
    legalEntityId: params.legalEntityId,
  });
  const token = await obtenerTokenSesionOpcional();
  const headers: Record<string, string> = {};
  if (token) headers["Authorization"] = `Bearer ${token}`;
  const response = await fetch(`/api/sat/pre-validador/status?${qs.toString()}`, {
    method: "GET",
    headers,
  });
  const payload = (await response.json().catch(() => null)) as {
    ok?: boolean;
    ultimoResultado?: Partial<ResultadoPreValidacionFiscal> | null;
    error?: string;
  } | null;
  if (!response.ok || !payload?.ok) {
    throw new Error(
      payload?.error ??
        `No se pudo consultar el historial del pre-validador (HTTP ${response.status}).`,
    );
  }
  return payload.ultimoResultado ?? null;
}

export async function ejecutarPreValidacionDiotAnexo24(params: {
  organizationId: string;
  legalEntityId: string;
  periodo: string;
  tiposAnexo24: TipoArchivoSat[];
  tipoSolicitud?: "AF" | "FC" | "DE" | "CO" | undefined;
  numOrden?: string | undefined;
  numTramite?: string | undefined;
  fechaModificacion?: string | undefined;
  verificar69bSat?: boolean;
}): Promise<ResultadoPreValidacionFiscal> {
  const response = await fetch("/api/sat/pre-validador/run", {
    method: "POST",
    headers: await authHeadersJson(),
    body: JSON.stringify({
      organizationId: params.organizationId,
      legalEntityId: params.legalEntityId,
      periodo: params.periodo,
      tiposAnexo24: params.tiposAnexo24,
      ...(params.tipoSolicitud ? { tipoSolicitud: params.tipoSolicitud } : {}),
      ...(params.numOrden ? { numOrden: params.numOrden } : {}),
      ...(params.numTramite ? { numTramite: params.numTramite } : {}),
      ...(params.fechaModificacion ? { fechaModificacion: params.fechaModificacion } : {}),
      verificar69bSat: params.verificar69bSat !== false,
    }),
  });
  const payload = (await response.json().catch(() => null)) as
    (ResultadoPreValidacionFiscal & { error?: string }) | null;
  if (!response.ok || !payload?.ok) {
    throw new Error(
      payload?.error ?? `No se pudo ejecutar el pre-validador fiscal (HTTP ${response.status}).`,
    );
  }
  return payload;
}

export async function validarTxtDiotExterno(params: {
  organizationId: string;
  legalEntityId?: string | undefined;
  nombreArchivo: string;
  contenido: string;
}): Promise<ResultadoValidacionTxtDiotCon69b> {
  const response = await fetch("/api/sat/pre-validador/validar-txt", {
    method: "POST",
    headers: await authHeadersJson(),
    body: JSON.stringify({
      organizationId: params.organizationId,
      ...(params.legalEntityId ? { legalEntityId: params.legalEntityId } : {}),
      nombreArchivo: params.nombreArchivo,
      contenido: params.contenido,
    }),
  });
  const payload = (await response.json().catch(() => null)) as {
    ok?: boolean;
    resultado?: ResultadoValidacionTxtDiotCon69b;
    error?: string;
  } | null;
  if (!response.ok || !payload?.ok || !payload.resultado) {
    throw new Error(
      payload?.error ?? `No se pudo validar el archivo TXT DIOT (HTTP ${response.status}).`,
    );
  }
  return payload.resultado;
}

export function etiquetaModuloPreValidacion(modulo: ModuloPreValidacion): string {
  switch (modulo) {
    case "anexo24":
      return "Anexo 24";
    case "diot":
      return "DIOT";
    default:
      return "Cruce fiscal / 69-B";
  }
}

export function etiquetaEstadoGlobal(estado: EstadoGlobalPreValidacion): string {
  switch (estado) {
    case "listo_para_sat":
      return "Listo para generar y presentar";
    case "con_advertencias":
      return "Con advertencias de revisión";
    default:
      return "Bloqueado · Corregir antes del SAT";
  }
}
