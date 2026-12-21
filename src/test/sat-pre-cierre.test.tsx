import { MemoryRouter } from "react-router-dom";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PreCierreMultiempresaPanel } from "@/kontia/components/cierre/PreCierreMultiempresaPanel";
import {
  construirCsvPreCierre,
  construirDefinicionPdfPreCierre,
} from "@/kontia/services/preCierreExport";
import type { EstadoPreCierre } from "@/kontia/services/satPreCierreService";
import {
  configurarPreCierre,
  ejecutarBarridoPreCierre,
  ejecutarTareasVencidasPreCierre,
  manejarPeticionPreCierre,
  reiniciarPreCierreParaTests,
  resolverPeriodoPreCierre,
} from "@/kontia/server/satPreCierreMonitor";

vi.mock("@/kontia/lib/supabase", () => ({
  getSupabase: () => ({
    auth: { getSession: async () => ({ data: { session: null } }) },
  }),
}));

describe("Pre-cierre automático multiempresa antes del día 17", () => {
  beforeEach(() => {
    reiniciarPreCierreParaTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    delete process.env["LOVABLE_CRON_SECRET"];
  });

  it("resuelve el período fiscal vigente y recorre el día 17 a día hábil conforme a CFF art. 12", () => {
    const dic = resolverPeriodoPreCierre("2026-12-16");
    expect(dic.periodo).toBe("2026-11");
    expect(dic.fechaLimiteDia17).toBe("2026-12-17");

    // 17 de enero de 2027 cae en domingo -> lunes 18 de enero de 2027
    const ene = resolverPeriodoPreCierre("2027-01-10");
    expect(ene.periodo).toBe("2026-12");
    expect(ene.fechaLimiteDia17).toBe("2027-01-18");
  });

  it("audita múltiples empresas antes del día 17, genera alertas, CSV/PDF y responde al cron autenticado", async () => {
    const entidades = [
      {
        id: "ent-critica",
        rfc: "CRIT010101AAA",
        legal_name: "Comercializadora Crítica SA",
        tax_regime: "601",
      },
      {
        id: "ent-atencion",
        rfc: "ATEN020202BBB",
        legal_name: "Servicios Atención SC",
        tax_regime: "612",
      },
      {
        id: "ent-lista",
        rfc: "LIST030303CCC",
        legal_name: "Consultoría Al Día SC",
        tax_regime: "626",
      },
    ];

    const cfdis = [
      {
        id: "c-1",
        uuid: "UUID-CRIT-1",
        legal_entity_id: "ent-critica",
        issuer_rfc: "PROV1",
        receiver_rfc: "CRIT010101AAA",
        payment_method: "PPD",
        payment_form: "99",
        sat_status: "vigente",
        total_amount: 11600,
      },
      {
        id: "c-2",
        uuid: "UUID-ATEN-1",
        legal_entity_id: "ent-atencion",
        issuer_rfc: "PROV2",
        receiver_rfc: "ATEN020202BBB",
        payment_method: "PUE",
        payment_form: "03",
        sat_status: "vigente",
        total_amount: 5800,
      },
      {
        id: "c-3",
        uuid: "UUID-LIST-1",
        legal_entity_id: "ent-lista",
        issuer_rfc: "PROV3",
        receiver_rfc: "LIST030303CCC",
        payment_method: "PUE",
        payment_form: "03",
        sat_status: "vigente",
        total_amount: 2320,
      },
    ];

    const conceptosSinCuenta = [{ legal_entity_id: "ent-critica", cfdi_document_id: "c-1" }];

    const polizas = [
      { legal_entity_id: "ent-critica", status: "draft" },
      { legal_entity_id: "ent-atencion", status: "posted" },
      { legal_entity_id: "ent-lista", status: "posted" },
    ];

    const bancosPendientes = [
      { legal_entity_id: "ent-critica" },
      { legal_entity_id: "ent-critica" },
    ];

    const obligaciones = [
      { legal_entity_id: "ent-critica", status: "pendiente" },
      { legal_entity_id: "ent-atencion", status: "calculada" },
      { legal_entity_id: "ent-lista", status: "presentada" },
    ];

    const mockFrom = vi.fn((table: string) => {
      if (table === "legal_entities") {
        return {
          select: () => ({
            eq: () => ({
              order: () => ({
                limit: async () => ({ data: entidades, error: null }),
              }),
            }),
          }),
        };
      }
      if (table === "cfdi_documents") {
        return {
          select: () => ({
            eq: () => ({
              gte: () => ({
                lte: async () => ({ data: cfdis, error: null }),
              }),
            }),
          }),
        };
      }
      if (table === "cfdi_conceptos") {
        return {
          select: () => ({
            eq: () => ({
              is: async () => ({ data: conceptosSinCuenta, error: null }),
            }),
          }),
        };
      }
      if (table === "journal_entries") {
        return {
          select: () => ({
            eq: () => ({
              gte: () => ({
                lte: async () => ({ data: polizas, error: null }),
              }),
            }),
          }),
        };
      }
      if (table === "bank_transactions") {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                gte: () => ({
                  lte: async () => ({ data: bancosPendientes, error: null }),
                }),
              }),
            }),
          }),
        };
      }
      if (table === "tax_obligations") {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                eq: async () => ({ data: obligaciones, error: null }),
              }),
            }),
          }),
        };
      }
      if (table === "payment_complement_documents") {
        return { select: () => ({ eq: async () => ({ data: [], error: null }) }) };
      }
      if (table === "reconciliation_matches") {
        return {
          select: () => ({
            eq: async () => ({ data: [{ id: "m-1" }], error: null }),
          }),
        };
      }
      if (table === "match_cfdi_links") {
        return {
          select: () => ({
            in: async () => ({ data: [{ cfdi_document_id: "c-1" }], error: null }),
          }),
        };
      }
      if (table === "monitoring_job_runs") {
        return { insert: vi.fn(async () => ({ error: null })) };
      }
      if (table === "sat_consulta_cache") {
        return { upsert: vi.fn(async () => ({ error: null })) };
      }
      return { select: () => ({ eq: async () => ({ data: [], error: null }) }) };
    });

    const mockRpc = vi.fn(async () => ({ data: "alert-precierre-1", error: null }));
    const mockSb = { from: mockFrom, rpc: mockRpc } as never;

    const estado = await ejecutarBarridoPreCierre({
      organizationId: "org-despacho-1",
      origen: "automatico",
      fechaCorte: "2026-12-15",
      supabaseClient: mockSb,
      supabaseAdminClient: mockSb,
    });

    const res = estado.ultimoResumen!;
    expect(res.periodo).toBe("2026-11");
    expect(res.fechaLimiteDia17).toBe("2026-12-17");
    expect(res.diasRestantesDia17).toBe(2);
    expect(res.ventanaAlertaActiva).toBe(true);
    expect(res.totalEmpresas).toBe(3);
    expect(res.empresasCriticas).toBe(2); // critica + atencion con obligacion pendiente a <=3 dias del 17
    expect(res.empresasListas).toBe(1);
    expect(res.totalCfdiSinClasificar).toBe(1);
    expect(res.totalBancoPendiente).toBe(2);
    expect(res.totalPolizasBorrador).toBe(1);
    expect(res.totalPpdSinRep).toBe(1);
    expect(res.totalObligacionesPendientes).toBe(2);
    expect(mockRpc).toHaveBeenCalledTimes(2);

    const csv = construirCsvPreCierre({
      resumen: res,
      soloPendientes: true,
      despachoNombre: "Despacho Fiscal KONTIA",
    });
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain("Comercializadora Crítica SA");
    expect(csv).not.toContain("Consultoría Al Día SC");

    const pdf = construirDefinicionPdfPreCierre({
      resumen: res,
      soloPendientes: false,
      despachoNombre: "Despacho Fiscal KONTIA",
    });
    expect(pdf.pageOrientation).toBe("landscape");
    expect(JSON.stringify(pdf)).toContain("Control de Cumplimiento Rumbo al Día 17");

    // Programador + Cron
    await configurarPreCierre({
      organizationId: "org-despacho-1",
      habilitado: true,
      intervaloHoras: 12,
      diasAnticipacionDia17: 7,
    });
    const auto = await ejecutarTareasVencidasPreCierre({
      forzarTodasActivas: true,
      supabaseAdminClient: mockSb,
    });
    expect(auto.ejecutadas).toBe(1);

    process.env["LOVABLE_CRON_SECRET"] = "cron-precierre-secret";
    const resp401 = await manejarPeticionPreCierre(
      new Request("http://localhost:3000/api/sat/pre-cierre/cron", { method: "POST" }),
    );
    expect(resp401.status).toBe(401);

    const resp200 = await manejarPeticionPreCierre(
      new Request("http://localhost:3000/api/sat/pre-cierre/cron", {
        method: "POST",
        headers: { Authorization: "Bearer cron-precierre-secret" },
      }),
    );
    expect(resp200.status).toBe(200);
  });

  it("permite programar, ejecutar y filtrar empresas rumbo al día 17 en PreCierreMultiempresaPanel", async () => {
    const estadoInicial: EstadoPreCierre = {
      ok: true,
      configuracion: {
        organizationId: "org-despacho-1",
        habilitado: false,
        intervaloHoras: 24,
        diasAnticipacionDia17: 7,
        soloAlertarEnVentanaDia17: false,
        actualizadoEn: "2026-12-16T00:00:00.000Z",
      },
      enEjecucion: false,
      ultimaEjecucionEn: null,
      proximaEjecucionEn: null,
      ultimoResumen: null,
      historial: [],
    };

    const estadoEjecutado: EstadoPreCierre = {
      ...estadoInicial,
      ultimaEjecucionEn: "2026-12-16T00:20:00.000Z",
      ultimoResumen: {
        ejecutadoEn: "2026-12-16T00:20:00.000Z",
        origen: "manual",
        duracionMs: 95,
        periodo: "2026-11",
        fechaLimiteDia17: "2026-12-17",
        diasRestantesDia17: 1,
        ventanaAlertaActiva: true,
        totalEmpresas: 2,
        empresasListas: 1,
        empresasEnCamino: 0,
        empresasAtencion: 0,
        empresasCriticas: 1,
        avanceGlobalPorcentaje: 70,
        totalCfdiSinClasificar: 4,
        totalBancoPendiente: 2,
        totalPolizasBorrador: 1,
        totalPpdSinRep: 1,
        totalObligacionesPendientes: 2,
        alertasGeneradas: 1,
        empresas: [
          {
            legalEntityId: "ent-1",
            rfc: "CRIT010101AAA",
            nombre: "Comercializadora Crítica SA",
            regimen: "601",
            cfdiTotal: 25,
            cfdiSinClasificar: 4,
            cfdisCancelados: 0,
            efectivoMayor2000: 0,
            bancoPendiente: 2,
            polizasBorrador: 1,
            polizasContabilizadas: 5,
            ppdSinRep: 1,
            obligacionesPendientes: 2,
            obligacionesTotales: 4,
            semaforo: "critico",
            puntajeListo: 40,
            bloqueos: ["4 CFDI(s) sin clasificar", "2 obligaciones sin presentar"],
            accionPrioritaria: "Clasificar 4 concepto(s) CFDI antes de calcular impuestos.",
            rutaAccion: "/facturas?entidad=ent-1",
          },
          {
            legalEntityId: "ent-2",
            rfc: "LIST030303CCC",
            nombre: "Consultoría Al Día SC",
            regimen: "626",
            cfdiTotal: 10,
            cfdiSinClasificar: 0,
            cfdisCancelados: 0,
            efectivoMayor2000: 0,
            bancoPendiente: 0,
            polizasBorrador: 0,
            polizasContabilizadas: 10,
            ppdSinRep: 0,
            obligacionesPendientes: 0,
            obligacionesTotales: 2,
            semaforo: "listo",
            puntajeListo: 100,
            bloqueos: [],
            accionPrioritaria: "Listo para presentar / cerrar período.",
            rutaAccion: "/contabilidad/cierre?tab=guiado&entidad=ent-2",
          },
        ],
      },
      historial: [],
    };

    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const target = String(url);
      if (target.includes("/api/sat/pre-cierre/status")) {
        return new Response(JSON.stringify(estadoInicial), { status: 200 });
      }
      if (target.includes("/api/sat/pre-cierre/config")) {
        return new Response(
          JSON.stringify({
            ...estadoInicial,
            configuracion: { ...estadoInicial.configuracion, habilitado: true, intervaloHoras: 12 },
          }),
          { status: 200 },
        );
      }
      if (target.includes("/api/sat/pre-cierre/run")) {
        return new Response(JSON.stringify(estadoEjecutado), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: false }), { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <MemoryRouter>
        <PreCierreMultiempresaPanel
          organizationId="org-despacho-1"
          despachoNombre="Despacho Contable KONTIA"
          periodoInicial="2026-11"
        />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole("button", { name: /Programar pre-cierre/i }));
    expect(
      await screen.findByText(/Programación de barrido multiempresa previo al día 17/i),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText(/Activar pre-cierre automático/i));
    fireEvent.change(screen.getByLabelText(/Frecuencia de pre-cierre multiempresa/i), {
      target: { value: "12" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Guardar programación/i }));
    expect(await screen.findByText(/Pre-cierre automático activado/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Ejecutar pre-cierre/i }));
    expect(await screen.findByText(/Comercializadora Crítica SA/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Listas día 17/i }));
    expect(screen.queryByText(/Comercializadora Crítica SA/i)).not.toBeInTheDocument();
    expect(screen.getByText(/Consultoría Al Día SC/i)).toBeInTheDocument();
  });
});
