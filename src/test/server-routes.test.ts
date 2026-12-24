import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import server from "@/server";
import { reiniciarLimitesParaTests } from "@/kontia/server/rateLimit";

const ENV_KEYS = [
  "SUPABASE_URL",
  "VITE_SUPABASE_URL",
  "SUPABASE_PUBLISHABLE_KEY",
  "VITE_SUPABASE_PUBLISHABLE_KEY",
  "VITE_SUPABASE_ANON_KEY",
  "SUPABASE_SERVICE_ROLE_KEY",
  "GEMINI_API_KEY",
] as const;

describe("Rutas de servidor en src/server.ts", () => {
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    reiniciarLimitesParaTests();
    for (const k of ENV_KEYS) {
      savedEnv[k] = process.env[k];
      delete process.env[k];
    }
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    for (const k of ENV_KEYS) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
    vi.restoreAllMocks();
  });

  it("rechaza fail-closed (503) todas las APIs protegidas cuando falta configuración de Supabase", async () => {
    const rutas = [
      ["POST", "/api/contabilidad/generar"],
      ["GET", "/api/contabilidad/exportaciones/00000000-0000-0000-0000-000000000001"],
      ["POST", "/api/sat/certificados/importar"],
      ["POST", "/api/sat/validar-sellos"],
      ["POST", "/api/sat/ciec/iniciar"],
      ["POST", "/api/documentos/convert"],
      ["POST", "/api/agent"],
      ["POST", "/api/csf/analyze"],
      ["GET", "/api/monitoring/summary?organization_id=00000000-0000-0000-0000-000000000001"],
      ["POST", "/api/monitoring/event"],
      ["POST", "/api/monitoring/alert"],
    ] as const;

    for (const [method, path] of rutas) {
      const req = new Request(`http://localhost:3000${path}`, {
        method,
        headers: { "content-type": "application/json", "x-real-ip": "10.0.0.1" },
        ...(method === "POST" ? { body: JSON.stringify({}) } : {}),
      });
      const res = await server.fetch(req, {}, {});
      expect(res.status, `${method} ${path}`).toBe(503);
    }
  });

  it("exige sesión Bearer (401) en los nuevos endpoints cuando Supabase está configurado", async () => {
    process.env["SUPABASE_URL"] = "https://example.supabase.co";
    process.env["SUPABASE_PUBLISHABLE_KEY"] = "anon-test-key";
    process.env["SUPABASE_SERVICE_ROLE_KEY"] = "service-test-key";

    const rutas = [
      ["POST", "/api/contabilidad/generar"],
      ["GET", "/api/contabilidad/exportaciones/00000000-0000-0000-0000-000000000001"],
      ["POST", "/api/contabilidad/acuse"],
      ["GET", "/api/contabilidad/acuses/00000000-0000-0000-0000-000000000001"],
      ["POST", "/api/sat/certificados/importar"],
      ["POST", "/api/sat/validar-sellos"],
      ["POST", "/api/agent"],
      ["GET", "/api/monitoring/summary?organization_id=00000000-0000-0000-0000-000000000001"],
      ["POST", "/api/monitoring/event"],
      ["POST", "/api/monitoring/alert"],
    ] as const;

    for (const [method, path] of rutas) {
      const req = new Request(`http://localhost:3000${path}`, {
        method,
        headers: { "content-type": "application/json", "x-real-ip": "10.0.0.2" },
        ...(method === "POST" ? { body: JSON.stringify({}) } : {}),
      });
      const res = await server.fetch(req, {}, {});
      expect(res.status, `${method} ${path}`).toBe(401);
    }
  });

  it("devuelve 501 explícito en JSON para funciones locales no soportadas (CIEC y AnyDoc)", async () => {
    process.env["SUPABASE_URL"] = "https://example.supabase.co";
    process.env["SUPABASE_PUBLISHABLE_KEY"] = "anon-test-key";

    const ciecRes = await server.fetch(
      new Request("http://localhost:3000/api/sat/ciec/iniciar", {
        method: "POST",
        headers: { "content-type": "application/json", "x-real-ip": "10.0.0.3" },
        body: JSON.stringify({}),
      }),
      {},
      {},
    );
    expect(ciecRes.status).toBe(501);
    const ciecJson = (await ciecRes.json()) as { code?: string };
    expect(ciecJson.code).toBe("ciec_local_only");

    const anydocRes = await server.fetch(
      new Request("http://localhost:3000/api/documentos/convert", {
        method: "POST",
        headers: { "content-type": "application/json", "x-real-ip": "10.0.0.3" },
        body: JSON.stringify({}),
      }),
      {},
      {},
    );
    expect(anydocRes.status).toBe(501);
    const anydocJson = (await anydocRes.json()) as { code?: string };
    expect(anydocJson.code).toBe("anydoc_unavailable");
  });

  it("valida formato de UUID antes de consultar BD en /api/contabilidad", async () => {
    process.env["SUPABASE_URL"] = "https://example.supabase.co";
    process.env["SUPABASE_PUBLISHABLE_KEY"] = "anon-test-key";
    process.env["SUPABASE_SERVICE_ROLE_KEY"] = "service-test-key";

    const resExport = await server.fetch(
      new Request("http://localhost:3000/api/contabilidad/exportaciones/no-es-uuid", {
        method: "GET",
        headers: { "x-real-ip": "10.0.0.4" },
      }),
      {},
      {},
    );
    expect(resExport.status).toBe(400);

    const resAcuse = await server.fetch(
      new Request("http://localhost:3000/api/contabilidad/acuses/no-es-uuid", {
        method: "GET",
        headers: { "x-real-ip": "10.0.0.4" },
      }),
      {},
      {},
    );
    expect(resAcuse.status).toBe(400);
  });

  it("aplica límite de peticiones (429) en /api/agent", async () => {
    process.env["SUPABASE_URL"] = "https://example.supabase.co";
    process.env["SUPABASE_PUBLISHABLE_KEY"] = "anon-test-key";

    let lastStatus = 0;
    for (let i = 0; i < 21; i += 1) {
      const res = await server.fetch(
        new Request("http://localhost:3000/api/agent", {
          method: "POST",
          headers: { "content-type": "application/json", "x-real-ip": "10.0.0.5" },
          body: JSON.stringify({}),
        }),
        {},
        {},
      );
      lastStatus = res.status;
    }
    expect(lastStatus).toBe(429);
  });
});
