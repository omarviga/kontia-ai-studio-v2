import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { reiniciarLimitesParaTests } from "@/kontia/server/rateLimit";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";
const ENT_A = "33333333-3333-4333-8333-333333333333";
const ENT_B = "44444444-4444-4444-8444-444444444444";
const EXPORT_B = "55555555-5555-4555-8555-555555555555";
const ACUSE_B = "66666666-6666-4666-8666-666666666666";
const ALERT_B = "77777777-7777-4777-8777-777777777777";
const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

interface MockQueryState {
  table: string;
  filters: Array<{ col: string; val: unknown }>;
  inFilters: Array<{ col: string; vals: unknown[] }>;
}

const { createClientMock, signedUrlMock } = vi.hoisted(() => ({
  createClientMock: vi.fn(),
  signedUrlMock: vi.fn(),
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: createClientMock,
}));

function crearQueryBuilder(state: MockQueryState, isServiceRole: boolean, userId: string | null) {
  const resolverFilas = (): Array<Record<string, unknown>> => {
    const filtroOrg = state.filters.find((f) => f.col === "organization_id")?.val;
    const filtroUser = state.filters.find((f) => f.col === "user_id")?.val;
    const filtroId = state.filters.find((f) => f.col === "id")?.val;

    if (state.table === "memberships") {
      const miembros = [
        {
          id: "mem-a",
          organization_id: ORG_A,
          user_id: USER_A,
          role: "owner",
          status: "active",
        },
        {
          id: "mem-b",
          organization_id: ORG_B,
          user_id: USER_B,
          role: "owner",
          status: "active",
        },
      ];
      return miembros.filter((m) => {
        if (!isServiceRole && userId && m.user_id !== userId) return false;
        if (filtroOrg && m.organization_id !== filtroOrg) return false;
        if (filtroUser && m.user_id !== filtroUser) return false;
        return true;
      });
    }

    if (state.table === "legal_entities") {
      const entidades = [
        { id: ENT_A, organization_id: ORG_A, rfc: "AAA260101XX1", legal_name: "Empresa Org A" },
        { id: ENT_B, organization_id: ORG_B, rfc: "BBB260101YY2", legal_name: "Empresa Org B" },
      ];
      return entidades.filter((e) => {
        if (!isServiceRole && userId === USER_A && e.organization_id !== ORG_A) return false;
        if (filtroId && e.id !== filtroId) return false;
        if (filtroOrg && e.organization_id !== filtroOrg) return false;
        return true;
      });
    }

    if (state.table === "accounting_exports") {
      const exportsList = [
        {
          id: EXPORT_B,
          organization_id: ORG_B,
          legal_entity_id: ENT_B,
          snapshot_id: "snap-b",
          manifest: { rfc: "BBB260101YY2" },
          files: [{ nombre: "BBB260101YY2202606CT.xml", xml: "<Catalogo />" }],
        },
      ];
      return exportsList.filter((row) => {
        if (!isServiceRole && userId === USER_A && row.organization_id !== ORG_A) return false;
        if (filtroId && row.id !== filtroId) return false;
        return true;
      });
    }

    if (state.table === "accounting_receipts") {
      const receipts = [
        {
          id: ACUSE_B,
          organization_id: ORG_B,
          file_path: `${ORG_B}/${ENT_B}/${EXPORT_B}/abc.pdf`,
        },
      ];
      return receipts.filter((row) => {
        if (!isServiceRole && userId === USER_A && row.organization_id !== ORG_A) return false;
        if (filtroId && row.id !== filtroId) return false;
        return true;
      });
    }

    if (state.table === "monitoring_alerts") {
      const alerts = [{ id: ALERT_B, organization_id: ORG_B, status: "open" }];
      return alerts.filter((row) => {
        if (filtroId && row.id !== filtroId) return false;
        if (filtroOrg && row.organization_id !== filtroOrg) return false;
        return true;
      });
    }

    return [];
  };

  const builder = {
    select: () => builder,
    insert: () => builder,
    update: () => builder,
    upsert: () => builder,
    eq: (col: string, val: unknown) => {
      state.filters.push({ col, val });
      return builder;
    },
    in: (col: string, vals: unknown[]) => {
      state.inFilters.push({ col, vals });
      return builder;
    },
    gte: () => builder,
    order: () => builder,
    limit: () => builder,
    maybeSingle: async () => {
      const rows = resolverFilas();
      return { data: rows[0] ?? null, error: null };
    },
    single: async () => {
      const rows = resolverFilas();
      if (!rows[0]) {
        return { data: null, error: { message: "Row not found" } };
      }
      return { data: rows[0], error: null };
    },
    then: (resolve: (value: { data: unknown[]; error: null; count: number }) => unknown) => {
      const rows = resolverFilas();
      return Promise.resolve(resolve({ data: rows, error: null, count: rows.length }));
    },
  };

  return builder;
}

