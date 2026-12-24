import { describe, expect, it, vi } from "vitest";
import { PILOT_TERMS, PLANS } from "@/kontia/lib/plans";
import {
  evaluarCapacidadPlan,
  evaluarReglaSuspensionImpago,
} from "@/kontia/lib/subscriptionPolicy";
import {
  estadoIntegracionExternaError,
  parsearSentryDsn,
  reportarErrorExterno,
} from "@/kontia/server/externalErrorReporter";
import { verificarSuscripcionOperativa } from "@/kontia/server/subscriptionGuard";
import { evaluarColaCobranza } from "@/kontia/services/cobranzaSpeiService";
import type { Cargo, Cliente, Suscripcion } from "@/kontia/services/panelVentasService";
import type { ClienteSupabase } from "@/kontia/server/httpHelpers";

describe("Planes y términos comerciales alineados a Propuesta Económica y Anexo A", () => {
  it("expone límites y precios vigentes de Contador, Despacho y Despacho Pro", () => {
    const contador = PLANS.find((p) => p.code === "starter");
    const despacho = PLANS.find((p) => p.code === "despacho");
    const pro = PLANS.find((p) => p.code === "enterprise");

    expect(contador).toMatchObject({
      name: "Contador",
      monthly: 490,
      founderMonthly: 245,
      rfcs: 3,
      users: 2,
      banksPerRfc: 1,
    });
    expect(despacho).toMatchObject({
      name: "Despacho",
      monthly: 990,
      founderMonthly: 495,
      rfcs: 15,
      users: 6,
      banksPerRfc: 5,
      extraRfcMonthly: 79,
    });
    expect(pro).toMatchObject({
      name: "Despacho Pro",
      monthly: 1690,
      rfcs: 30,
      users: 15,
      banksPerRfc: null,
      customQuote: true,
    });

    expect(PILOT_TERMS.durationDays).toBe(30);
    expect(PILOT_TERMS.maxActivePilots).toBe(2);
    expect(PILOT_TERMS.autoRenew).toBe(false);
    expect(PILOT_TERMS.validatedRegime).toContain("601");
  });
});

describe("evaluarCapacidadPlan y Cláusula 12", () => {
  it("bloquea altas de RFC, usuarios y bancos al llegar al tope del plan Contador", () => {
    const evalContador = evaluarCapacidadPlan({
      planCode: "starter",
      rfcsUsados: 3,
      usuariosUsados: 2,
      bancosEnEntidadUsados: 1,
      subscriptionStatus: "active",
    });

    expect(evalContador.rfcs.excedido).toBe(true);
    expect(evalContador.usuarios.excedido).toBe(true);
    expect(evalContador.bancosPorRfc.excedido).toBe(true);
    expect(evalContador.puedeCrearRfc).toBe(false);
    expect(evalContador.puedeInvitarUsuario).toBe(false);
    expect(evalContador.puedeAgregarBanco).toBe(false);
    expect(evalContador.motivoBloqueoRfc).toContain("3 RFC");
    expect(evalContador.motivoBloqueoUsuario).toContain("2 usuario");
  });

  it("permite crecer con RFC extra en Despacho y bloquea en modo solo exportación si está suspendida", () => {
    const conExtra = evaluarCapacidadPlan({
      planCode: "despacho",
      extraRfcs: 4,
      rfcsUsados: 17,
      usuariosUsados: 4,
      bancosEnEntidadUsados: 2,
      subscriptionStatus: "active",
    });

    expect(conExtra.rfcs.limite).toBe(19);
    expect(conExtra.puedeCrearRfc).toBe(true);
    expect(conExtra.puedeInvitarUsuario).toBe(true);

    const suspendida = evaluarCapacidadPlan({
      planCode: "despacho",
      rfcsUsados: 2,
      usuariosUsados: 1,
      subscriptionStatus: "suspended",
    });

    expect(suspendida.suspendida).toBe(true);
    expect(suspendida.soloExportacion).toBe(true);
    expect(suspendida.puedeCrearRfc).toBe(false);
    expect(suspendida.puedeInvitarUsuario).toBe(false);
    expect(suspendida.motivoBloqueoRfc).toMatch(/exportar datos/i);
  });
});

