/**
 * KONTIA — Utilidades HTTP Fetch API compartidas para endpoints del servidor.
 *
 * 100 % compatible con Workers / Edge y Node.js: no usa `express`, `Buffer`,
 * `node:fs` ni `node:child_process`.
 */
import { createClient, type SupabaseClient, type User } from "@supabase/supabase-js";
import { leerEntornoSupabase } from "./envConfig";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type ClienteSupabase = SupabaseClient<any, "public", any>;

const REGEX_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function esUuid(valor: unknown): valor is string {
  return typeof valor === "string" && REGEX_UUID.test(valor.trim());
}

export function responderJson(status: number, payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

export function bytesABase64(bytes: Uint8Array): string {
  let binario = "";
  const bloque = 8192;
  for (let i = 0; i < bytes.length; i += bloque) {
    const segmento = bytes.subarray(i, i + bloque);
    binario += String.fromCharCode(...segmento);
  }
  return btoa(binario);
}

export function base64ABytes(base64: string): Uint8Array | null {
  const limpio = base64.replace(/\s+/g, "");
  if (!limpio || !/^[A-Za-z0-9+/]*={0,2}$/.test(limpio) || limpio.length % 4 !== 0) {
    return null;
  }
  try {
    const binario = atob(limpio);
    const bytes = new Uint8Array(binario.length);
    for (let i = 0; i < binario.length; i += 1) {
      bytes[i] = binario.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

export async function sha256Hex(entrada: string | Uint8Array): Promise<string> {
  const bytes = typeof entrada === "string" ? new TextEncoder().encode(entrada) : entrada;
  const copia = new Uint8Array(bytes.byteLength);
  copia.set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", copia.buffer);
  const hashBytes = new Uint8Array(digest);
  let hex = "";
  for (const b of hashBytes) {
    hex += b.toString(16).padStart(2, "0");
  }
  return hex;
}

export type ResultadoLecturaJson =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; status: 400 | 413; error: string };

export async function leerJsonConLimite(
  request: Request,
  maxBytes: number,
): Promise<ResultadoLecturaJson> {
  const contentLength = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    return {
      ok: false,
      status: 413,
      error: "El cuerpo de la solicitud supera el tamaño máximo permitido.",
    };
  }

  let texto: string;
  try {
    texto = await request.text();
  } catch {
    return { ok: false, status: 400, error: "No se pudo leer el cuerpo de la solicitud." };
  }

  const bytes = new TextEncoder().encode(texto).byteLength;
  if (bytes > maxBytes) {
    return {
      ok: false,
      status: 413,
      error: "El cuerpo de la solicitud supera el tamaño máximo permitido.",
    };
  }

  if (!texto.trim()) {
    return { ok: true, data: {} };
  }

  try {
    const parsed: unknown = JSON.parse(texto);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ok: false, status: 400, error: "El cuerpo debe ser un objeto JSON." };
    }
    return { ok: true, data: parsed as Record<string, unknown> };
  } catch {
    return { ok: false, status: 400, error: "Cuerpo JSON inválido." };
  }
}

export type ResultadoAuth =
  | {
      ok: true;
      user: User;
      token: string;
      userClient: ClienteSupabase;
      adminClient: ClienteSupabase | null;
    }
  | { ok: false; status: 401 | 503; error: string };

export async function autenticarUsuario(
  request: Request,
  opciones: { requiereServiceRole?: boolean } = {},
): Promise<ResultadoAuth> {
  const { url, publishableKey, serviceRoleKey } = leerEntornoSupabase(process.env);
  if (!url || !publishableKey) {
    return {
      ok: false,
      status: 503,
      error: "Servidor sin configuración de autenticación. Acceso denegado.",
    };
  }
  if (opciones.requiereServiceRole && !serviceRoleKey) {
    return {
      ok: false,
      status: 503,
      error: "Servicio sin configuración de almacenamiento privilegiado (SUPABASE_SERVICE_ROLE_KEY).",
    };
  }

  const cabecera = request.headers.get("authorization") ?? "";
  const coincidencia = /^Bearer\s+(.+)$/i.exec(cabecera.trim());
  const token = coincidencia?.[1]?.trim() ?? "";
  if (!token) {
    return { ok: false, status: 401, error: "Sesión requerida." };
  }

  const userClient = createClient(url, publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });

  const { data, error } = await userClient.auth.getUser(token);
  if (error || !data.user) {
    return { ok: false, status: 401, error: "Sesión expirada o token inválido." };
  }

  const adminClient = serviceRoleKey
    ? createClient(url, serviceRoleKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      })
    : null;

  return { ok: true, user: data.user, token, userClient, adminClient };
}

export type ResultadoMembresia =
  | { ok: true; role: string }
  | { ok: false; status: 403; error: string };

export async function verificarMembresia(
  cliente: ClienteSupabase,
  organizationId: string,
  userId: string,
  rolesPermitidos?: readonly string[],
): Promise<ResultadoMembresia> {
  const { data, error } = await cliente
    .from("memberships")
    .select("role, status")
    .eq("organization_id", organizationId)
    .eq("user_id", userId)
    .eq("status", "active")
    .maybeSingle();

  if (error || !data) {
    return { ok: false, status: 403, error: "Sin acceso activo a la organización solicitada." };
  }

  const rol = String(data["role"] ?? "");
  if (rolesPermitidos && !rolesPermitidos.includes(rol)) {
    return {
      ok: false,
      status: 403,
      error: "Tu rol no tiene permiso para ejecutar esta acción.",
    };
  }

  return { ok: true, role: rol };
}