describe("Aislamiento multi-tenant (dos organizaciones: Org A vs Org B)", () => {
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    reiniciarLimitesParaTests();
    for (const k of [
      "SUPABASE_URL",
      "SUPABASE_PUBLISHABLE_KEY",
      "SUPABASE_SERVICE_ROLE_KEY",
      "GEMINI_API_KEY",
    ]) {
      savedEnv[k] = process.env[k];
    }
    process.env["SUPABASE_URL"] = "https://example.supabase.co";
    process.env["SUPABASE_PUBLISHABLE_KEY"] = "publishable-key";
    process.env["SUPABASE_SERVICE_ROLE_KEY"] = "service-role-key";
    process.env["GEMINI_API_KEY"] = "gemini-test-key";

    signedUrlMock.mockResolvedValue({
      data: { signedUrl: "https://signed.example/acuse.pdf" },
      error: null,
    });

    createClientMock.mockImplementation(
      (_url: string, key: string, options?: { global?: { headers?: Record<string, string> } }) => {
        const isServiceRole = key === "service-role-key";
        const authHeader = options?.global?.headers?.["Authorization"] ?? "";
        const userId = authHeader.includes("token-user-b") ? USER_B : USER_A;

        return {
          auth: {
            getUser: async (token: string) => {
              if (token === "token-user-a") {
                return { data: { user: { id: USER_A, email: "a@orga.mx" } }, error: null };
              }
              if (token === "token-user-b") {
                return { data: { user: { id: USER_B, email: "b@orgb.mx" } }, error: null };
              }
              return { data: { user: null }, error: { message: "Invalid token" } };
            },
          },
          from: (table: string) =>
            crearQueryBuilder({ table, filters: [], inFilters: [] }, isServiceRole, userId),
          rpc: async () => ({ data: null, error: null }),
          storage: {
            from: () => ({
              createSignedUrl: signedUrlMock,
              upload: async () => ({ data: { path: "ok" }, error: null }),
            }),
          },
        };
      },
    );
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    vi.clearAllMocks();
  });

  it("bloquea acceso de Usuario A (Org A) a monitoreo, agente, validación y acuses de Org B", async () => {
    const { default: server } = await import("@/server");

    const peticionesBloqueadas: Array<{ req: Request; statusEsperados: number[] }> = [
      {
        req: new Request("http://localhost:3000/api/agent", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer token-user-a",
            "x-real-ip": "10.1.0.1",
          },
          body: JSON.stringify({ organization_id: ORG_B, message: "Dame saldos de Org B" }),
        }),
        statusEsperados: [403],
      },
      {
        req: new Request(`http://localhost:3000/api/monitoring/summary?organization_id=${ORG_B}`, {
          method: "GET",
          headers: { authorization: "Bearer token-user-a", "x-real-ip": "10.1.0.1" },
        }),
        statusEsperados: [403],
      },
      {
        req: new Request("http://localhost:3000/api/monitoring/event", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer token-user-a",
            "x-real-ip": "10.1.0.1",
          },
          body: JSON.stringify({
            organization_id: ORG_B,
            kind: "error",
            route: "/test",
            message: "cross-org",
          }),
        }),
        statusEsperados: [403],
      },
      {
        req: new Request("http://localhost:3000/api/monitoring/alert", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer token-user-a",
            "x-real-ip": "10.1.0.1",
          },
          body: JSON.stringify({ organization_id: ORG_B, alert_id: ALERT_B }),
        }),
        statusEsperados: [403],
      },
      {
        req: new Request("http://localhost:3000/api/sat/validar-sellos", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer token-user-a",
            "x-real-ip": "10.1.0.1",
          },
          body: JSON.stringify({ organizationId: ORG_B, legalEntityId: ENT_B }),
        }),
        statusEsperados: [403],
      },
      {
        req: new Request("http://localhost:3000/api/sat/certificados/importar", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer token-user-a",
            "x-real-ip": "10.1.0.1",
          },
          body: JSON.stringify({ organizationId: ORG_B, base64: "QQ==" }),
        }),
        statusEsperados: [403],
      },
      {
        req: new Request("http://localhost:3000/api/sat/verificar-contribuyente", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer token-user-a",
            "x-real-ip": "10.1.0.1",
          },
          body: JSON.stringify({
            organizationId: ORG_A,
            legalEntityId: ENT_B,
            rfc: "BBB260101YY2",
          }),
        }),
        statusEsperados: [403],
      },
      {
        req: new Request(`http://localhost:3000/api/contabilidad/exportaciones/${EXPORT_B}`, {
          method: "GET",
          headers: { authorization: "Bearer token-user-a", "x-real-ip": "10.1.0.1" },
        }),
        statusEsperados: [403, 404],
      },
      {
        req: new Request(`http://localhost:3000/api/contabilidad/acuses/${ACUSE_B}`, {
          method: "GET",
          headers: { authorization: "Bearer token-user-a", "x-real-ip": "10.1.0.1" },
        }),
        statusEsperados: [403, 404],
      },
      {
        req: new Request("http://localhost:3000/api/contabilidad/acuse", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer token-user-a",
            "x-real-ip": "10.1.0.1",
          },
          body: JSON.stringify({
            exportId: EXPORT_B,
            status: "presented",
            note: "Intento de carga cruzada sobre exportación de Org B",
            base64: btoa("%PDF-1.4\n"),
          }),
        }),
        statusEsperados: [403, 404],
      },
    ];

    for (const item of peticionesBloqueadas) {
      const res = await server.fetch(item.req, {}, {});
      expect(
        item.statusEsperados,
        `Ruta ${item.req.method} ${new URL(item.req.url).pathname} devolvió ${res.status}`,
      ).toContain(res.status);
    }

    expect(signedUrlMock).not.toHaveBeenCalled();
  }, 30_000);

  it("impide generar URL firmada si un acuse en BD apunta a prefijo de Storage de otra organización", async () => {
    const { manejarPeticionContabilidad } = await import("@/kontia/server/accountingApiFetch");

    // Simula un registro corrupto/manipulado cuya fila devuelve organization_id=ORG_A pero file_path de ORG_B
    createClientMock.mockImplementationOnce(() => ({
      auth: {
        getUser: async () => ({ data: { user: { id: USER_A } }, error: null }),
      },
      from: (table: string) => {
        if (table === "accounting_receipts") {
          return {
            select: () => ({
              eq: () => ({
                single: async () => ({
                  data: {
                    organization_id: ORG_A,
                    file_path: `${ORG_B}/${ENT_B}/${EXPORT_B}/secreto.pdf`,
                  },
                  error: null,
                }),
              }),
            }),
          };
        }
        return crearQueryBuilder({ table, filters: [], inFilters: [] }, false, USER_A);
      },
      storage: {
        from: () => ({ createSignedUrl: signedUrlMock }),
      },
    }));

    const res = await manejarPeticionContabilidad(
      new Request(`http://localhost:3000/api/contabilidad/acuses/${ACUSE_B}`, {
        method: "GET",
        headers: { authorization: "Bearer token-user-a" },
      }),
    );

    expect(res.status).toBe(403);
    expect(signedUrlMock).not.toHaveBeenCalled();
  });

  it("verifica en db/kontia/*.sql que todas las tablas definidas habilitan Row Level Security", () => {
    const dir = path.resolve(process.cwd(), "db/kontia");
    const files = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith(".sql"))
      .sort();

    let allSql = "";
    for (const file of files) {
      allSql += "\n" + fs.readFileSync(path.join(dir, file), "utf8");
    }

    const tables = new Set<string>();
    for (const m of allSql.matchAll(
      /create\s+table\s+(?:if\s+not\s+exists\s+)?(?:public\.)?([a-zA-Z0-9_]+)\s*\(/gi,
    )) {
      if (m[1]) tables.add(m[1].toLowerCase());
    }

    const rlsEnabled = new Set<string>();
    for (const m of allSql.matchAll(
      /alter\s+table\s+(?:if\s+exists\s+)?(?:public\.)?([a-zA-Z0-9_]+)\s+enable\s+row\s+level\s+security/gi,
    )) {
      if (m[1]) rlsEnabled.add(m[1].toLowerCase());
    }

    // También cubrir bloques `do $$ ... foreach ... array[...] ...` y `for r in select ... (values ...)`
    for (const block of allSql.matchAll(
      /foreach\s+\w+\s+in\s+array\s+array\s*\[([\s\S]*?)\]\s+loop([\s\S]*?)end\s+loop/gi,
    )) {
      const arrayBody = block[1] ?? "";
      const loopBody = block[2] ?? "";
      if (/enable\s+row\s+level\s+security/i.test(loopBody)) {
        for (const t of arrayBody.matchAll(/'([a-zA-Z0-9_]+)'/g)) {
          if (t[1]) rlsEnabled.add(t[1].toLowerCase());
        }
      }
    }

    for (const block of allSql.matchAll(
      /for\s+\w+\s+in\s+select\s+\*\s+from\s+\(values([\s\S]*?)\)\s+as\s+\w+\([^)]*\)\s+loop([\s\S]*?)end\s+loop/gi,
    )) {
      const valuesBody = block[1] ?? "";
      const loopBody = block[2] ?? "";
      if (/enable\s+row\s+level\s+security/i.test(loopBody)) {
        for (const row of valuesBody.matchAll(/\(\s*'([a-zA-Z0-9_]+)'/g)) {
          if (row[1]) rlsEnabled.add(row[1].toLowerCase());
        }
      }
    }

    const sinRls = [...tables].filter((t) => !rlsEnabled.has(t));
    expect(tables.size).toBeGreaterThanOrEqual(200);
    expect(sinRls).toEqual([]);
  });
});
