/**
 * KONTIA — Endpoint servidor para análisis de Constancia de Situación Fiscal (CSF)
 * con Gemini (`@google/genai`, Interactions API, `store: false`).
 *
 * Acepta un PDF/imagen en base64 o texto crudo de XML/OCR y devuelve JSON estructurado
 * normalizado al contrato `CsfExtraida`.
 */
import { createClient } from "@supabase/supabase-js";
import { z } from "zod";
import {
  calcularVigenciaCsf,
  clasificarObligacionCsf,
  fechaEsAIso,
  mapearRegimenSat,
  normalizarEstatusPadron,
  normalizarTexto,
  type CsfDomicilio,
  type CsfExtraida,
} from "@/kontia/services/csf/csfParser";
import { createGeminiClient, getGeminiApiKey } from "./geminiClient";

export const CSF_AI_MODEL = "gemini-helium";
const MAX_BASE64_DECODED_BYTES = 15 * 1024 * 1024;
const MAX_BASE64_LENGTH = Math.ceil((MAX_BASE64_DECODED_BYTES * 4) / 3) + 16;
const MAX_TEXT_CHARS = 200_000;

const ALLOWED_MIME_TYPES = new Set([
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/webp",
]);

const RequestBodySchema = z.object({
  fileBase64: z.string().optional(),
  mimeType: z.string().optional(),
  rawText: z.string().optional(),
  xmlText: z.string().optional(),
  fileName: z.string().max(260).optional(),
  targetRoleHint: z.enum(["empresa", "cliente", "proveedor", "auto"]).optional(),
  organizationId: z.string().max(100).optional(),
});

const AiDomicilioSchema = z.object({
  codigoPostal: z.string().optional().default(""),
  tipoVialidad: z.string().optional().default(""),
  nombreVialidad: z.string().optional().default(""),
  numeroExterior: z.string().optional().default(""),
  numeroInterior: z.string().optional().default(""),
  colonia: z.string().optional().default(""),
  localidad: z.string().optional().default(""),
  municipio: z.string().optional().default(""),
  entidadFederativa: z.string().optional().default(""),
  entreCalle: z.string().optional().default(""),
  yCalle: z.string().optional().default(""),
});

const AiActividadSchema = z.object({
  orden: z.number().optional().default(1),
  descripcion: z.string().optional().default(""),
  porcentaje: z.number().optional().default(0),
  fechaInicio: z.string().nullable().optional().default(null),
  fechaFin: z.string().nullable().optional().default(null),
});

const AiRegimenSchema = z.object({
  descripcion: z.string().optional().default(""),
  codigoSat: z.string().nullable().optional().default(null),
  fechaInicio: z.string().nullable().optional().default(null),
  fechaFin: z.string().nullable().optional().default(null),
});

const AiObligacionSchema = z.object({
  descripcion: z.string().optional().default(""),
  vencimiento: z.string().optional().default(""),
  fechaInicio: z.string().nullable().optional().default(null),
  fechaFin: z.string().nullable().optional().default(null),
});

const AiCsfResponseSchema = z.object({
  rfc: z.string().optional().default(""),
  idCif: z.string().optional().default(""),
  razonSocial: z.string().optional().default(""),
  regimenCapital: z.string().optional().default(""),
  nombreComercial: z.string().optional().default(""),
  lugarEmision: z.string().optional().default(""),
  fechaEmision: z.string().nullable().optional().default(null),
  fechaInicioOperaciones: z.string().nullable().optional().default(null),
  estatusPadron: z.string().optional().default(""),
  fechaUltimoCambioEstado: z.string().nullable().optional().default(null),
  domicilio: AiDomicilioSchema.optional().default({
    codigoPostal: "",
    tipoVialidad: "",
    nombreVialidad: "",
    numeroExterior: "",
    numeroInterior: "",
    colonia: "",
    localidad: "",
    municipio: "",
    entidadFederativa: "",
    entreCalle: "",
    yCalle: "",
  }),
  actividades: z.array(AiActividadSchema).optional().default([]),
  regimenes: z.array(AiRegimenSchema).optional().default([]),
  obligaciones: z.array(AiObligacionSchema).optional().default([]),
  cadenaOriginal: z.string().optional().default(""),
  selloDigital: z.string().optional().default(""),
  resumenIa: z.string().optional().default(""),
  advertencias: z.array(z.string()).optional().default([]),
});

