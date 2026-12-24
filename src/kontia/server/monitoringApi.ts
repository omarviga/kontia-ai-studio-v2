/**
 * KONTIA — Handler Fetch API para /api/monitoring/*
 * ---------------------------------------------------------------------------
 * Atiende el monitoreo interno de la aplicación contra las tablas reales
 * `monitoring_events`, `monitoring_job_runs` y `monitoring_alerts`:
 *   POST /api/monitoring/event    — registra error o muestra de latencia del cliente
 *   GET  /api/monitoring/summary  — resumen 24 h para roles owner/admin/accountant
 *   POST /api/monitoring/alert    — resuelve alerta perteneciente a la organización
 */
import { z } from "zod";
import {
  autenticarUsuario,
  esUuid,
  leerJsonConLimite,
  responderJson,
  sha256Hex,
  verificarMembresia,
} from "./httpHelpers";
import { estadoIntegracionExternaError, reportarErrorExterno } from "./externalErrorReporter";

const LIMITE_JSON_BYTES = 16 * 1024;
const ROLES_LECTURA = ["owner", "admin", "accountant"] as const;
const ROLES_RESOLUCION = ["owner", "admin"] as const;

const EventSchema = z.object({
  organization_id: z.string(),
  legal_entity_id: z.string().nullable().optional(),
  kind: z.enum(["error", "latency"]),
  route: z.string().min(1).max(200),
  message: z.string().max(500).nullable().optional(),
  status_code: z.number().int().min(100).max(599).nullable().optional(),
  duration_ms: z.number().min(0).max(600_000).nullable().optional(),
  context: z.record(z.string(), z.unknown()).optional(),
});

const ResolveAlertSchema = z.object({
  organization_id: z.string(),
  alert_id: z.string(),
});

function calcularP95(valores: number[]): number {
  if (valores.length === 0) return 0;
  const ordenados = [...valores].sort((a, b) => a - b);
  const idx = Math.min(ordenados.length - 1, Math.ceil(ordenados.length * 0.95) - 1);
  return ordenados[idx] ?? 0;
}

