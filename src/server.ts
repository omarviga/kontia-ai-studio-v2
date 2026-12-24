import "./lib/error-capture";

import { consumeLastCapturedError } from "./lib/error-capture";
import { renderErrorPage } from "./lib/error-page";
import { entornoSupabaseConfigurado } from "./kontia/server/envConfig";
import { reportarErrorExterno } from "./kontia/server/externalErrorReporter";
import { limitarPeticiones, respuestaLimiteExcedido } from "./kontia/server/rateLimit";

type ServerEntry = {
  fetch: (request: Request, env: unknown, ctx: unknown) => Promise<Response> | Response;
};

let serverEntryPromise: Promise<ServerEntry> | undefined;

async function getServerEntry(): Promise<ServerEntry> {
  if (!serverEntryPromise) {
    serverEntryPromise = import("@tanstack/react-start/server-entry").then(
      (m) => (m.default ?? m) as ServerEntry,
    );
  }
  return serverEntryPromise;
}

// h3 swallows in-handler throws into a normal 500 Response with body
// {"unhandled":true,"message":"HTTPError"} — try/catch alone never fires for those.
async function normalizeCatastrophicSsrResponse(response: Response): Promise<Response> {
  if (response.status < 500) return response;
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) return response;

  const body = await response.clone().text();
  if (!isH3SwallowedErrorBody(body)) return response;

  const capturedRaw = consumeLastCapturedError();
  const captured =
    capturedRaw instanceof Error
      ? capturedRaw
      : new Error(
          typeof capturedRaw === "string" && capturedRaw
            ? capturedRaw
            : `h3 swallowed SSR error: ${body}`,
        );
  console.error(captured);
  void reportarErrorExterno({
    message: captured.message || "Error crítico SSR",
    route: "/ssr",
    statusCode: 500,
    stack: captured.stack ?? null,
  });
  return new Response(renderErrorPage(), {
    status: 500,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

function isH3SwallowedErrorBody(body: string): boolean {
  try {
    const payload = JSON.parse(body) as { unhandled?: unknown; message?: unknown };
    return payload.unhandled === true && payload.message === "HTTPError";
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Puerta de seguridad para las APIs del SAT (fail-closed + rate limiting)
// ---------------------------------------------------------------------------
// Todos los endpoints /api/sat/* se despachan desde este archivo. Antes de
// entregar la petición a su handler se verifican DOS condiciones:
//
//  1. Fail-closed: si el servidor no tiene configuración de Supabase
//     (SUPABASE_URL + clave pública), NO se atiende la petición. Antes los
//     handlers individuales decidían por su cuenta y varios "seguían sin
//     autenticar" cuando faltaba la configuración: en producción eso abre el
//     endpoint a cualquier visitante. Ahora el bloqueo es central.
//  2. Rate limiting: máximo 60 peticiones por minuto y por IP hacia /api/sat/*.
//     Cada verificación puede descargar y parsear el listado 69-B completo del
//     SAT (varios MB) y disparar consultas SOAP; sin límite, un solo cliente
//     puede multiplicar el costo y el riesgo de bloqueo por parte del SAT.
//
// Limitación conocida: el contador vive en memoria de la instancia. Si el
// despliegue escala a varias instancias o entornos efímeros (serverless), migrar
// `src/kontia/server/rateLimit.ts` a un almacén compartido (p. ej. Redis).
const LIMITE_API_SAT = { maximo: 60, ventanaMs: 60_000 };
const LIMITE_API_IA = { maximo: 20, ventanaMs: 60_000 };
const LIMITE_API_MONITOREO = { maximo: 120, ventanaMs: 60_000 };
const LIMITE_API_DOCUMENTOS = { maximo: 30, ventanaMs: 60_000 };

function ipCliente(request: Request): string {
  const reenviada = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  if (reenviada) return reenviada;
  return request.headers.get("x-real-ip")?.trim() || "desconocida";
}

function respuestaConfiguracionAusente(prefijo: string): Response {
  console.error(
    `[server] Petición a ${prefijo} rechazada: falta SUPABASE_URL o SUPABASE_PUBLISHABLE_KEY ` +
      "(fail-closed: sin configuración de autenticación no se sirve el endpoint).",
  );
  return new Response(
    JSON.stringify({
      error: "Servidor sin configuración de autenticación. Acceso denegado.",
    }),
    {
      status: 503,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      },
    },
  );
}

function respuestaNoImplementado(code: string, error: string): Response {
  return new Response(JSON.stringify({ code, error }), {
    status: 501,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function politicaApiProtegida(pathname: string): {
  grupo: string;
  limite: { maximo: number; ventanaMs: number };
} | null {
  if (pathname.startsWith("/api/sat/")) {
    return { grupo: "api-sat", limite: LIMITE_API_SAT };
  }
  if (pathname.startsWith("/api/csf/")) {
    return { grupo: "api-csf", limite: LIMITE_API_IA };
  }
  if (pathname === "/api/agent") {
    return { grupo: "api-agent", limite: LIMITE_API_IA };
  }
  if (pathname.startsWith("/api/contabilidad/")) {
    return { grupo: "api-contabilidad", limite: LIMITE_API_SAT };
  }
  if (pathname.startsWith("/api/monitoring/")) {
    return { grupo: "api-monitoring", limite: LIMITE_API_MONITOREO };
  }
  if (pathname.startsWith("/api/documentos/")) {
    return { grupo: "api-documentos", limite: LIMITE_API_DOCUMENTOS };
  }
  return null;
}

// Hosting compresses every response at the edge. Never compress a body (gzip, brotli,
// CompressionStream) or set content-encoding here or in a server route: the body gets encoded
// twice and renders garbled.
export default {
  async fetch(request: Request, env: unknown, ctx: unknown) {
    try {
      const url = new URL(request.url);
      const politica = politicaApiProtegida(url.pathname);
      if (politica) {
        if (!entornoSupabaseConfigurado(process.env)) {
          return respuestaConfiguracionAusente(url.pathname);
        }
        const limite = limitarPeticiones({
          clave: `${politica.grupo}:${ipCliente(request)}`,
          limite: politica.limite.maximo,
          ventanaMs: politica.limite.ventanaMs,
        });
        if (!limite.permitido) return respuestaLimiteExcedido(limite);
      }
      if (url.pathname === "/api/sat/verificar-contribuyente") {
        const { manejarPeticionVerificacionSat } =
          await import("./kontia/server/satContribuyenteApi");
        return await manejarPeticionVerificacionSat(request);
      }
      if (
        url.pathname === "/api/sat/certificados/importar" ||
        url.pathname === "/api/sat/validar-sellos"
      ) {
        const { manejarPeticionValidacionSat } = await import("./kontia/server/satValidationApi");
        return await manejarPeticionValidacionSat(request);
      }
      if (url.pathname.startsWith("/api/sat/ciec/")) {
        return respuestaNoImplementado(
          "ciec_local_only",
          "El acceso CIEC con captcha requiere un servidor local con TLS heredado. " +
            "Para descargar CFDI en este entorno, configura la e.firma del contribuyente.",
        );
      }
      if (url.pathname === "/api/csf/analyze") {
        const { manejarPeticionAnalisisCsf } = await import("./kontia/server/csfAnalyzeApi");
        return await manejarPeticionAnalisisCsf(request);
      }
      if (url.pathname.startsWith("/api/contabilidad/")) {
        const { manejarPeticionContabilidad } = await import("./kontia/server/accountingApiFetch");
        return await manejarPeticionContabilidad(request);
      }
      if (url.pathname.startsWith("/api/monitoring/")) {
        const { manejarPeticionMonitoreo } = await import("./kontia/server/monitoringApi");
        return await manejarPeticionMonitoreo(request);
      }
      if (url.pathname === "/api/agent") {
        const { manejarPeticionAgente } = await import("./kontia/server/agentApi");
        return await manejarPeticionAgente(request);
      }
      if (url.pathname === "/api/documentos/convert") {
        return respuestaNoImplementado(
          "anydoc_unavailable",
          "La conversión nativa AnyDoc no está disponible en este entorno de servidor. " +
            "Exporta el estado de cuenta en CSV/TXT o usa un PDF con capa de texto u OCR.",
        );
      }
      if (url.pathname.startsWith("/api/sat/69b-scheduler/")) {
        const { manejarPeticionProgramador69b } = await import("./kontia/server/sat69bScheduler");
        return await manejarPeticionProgramador69b(request);
      }
      if (url.pathname.startsWith("/api/sat/cfdi-monitor/")) {
        const { manejarPeticionMonitorCfdi } = await import("./kontia/server/satCfdiMonitor");
        return await manejarPeticionMonitorCfdi(request);
      }
      if (url.pathname.startsWith("/api/sat/rep-monitor/")) {
        const { manejarPeticionMonitorRep } = await import("./kontia/server/satRepMonitor");
        return await manejarPeticionMonitorRep(request);
      }
      if (url.pathname.startsWith("/api/sat/pre-cierre/")) {
        const { manejarPeticionPreCierre } = await import("./kontia/server/satPreCierreMonitor");
        return await manejarPeticionPreCierre(request);
      }
      if (url.pathname.startsWith("/api/sat/pre-validador/")) {
        const { manejarPeticionPreValidador } = await import("./kontia/server/satPreValidador");
        return await manejarPeticionPreValidador(request);
      }
      if (url.pathname.startsWith("/api/sat/certificados-monitor/")) {
        const { manejarPeticionMonitorCertificados } =
          await import("./kontia/server/satCertificadosMonitor");
        return await manejarPeticionMonitorCertificados(request);
      }
      if (url.pathname.startsWith("/api/sat/deducibilidad-reglas/")) {
        const { manejarPeticionReglasDeducibilidad } =
          await import("./kontia/server/deducibilidadReglasApi");
        return await manejarPeticionReglasDeducibilidad(request);
      }
      if (process.env["NODE_ENV"] !== "test") {
        void import("./kontia/server/sat69bScheduler").then((m) =>
          m.asegurarTemporizadorProgramador69b(),
        );
        void import("./kontia/server/satCfdiMonitor").then((m) =>
          m.asegurarTemporizadorMonitorCfdi(),
        );
        void import("./kontia/server/satRepMonitor").then((m) =>
          m.asegurarTemporizadorMonitorRep(),
        );
        void import("./kontia/server/satPreCierreMonitor").then((m) =>
          m.asegurarTemporizadorPreCierre(),
        );
        void import("./kontia/server/satCertificadosMonitor").then((m) =>
          m.asegurarTemporizadorMonitorCertificados(),
        );
      }
      const handler = await getServerEntry();
      const response = await handler.fetch(request, env, ctx);
      const normalizada = await normalizeCatastrophicSsrResponse(response);
      if (url.pathname.startsWith("/portal/")) {
        const headers = new Headers(normalizada.headers);
        headers.set("Referrer-Policy", "no-referrer");
        headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
        headers.set("Cache-Control", "no-store, private");
        return new Response(normalizada.body, {
          status: normalizada.status,
          statusText: normalizada.statusText,
          headers,
        });
      }
      return normalizada;
    } catch (error) {
      console.error(error);
      const errObj =
        error instanceof Error ? error : new Error(String(error ?? "Error no controlado"));
      void reportarErrorExterno({
        message: errObj.message || "Error interno del servidor",
        route: new URL(request.url).pathname,
        statusCode: 500,
        stack: errObj.stack ?? null,
      });
      return new Response(renderErrorPage(), {
        status: 500,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }
  },
};