const CSF_RESPONSE_JSON_SCHEMA = {
  type: "object",
  properties: {
    rfc: {
      type: "string",
      description: "RFC del contribuyente en mayúsculas, sin espacios ni guiones.",
    },
    idCif: {
      type: "string",
      description: "Número idCIF de la cédula de identificación fiscal si aparece.",
    },
    razonSocial: {
      type: "string",
      description:
        "Denominación o razón social o nombre completo SIN el régimen de capital (ej. sin S.A. de C.V.).",
    },
    regimenCapital: {
      type: "string",
      description: "Régimen de capital si aplica (ej. SOCIEDAD ANONIMA DE CAPITAL VARIABLE).",
    },
    nombreComercial: { type: "string" },
    lugarEmision: { type: "string" },
    fechaEmision: {
      type: ["string", "null"],
      description: "Fecha de emisión en formato YYYY-MM-DD o null.",
    },
    fechaInicioOperaciones: {
      type: ["string", "null"],
      description: "Fecha de inicio de operaciones en formato YYYY-MM-DD o null.",
    },
    estatusPadron: {
      type: "string",
      description: "Estatus en el padrón SAT (ej. ACTIVO, SUSPENDIDO, CANCELADO).",
    },
    fechaUltimoCambioEstado: {
      type: ["string", "null"],
      description: "Fecha de último cambio de estado en formato YYYY-MM-DD o null.",
    },
    domicilio: {
      type: "object",
      properties: {
        codigoPostal: { type: "string", description: "Código postal de 5 dígitos." },
        tipoVialidad: { type: "string" },
        nombreVialidad: { type: "string" },
        numeroExterior: { type: "string" },
        numeroInterior: { type: "string" },
        colonia: { type: "string" },
        localidad: { type: "string" },
        municipio: { type: "string" },
        entidadFederativa: { type: "string" },
        entreCalle: { type: "string" },
        yCalle: { type: "string" },
      },
      required: ["codigoPostal", "nombreVialidad", "municipio", "entidadFederativa"],
    },
    actividades: {
      type: "array",
      items: {
        type: "object",
        properties: {
          orden: { type: "integer" },
          descripcion: { type: "string" },
          porcentaje: { type: "number" },
          fechaInicio: { type: ["string", "null"] },
          fechaFin: { type: ["string", "null"] },
        },
        required: ["descripcion", "porcentaje"],
      },
    },
    regimenes: {
      type: "array",
      items: {
        type: "object",
        properties: {
          descripcion: { type: "string" },
          codigoSat: {
            type: ["string", "null"],
            description: "Clave SAT de 3 dígitos (ej. 601, 603, 605, 606, 612, 626) o null.",
          },
          fechaInicio: { type: ["string", "null"] },
          fechaFin: { type: ["string", "null"] },
        },
        required: ["descripcion"],
      },
    },
    obligaciones: {
      type: "array",
      items: {
        type: "object",
        properties: {
          descripcion: { type: "string" },
          vencimiento: { type: "string" },
          fechaInicio: { type: ["string", "null"] },
          fechaFin: { type: ["string", "null"] },
        },
        required: ["descripcion", "vencimiento"],
      },
    },
    cadenaOriginal: { type: "string" },
    selloDigital: { type: "string" },
    resumenIa: {
      type: "string",
      description:
        "Resumen breve en español (1 oración) de los datos clave detectados y cualquier alerta fiscal.",
    },
    advertencias: {
      type: "array",
      items: { type: "string" },
      description: "Advertencias breves sobre datos faltantes, ilegibles o inconsistentes.",
    },
  },
  required: [
    "rfc",
    "razonSocial",
    "domicilio",
    "regimenes",
    "actividades",
    "obligaciones",
    "resumenIa",
    "advertencias",
  ],
};

