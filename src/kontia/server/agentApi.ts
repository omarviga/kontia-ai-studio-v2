/**
 * KONTIA — Handler Fetch API para POST /api/agent (Asistente IA de solo lectura)
 * ---------------------------------------------------------------------------
 * Consulta datos reales de la organización usando el JWT del usuario (RLS
 * activo) y responde con Gemini (`@google/genai`, Interactions API,
 * `store: false`). Si falta `GEMINI_API_KEY`, responde 503 de forma explícita.
 */
import { z } from "zod";
import { createGeminiClient, getGeminiApiKey } from "./geminiClient";
import {
  autenticarUsuario,
  esUuid,
  leerJsonConLimite,
  responderJson,
  verificarMembresia,
} from "./httpHelpers";

import { verificarSuscripcionOperativa } from "./subscriptionGuard";

const AGENT_MODEL = "gemini-helium";
const LIMITE_JSON_BYTES = 32 * 1024;

const TurnSchema = z.object({
  role: z.enum(["user", "assistant"]),
  content: z.string().min(1).max(2000),
});

const RequestSchema = z.object({
  organization_id: z.string(),
  legal_entity_id: z.string().optional(),
  message: z.string().trim().min(1).max(4000),
  history: z.array(TurnSchema).max(8).optional().default([]),
});

const SYSTEM_INSTRUCTION = [
  "Eres el asistente contable y fiscal de solo lectura de KONTIA (México).",
  "Responde en español claro y profesional usando ÚNICAMENTE los datos reales incluidos en el contexto de la organización.",
  "No inventes cifras, RFC, proveedores ni movimientos bancarios.",
  "Si el contexto no contiene suficiente información para responder una pregunta concreta, dilo con franqueza e indica qué módulo consultar.",
  "Aclara brevemente cuando corresponda que el estatus SAT guardado no sustituye una consulta en vivo y que las cifras no sustituyen estados financieros auditados.",
  "No emitas asesoría legal vinculante ni ejecutes cambios en la base de datos.",
].join("\n");

