import "./lib/error-capture";

import { consumeLastCapturedError } from "./lib/error-capture";
import { renderErrorPage } from "./lib/error-page";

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

  console.error(consumeLastCapturedError() ?? new Error(`h3 swallowed SSR error: ${body}`));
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

// Hosting compresses every response at the edge. Never compress a body (gzip, brotli,
// CompressionStream) or set content-encoding here or in a server route: the body gets encoded
// twice and renders garbled.
export default {
  async fetch(request: Request, env: unknown, ctx: unknown) {
    try {
      const url = new URL(request.url);
      if (url.pathname === "/api/sat/verificar-contribuyente") {
        const { manejarPeticionVerificacionSat } =
          await import("./kontia/server/satContribuyenteApi");
        return await manejarPeticionVerificacionSat(request);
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
      return await normalizeCatastrophicSsrResponse(response);
    } catch (error) {
      console.error(error);
      return new Response(renderErrorPage(), {
        status: 500,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }
  },
};