const SYSTEM_INSTRUCTION = [
  "Eres un especialista fiscal mexicano en CFDI 4.0 y Constancias de Situación Fiscal (CSF) del SAT.",
  "Extrae con máxima fidelidad todos los datos visibles del documento adjunto o del texto de XML/OCR proporcionado.",
  "No inventes datos: si un campo no aparece o es ilegible, deja cadena vacía '' o null y repórtalo en advertencias.",
  "Para razonSocial en personas morales, excluye el régimen de capital (colócalo aparte en regimenCapital) para compatibilidad con CFDI 4.0.",
  "Normaliza el RFC a mayúsculas sin espacios ni guiones, el código postal a 5 dígitos y todas las fechas a formato YYYY-MM-DD.",
  "En regimenes, asigna la clave numérica SAT de 3 dígitos (601, 603, 605, 606, 607, 608, 610, 611, 612, 614, 615, 616, 620, 621, 622, 623, 624, 625, 626) cuando corresponda.",
  "En obligaciones, extrae cada fila completa aunque se divida en varias líneas o páginas.",
  "Responde únicamente con el JSON estructurado conforme al esquema solicitado.",
].join("\n");

export interface GeminiClientLike {
  interactions: {
    create: (params: Record<string, unknown>) => Promise<{ output_text?: string }>;
  };
}

export interface CsfAnalyzeDeps {
  apiKeyOverride?: string;
  createClientFn?: () => GeminiClientLike;
  verifyBearerFn?: (
    token: string,
    organizationId?: string,
  ) => Promise<{ ok: true } | { ok: false; status: 401 | 403; error: string }>;
  isAuthConfiguredFn?: () => boolean;
}

