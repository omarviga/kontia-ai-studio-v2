/**
 * KONTIA — Verificación interactiva vía API pública del SAT
 * ---------------------------------------------------------------------------
 * Consulta en tiempo real dos fuentes oficiales del SAT desde el servidor:
 *   1. Listado Completo Art. 69-B CFF:
 *      http://omawww.sat.gob.mx/cifras_sat/Documents/Listado_Completo_69-B.csv
 *      (decodificado en latin-1, cacheado en memoria y resuelto con `evaluar69B`).
 *   2. Servicio Web SOAP ConsultaCFDIService.svc del SAT:
 *      https://consultaqr.facturaelectronica.sat.gob.mx/ConsultaCFDIService.svc
 *      (valida vigencia del CFDI y el indicador oficial `ValidacionEFOS`).
 *
 * También verifica estructura oficial de RFC (Persona Moral / Física / Genérico)
 * y, cuando la BD Supabase está configurada, valida sesión/membresía, consulta
 * facturas vinculadas a cobros PPD y utiliza `sat_listas_69b` como respaldo.
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  evaluar69B,
  normalizarSituacion,
  type Fila69B,
  type Resultado69B,
} from "@/kontia/shared69b/listas69b";
import { obtenerEstatus69B, type EstatusValidacion69B } from "@/kontia/services/cobrosPpdMasivo";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnySupabaseClient = SupabaseClient<any, "public", any>;

export const SAT_LISTADO_69B_URL =
  "http://omawww.sat.gob.mx/cifras_sat/Documents/Listado_Completo_69-B.csv";
export const SAT_CONSULTA_CFDI_URL =
  "https://consultaqr.facturaelectronica.sat.gob.mx/ConsultaCFDIService.svc";

const TTL_LISTADO_69B_MS = 6 * 60 * 60 * 1000;
const MAX_CONTRIBUYENTES_LOTE = 25;

const REGEX_RFC_MORAL = /^[A-ZÑ&]{3}(\d{2})(\d{2})(\d{2})[A-Z0-9]{3}$/;
const REGEX_RFC_FISICA = /^[A-ZÑ&]{4}(\d{2})(\d{2})(\d{2})[A-Z0-9]{3}$/;
const REGEX_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REGEX_TOTAL = /^\d{1,12}(\.\d{1,6})?$/;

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

function fechaCalendarioValida(yy: string, mm: string, dd: string): boolean {
  const mes = Number(mm);
  const dia = Number(dd);
  if (mes < 1 || mes > 12 || dia < 1 || dia > 31) return false;
  const anio = 2000 + Number(yy);
  const d = new Date(Date.UTC(anio, mes - 1, dia));
  return d.getUTCMonth() === mes - 1 && d.getUTCDate() === dia;
}

export function validarEstructuraRfcSat(rawRfc: string): {
  rfc: string;
  valida: boolean;
  tipoPersona: TipoPersonaRfc;
  detalle: string;
} {
  const rfc = String(rawRfc ?? "")
    .trim()
    .toUpperCase();

  if (!rfc) {
    return {
      rfc: "",
      valida: false,
      tipoPersona: "invalido",
      detalle: "RFC vacío o no capturado.",
    };
  }
  if (rfc === "XAXX010101000") {
    return {
      rfc,
      valida: true,
      tipoPersona: "generico",
      detalle: "RFC genérico público en general (no identifica contribuyente individual).",
    };
  }
  if (rfc === "XEXX010101000") {
    return {
      rfc,
      valida: true,
      tipoPersona: "generico",
      detalle: "RFC genérico residente en el extranjero.",
    };
  }

  const mMoral = rfc.match(REGEX_RFC_MORAL);
  if (mMoral) {
    const fechaOk = fechaCalendarioValida(mMoral[1] ?? "", mMoral[2] ?? "", mMoral[3] ?? "");
    return fechaOk
      ? {
          rfc,
          valida: true,
          tipoPersona: "persona_moral",
          detalle: "Estructura RFC válida (Persona Moral · 12 caracteres).",
        }
      : {
          rfc,
          valida: false,
          tipoPersona: "invalido",
          detalle: "RFC con fecha de constitución inválida.",
        };
  }

  const mFisica = rfc.match(REGEX_RFC_FISICA);
  if (mFisica) {
    const fechaOk = fechaCalendarioValida(mFisica[1] ?? "", mFisica[2] ?? "", mFisica[3] ?? "");
    return fechaOk
      ? {
          rfc,
          valida: true,
          tipoPersona: "persona_fisica",
          detalle: "Estructura RFC válida (Persona Física · 13 caracteres).",
        }
      : {
          rfc,
          valida: false,
          tipoPersona: "invalido",
          detalle: "RFC con fecha de nacimiento inválida.",
        };
  }

  return {
    rfc,
    valida: false,
    tipoPersona: "invalido",
    detalle: "Formato de RFC inválido ante los criterios del SAT (debe tener 12 o 13 caracteres).",
  };
}

function parsearLineaCsv(linea: string): string[] {
  const campos: string[] = [];
  let actual = "";
  let enComillas = false;
  for (let i = 0; i < linea.length; i += 1) {
    const ch = linea[i];
    if (ch === '"') {
      if (enComillas && linea[i + 1] === '"') {
        actual += '"';
        i += 1;
      } else {
        enComillas = !enComillas;
      }
    } else if (ch === "," && !enComillas) {
      campos.push(actual.trim());
      actual = "";
    } else {
      actual += ch;
    }
  }
  campos.push(actual.trim());
  return campos;
}

function normalizarFechaDdMmYyyy(raw: string | undefined): string | null {
  const txt = String(raw ?? "").trim();
  const m = txt.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (m) return `${m[3]}-${m[2]}-${m[1]}`;
  if (/^\d{4}-\d{2}-\d{2}$/.test(txt)) return txt;
  return null;
}

function extraerOficioYFecha(
  situacion: NonNullable<ReturnType<typeof normalizarSituacion>>,
  cols: string[],
): { fechaPublicacion: string | null; oficio: string | null } {
  const primeroNoVacio = (...vals: Array<string | undefined>): string | null => {
    for (const v of vals) {
      const t = String(v ?? "").trim();
      if (t) return t;
    }
    return null;
  };

  if (situacion === "definitivo") {
    return {
      oficio: primeroNoVacio(cols[14], cols[12]),
      fechaPublicacion: normalizarFechaDdMmYyyy(primeroNoVacio(cols[15], cols[13]) ?? undefined),
    };
  }
  if (situacion === "presunto") {
    return {
      oficio: primeroNoVacio(cols[6], cols[4]),
      fechaPublicacion: normalizarFechaDdMmYyyy(primeroNoVacio(cols[7], cols[5]) ?? undefined),
    };
  }
  if (situacion === "desvirtuado") {
    return {
      oficio: primeroNoVacio(cols[10], cols[8]),
      fechaPublicacion: normalizarFechaDdMmYyyy(primeroNoVacio(cols[11], cols[9]) ?? undefined),
    };
  }
  return {
    oficio: primeroNoVacio(cols[18], cols[16]),
    fechaPublicacion: normalizarFechaDdMmYyyy(primeroNoVacio(cols[19], cols[17]) ?? undefined),
  };
}

export interface Indice69bSat {
  porRfc: Map<string, { nombre: string; filas: Fila69B[] }>;
  fechaActualizacionSat: string | null;
  totalRegistros: number;
  descargadoEn: number;
}

/**
 * Parsea el CSV oficial Listado_Completo_69-B.csv del SAT en un índice por RFC.
 */