describe("Regla contractual de 2 mensualidades consecutivas vencidas (Cláusula 12)", () => {
  it("requiere al menos 2 mensualidades consecutivas vencidas", () => {
    const unMes = evaluarReglaSuspensionImpago(
      [
        {
          status: "overdue",
          dueDate: "2026-11-10",
          period: "2026-11-01",
          totalCents: 99000,
          paidCents: 0,
        },
      ],
      "2026-12-24",
    );
    expect(unMes.cargosVencidos).toBe(1);
    expect(unMes.mesesConsecutivosVencidos).toBe(1);
    expect(unMes.calificaSuspensionContrato).toBe(false);

    const noConsecutivos = evaluarReglaSuspensionImpago(
      [
        {
          status: "overdue",
          dueDate: "2026-09-10",
          period: "2026-09-01",
          totalCents: 99000,
          paidCents: 0,
        },
        {
          status: "overdue",
          dueDate: "2026-11-10",
          period: "2026-11-01",
          totalCents: 99000,
          paidCents: 0,
        },
      ],
      "2026-12-24",
    );
    expect(noConsecutivos.cargosVencidos).toBe(2);
    expect(noConsecutivos.mesesConsecutivosVencidos).toBe(1);
    expect(noConsecutivos.calificaSuspensionContrato).toBe(false);

    const dosConsecutivos = evaluarReglaSuspensionImpago(
      [
        {
          status: "overdue",
          dueDate: "2026-10-10",
          period: "2026-10-01",
          totalCents: 99000,
          paidCents: 0,
        },
        {
          status: "overdue",
          dueDate: "2026-11-10",
          period: "2026-11-01",
          totalCents: 99000,
          paidCents: 0,
        },
      ],
      "2026-12-24",
    );
    expect(dosConsecutivos.cargosVencidos).toBe(2);
    expect(dosConsecutivos.mesesConsecutivosVencidos).toBe(2);
    expect(dosConsecutivos.saldoVencidoCents).toBe(198000);
    expect(dosConsecutivos.calificaSuspensionContrato).toBe(true);
  });

  it("marca calificaSuspensionContrato en la cola de cobranza SPEI", () => {
    const clientes: Cliente[] = [
      {
        id: "cli-mora",
        displayName: "Despacho Mora",
        legalName: null,
        rfc: "DMO010101AA1",
        email: "mora@ejemplo.mx",
        phone: null,
        notes: null,
        status: "active",
        createdAt: "2026-01-01T00:00:00Z",
      },
    ];
    const suscripciones: Suscripcion[] = [
      {
        id: "sub-mora",
        clientId: "cli-mora",
        planId: "plan-despacho",
        monthlyPriceCents: 99000,
        billingDay: 5,
        startDate: "2026-01-01",
        status: "active",
        discountType: "none",
        discountValue: 0,
      },
    ];
    const cargos: Cargo[] = [
      {
        id: "11111111-1111-1111-1111-111111111111",
        clientId: "cli-mora",
        subscriptionId: "sub-mora",
        planId: "plan-despacho",
        period: "2026-10-01",
        concept: "Despacho oct",
        planName: "Despacho",
        subtotalCents: 99000,
        discountType: "none",
        discountValue: 0,
        discountCents: 0,
        totalCents: 99000,
        paidCents: 0,
        dueDate: "2026-10-10",
        status: "overdue",
        notes: null,
        createdAt: "2026-10-01T00:00:00Z",
      },
      {
        id: "22222222-2222-2222-2222-222222222222",
        clientId: "cli-mora",
        subscriptionId: "sub-mora",
        planId: "plan-despacho",
        period: "2026-11-01",
        concept: "Despacho nov",
        planName: "Despacho",
        subtotalCents: 99000,
        discountType: "none",
        discountValue: 0,
        discountCents: 0,
        totalCents: 99000,
        paidCents: 0,
        dueDate: "2026-11-10",
        status: "overdue",
        notes: null,
        createdAt: "2026-11-01T00:00:00Z",
      },
    ];

    const cola = evaluarColaCobranza({
      cargos,
      clientes,
      suscripciones,
      hoy: "2026-12-24",
    });

    expect(cola).toHaveLength(2);
    expect(cola[0]?.calificaSuspensionContrato).toBe(true);
    expect(cola[0]?.mesesConsecutivosVencidos).toBe(2);
    expect(cola[0]?.etiqueta).toContain("2+ meses vencidos");
  });
});