function responderJson(status: number, payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

function leerSupabaseEnv() {
  const url = (process.env["SUPABASE_URL"] ?? process.env["VITE_SUPABASE_URL"] ?? "").trim();
  const anonKey = (
    process.env["SUPABASE_PUBLISHABLE_KEY"] ??
    process.env["SUPABASE_ANON_KEY"] ??
    process.env["VITE_SUPABASE_PUBLISHABLE_KEY"] ??
    process.env["VITE_SUPABASE_ANON_KEY"] ??
    ""
  ).trim();
  const serviceKey = (process.env["SUPABASE_SERVICE_ROLE_KEY"] ?? "").trim();
  return { url, anonKey, serviceKey };
}

function limpiarCalleYNumero(dom: CsfDomicilio): string {
  return [
    dom.tipoVialidad,
    dom.nombreVialidad,
    dom.numeroExterior ? `No. ${dom.numeroExterior}` : "",
    dom.numeroInterior ? `Int. ${dom.numeroInterior}` : "",
  ]
    .map((p) => normalizarTexto(p))
    .filter(Boolean)
    .join(" ");
}

function extraerJsonObjeto(texto: string): string {
  const trimmed = texto.trim();
  if (trimmed.startsWith("```")) {
    return trimmed
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```$/, "")
      .trim();
  }
  return trimmed;
}

function normalizarResultadoAi(
  raw: z.infer<typeof AiCsfResponseSchema>,
  fileName?: string,
): CsfExtraida {
  const rfcLimpio = normalizarTexto(raw.rfc).toUpperCase().replace(/[^A-ZÑ&0-9]/g, "");
  const cpLimpio = normalizarTexto(raw.domicilio.codigoPostal).replace(/\D/g, "").slice(0, 5);
  const dom: CsfDomicilio = {
    codigoPostal: cpLimpio,
    tipoVialidad: normalizarTexto(raw.domicilio.tipoVialidad),
    nombreVialidad: normalizarTexto(raw.domicilio.nombreVialidad),
    numeroExterior: normalizarTexto(raw.domicilio.numeroExterior),
    numeroInterior: normalizarTexto(raw.domicilio.numeroInterior),
    colonia: normalizarTexto(raw.domicilio.colonia),
    localidad: normalizarTexto(raw.domicilio.localidad),
    municipio: normalizarTexto(raw.domicilio.municipio),
    entidadFederativa: normalizarTexto(raw.domicilio.entidadFederativa),
    entreCalle: normalizarTexto(raw.domicilio.entreCalle),
    yCalle: normalizarTexto(raw.domicilio.yCalle),
    calleYNumero: "",
  };
  dom.calleYNumero = limpiarCalleYNumero(dom);

  const fechaEmision = fechaEsAIso(raw.fechaEmision);
  const fechaInicioOperaciones = fechaEsAIso(raw.fechaInicioOperaciones);
  const fechaUltimoCambioEstado = fechaEsAIso(raw.fechaUltimoCambioEstado);
  const estatusPadron = normalizarTexto(raw.estatusPadron);
  const estatusNormalizado = normalizarEstatusPadron(estatusPadron);
  const vigencia = calcularVigenciaCsf(fechaEmision);

  const regimenes = raw.regimenes
    .map((r) => {
      const descripcion = normalizarTexto(r.descripcion);
      const codigoPropuesto = r.codigoSat ? r.codigoSat.replace(/\D/g, "").slice(0, 3) : "";
      const codigoSat =
        (codigoPropuesto.length === 3 ? mapearRegimenSat(codigoPropuesto) : null) ??
        mapearRegimenSat(descripcion);
      return {
        descripcion,
        codigoSat,
        fechaInicio: fechaEsAIso(r.fechaInicio),
        fechaFin: fechaEsAIso(r.fechaFin),
      };
    })
    .filter((r) => r.descripcion.length > 0 || Boolean(r.codigoSat));

  const actividades = raw.actividades
    .map((a, idx) => ({
      orden: Number.isFinite(a.orden) && a.orden > 0 ? Math.round(a.orden) : idx + 1,
      descripcion: normalizarTexto(a.descripcion),
      porcentaje: Number.isFinite(a.porcentaje) ? Math.max(0, Math.min(100, a.porcentaje)) : 0,
      fechaInicio: fechaEsAIso(a.fechaInicio),
      fechaFin: fechaEsAIso(a.fechaFin),
    }))
    .filter((a) => a.descripcion.length > 0);

  const obligaciones = raw.obligaciones
    .map((o) =>
      clasificarObligacionCsf(
        o.descripcion,
        o.vencimiento,
        fechaEsAIso(o.fechaInicio),
        fechaEsAIso(o.fechaFin),
      ),
    )
    .filter((o) => o.descripcion.length > 0);

  const advertencias = raw.advertencias
    .map((a) => normalizarTexto(a))
    .filter(Boolean);

  if (!rfcLimpio && !advertencias.some((a) => /rfc/i.test(a))) {
    advertencias.push("No se pudo identificar el RFC en el documento.");
  }
  if (!cpLimpio && !advertencias.some((a) => /c[oó]digo postal|cp\b/i.test(a))) {
    advertencias.push("No se detectó Código Postal del domicilio fiscal.");
  }
  if (estatusNormalizado !== "active" && estatusPadron) {
    const msg = `Atención: el estatus en el padrón SAT es «${estatusPadron}».`;
    if (!advertencias.some((a) => a.toUpperCase().includes(estatusPadron.toUpperCase()))) {
      advertencias.push(msg);
    }
  }
  if (vigencia.nivel === "vencida") {
    advertencias.push(
      `CSF con ${vigencia.diasTranscurridos} días desde su emisión (recomendado < 90 días para soporte Art. 27 LISR).`,
    );
  } else if (vigencia.nivel === "por_vencer") {
    advertencias.push(
      `CSF próxima a cumplir 90 días (${vigencia.diasTranscurridos} días desde su emisión).`,
    );
  }
  for (const r of regimenes) {
    if (!r.codigoSat) {
      advertencias.push(
        `No se pudo mapear automáticamente el régimen «${r.descripcion}» a un código SAT.`,
      );
    }
  }

  const resumenIa = normalizarTexto(raw.resumenIa);
  return {
    ...(fileName ? { archivo: fileName } : {}),
    origen: "ai",
    ...(resumenIa ? { resumenIa } : {}),
    modeloIa: CSF_AI_MODEL,
    rfc: rfcLimpio,
    idCif: normalizarTexto(raw.idCif).replace(/\D/g, ""),
    razonSocial: normalizarTexto(raw.razonSocial),
    regimenCapital: normalizarTexto(raw.regimenCapital),
    nombreComercial: normalizarTexto(raw.nombreComercial),
    lugarEmision: normalizarTexto(raw.lugarEmision),
    fechaEmision,
    fechaInicioOperaciones,
    estatusPadron,
    estatusNormalizado,
    fechaUltimoCambioEstado,
    domicilio: dom,
    actividades,
    regimenes,
    obligaciones,
    cadenaOriginal: raw.cadenaOriginal.replace(/\s+/g, ""),
    selloDigital: raw.selloDigital.replace(/\s+/g, ""),
    vigencia,
    advertencias,
  };
}

function extraerStatusError(err: unknown): number | undefined {
  if (!err || typeof err !== "object") return undefined;
  const record = err as Record<string, unknown>;
  if (typeof record["status"] === "number") return record["status"];
  if (typeof record["statusCode"] === "number") return record["statusCode"];
  if (typeof record["code"] === "number") return record["code"];
  const msg = typeof record["message"] === "string" ? record["message"] : "";
  if (/PERMISSION_DENIED|403/i.test(msg)) return 403;
  if (/RESOURCE_EXHAUSTED|429/i.test(msg)) return 429;
  if (/API_KEY_INVALID|INVALID_ARGUMENT/i.test(msg)) return 400;
  if (/NOT_FOUND|404/i.test(msg)) return 404;
  return undefined;
}

function esErrorTransitorio(err: unknown): boolean {
  const status = extraerStatusError(err);
  if (status === 502 || status === 503 || status === 504) return true;
  const msg = err instanceof Error ? err.message : String(err);
  return /fetch failed|ECONNRESET|ETIMEDOUT|timeout|temporarily unavailable/i.test(msg);
}

function mapearErrorGemini(err: unknown): { status: number; message: string } {
  const rawMsg = err instanceof Error ? err.message : "Error inesperado al consultar Gemini.";
  const status = extraerStatusError(err);

  if (status === 403 || /PERMISSION_DENIED/i.test(rawMsg)) {
    return {
      status: 403,
      message:
        "La clave GEMINI_API_KEY no tiene permisos para este servicio. Verifica tu clave en Settings > Secrets.",
    };
  }
  if (/API_KEY_INVALID/i.test(rawMsg)) {
    return {
      status: 400,
      message: "La clave GEMINI_API_KEY configurada no es válida. Revísala en Settings > Secrets.",
    };
  }
  if (status === 429 || /RESOURCE_EXHAUSTED/i.test(rawMsg)) {
    return {
      status: 429,
      message:
        "Se agotó temporalmente la cuota de Gemini. Intenta más tarde o configura una clave con facturación en Settings > Secrets.",
    };
  }
  if (status === 404 || /NOT_FOUND/i.test(rawMsg)) {
    return {
      status: 502,
      message: `El modelo de análisis no está disponible (${rawMsg}).`,
    };
  }
  if (status === 400) {
    return {
      status: 400,
      message: `No se pudo procesar la solicitud en Gemini: ${rawMsg}`,
    };
  }
  return {
    status: 502,
    message: `Error al comunicarse con el servicio de IA: ${rawMsg}`,
  };
}

async function verificarSesionSupabase(
  token: string,
  organizationId?: string,
): Promise<{ ok: true } | { ok: false; status: 401 | 403; error: string }> {
  const { url, anonKey, serviceKey } = leerSupabaseEnv();
  const key = anonKey || serviceKey;
  if (!url || !key) return { ok: true };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const verifyClient = createClient<any>(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: userData, error: userErr } = await verifyClient.auth.getUser(token);
  if (userErr || !userData?.user) {
    return { ok: false, status: 401, error: "Sesión expirada o token inválido." };
  }

  if (organizationId) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const userClient = createClient<any>(url, key, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { Authorization: `Bearer ${token}` } },
    });
    const { data: membresia, error: errMem } = await userClient
      .from("memberships")
      .select("id")
      .eq("organization_id", organizationId)
      .eq("user_id", userData.user.id)
      .eq("status", "active")
      .maybeSingle();
    if (errMem || !membresia) {
      return {
        ok: false,
        status: 403,
        error: "Sin acceso activo a la organización solicitada.",
      };
    }
  }

  return { ok: true };
}

export async function manejarPeticionAnalisisCsf(
  request: Request,
  deps: CsfAnalyzeDeps = {},
): Promise<Response> {
  if (request.method !== "POST") {
    return responderJson(405, { error: "Método no permitido. Usa POST." });
  }

  let bodyRaw: unknown;
  try {
    bodyRaw = await request.json();
  } catch {
    return responderJson(400, { error: "Cuerpo JSON inválido." });
  }

  const parsedBody = RequestBodySchema.safeParse(bodyRaw);
  if (!parsedBody.success) {
    return responderJson(400, {
      error: "Los datos enviados para analizar la CSF no son válidos.",
    });
  }

  const { fileBase64, mimeType, rawText, xmlText, fileName, targetRoleHint, organizationId } =
    parsedBody.data;

  const { url, anonKey, serviceKey } = leerSupabaseEnv();
  const authConfigured = deps.isAuthConfiguredFn
    ? deps.isAuthConfiguredFn()
    : Boolean(url && (anonKey || serviceKey));

  if (authConfigured) {
    const authHeader = request.headers.get("authorization") ?? "";
    const token = authHeader.replace(/^Bearer\s+/i, "").trim();
    if (!token) {
      return responderJson(401, {
        error: "Se requiere iniciar sesión para analizar constancias con IA.",
      });
    }
    const verifyFn = deps.verifyBearerFn ?? verificarSesionSupabase;
    const authResult = await verifyFn(token, organizationId?.trim() || undefined);
    if (!authResult.ok) {
      return responderJson(authResult.status, { error: authResult.error });
    }
  }

  const textoLimpio = (rawText ?? "").trim();
  const xmlLimpio = (xmlText ?? "").trim();
  const base64Limpio = (fileBase64 ?? "")
    .trim()
    .replace(/^data:[^;]+;base64,/i, "")
    .replace(/\s+/g, "");

  if (!base64Limpio && !textoLimpio && !xmlLimpio) {
    return responderJson(400, {
      error: "Adjunta un archivo PDF/imagen o pega el texto de XML/OCR para analizar.",
    });
  }

  if (textoLimpio.length > MAX_TEXT_CHARS || xmlLimpio.length > MAX_TEXT_CHARS) {
    return responderJson(413, {
      error: "El texto enviado excede el límite permitido (200 KB).",
    });
  }

  let mimeNormalizado = (mimeType ?? "").trim().toLowerCase();
  if (base64Limpio) {
    if (base64Limpio.length > MAX_BASE64_LENGTH) {
      return responderJson(413, {
        error: "El archivo excede el tamaño máximo permitido de 15 MB.",
      });
    }
    if (!/^[A-Za-z0-9+/=]+$/.test(base64Limpio)) {
      return responderJson(400, {
        error: "El contenido codificado del archivo no es base64 válido.",
      });
    }
    if (!mimeNormalizado) {
      if (fileName && /\.png$/i.test(fileName)) mimeNormalizado = "image/png";
      else if (fileName && /\.jpe?g$/i.test(fileName)) mimeNormalizado = "image/jpeg";
      else if (fileName && /\.webp$/i.test(fileName)) mimeNormalizado = "image/webp";
      else mimeNormalizado = "application/pdf";
    }
    if (!ALLOWED_MIME_TYPES.has(mimeNormalizado)) {
      return responderJson(400, {
        error: `Tipo de archivo no permitido (${mimeNormalizado}). Usa PDF, PNG, JPG o WEBP.`,
      });
    }
  }

  const apiKey = deps.apiKeyOverride !== undefined ? deps.apiKeyOverride : getGeminiApiKey();
  if (!deps.createClientFn && !apiKey) {
    return responderJson(503, {
      error:
        "El servicio de IA no está configurado (falta GEMINI_API_KEY). Configúrala en Settings > Secrets.",
    });
  }

  const roleText =
    targetRoleHint && targetRoleHint !== "auto"
      ? `Contexto del registro en KONTIA: ${targetRoleHint}.`
      : "Contexto del registro en KONTIA: detectar datos fiscales generales.";

  const inputBlocks: Array<Record<string, unknown>> = [];
  if (base64Limpio) {
    if (mimeNormalizado === "application/pdf") {
      inputBlocks.push({
        type: "document",
        mime_type: "application/pdf",
        data: base64Limpio,
      });
    } else {
      inputBlocks.push({
        type: "image",
        mime_type: mimeNormalizado,
        data: base64Limpio,
      });
    }
  }

  const textParts = [
    "Analiza la Constancia de Situación Fiscal (CSF) o los datos fiscales proporcionados y extrae RFC, razón social, régimen fiscal SAT, código postal, domicilio, actividades económicas y obligaciones.",
    roleText,
  ];
  if (fileName) textParts.push(`Nombre de archivo: ${fileName}`);
  if (xmlLimpio) textParts.push(`Texto XML proporcionado:\n${xmlLimpio}`);
  if (textoLimpio) textParts.push(`Texto OCR/CSF proporcionado:\n${textoLimpio}`);

  inputBlocks.push({
    type: "text",
    text: textParts.join("\n\n"),
  });

  const ai = deps.createClientFn ? deps.createClientFn() : createGeminiClient();

  let interaction: { output_text?: string | undefined };
  const interactionPayload = {
    model: CSF_AI_MODEL,
    system_instruction: SYSTEM_INSTRUCTION,
    input: inputBlocks,
    store: false,
    response_format: {
      type: "text" as const,
      mime_type: "application/json",
      schema: CSF_RESPONSE_JSON_SCHEMA,
    },
  };
  const createInteraction = ai.interactions.create.bind(ai.interactions) as (
    req: Record<string, unknown>,
  ) => Promise<{ output_text?: string | undefined }>;
  try {
    interaction = await createInteraction(interactionPayload);
  } catch (firstErr) {
    if (esErrorTransitorio(firstErr)) {
      await new Promise((r) => setTimeout(r, 450));
      try {
        interaction = await createInteraction(interactionPayload);
      } catch (retryErr) {
        const mapped = mapearErrorGemini(retryErr);
        return responderJson(mapped.status, { error: mapped.message });
      }
    } else {
      const mapped = mapearErrorGemini(firstErr);
      return responderJson(mapped.status, { error: mapped.message });
    }
  }

  const rawOutput = interaction.output_text?.trim() ?? "";
  if (!rawOutput) {
    return responderJson(502, {
      error: "El servicio de IA no devolvió contenido para este documento.",
    });
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(extraerJsonObjeto(rawOutput));
  } catch {
    return responderJson(502, {
      error: "El servicio de IA devolvió una respuesta con formato JSON inválido.",
    });
  }

  const validated = AiCsfResponseSchema.safeParse(parsedJson);
  if (!validated.success) {
    return responderJson(502, {
      error: "La respuesta de IA no cumplió la estructura fiscal esperada.",
    });
  }

  const csf = normalizarResultadoAi(validated.data, fileName);
  return responderJson(200, { csf });
}