export function parsearCsv69bSat(csvText: string): Indice69bSat {
  const lineas = csvText.split(/\r?\n/);
  let fechaActualizacionSat: string | null = null;
  const porRfc = new Map<string, { nombre: string; filas: Fila69B[] }>();
  let totalRegistros = 0;

  for (let idx = 0; idx < lineas.length; idx += 1) {
    const raw = lineas[idx];
    if (!raw || !raw.trim()) continue;

    if (idx === 0) {
      const matchFecha = raw.match(/Informaci[oó]n actualizada al\s+([^;"]+)/i);
      if (matchFecha?.[1]) {
        fechaActualizacionSat = matchFecha[1].trim();
      }
      continue;
    }

    const cols = parsearLineaCsv(raw);
    if (cols.length < 4) continue;
    const rfc = (cols[1] ?? "").trim().toUpperCase();
    if (!rfc || rfc === "RFC") continue;
    const situacionRaw = cols[3] ?? "";
    const situacion = normalizarSituacion(situacionRaw);
    if (!situacion) continue;

    const nombre = (cols[2] ?? "").trim();
    const { fechaPublicacion, oficio } = extraerOficioYFecha(situacion, cols);
    const entry = porRfc.get(rfc) ?? { nombre, filas: [] };
    if (!entry.nombre && nombre) entry.nombre = nombre;
    entry.filas.push({
      rfc,
      nombre,
      situacion,
      situacionOriginal: situacionRaw,
      fechaPublicacion,
      oficio,
    });
    porRfc.set(rfc, entry);
    totalRegistros += 1;
  }

  return {
    porRfc,
    fechaActualizacionSat,
    totalRegistros,
    descargadoEn: Date.now(),
  };
}

let cacheIndice69b: Indice69bSat | null = null;
let descargaEnCurso: Promise<Indice69bSat> | null = null;

export async function obtenerIndice69bSat(params?: {
  forzarActualizacion?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<{ indice: Indice69bSat; fuente: FuenteVerificacionSat }> {
  const ahora = Date.now();
  if (
    !params?.forzarActualizacion &&
    cacheIndice69b &&
    ahora - cacheIndice69b.descargadoEn < TTL_LISTADO_69B_MS
  ) {
    return { indice: cacheIndice69b, fuente: "sat_cache_servidor" };
  }

  if (!descargaEnCurso || params?.forzarActualizacion) {
    const fetcher = params?.fetchImpl ?? fetch;
    descargaEnCurso = (async () => {
      const resp = await fetcher(SAT_LISTADO_69B_URL, {
        method: "GET",
        signal: AbortSignal.timeout(15000),
      });
      if (!resp.ok) {
        throw new Error(`El SAT respondió HTTP ${resp.status} al consultar el listado 69-B.`);
      }
      const buffer = await resp.arrayBuffer();
      const texto = new TextDecoder("latin1").decode(buffer);
      const parsed = parsearCsv69bSat(texto);
      if (parsed.totalRegistros === 0) {
        throw new Error("El listado 69-B recibido del SAT no contiene registros válidos.");
      }
      cacheIndice69b = parsed;
      return parsed;
    })().finally(() => {
      descargaEnCurso = null;
    });
  }

  const indice = await descargaEnCurso;
  return { indice, fuente: "sat_api_en_vivo" };
}

function escaparXml(valor: string): string {
  return valor
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function decodificarEntidadesXml(valor: string): string {
  return valor
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .trim();
}

function leerEtiquetaSoap(xml: string, nombre: string): string {
  const re = new RegExp(`<(?:[a-z0-9_]+:)?${nombre}>([\\s\\S]*?)</(?:[a-z0-9_]+:)?${nombre}>`, "i");
  const match = xml.match(re);
  return match?.[1] ? decodificarEntidadesXml(match[1]) : "";
}

export function construirSoapConsultaCfdi(params: {
  emisorRfc: string;
  receptorRfc: string;
  total: string;
  uuid: string;
}): string {
  const emisor = validarEstructuraRfcSat(params.emisorRfc);
  const receptor = validarEstructuraRfcSat(params.receptorRfc);
  const uuid = params.uuid.trim().toUpperCase();
  const total = params.total.trim();

  if (!emisor.rfc || !emisor.valida) {
    throw new Error("RFC emisor inválido para consultar CFDI en el SAT.");
  }
  if (!receptor.rfc || !receptor.valida) {
    throw new Error("RFC receptor inválido para consultar CFDI en el SAT.");
  }
  if (!REGEX_UUID.test(uuid)) {
    throw new Error("UUID del comprobante inválido.");
  }
  if (!REGEX_TOTAL.test(total)) {
    throw new Error("Total del comprobante inválido.");
  }

  const expresion = `?re=${escaparXml(emisor.rfc)}&rr=${escaparXml(receptor.rfc)}&tt=${escaparXml(total)}&id=${escaparXml(uuid)}`;
  return (
    `<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:tem="http://tempuri.org/">` +
    `<soapenv:Header/><soapenv:Body><tem:Consulta><tem:expresionImpresa><![CDATA[${expresion}]]></tem:expresionImpresa></tem:Consulta></soapenv:Body></soapenv:Envelope>`
  );
}

export function parsearRespuestaSoapCfdi(uuid: string, xml: string): CfdiSatConsultaResultado {
  const estado = leerEtiquetaSoap(xml, "Estado") || "Sin respuesta";
  const codigoEstatus = leerEtiquetaSoap(xml, "CodigoEstatus");
  const esCancelable = leerEtiquetaSoap(xml, "EsCancelable");
  const estatusCancelacion = leerEtiquetaSoap(xml, "EstatusCancelacion");
  const validacionEfos = leerEtiquetaSoap(xml, "ValidacionEFOS");
  const efosDetectado =
    validacionEfos === "100" ||
    /100\s*[-–:]?\s*.*efos/i.test(validacionEfos) ||
    /69-?b/i.test(validacionEfos);

  return {
    uuid: uuid.trim().toUpperCase(),
    estado,
    codigoEstatus,
    esCancelable,
    estatusCancelacion,
    validacionEfos,
    efosDetectado,
  };
}

export async function consultarCfdiEnSatSoap(
  params: {
    emisorRfc: string;
    receptorRfc: string;
    total: string;
    uuid: string;
  },
  fetchImpl: typeof fetch = fetch,
): Promise<CfdiSatConsultaResultado> {
  try {
    const soapBody = construirSoapConsultaCfdi(params);
    const resp = await fetchImpl(SAT_CONSULTA_CFDI_URL, {
      method: "POST",
      headers: {
        "Content-Type": "text/xml; charset=utf-8",
        SOAPAction: "http://tempuri.org/IConsultaCFDIService/Consulta",
      },
      body: soapBody,
      signal: AbortSignal.timeout(8000),
    });
    const xml = await resp.text();
    if (!resp.ok) {
      return {
        uuid: params.uuid.trim().toUpperCase(),
        estado: "Error de conexión",
        codigoEstatus: `HTTP ${resp.status}`,
        esCancelable: "",
        estatusCancelacion: "",
        validacionEfos: "",
        efosDetectado: false,
        error: `El servicio ConsultaCFDI del SAT respondió HTTP ${resp.status}.`,
      };
    }
    return parsearRespuestaSoapCfdi(params.uuid, xml);
  } catch (err) {
    return {
      uuid: params.uuid.trim().toUpperCase(),
      estado: "No disponible",
      codigoEstatus: "",
      esCancelable: "",
      estatusCancelacion: "",
      validacionEfos: "",
      efosDetectado: false,
      error: err instanceof Error ? err.message : "No se pudo contactar ConsultaCFDI del SAT.",
    };
  }
}

function leerSupabaseEnv() {
  const url = process.env["SUPABASE_URL"] ?? process.env["VITE_SUPABASE_URL"] ?? "";
  const anonKey =
    process.env["SUPABASE_PUBLISHABLE_KEY"] ??
    process.env["VITE_SUPABASE_PUBLISHABLE_KEY"] ??
    process.env["VITE_SUPABASE_ANON_KEY"] ??
    "";
  const serviceKey = process.env["SUPABASE_SERVICE_ROLE_KEY"] ?? "";
  return { url: url.trim(), anonKey: anonKey.trim(), serviceKey: serviceKey.trim() };
}

function crearClienteUserSupabase(url: string, key: string, token: string): AnySupabaseClient {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return createClient<any>(url, key, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

async function consultar69bLocalSupabase(
  sb: AnySupabaseClient,
  rfcs: string[],
): Promise<Map<string, { nombre: string; filas: Fila69B[] }>> {
  const mapa = new Map<string, { nombre: string; filas: Fila69B[] }>();
  if (rfcs.length === 0) return mapa;
  const { data, error } = await sb
    .from("sat_listas_69b")
    .select("rfc, nombre_contribuyente, lista_type, fecha_publicacion, oficio_global")
    .in("rfc", rfcs);
  if (error || !data) return mapa;

  for (const row of data) {
    const rfc = String(row.rfc ?? "").toUpperCase();
    const sit = normalizarSituacion(String(row.lista_type ?? ""));
    if (!rfc || !sit) continue;
    const nombre = String(row.nombre_contribuyente ?? "");
    const entry = mapa.get(rfc) ?? { nombre, filas: [] };
    entry.filas.push({
      rfc,
      nombre,
      situacion: sit,
      situacionOriginal: String(row.lista_type ?? ""),
      fechaPublicacion: (row.fecha_publicacion as string | null) ?? null,
      oficio: (row.oficio_global as string | null) ?? null,
    });
    mapa.set(rfc, entry);
  }
  return mapa;
}

function resolverSemaforo(params: {
  estructuraValida: boolean;
  tipoPersona: TipoPersonaRfc;
  estatus69b: EstatusValidacion69B;
  cfdiSat: CfdiSatConsultaResultado | null;
}): { semaforo: SemaforoFiscalSat; resumen: string } {
  if (!params.estructuraValida) {
    return {
      semaforo: "bloqueado",
      resumen: "RFC con estructura inválida ante el SAT.",
    };
  }
  if (params.estatus69b.codigo === "definitivo") {
    return {
      semaforo: "bloqueado",
      resumen: "Contribuyente en listado DEFINITIVO del Art. 69-B del SAT.",
    };
  }
  if (params.cfdiSat?.efosDetectado) {
    return {
      semaforo: "bloqueado",
      resumen: "El servicio CFDI del SAT reporta restricción EFOS (Art. 69-B).",
    };
  }
  if (params.estatus69b.codigo === "presunto") {
    return {
      semaforo: "precaucion",
      resumen: "Contribuyente en listado PRESUNTO del Art. 69-B del SAT.",
    };
  }
  if (params.cfdiSat?.estado && /cancel/i.test(params.cfdiSat.estado)) {
    return {
      semaforo: "precaucion",
      resumen: `CFDI vinculado aparece "${params.cfdiSat.estado}" en el SAT.`,
    };
  }
  if (params.tipoPersona === "generico") {
    return {
      semaforo: "precaucion",
      resumen: "RFC genérico del SAT (sin identificación fiscal individual).",
    };
  }
  return {
    semaforo: "cumple",
    resumen:
      params.estatus69b.codigo === "desvirtuado" ||
      params.estatus69b.codigo === "sentencia_favorable"
        ? `${params.estatus69b.etiqueta} · RFC válido ante el SAT.`
        : "RFC válido y sin antecedentes activos en el Art. 69-B del SAT.",
  };
}

function responderJson(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

export async function ejecutarVerificacionContribuyentesSat(params: {
  contribuyentes: ContribuyenteConsultaInput[];
  forzarActualizacion?: boolean;
  organizationId?: string;
  legalEntityId?: string;
  supabaseClient?: AnySupabaseClient | null;
  fetchImpl?: typeof fetch;
}): Promise<RespuestaVerificacionSat> {
  const verificadoEn = new Date().toISOString();
  const limitados = params.contribuyentes.slice(0, MAX_CONTRIBUYENTES_LOTE);
  const rfcsUnicos = [
    ...new Set(
      limitados
        .map((c) =>
          String(c.rfc ?? "")
            .trim()
            .toUpperCase(),
        )
        .filter(Boolean),
    ),
  ];

  let indiceSat: Indice69bSat | null = null;
  let fuentePrincipal: FuenteVerificacionSat = "sat_api_en_vivo";
  let advertencia: string | undefined;

  try {
    const res = await obtenerIndice69bSat({
      ...(params.forzarActualizacion !== undefined
        ? { forzarActualizacion: params.forzarActualizacion }
        : {}),
      ...(params.fetchImpl ? { fetchImpl: params.fetchImpl } : {}),
    });
    indiceSat = res.indice;
    fuentePrincipal = res.fuente;
  } catch (err) {
    fuentePrincipal = "base_local_69b";
    advertencia =
      err instanceof Error
        ? `Listado SAT en vivo no disponible (${err.message}); se usó respaldo local 69-B.`
        : "Listado SAT en vivo no disponible; se usó respaldo local 69-B.";
  }

  let respaldoLocal = new Map<string, { nombre: string; filas: Fila69B[] }>();
  if (!indiceSat && params.supabaseClient && rfcsUnicos.length > 0) {
    respaldoLocal = await consultar69bLocalSupabase(params.supabaseClient, rfcsUnicos);
  }

  // Si existen collectionIds y acceso a Supabase, obtenemos las facturas PPD vinculadas para validar CFDI + ValidacionEFOS en SAT.
  const cfdiPorCobro = new Map<
    string,
    { uuid: string; emisorRfc: string; receptorRfc: string; total: string }
  >();
  const collectionIds = [
    ...new Set(limitados.map((c) => c.collectionId).filter((id): id is string => Boolean(id))),
  ];
  if (
    collectionIds.length > 0 &&
    params.supabaseClient &&
    params.organizationId &&
    params.legalEntityId
  ) {
    try {
      const [{ data: entidad }, { data: apps }] = await Promise.all([
        params.supabaseClient
          .from("legal_entities")
          .select("rfc")
          .eq("id", params.legalEntityId)
          .eq("organization_id", params.organizationId)
          .maybeSingle(),
        params.supabaseClient
          .from("payment_applications")
          .select("collection_id, cfdi_document_id")
          .in("collection_id", collectionIds),
      ]);
      const emisorEntityRfc = String(entidad?.rfc ?? "")
        .trim()
        .toUpperCase();
      const cfdiIds = [
        ...new Set((apps ?? []).map((a) => String(a.cfdi_document_id ?? "")).filter(Boolean)),
      ];
      if (cfdiIds.length > 0) {
        const { data: docs } = await params.supabaseClient
          .from("cfdi_documents")
          .select("id, uuid, issuer_rfc, receiver_rfc, total_amount")
          .eq("organization_id", params.organizationId)
          .eq("legal_entity_id", params.legalEntityId)
          .in("id", cfdiIds);
        const docPorId = new Map((docs ?? []).map((d) => [String(d.id), d]));
        for (const app of apps ?? []) {
          const cid = String(app.collection_id ?? "");
          if (cfdiPorCobro.has(cid)) continue;
          const doc = docPorId.get(String(app.cfdi_document_id ?? ""));
          if (!doc || !doc.uuid) continue;
          cfdiPorCobro.set(cid, {
            uuid: String(doc.uuid),
            emisorRfc: String(doc.issuer_rfc ?? emisorEntityRfc).toUpperCase(),
            receptorRfc: String(doc.receiver_rfc ?? "").toUpperCase(),
            total: Number(doc.total_amount ?? 0).toFixed(2),
          });
        }
      }
    } catch {
      // Mejor esfuerzo: si no hay acceso a cfdi_documents, continúa con la verificación 69-B y RFC.
    }
  }

  const resultados: VerificacionSatContribuyente[] = await Promise.all(
    limitados.map(async (item) => {
      const estructura = validarEstructuraRfcSat(item.rfc);
      const registro = indiceSat?.porRfc.get(estructura.rfc) ?? respaldoLocal.get(estructura.rfc);
      const estado69b = evaluar69B(estructura.rfc, registro?.filas ?? []);
      const estatus69b = obtenerEstatus69B(estado69b);

      const cfdiObjetivo =
        item.cfdi ?? (item.collectionId ? cfdiPorCobro.get(item.collectionId) : undefined);
      let cfdiSat: CfdiSatConsultaResultado | null = null;
      if (cfdiObjetivo && cfdiObjetivo.uuid && cfdiObjetivo.emisorRfc && cfdiObjetivo.receptorRfc) {
        cfdiSat = await consultarCfdiEnSatSoap(cfdiObjetivo, params.fetchImpl);
      }

      const { semaforo, resumen } = resolverSemaforo({
        estructuraValida: estructura.valida,
        tipoPersona: estructura.tipoPersona,
        estatus69b,
        cfdiSat,
      });

      return {
        rfc: estructura.rfc,
        ...(item.collectionId ? { collectionId: item.collectionId } : {}),
        razonSocialSat: registro?.nombre || item.nombre || null,
        tipoPersona: estructura.tipoPersona,
        estructuraRfcValida: estructura.valida,
        detalleEstructura: estructura.detalle,
        estado69b,
        estatus69b,
        cfdiSat,
        semaforoFiscal: semaforo,
        resumenFiscal: resumen,
        fuente: fuentePrincipal,
        fechaActualizacionSat: indiceSat?.fechaActualizacionSat ?? null,
        verificadoEn,
      };
    }),
  );

  return {
    ok: true,
    resultados,
    metadata: {
      fuentePrincipal,
      fechaActualizacionSat: indiceSat?.fechaActualizacionSat ?? null,
      totalRegistros69bSat: indiceSat?.totalRegistros ?? respaldoLocal.size,
      consultadoEn: verificadoEn,
      ...(advertencia ? { advertencia } : {}),
    },
  };
}

export async function manejarPeticionVerificacionSat(request: Request): Promise<Response> {
  if (request.method !== "POST") {
    return responderJson(405, { error: "Método no permitido. Usa POST." });
  }

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return responderJson(400, { error: "Cuerpo JSON inválido." });
  }

  const organizationId =
    typeof body["organizationId"] === "string" ? body["organizationId"].trim() : undefined;
  const legalEntityId =
    typeof body["legalEntityId"] === "string" ? body["legalEntityId"].trim() : undefined;
  const forzarActualizacion = body["forzarActualizacion"] === true;

  const { url, anonKey, serviceKey } = leerSupabaseEnv();
  let sbUser: AnySupabaseClient | null = null;

  if (url && (anonKey || serviceKey)) {
    const authHeader = request.headers.get("authorization") ?? "";
    const token = authHeader.replace(/^Bearer\s+/i, "").trim();
    if (!token) {
      return responderJson(401, {
        error: "Se requiere iniciar sesión para consultar el API del SAT.",
      });
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const verifyClient = createClient<any>(url, anonKey || serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: userData, error: userErr } = await verifyClient.auth.getUser(token);
    if (userErr || !userData?.user) {
      return responderJson(401, { error: "Sesión expirada o token inválido." });
    }

    const clienteAuthed = crearClienteUserSupabase(url, anonKey || serviceKey, token);
    sbUser = clienteAuthed;

    if (legalEntityId && !organizationId) {
      return responderJson(400, {
        error: "Cuando envías legalEntityId debes indicar también organizationId.",
      });
    }

    if (organizationId) {
      const { data: membresia, error: errMem } = await clienteAuthed
        .from("memberships")
        .select("id")
        .eq("organization_id", organizationId)
        .eq("user_id", userData.user.id)
        .eq("status", "active")
        .maybeSingle();
      if (errMem || !membresia) {
        return responderJson(403, { error: "Sin acceso activo a la organización solicitada." });
      }

      if (legalEntityId) {
        const { data: entidad, error: errEntidad } = await clienteAuthed
          .from("legal_entities")
          .select("id")
          .eq("id", legalEntityId)
          .eq("organization_id", organizationId)
          .maybeSingle();
        if (errEntidad || !entidad) {
          return responderJson(403, {
            error: "La entidad legal no pertenece a la organización autenticada.",
          });
        }
      }
    }
  }

  let contribuyentes: ContribuyenteConsultaInput[] = [];
  const listaRaw = body["contribuyentes"];
  if (Array.isArray(listaRaw)) {
    contribuyentes = listaRaw
      .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === "object"))
      .map((x) => {
        const cfdiVal = x["cfdi"];
        const cfdiRaw =
          cfdiVal && typeof cfdiVal === "object" ? (cfdiVal as Record<string, unknown>) : null;
        const collectionIdRaw = x["collectionId"];
        const nombreRaw = x["nombre"];
        const cfdiUuid = cfdiRaw?.["uuid"];
        const cfdiEmisor = cfdiRaw?.["emisorRfc"];
        const cfdiReceptor = cfdiRaw?.["receptorRfc"];
        const cfdiTotal = cfdiRaw?.["total"];

        return {
          rfc: String(x["rfc"] ?? ""),
          ...(typeof collectionIdRaw === "string" && collectionIdRaw.trim()
            ? { collectionId: collectionIdRaw.trim() }
            : {}),
          ...(typeof nombreRaw === "string" && nombreRaw.trim()
            ? { nombre: nombreRaw.trim() }
            : {}),
          ...(typeof cfdiUuid === "string" &&
          typeof cfdiEmisor === "string" &&
          typeof cfdiReceptor === "string"
            ? {
                cfdi: {
                  uuid: cfdiUuid,
                  emisorRfc: cfdiEmisor,
                  receptorRfc: cfdiReceptor,
                  total: String(cfdiTotal ?? "0.00"),
                },
              }
            : {}),
        };
      });
  } else if (typeof body["rfc"] === "string" && body["rfc"].trim()) {
    const nombreDirecto = body["nombre"];
    contribuyentes = [
      {
        rfc: body["rfc"],
        ...(typeof nombreDirecto === "string" && nombreDirecto.trim()
          ? { nombre: nombreDirecto.trim() }
          : {}),
      },
    ];
  }

  if (contribuyentes.length === 0) {
    return responderJson(400, {
      error: "Envía al menos un RFC o lista de contribuyentes para verificar en el SAT.",
    });
  }

  try {
    const resultado = await ejecutarVerificacionContribuyentesSat({
      contribuyentes,
      forzarActualizacion,
      ...(organizationId ? { organizationId } : {}),
      ...(legalEntityId ? { legalEntityId } : {}),
      supabaseClient: sbUser,
    });
    return responderJson(200, resultado);
  } catch (err) {
    return responderJson(500, {
      error:
        err instanceof Error ? err.message : "No se pudo completar la verificación contra el SAT.",
    });
  }
}