describe("verificarSuscripcionOperativa (servidor)", () => {
  function mockClientWithRow(row: Record<string, unknown> | null): ClienteSupabase {
    return {
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: row, error: null }),
          }),
        }),
      }),
    } as unknown as ClienteSupabase;
  }

  it("bloquea con 402 cuando está suspendida o cancelada, pero deja abiertas exportaciones", async () => {
    const clientSuspended = mockClientWithRow({
      plan_code: "despacho",
      enabled: false,
      subscription_status: "suspended",
    });

    const bloqueada = await verificarSuscripcionOperativa({
      client: clientSuspended,
      organizationId: "org-1",
    });
    expect(bloqueada).toMatchObject({
      ok: false,
      status: 402,
      code: "subscription_suspended",
    });

    const exportAllowed = await verificarSuscripcionOperativa({
      client: clientSuspended,
      organizationId: "org-1",
      permitirExportacion: true,
    });
    expect(exportAllowed).toMatchObject({ ok: true });

    const clientCancelled = mockClientWithRow({
      plan_code: "despacho",
      enabled: false,
      subscription_status: "cancelled",
    });
    const cancelada = await verificarSuscripcionOperativa({
      client: clientCancelled,
      organizationId: "org-1",
    });
    expect(cancelada).toMatchObject({
      ok: false,
      status: 402,
      code: "subscription_cancelled",
    });
  });
});

describe("externalErrorReporter (Sentry DSN opcional)", () => {
  it("reporta configured: false cuando no existe SENTRY_DSN y parsea correctamente un DSN válido", () => {
    expect(estadoIntegracionExternaError({})).toEqual({ configured: false, provider: null });
    expect(parsearSentryDsn("https://sin-usuario.sentry.io/123")).toBeNull();

    const parsed = parsearSentryDsn("https://abc123def@o456.ingest.us.sentry.io/789012");
    expect(parsed).toMatchObject({
      publicKey: "abc123def",
      host: "o456.ingest.us.sentry.io",
      projectId: "789012",
      envelopeUrl: "https://o456.ingest.us.sentry.io/api/789012/envelope/",
    });
    expect(
      estadoIntegracionExternaError({
        SENTRY_DSN: "https://abc123def@o456.ingest.us.sentry.io/789012",
      }),
    ).toEqual({ configured: true, provider: "sentry" });
  });

  it("envía envelope a Sentry y redacta secretos del contexto", async () => {
    const fetchSpy = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);

    try {
      const ok = await reportarErrorExterno(
        {
          message: "Error de prueba SSR",
          route: "/api/agent",
          statusCode: 500,
          context: {
            authorization: "Bearer secret-jwt",
            ciec: "secreta-123",
            organizationId: "org-123",
          },
        },
        {
          SENTRY_DSN: "https://pub123@sentry.ejemplo.com/42",
          NODE_ENV: "test",
        },
      );

      expect(ok).toBe(true);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const [url, init] = fetchSpy.mock.calls[0]!;
      expect(url).toBe("https://sentry.ejemplo.com/api/42/envelope/");
      expect(String(init.headers["X-Sentry-Auth"])).toContain("sentry_key=pub123");
      expect(String(init.body)).toContain('"authorization":"[redacted]"');
      expect(String(init.body)).toContain('"ciec":"[redacted]"');
      expect(String(init.body)).toContain('"organizationId":"org-123"');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
