/**
 * KONTIA — Reenvío opcional de errores críticos a Sentry sin dependencias extra
 * ---------------------------------------------------------------------------
 * Si `SENTRY_DSN` (o `VITE_SENTRY_DSN`) está definido en el entorno, construye
 * el endpoint `/api/<projectId>/envelope/` e informa excepciones/errores HTTP 5xx
 * redactando posibles secretos. Cuando no existe DSN configurado, no simula
 * monitoreo externo: `estadoIntegracionExternaError()` reporta `configured: false`.
 */

export interface SentryDsnParsed {
  protocol: "http:" | "https:";
  publicKey: string;
  host: string;
  basePath: string;
  projectId: string;
  envelopeUrl: string;
}

export interface ExternalErrorPayload {
  message: string;
  route?: string;
  statusCode?: number | null;
  stack?: string | null;
  context?: Record<string, unknown>;
}

const SENSITIVE_KEY_RE =
  /(pass|pwd|secret|token|auth|cookie|ciec|fiel|key|clabe|signature|firma)/i;

export function parsearSentryDsn(rawDsn: string | undefined | null): SentryDsnParsed | null {
  const limpio = (rawDsn ?? "").trim();
  if (!limpio) return null;
  try {
    const parsed = new URL(limpio);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    const publicKey = parsed.username.trim();
    if (!publicKey) return null;
    const segmentos = parsed.pathname.split("/").filter(Boolean);
    const projectId = segmentos.pop();
    if (!projectId || !/^[0-9a-zA-Z_-]+$/.test(projectId)) return null;
    const basePath = segmentos.length > 0 ? `/${segmentos.join("/")}` : "";
    const envelopeUrl = `${parsed.protocol}//${parsed.host}${basePath}/api/${projectId}/envelope/`;
    return {
      protocol: parsed.protocol,
      publicKey,
      host: parsed.host,
      basePath,
      projectId,
      envelopeUrl,
    };
  } catch {
    return null;
  }
}

export function estadoIntegracionExternaError(
  env: Record<string, string | undefined> = typeof process !== "undefined" ? process.env : {},
): { configured: boolean; provider: "sentry" | null } {
  const parsed = parsearSentryDsn(env["SENTRY_DSN"] ?? env["VITE_SENTRY_DSN"]);
  return parsed ? { configured: true, provider: "sentry" } : { configured: false, provider: null };
}

function redactarContexto(
  input: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!input) return undefined;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    if (SENSITIVE_KEY_RE.test(k)) {
      out[k] = "[redacted]";
    } else if (typeof v === "string") {
      out[k] = v.slice(0, 300);
    } else if (typeof v === "number" || typeof v === "boolean" || v === null) {
      out[k] = v;
    } else if (Array.isArray(v)) {
      out[k] = `[array(${v.length})]`;
    } else if (typeof v === "object") {
      out[k] = "[object]";
    }
  }
  return out;
}

export async function reportarErrorExterno(
  payload: ExternalErrorPayload,
  env: Record<string, string | undefined> = typeof process !== "undefined" ? process.env : {},
): Promise<boolean> {
  const dsn = parsearSentryDsn(env["SENTRY_DSN"] ?? env["VITE_SENTRY_DSN"]);
  if (!dsn || typeof fetch !== "function") return false;

  const eventId = crypto.randomUUID().replace(/-/g, "");
  const timestamp = Date.now() / 1000;
  const environment = (env["NODE_ENV"] ?? "production").slice(0, 64);

  const envelopeHeader = JSON.stringify({
    event_id: eventId,
    sent_at: new Date().toISOString(),
  });
  const itemHeader = JSON.stringify({ type: "event" });
  const eventBody = JSON.stringify({
    event_id: eventId,
    timestamp,
    platform: "javascript",
    level: "error",
    environment,
    transaction: (payload.route ?? "/desconocido").slice(0, 200),
    message: payload.message.slice(0, 500),
    tags: {
      route: (payload.route ?? "/desconocido").slice(0, 200),
      status_code: payload.statusCode != null ? String(payload.statusCode) : "none",
    },
    extra: {
      ...(redactarContexto(payload.context) ?? {}),
      ...(payload.stack ? { stack: payload.stack.slice(0, 1500) } : {}),
    },
  });

  const envelope = `${envelopeHeader}\n${itemHeader}\n${eventBody}\n`;

  try {
    const requestInit: RequestInit = {
      method: "POST",
      headers: {
        "Content-Type": "application/x-sentry-envelope",
        "X-Sentry-Auth": `Sentry sentry_version=7, sentry_client=kontia-server/1.0, sentry_key=${dsn.publicKey}`,
      },
      body: envelope,
    };
    if (typeof AbortSignal !== "undefined" && "timeout" in AbortSignal) {
      requestInit.signal = AbortSignal.timeout(2500);
    }
    const res = await fetch(dsn.envelopeUrl, requestInit);
    return res.ok;
  } catch {
    return false;
  }
}