export async function manejarPeticionAgente(request: Request): Promise<Response> {
  if (request.method !== "POST") {
    return responderJson(405, { error: "Método no permitido. Usa POST." });
  }

  const auth = await autenticarUsuario(request);
  if (!auth.ok) return responderJson(auth.status, { error: auth.error });

  const lectura = await leerJsonConLimite(request, LIMITE_JSON_BYTES);
  if (!lectura.ok) return responderJson(lectura.status, { error: lectura.error });

  const parsed = RequestSchema.safeParse(lectura.data);
  if (!parsed.success || !esUuid(parsed.data.organization_id)) {
    return responderJson(400, { error: "Solicitud inválida para el asistente." });
  }

  const organizationId = parsed.data.organization_id;
  const legalEntityId = parsed.data.legal_entity_id;
  if (legalEntityId && !esUuid(legalEntityId)) {
    return responderJson(400, { error: "legal_entity_id inválido." });
  }

  const membresia = await verificarMembresia(auth.userClient, organizationId, auth.user.id);
  if (!membresia.ok) return responderJson(membresia.status, { error: membresia.error });

  const suscripcion = await verificarSuscripcionOperativa({
    client: auth.userClient,
    adminClient: auth.adminClient,
    organizationId,
  });
  if (!suscripcion.ok) {
    return responderJson(suscripcion.status, {
      code: suscripcion.code,
      error: suscripcion.error,
    });
  }

  if (!getGeminiApiKey()) {
    return responderJson(503, {
      error:
        "El asistente IA no está configurado (falta GEMINI_API_KEY en el servidor).",
    });
  }

  if (legalEntityId) {
    const { data: entidadValida } = await auth.userClient
      .from("legal_entities")
      .select("id")
      .eq("id", legalEntityId)
      .eq("organization_id", organizationId)
      .maybeSingle();
    if (!entidadValida) {
      return responderJson(403, { error: "Entidad legal no disponible en esta organización." });
    }
  }

  const toolsUsed: string[] = [];

  // Consultas reales de solo lectura respetando RLS con el JWT del usuario.
  let queryEntidades = auth.userClient
    .from("legal_entities")
    .select("id, rfc, legal_name")
    .eq("organization_id", organizationId)
    .limit(50);
  if (legalEntityId) queryEntidades = queryEntidades.eq("id", legalEntityId);

  let queryCfdis = auth.userClient
    .from("cfdi_documents")
    .select("cfdi_type, sat_status, issuer_rfc, issuer_name, receiver_rfc, total_amount, issue_date")
    .eq("organization_id", organizationId)
    .order("issue_date", { ascending: false })
    .limit(100);
  if (legalEntityId) queryCfdis = queryCfdis.eq("legal_entity_id", legalEntityId);

  let queryBancos = auth.userClient
    .from("bank_transactions")
    .select("transaction_date, transaction_type, amount, description, status")
    .eq("organization_id", organizationId)
    .eq("status", "pending")
    .order("transaction_date", { ascending: false })
    .limit(50);
  if (legalEntityId) queryBancos = queryBancos.eq("legal_entity_id", legalEntityId);

  let queryPropuestas = auth.userClient
    .from("accounting_proposals")
    .select("id", { count: "exact", head: true })
    .eq("organization_id", organizationId)
    .eq("status", "draft");
  if (legalEntityId) queryPropuestas = queryPropuestas.eq("legal_entity_id", legalEntityId);

  const [entidadesRes, cfdisRes, bancosRes, propuestasRes] = await Promise.all([
    queryEntidades,
    queryCfdis,
    queryBancos,
    queryPropuestas,
  ]);

  const entidades = entidadesRes.data ?? [];
  const cfdis = cfdisRes.data ?? [];
  const bancosPendientes = bancosRes.data ?? [];
  const propuestasBorrador = propuestasRes.count ?? 0;

  if (!entidadesRes.error) toolsUsed.push("legal_entities");
  if (!cfdisRes.error) toolsUsed.push("cfdi_documents");
  if (!bancosRes.error) toolsUsed.push("bank_transactions");
  if (!propuestasRes.error) toolsUsed.push("accounting_proposals");

  const rfcsEmisores = [
    ...new Set(cfdis.map((c) => String(c["issuer_rfc"] ?? "")).filter(Boolean)),
  ].slice(0, 100);

  let coincidencias69b: Array<Record<string, unknown>> = [];
  if (rfcsEmisores.length > 0) {
    const { data: alertas69b, error: err69b } = await auth.userClient
      .from("sat_listas_69b")
      .select("rfc, lista_type, nombre_contribuyente")
      .in("rfc", rfcsEmisores)
      .limit(50);
    if (!err69b) {
      coincidencias69b = (alertas69b ?? []) as Array<Record<string, unknown>>;
      toolsUsed.push("sat_listas_69b");
    }
  }

  let totalCfdiMonto = 0;
  const porTipo: Record<string, number> = {};
  const porEstatus: Record<string, number> = {};
  for (const c of cfdis) {
    const tipo = String(c["cfdi_type"] ?? "otro");
    const est = String(c["sat_status"] ?? "desconocido");
    porTipo[tipo] = (porTipo[tipo] ?? 0) + 1;
    porEstatus[est] = (porEstatus[est] ?? 0) + 1;
    totalCfdiMonto += Number(c["total_amount"] ?? 0);
  }

  const contexto = {
    fecha_consulta_utc: new Date().toISOString(),
    alcance: legalEntityId ? "entidad_seleccionada" : "organizacion",
    entidades: entidades.map((e) => ({
      rfc: e["rfc"],
      razon_social: e["legal_name"],
    })),
    cfdi_muestra_reciente: {
      cantidad: cfdis.length,
      total_mxn_suma_bruta: Number(totalCfdiMonto.toFixed(2)),
      por_tipo: porTipo,
      por_estatus_guardado: porEstatus,
      ultimos_10: cfdis.slice(0, 10).map((c) => ({
        fecha: String(c["issue_date"] ?? "").slice(0, 10),
        tipo: c["cfdi_type"],
        emisor_rfc: c["issuer_rfc"],
        emisor: c["issuer_name"],
        receptor_rfc: c["receiver_rfc"],
        total: Number(c["total_amount"] ?? 0),
        estatus_sat_guardado: c["sat_status"],
      })),
    },
    coincidencias_69b_en_muestra: coincidencias69b,
    movimientos_bancarios_pendientes: {
      cantidad_en_muestra: bancosPendientes.length,
      ultimos_15: bancosPendientes.slice(0, 15).map((b) => ({
        fecha: b["transaction_date"],
        tipo: b["transaction_type"],
        monto: Number(b["amount"] ?? 0),
        descripcion: String(b["description"] ?? "").slice(0, 120),
      })),
    },
    propuestas_contables_borrador: propuestasBorrador,
  };

  const historialTexto = parsed.data.history
    .map((t) => `${t.role === "user" ? "Usuario" : "Asistente"}: ${t.content}`)
    .join("\n");

  const prompt = [
    "CONTEXTO REAL DE SOLO LECTURA (JSON):",
    JSON.stringify(contexto),
    historialTexto ? `\nHISTORIAL RECIENTE:\n${historialTexto}` : "",
    `\nPREGUNTA ACTUAL DEL USUARIO:\n${parsed.data.message}`,
  ]
    .filter(Boolean)
    .join("\n");

  try {
    const ai = createGeminiClient();
    const interaction = await ai.interactions.create({
      model: AGENT_MODEL,
      system_instruction: SYSTEM_INSTRUCTION,
      input: prompt,
      store: false,
    });
    const answer = interaction.output_text?.trim() ?? "";
    if (!answer) {
      return responderJson(502, {
        error: "El servicio de IA no devolvió una respuesta útil.",
      });
    }
    return responderJson(200, {
      answer,
      tools_used: toolsUsed,
      modelo: AGENT_MODEL,
    });
  } catch (err) {
    const mensaje = err instanceof Error ? err.message : "Error inesperado al consultar Gemini.";
    return responderJson(502, {
      error: `No se pudo completar la consulta de IA: ${mensaje}`,
    });
  }
}
