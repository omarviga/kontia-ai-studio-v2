import { describe, expect, it } from "vitest";
import {
  UMBRAL_LATENCIA_DEGRADADA_MS,
  derivarEstadoSalud,
  formatearHace,
  verificarSaludSupabase,
  type SupabaseProbeClient,
} from "../kontia/services/supabaseHealth";

function mockClient(
  results: Record<string, { error: { message: string } | null }>,
): SupabaseProbeClient {
  return {
    from(table: string) {
      return {
        select() {
          const builder = {
            eq() {
              return builder;
            },
            limit() {
              return Promise.resolve(results[table] ?? { error: null });
            },
          };
          return builder;
        },
      };
    },
  };
}

describe("derivarEstadoSalud", () => {
  const ok = { ok: true, latencyMs: 120 };
  const fail = { ok: false, latencyMs: 100, error: "timeout" };

  it("retorna unconfigured cuando faltan credenciales", () => {
    expect(
      derivarEstadoSalud({
        isConfigured: false,
        isOnline: true,
        cfdi: ok,
        reconciliation: ok,
        latencyMs: 50,
        realtimeState: "UNCONFIGURED",
      }),
    ).toBe("unconfigured");
  });

  it("retorna offline sin red o si ambos sondeos fallan", () => {
    expect(
      derivarEstadoSalud({
        isConfigured: true,
        isOnline: false,
        cfdi: ok,
        reconciliation: ok,
        latencyMs: 50,
        realtimeState: "SUBSCRIBED",
      }),
    ).toBe("offline");

    expect(
      derivarEstadoSalud({
        isConfigured: true,
        isOnline: true,
        cfdi: fail,
        reconciliation: fail,
        latencyMs: 100,
        realtimeState: "SUBSCRIBED",
      }),
    ).toBe("offline");
  });

  it("retorna degraded si falla una tabla, hay latencia alta o error en canal realtime", () => {
    expect(
      derivarEstadoSalud({
        isConfigured: true,
        isOnline: true,
        cfdi: ok,
        reconciliation: fail,
        latencyMs: 100,
        realtimeState: "SUBSCRIBED",
      }),
    ).toBe("degraded");

    expect(
      derivarEstadoSalud({
        isConfigured: true,
        isOnline: true,
        cfdi: ok,
        reconciliation: ok,
        latencyMs: UMBRAL_LATENCIA_DEGRADADA_MS,
        realtimeState: "SUBSCRIBED",
      }),
    ).toBe("degraded");

    expect(
      derivarEstadoSalud({
        isConfigured: true,
        isOnline: true,
        cfdi: ok,
        reconciliation: ok,
        latencyMs: 120,
        realtimeState: "CHANNEL_ERROR",
      }),
    ).toBe("degraded");
  });

  it("retorna connected cuando CFDI y conciliación responden rápido y en línea", () => {
    expect(
      derivarEstadoSalud({
        isConfigured: true,
        isOnline: true,
        cfdi: ok,
        reconciliation: ok,
        latencyMs: 120,
        realtimeState: "SUBSCRIBED",
      }),
    ).toBe("connected");
  });
});

describe("verificarSaludSupabase", () => {
  it("reporta estado unconfigured sin invocar al cliente", async () => {
    const snap = await verificarSaludSupabase({
      isConfigured: false,
      missingEnv: ["VITE_SUPABASE_URL"],
    });
    expect(snap.status).toBe("unconfigured");
    expect(snap.realtimeState).toBe("UNCONFIGURED");
    expect(snap.missingEnv).toEqual(["VITE_SUPABASE_URL"]);
  });

  it("reporta connected cuando cfdi_documents y reconciliation_sessions responden sin error", async () => {
    const snap = await verificarSaludSupabase({
      isConfigured: true,
      isOnline: true,
      realtimeState: "SUBSCRIBED",
      organizationId: "org-1",
      client: mockClient({
        cfdi_documents: { error: null },
        reconciliation_sessions: { error: null },
      }),
    });
    expect(snap.status).toBe("connected");
    expect(snap.cfdi.ok).toBe(true);
    expect(snap.reconciliation.ok).toBe(true);
  });

  it("reporta degraded cuando falla solo conciliación", async () => {
    const snap = await verificarSaludSupabase({
      isConfigured: true,
      isOnline: true,
      realtimeState: "SUBSCRIBED",
      client: mockClient({
        cfdi_documents: { error: null },
        reconciliation_sessions: { error: { message: "permission denied" } },
      }),
    });
    expect(snap.status).toBe("degraded");
    expect(snap.cfdi.ok).toBe(true);
    expect(snap.reconciliation.ok).toBe(false);
    expect(snap.reconciliation.error).toBe("permission denied");
  });
});

describe("formatearHace", () => {
  it("formatea marcas de tiempo relativas en español", () => {
    const now = 1_700_000_000_000;
    expect(formatearHace(null, now)).toBe("Sin registros");
    expect(formatearHace(now - 3_000, now)).toBe("Hace un momento");
    expect(formatearHace(now - 25_000, now)).toBe("Hace 25 s");
    expect(formatearHace(now - 5 * 60_000, now)).toBe("Hace 5 min");
  });
});