export async function manejarPeticionMonitoreo(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const subruta = url.pathname.replace(/^\/api\/monitoring/, "").replace(/\/+$/, "");

  // POST /api/monitoring/event
  if (subruta === "/event") {
    if (request.method !== "POST") {
      return responderJson(405, { error: "Método no permitido. Usa POST." });
    }
    const auth = await autenticarUsuario(request, { requiereServiceRole: true });
    if (!auth.ok) return responderJson(auth.status, { error: auth.error });
    if (!auth.adminClient) {
      return responderJson(503, { error: "Backend de monitoreo no configurado." });
    }

    const lectura = await leerJsonConLimite(request, LIMITE_JSON_BYTES);
    if (!lectura.ok) return responderJson(lectura.status, { error: lectura.error });

    const parsed = EventSchema.safeParse(lectura.data);
    if (!parsed.success || !esUuid(parsed.data.organization_id)) {
      return responderJson(400, { error: "Evento de monitoreo inválido." });
    }

    const organizationId = parsed.data.organization_id;
    const legalEntityId =
      parsed.data.legal_entity_id && esUuid(parsed.data.legal_entity_id)
        ? parsed.data.legal_entity_id
        : null;

    const membresia = await verificarMembresia(auth.userClient, organizationId, auth.user.id);
    if (!membresia.ok) return responderJson(membresia.status, { error: membresia.error });

    const fingerprint = (
      await sha256Hex(
        `${parsed.data.kind}:${parsed.data.route}:${parsed.data.message ?? ""}:${parsed.data.status_code ?? ""}`,
      )
    ).slice(0, 64);

    const { error } = await auth.adminClient.from("monitoring_events").insert({
      organization_id: organizationId,
      legal_entity_id: legalEntityId,
      user_id: auth.user.id,
      kind: parsed.data.kind,
      route: parsed.data.route,
      message: parsed.data.message ?? null,
      status_code: parsed.data.status_code ?? null,
      duration_ms: parsed.data.duration_ms ?? null,
      fingerprint,
      context: parsed.data.context ?? {},
    });

    if (error) {
      return responderJson(500, { error: "No se pudo registrar el evento." });
    }
    if (parsed.data.kind === "error") {
      void reportarErrorExterno({
        message: parsed.data.message ?? "Error registrado en cliente",
        route: parsed.data.route,
        statusCode: parsed.data.status_code ?? null,
        context: {
          organizationId,
          legalEntityId,
          ...(parsed.data.context ?? {}),
        },
      });
    }
    return responderJson(202, { ok: true });
  }

  // GET /api/monitoring/summary
  if (subruta === "/summary") {
    if (request.method !== "GET") {
      return responderJson(405, { error: "Método no permitido. Usa GET." });
    }
    const auth = await autenticarUsuario(request, { requiereServiceRole: true });
    if (!auth.ok) return responderJson(auth.status, { error: auth.error });
    if (!auth.adminClient) {
      return responderJson(503, { error: "Backend de monitoreo no configurado." });
    }

    const organizationId = url.searchParams.get("organization_id") ?? "";
    const legalEntityIdRaw = url.searchParams.get("legal_entity_id");
    if (!esUuid(organizationId)) {
      return responderJson(400, { error: "organization_id válido requerido." });
    }
    if (legalEntityIdRaw && !esUuid(legalEntityIdRaw)) {
      return responderJson(400, { error: "legal_entity_id inválido." });
    }

    const membresia = await verificarMembresia(
      auth.userClient,
      organizationId,
      auth.user.id,
      ROLES_LECTURA,
    );
    if (!membresia.ok) return responderJson(membresia.status, { error: membresia.error });

    const hace24h = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

    let queryEventos = auth.adminClient
      .from("monitoring_events")
      .select("id, kind, route, message, status_code, duration_ms, created_at, context")
      .eq("organization_id", organizationId)
      .gte("created_at", hace24h)
      .order("created_at", { ascending: false })
      .limit(500);
    if (legalEntityIdRaw) {
      queryEventos = queryEventos.eq("legal_entity_id", legalEntityIdRaw);
    }

    let queryAlertas = auth.adminClient
      .from("monitoring_alerts")
      .select("id, kind, severity, title, detail, status, occurrences, last_seen")
      .eq("organization_id", organizationId)
      .eq("status", "open")
      .order("last_seen", { ascending: false })
      .limit(100);
    if (legalEntityIdRaw) {
      queryAlertas = queryAlertas.eq("legal_entity_id", legalEntityIdRaw);
    }

    let queryJobs = auth.adminClient
      .from("monitoring_job_runs")
      .select("job_name, status, started_at, duration_ms, error")
      .eq("organization_id", organizationId)
      .order("started_at", { ascending: false })
      .limit(200);
    if (legalEntityIdRaw) {
      queryJobs = queryJobs.eq("legal_entity_id", legalEntityIdRaw);
    }

    const [eventosRes, alertasRes, jobsRes] = await Promise.all([
      queryEventos,
      queryAlertas,
      queryJobs,
    ]);

    const eventos = eventosRes.data ?? [];
    const errores = eventos
      .filter((e) => e["kind"] === "error")
      .slice(0, 100)
      .map((e) => ({
        id: String(e["id"] ?? ""),
        route: String(e["route"] ?? ""),
        message: e["message"] === null ? null : String(e["message"] ?? ""),
        status_code: typeof e["status_code"] === "number" ? e["status_code"] : null,
        created_at: String(e["created_at"] ?? ""),
        context: (e["context"] as Record<string, unknown> | undefined) ?? {},
      }));

    const muestrasPorRuta = new Map<string, number[]>();
    for (const e of eventos) {
      if (e["kind"] !== "latency") continue;
      const dur = Number(e["duration_ms"]);
      if (!Number.isFinite(dur)) continue;
      const ruta = String(e["route"] ?? "/desconocido");
      const lista = muestrasPorRuta.get(ruta) ?? [];
      lista.push(dur);
      muestrasPorRuta.set(ruta, lista);
    }

    const latencias = [...muestrasPorRuta.entries()]
      .map(([route, valores]) => ({
        route,
        muestras: valores.length,
        p95: calcularP95(valores),
      }))
      .sort((a, b) => b.p95 - a.p95);

    const ultimaPorJob = new Map<string, Record<string, unknown>>();
    for (const j of jobsRes.data ?? []) {
      const nombre = String(j["job_name"] ?? "");
      if (!nombre || ultimaPorJob.has(nombre)) continue;
      ultimaPorJob.set(nombre, j as Record<string, unknown>);
    }

    const jobs = [...ultimaPorJob.entries()].map(([job_name, ultima]) => {
      const status = String(ultima["status"] ?? "");
      const estado =
        status === "success" ? "ok" : status === "failed" ? "error" : status === "running" ? "warn" : "unknown";
      const detalle = ultima["error"] ? String(ultima["error"]) : status === "success" ? "Correcto" : status;
      return {
        job_name,
        estado,
        detalle,
        ultima: {
          status,
          started_at: String(ultima["started_at"] ?? ""),
          duration_ms: typeof ultima["duration_ms"] === "number" ? ultima["duration_ms"] : Number(ultima["duration_ms"] ?? 0),
        },
      };
    });

    return responderJson(200, {
      errores,
      latencias,
      jobs,
      alertas: alertasRes.data ?? [],
      telemetria: {
        ...estadoIntegracionExternaError(),
        rateLimitMode: "in-memory" as const,
      },
      generadoEn: new Date().toISOString(),
    });
  }

  // POST /api/monitoring/alert
  if (subruta === "/alert") {
    if (request.method !== "POST") {
      return responderJson(405, { error: "Método no permitido. Usa POST." });
    }
    const auth = await autenticarUsuario(request, { requiereServiceRole: true });
    if (!auth.ok) return responderJson(auth.status, { error: auth.error });
    if (!auth.adminClient) {
      return responderJson(503, { error: "Backend de monitoreo no configurado." });
    }

    const lectura = await leerJsonConLimite(request, LIMITE_JSON_BYTES);
    if (!lectura.ok) return responderJson(lectura.status, { error: lectura.error });

    const parsed = ResolveAlertSchema.safeParse(lectura.data);
    if (
      !parsed.success ||
      !esUuid(parsed.data.organization_id) ||
      !esUuid(parsed.data.alert_id)
    ) {
      return responderJson(400, { error: "organization_id y alert_id válidos requeridos." });
    }

    const membresia = await verificarMembresia(
      auth.userClient,
      parsed.data.organization_id,
      auth.user.id,
      ROLES_RESOLUCION,
    );
    if (!membresia.ok) return responderJson(membresia.status, { error: membresia.error });

    // Confirmar pertenencia a la organización antes de resolver (evita IDOR entre organizaciones).
    const { data: alerta } = await auth.adminClient
      .from("monitoring_alerts")
      .select("id")
      .eq("id", parsed.data.alert_id)
      .eq("organization_id", parsed.data.organization_id)
      .maybeSingle();

    if (!alerta) {
      return responderJson(404, { error: "Alerta no encontrada en la organización." });
    }

    const { error } = await auth.adminClient.rpc("resolve_monitoring_alert", {
      p_alert: parsed.data.alert_id,
    });
    if (error) {
      return responderJson(500, { error: "No se pudo resolver la alerta." });
    }

    return responderJson(200, { ok: true });
  }

  return responderJson(404, { error: "Ruta de monitoreo no encontrada." });
}
