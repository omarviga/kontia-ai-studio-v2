/**
 * KONTIA — API de reglas y políticas de deducibilidad por cliente
 * ---------------------------------------------------------------------------
 * Endpoints:
 *   - GET  /api/sat/deducibilidad-reglas/config?organizationId=...&legalEntityId=...
 *   - POST /api/sat/deducibilidad-reglas/config
 *
 * Seguridad:
 *   - Exige token Bearer válido y membresía activa en `organizationId`.
 *   - En escritura (POST) exige rol de gestión (`owner`, `admin`, `accountant`, `treasury`).
 *   - Valida que `legalEntityId` pertenezca a `organizationId` en `legal_entities`.
 *   - En modo prueba/preview sin Supabase persistido, usa almacenamiento en memoria.
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  crearConfigDeducibilidadDefault,
  sanitizarConfigDeducibilidadCliente,
  validarReglaPersonalizada,
  type ConfigReglasDeducibilidadCliente,
} from "@/kontia/services/contabilidad/reglasDeducibilidadCliente";
import { verificarSuscripcionOperativa } from "./subscriptionGuard";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnySupabaseClient = SupabaseClient<any, "public", any>;

const storeMemoria = new Map<string, ConfigReglasDeducibilidadCliente>();

function claveCliente(organizationId: string, legalEntityId: string): string {
  return `${organizationId.trim()}::${legalEntityId.trim()}`;
}

function queryKeyCache(organizationId: string, legalEntityId: string): string {
  return `deducibilidad_reglas:${organizationId.trim()}:${legalEntityId.trim()}`;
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

async function obtenerSupabaseAdminOpcional(): Promise<AnySupabaseClient | null> {
  const { url, serviceKey } = leerSupabaseEnv();
  if (!url || !serviceKey) return null;
  try {
    const mod = await import("@/integrations/supabase/client.server");
    return mod.supabaseAdmin as unknown as AnySupabaseClient;
  } catch {
    return null;
  }
}

async function autenticarClienteOrganizacion(params: {
  request: Request;
  organizationId: string;
  legalEntityId: string;
  requerirRolGestion: boolean;
}): Promise<
  | { ok: true; sbUser: AnySupabaseClient | null; userId: string | null }
  | { ok: false; response: Response }
> {
  const { url, anonKey, serviceKey } = leerSupabaseEnv();
  if (!url || (!anonKey && !serviceKey)) {
    return { ok: true, sbUser: null, userId: null };
  }

  const authHeader = params.request.headers.get("authorization") ?? "";
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  if (!token) {
    return {
      ok: false,
      response: responderJson(401, {
        error: "Se requiere iniciar sesión para consultar o editar reglas de deducibilidad.",
      }),
    };
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const verifyClient = createClient<any>(url, anonKey || serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: userData, error: userErr } = await verifyClient.auth.getUser(token);
  if (userErr || !userData?.user) {
    return {
      ok: false,
      response: responderJson(401, { error: "Sesión expirada o token inválido." }),
    };
  }

  const clienteAuthed = crearClienteUserSupabase(url, anonKey || serviceKey, token);

  const { data: membresia, error: errMem } = await clienteAuthed
    .from("memberships")
    .select("id, role")
    .eq("organization_id", params.organizationId)
    .eq("user_id", userData.user.id)
    .eq("status", "active")
    .maybeSingle();

  if (errMem || !membresia) {
    return {
      ok: false,
      response: responderJson(403, { error: "Sin acceso activo a la organización solicitada." }),
    };
  }

  if (params.requerirRolGestion) {
    const rolesPermitidos = new Set(["owner", "admin", "accountant", "treasury"]);
    const rolActual = String(membresia.role ?? "")
      .trim()
      .toLowerCase();
    if (!rolActual || !rolesPermitidos.has(rolActual)) {
      return {
        ok: false,
        response: responderJson(403, {
          error: "Tu rol no tiene permisos para modificar reglas de deducibilidad.",
        }),
      };
    }
  }

  const { data: permisoEntidad } = await clienteAuthed
    .from("membership_entity_permissions")
    .select("can_view, can_edit")
    .eq("organization_id", params.organizationId)
    .eq("membership_id", membresia.id)
    .eq("legal_entity_id", params.legalEntityId)
    .maybeSingle();

  if (permisoEntidad) {
    const permitido = params.requerirRolGestion
      ? Boolean(permisoEntidad.can_edit)
      : Boolean(permisoEntidad.can_view);
    if (!permitido) {
      return {
        ok: false,
        response: responderJson(403, {
          error: params.requerirRolGestion
            ? "Tu cuenta no tiene permisos de edición para esta empresa cliente."
            : "Tu cuenta no tiene acceso a esta empresa cliente.",
        }),
      };
    }
  }

  const { data: entidad, error: errEnt } = await clienteAuthed
    .from("legal_entities")
    .select("id")
    .eq("id", params.legalEntityId)
    .eq("organization_id", params.organizationId)
    .maybeSingle();

  if (errEnt || !entidad) {
    return {
      ok: false,
      response: responderJson(404, {
        error: "La empresa cliente no existe dentro de la organización activa.",
      }),
    };
  }

  return { ok: true, sbUser: clienteAuthed, userId: userData.user.id };
}

async function cargarConfigDesdeCache(
  sb: AnySupabaseClient | null,
  organizationId: string,
  legalEntityId: string,
): Promise<ConfigReglasDeducibilidadCliente | null> {
  if (!sb) return null;
  try {
    const { data, error } = await sb
      .from("sat_consulta_cache")
      .select("result")
      .eq("consulta_type", "rfc")
      .eq("query_key", queryKeyCache(organizationId, legalEntityId))
      .maybeSingle();
    if (error || !data?.result || typeof data.result !== "object") return null;
    return sanitizarConfigDeducibilidadCliente({
      organizationId,
      legalEntityId,
      raw: data.result,
    });
  } catch {
    return null;
  }
}

async function persistirConfigEnCache(
  sb: AnySupabaseClient | null,
  config: ConfigReglasDeducibilidadCliente,
): Promise<void> {
  if (!sb) return;
  try {
    const expiresAt = new Date(Date.now() + 365 * 5 * 24 * 60 * 60 * 1000).toISOString();
    await sb.from("sat_consulta_cache").upsert(
      {
        consulta_type: "rfc",
        query_key: queryKeyCache(config.organizationId, config.legalEntityId),
        result: config,
        expires_at: expiresAt,
      },
      { onConflict: "consulta_type,query_key" },
    );
  } catch {
    // Fallback a memoria si no existe tabla o permisos.
  }
}

export function reiniciarReglasDeducibilidadParaTests(): void {
  storeMemoria.clear();
}

export async function obtenerConfigReglasCliente(params: {
  organizationId: string;
  legalEntityId: string;
  supabaseAdminClient?: AnySupabaseClient | null;
}): Promise<ConfigReglasDeducibilidadCliente> {
  const key = claveCliente(params.organizationId, params.legalEntityId);
  const mem = storeMemoria.get(key);
  if (mem) return mem;

  const sbAdmin = params.supabaseAdminClient ?? (await obtenerSupabaseAdminOpcional());
  const cacheado = await cargarConfigDesdeCache(
    sbAdmin,
    params.organizationId,
    params.legalEntityId,
  );
  if (cacheado) {
    storeMemoria.set(key, cacheado);
    return cacheado;
  }

  const def = crearConfigDeducibilidadDefault(params.organizationId, params.legalEntityId);
  storeMemoria.set(key, def);
  return def;
}

export async function guardarConfigReglasCliente(params: {
  organizationId: string;
  legalEntityId: string;
  payload: unknown;
  actualizadoPor?: string | null;
  supabaseAdminClient?: AnySupabaseClient | null;
}): Promise<ConfigReglasDeducibilidadCliente> {
  const sanitized = sanitizarConfigDeducibilidadCliente({
    organizationId: params.organizationId,
    legalEntityId: params.legalEntityId,
    raw: params.payload,
    actualizadoPor: params.actualizadoPor ?? null,
  });
  const key = claveCliente(params.organizationId, params.legalEntityId);
  storeMemoria.set(key, sanitized);

  const sbAdmin = params.supabaseAdminClient ?? (await obtenerSupabaseAdminOpcional());
  await persistirConfigEnCache(sbAdmin, sanitized);
  return sanitized;
}

export async function manejarPeticionReglasDeducibilidad(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const subruta = url.pathname
    .replace(/^\/api\/sat\/deducibilidad-reglas\/?/, "")
    .replace(/\/+$/, "");

  if (subruta !== "config") {
    return responderJson(404, { error: "Ruta de reglas de deducibilidad no encontrada." });
  }

  if (request.method === "GET") {
    const organizationId = url.searchParams.get("organizationId")?.trim() ?? "";
    const legalEntityId = url.searchParams.get("legalEntityId")?.trim() ?? "";
    if (!organizationId || !legalEntityId) {
      return responderJson(400, {
        error: "Los parámetros organizationId y legalEntityId son obligatorios.",
      });
    }

    const auth = await autenticarClienteOrganizacion({
      request,
      organizationId,
      legalEntityId,
      requerirRolGestion: false,
    });
    if (!auth.ok) return auth.response;

    const config = await obtenerConfigReglasCliente({
      organizationId,
      legalEntityId,
    });
    return responderJson(200, { ok: true, config });
  }

  if (request.method === "POST") {
    let body: Record<string, unknown>;
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      return responderJson(400, { error: "Cuerpo JSON inválido." });
    }

    const organizationId =
      typeof body["organizationId"] === "string" ? body["organizationId"].trim() : "";
    const legalEntityId =
      typeof body["legalEntityId"] === "string" ? body["legalEntityId"].trim() : "";
    if (!organizationId || !legalEntityId) {
      return responderJson(400, {
        error: "Se requieren organizationId y legalEntityId.",
      });
    }

    const auth = await autenticarClienteOrganizacion({
      request,
      organizationId,
      legalEntityId,
      requerirRolGestion: true,
    });
    if (!auth.ok) return auth.response;

    if (auth.sbUser) {
      const suscripcion = await verificarSuscripcionOperativa({
        client: auth.sbUser,
        adminClient: await obtenerSupabaseAdminOpcional(),
        organizationId,
      });
      if (!suscripcion.ok) {
        return responderJson(suscripcion.status, {
          code: suscripcion.code,
          error: suscripcion.error,
        });
      }
    }

    // Validación explícita de reglas recibidas antes de persistir para reportar error puntual.
    if (Array.isArray(body["reglas"])) {
      for (const reglaRaw of body["reglas"]) {
        if (!reglaRaw || typeof reglaRaw !== "object") {
          return responderJson(400, { error: "Formato inválido en el listado de reglas." });
        }
        const err = validarReglaPersonalizada(reglaRaw as Record<string, unknown>);
        if (err) {
          return responderJson(400, { error: err });
        }
      }
    }

    const config = await guardarConfigReglasCliente({
      organizationId,
      legalEntityId,
      payload: body,
      actualizadoPor: auth.userId,
    });
    return responderJson(200, { ok: true, config });
  }

  return responderJson(405, { error: "Método no permitido. Usa GET o POST." });
}
