import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MonitorRepAutomaticoPanel } from "@/kontia/components/cobranza/MonitorRepAutomaticoPanel";
import {
  construirCsvMonitorRep,
  construirDefinicionPdfMonitorRep,
} from "@/kontia/services/repMonitorExport";
import type { RenglonPpd } from "@/kontia/services/repMonitorService";
import type { EstadoMonitorRep } from "@/kontia/services/satRepMonitorService";
import {
  calcularFechaLimiteRep,
  configurarMonitorRep,
  ejecutarBarridoMonitorRep,
  ejecutarTareasVencidasMonitorRep,
  manejarPeticionMonitorRep,
  reiniciarMonitorRepParaTests,
} from "@/kontia/server/satRepMonitor";
import { evaluar69B } from "@/kontia/shared69b/listas69b";

vi.mock("@/kontia/lib/supabase", () => ({
  getSupabase: () => ({
    auth: { getSession: async () => ({ data: { session: null } }) },
  }),
}));

const renglonesSample: RenglonPpd[] = [
  {
    uuid: "11111111-1111-1111-1111-111111111111",
    fecha: "2026-11-15",
    direccion: "recibida",
    emisorRfc: "PROV010101AA1",
    receptorRfc: "EMP010101XXX",
    total: 11600,
    metodoPago: "PPD",
    estado: "pagado_sin_rep",
    dias: 25,
    fechaPago: "2026-11-18",
  },
  {
    uuid: "22222222-2222-2222-2222-222222222222",
    fecha: "2026-12-03",
    direccion: "emitida",
    emisorRfc: "EMP010101XXX",
    receptorRfc: "CLIE020202BB2",
    total: 5800,
    metodoPago: "PPD",
    estado: "pagado_sin_rep",
    dias: 7,
    fechaPago: "2026-12-08",
  },
];

describe("Monitor automático SAT de Complementos de Pago (REP 2.0)", () => {
  beforeEach(() => {
    reiniciarMonitorRepParaTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    delete process.env["LOVABLE_CRON_SECRET"];
  });

  it("calcula el plazo legal RMF día 5 del mes siguiente incluyendo cambio de año", () => {
    expect(calcularFechaLimiteRep("2026-11-18")).toBe("2026-12-05");
    expect(calcularFechaLimiteRep("2026-12-20")).toBe("2027-01-05");
    expect(calcularFechaLimiteRep(null)).toBeNull();
  });

  it("audita plazos RMF día 5, descarta cancelados en SAT, valida 69-B y exporta CSV/PDF", async () => {
    const docsPpdRows = [
      {
        id: "cfdi-rec-vencido",
        uuid: "11111111-1111-1111-1111-111111111111",
        issue_date: "2026-11-15",
        issuer_rfc: "EFOS010101AAA",
        issuer_name: "Proveedor Observado SA",
        receiver_rfc: "EMP010101XXX",
        receiver_name: "Mi Empresa Cliente SA",
        iva_amount: 1600,
        total_amount: 11600,
        payment_method: "PPD",
        sat_status: "vigente",
      },
      {
        id: "cfdi-emi-plazo",
        uuid: "22222222-2222-2222-2222-222222222222",
        issue_date: "2026-12-03",
        issuer_rfc: "EMP010101XXX",
        issuer_name: "Mi Empresa Cliente SA",
        receiver_rfc: "CLIE020202BB2",
        receiver_name: "Cliente Cumplido SA",
        iva_amount: 800,
        total_amount: 5800,
        payment_method: "PPD",
        sat_status: "vigente",
      },
      {
        id: "cfdi-cancel-sat",
        uuid: "33333333-3333-3333-3333-333333333333",
        issue_date: "2026-11-10",
        issuer_rfc: "PROV030303CC3",
        issuer_name: "Proveedor Cancelado SA",
        receiver_rfc: "EMP010101XXX",
        receiver_name: "Mi Empresa Cliente SA",
        iva_amount: 400,
        total_amount: 2900,
        payment_method: "PPD",
        sat_status: "vigente",
      },
    ];

    const mockFrom = vi.fn((table: string) => {
      if (table === "legal_entities") {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: { rfc: "EMP010101XXX" }, error: null }),
              }),
            }),
          }),
        };
      }
      if (table === "cfdi_documents") {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                eq: () => ({
                  eq: () => ({
                    neq: () => ({
                      order: () => ({
                        limit: async () => ({ data: docsPpdRows, error: null }),
                      }),
                    }),
                  }),
                }),
              }),
            }),
          }),
        };
      }
      if (table === "payment_complement_documents") {
        return {
          select: () => ({
            eq: async () => ({ data: [], error: null }),
          }),
        };
      }
      if (table === "reconciliation_matches") {
        return {
          select: () => ({
            eq: () => ({
              eq: async () => ({
                data: [
                  { id: "m-1", bank_transaction_id: "tx-1" },
                  { id: "m-2", bank_transaction_id: "tx-2" },
                  { id: "m-3", bank_transaction_id: "tx-3" },
                ],
                error: null,
              }),
            }),
          }),
        };
      }
      if (table === "match_cfdi_links") {
        return {
          select: () => ({
            in: async () => ({
              data: [
                { match_id: "m-1", cfdi_document_id: "cfdi-rec-vencido" },
                { match_id: "m-2", cfdi_document_id: "cfdi-emi-plazo" },
                { match_id: "m-3", cfdi_document_id: "cfdi-cancel-sat" },
              ],
              error: null,
            }),
          }),
        };
      }
      if (table === "bank_transactions") {
        return {
          select: () => ({
            in: async () => ({
              data: [
                { id: "tx-1", transaction_date: "2026-11-18" },
                { id: "tx-2", transaction_date: "2026-12-08" },
                { id: "tx-3", transaction_date: "2026-11-12" },
              ],
              error: null,
            }),
          }),
        };
      }
      if (table === "monitoring_job_runs") {
        return { insert: vi.fn(async () => ({ error: null })) };
      }
      if (table === "sat_consulta_cache") {
        return { upsert: vi.fn(async () => ({ error: null })) };
      }
      return {
        select: () => ({ in: async () => ({ data: [], error: null }) }),
      };
    });

    const mockRpc = vi.fn(async () => ({ data: "alerta-rep-1", error: null }));
    const mockSb = { from: mockFrom, rpc: mockRpc } as never;

    const csvSat = [
      '"Información actualizada al 16 de diciembre de 2026; listado público SAT.",,,,,,,,,,,,,,,,,,,',
      "Listado completo de contribuyentes (Artículo 69-B del CFF),,,,,,,,,,,,,,,,,,,",
      "No,RFC,Nombre del Contribuyente,Situación del contribuyente,Of1,F1,Of2,F2,Of3,F3,Of4,F4,Of5,F5,Of6,F6,Of7,F7,Of8,F8",
      '1,EFOS010101AAA,"PROVEEDOR OBSERVADO SA",Definitivo,,,,,,,,,,,500-02,01/05/2025,500-02,15/05/2025,,,,',
    ].join("\n");

    const encoder = new TextEncoder();
    const fetchSatMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).includes("Listado_Completo_69-B.csv")) {
        return new Response(encoder.encode(csvSat), { status: 200 });
      }
      const body = String(init?.body ?? "");
      const esCancelado = body.includes("33333333-3333-3333-3333-333333333333");
      const estado = esCancelado ? "Cancelado" : "Vigente";
      const efos = body.includes("11111111-1111-1111-1111-111111111111") ? "100" : "200";
      return new Response(
        `<s:Envelope><s:Body><ConsultaResponse><ConsultaResult><a:Estado>${estado}</a:Estado><a:CodigoEstatus>S</a:CodigoEstatus><a:ValidacionEFOS>${efos}</a:ValidacionEFOS></ConsultaResult></ConsultaResponse></s:Body></s:Envelope>`,
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const estado = await ejecutarBarridoMonitorRep({
      organizationId: "org-1",
      legalEntityId: "ent-1",
      origen: "automatico",
      verificarSoapSat: true,
      forzarDescargaSat: true,
      fechaCorte: "2026-12-10",
      supabaseClient: mockSb,
      supabaseAdminClient: mockSb,
      fetchImpl: fetchSatMock,
    });

    const res = estado.ultimoResumen!;
    expect(res.totalEvaluados).toBe(3);
    expect(res.vencidosDia5).toBe(1);
    expect(res.enPlazo).toBe(1);
    expect(res.canceladosEnSat).toBe(1);
    expect(res.recibidosPorSolicitar).toBe(1);
    expect(res.emitidosPorEmitir).toBe(1);
    expect(res.ivaPorAcreditarPendiente).toBe(1600);
    expect(res.ivaTrasladadoPorCausar).toBe(800);
    expect(res.contrapartes69bRiesgo).toBe(1);
    expect(mockRpc).toHaveBeenCalledTimes(3);

    const csv = construirCsvMonitorRep({
      resumen: res,
      soloPendientes: true,
      empresaNombre: "Mi Empresa Cliente SA",
      empresaRfc: "EMP010101XXX",
    });
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain("Vencido (RMF día 5)");
    expect(csv).toContain("Cancelado en SAT");
    expect(csv).toContain("69-B Definitivo (Bloqueado)");

    const pdfDef = construirDefinicionPdfMonitorRep({
      resumen: res,
      soloPendientes: true,
      empresaNombre: "Mi Empresa Cliente SA",
      empresaRfc: "EMP010101XXX",
    });
    expect(pdfDef.pageOrientation).toBe("landscape");
    const pdfStr = JSON.stringify(pdfDef);
    expect(pdfStr).toContain("REPs por solicitar a proveedores");
    expect(pdfStr).toContain("REPs 2.0 por emitir del cliente");

    // Programador y cron autenticado
    await configurarMonitorRep({
      organizationId: "org-1",
      legalEntityId: "ent-1",
      habilitado: true,
      intervaloHoras: 12,
    });
    const auto = await ejecutarTareasVencidasMonitorRep({
      forzarTodasActivas: true,
      supabaseAdminClient: mockSb,
      fetchImpl: fetchSatMock,
    });
    expect(auto.ejecutadas).toBe(1);

    process.env["LOVABLE_CRON_SECRET"] = "cron-rep-secret";
    const respNoAuth = await manejarPeticionMonitorRep(
      new Request("http://localhost:3000/api/sat/rep-monitor/cron", { method: "POST" }),
    );
    expect(respNoAuth.status).toBe(401);

    const respAuth = await manejarPeticionMonitorRep(
      new Request("http://localhost:3000/api/sat/rep-monitor/cron", {
        method: "POST",
        headers: { Authorization: "Bearer cron-rep-secret" },
      }),
    );
    expect(respAuth.status).toBe(200);
  });

  it("permite programar, ejecutar y filtrar REPs en MonitorRepAutomaticoPanel", async () => {
    const estadoInicial: EstadoMonitorRep = {
      ok: true,
      configuracion: {
        organizationId: "org-1",
        legalEntityId: "ent-1",
        habilitado: false,
        intervaloHoras: 24,
        verificarSoapSat: true,
        actualizadoEn: "2026-12-16T00:00:00.000Z",
      },
      enEjecucion: false,
      ultimaEjecucionEn: null,
      proximaEjecucionEn: null,
      ultimoResumen: null,
      historial: [],
    };

    const estadoEjecutado: EstadoMonitorRep = {
      ...estadoInicial,
      ultimaEjecucionEn: "2026-12-16T00:15:00.000Z",
      ultimoResumen: {
        ejecutadoEn: "2026-12-16T00:15:00.000Z",
        origen: "manual",
        duracionMs: 120,
        fuenteListado69b: "sat_api_en_vivo",
        totalEvaluados: 2,
        pagadosSinRepTotal: 2,
        vencidosDia5: 1,
        enPlazo: 1,
        canceladosEnSat: 0,
        recibidosPorSolicitar: 1,
        emitidosPorEmitir: 1,
        ivaPorAcreditarPendiente: 1600,
        ivaTrasladadoPorCausar: 800,
        contrapartes69bRiesgo: 0,
        alertasGeneradas: 2,
        pendientes: [
          {
            uuid: "11111111-1111-1111-1111-111111111111",
            fechaEmision: "2026-11-15",
            fechaPago: "2026-11-18",
            fechaLimiteRep: "2026-12-05",
            plazoVencido: true,
            diasDesdePago: 28,
            direccion: "recibida",
            emisorRfc: "PROV010101AA1",
            emisorNombre: "Proveedor Cumplido SA",
            receptorRfc: "EMP010101XXX",
            receptorNombre: "Mi Empresa Cliente SA",
            contraparteRfc: "PROV010101AA1",
            contraparteNombre: "Proveedor Cumplido SA",
            total: 11600,
            ivaEstimado: 1600,
            estadoEvaluado: "pagado_sin_rep_vencido",
            cfdiSat: {
              uuid: "11111111-1111-1111-1111-111111111111",
              estado: "Vigente",
              codigoEstatus: "S",
              esCancelable: "Cancelable con aceptación",
              estatusCancelacion: "",
              validacionEfos: "200",
              efosDetectado: false,
            },
            canceladoEnSat: false,
            estado69b: evaluar69B("PROV010101AA1", []),
            estatus69b: {
              codigo: "sin_registro",
              etiqueta: "Sin registro 69-B (Limpio)",
              bloqueaLote: false,
              fechaPublicacion: null,
              oficio: null,
              detalle: "Limpio",
            },
            accionRecomendada:
              "Plazo RMF vencido (2026-12-05). Solicitar de inmediato el REP al proveedor.",
            verificadoEn: "2026-12-16T00:15:00.000Z",
          },
          {
            uuid: "22222222-2222-2222-2222-222222222222",
            fechaEmision: "2026-12-03",
            fechaPago: "2026-12-08",
            fechaLimiteRep: "2027-01-05",
            plazoVencido: false,
            diasDesdePago: 8,
            direccion: "emitida",
            emisorRfc: "EMP010101XXX",
            emisorNombre: "Mi Empresa Cliente SA",
            receptorRfc: "CLIE020202BB2",
            receptorNombre: "Cliente Nacional SA",
            contraparteRfc: "CLIE020202BB2",
            contraparteNombre: "Cliente Nacional SA",
            total: 5800,
            ivaEstimado: 800,
            estadoEvaluado: "pagado_sin_rep_en_plazo",
            cfdiSat: {
              uuid: "22222222-2222-2222-2222-222222222222",
              estado: "Vigente",
              codigoEstatus: "S",
              esCancelable: "Cancelable sin aceptación",
              estatusCancelacion: "",
              validacionEfos: "200",
              efosDetectado: false,
            },
            canceladoEnSat: false,
            estado69b: evaluar69B("CLIE020202BB2", []),
            estatus69b: {
              codigo: "sin_registro",
              etiqueta: "Sin registro 69-B (Limpio)",
              bloqueaLote: false,
              fechaPublicacion: null,
              oficio: null,
              detalle: "Limpio",
            },
            accionRecomendada: "Emitir REP 2.0 pendiente a más tardar el 2027-01-05.",
            verificadoEn: "2026-12-16T00:15:00.000Z",
          },
        ],
        resultados: [],
      },
      historial: [],
    };
    estadoEjecutado.ultimoResumen!.resultados = [...estadoEjecutado.ultimoResumen!.pendientes];

    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const target = String(url);
      if (target.includes("/api/sat/rep-monitor/status")) {
        return new Response(JSON.stringify(estadoInicial), { status: 200 });
      }
      if (target.includes("/api/sat/rep-monitor/config")) {
        return new Response(
          JSON.stringify({
            ...estadoInicial,
            configuracion: { ...estadoInicial.configuracion, habilitado: true, intervaloHoras: 12 },
          }),
          { status: 200 },
        );
      }
      if (target.includes("/api/sat/rep-monitor/run")) {
        return new Response(JSON.stringify(estadoEjecutado), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: false }), { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <MonitorRepAutomaticoPanel
        organizationId="org-1"
        legalEntityId="ent-1"
        empresaNombre="Mi Empresa Cliente SA"
        empresaRfc="EMP010101XXX"
        renglones={renglonesSample}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /Programar monitor REP/i }));
    expect(
      await screen.findByText(/Programación automática de vigilancia REP/i),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText(/Activar monitoreo automático/i));
    fireEvent.change(screen.getByLabelText(/Frecuencia de monitoreo REP SAT/i), {
      target: { value: "12" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Guardar programación/i }));
    expect(await screen.findByText(/Monitor automático de REPs activado/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Verificar REPs en SAT/i }));
    expect(await screen.findByText(/Proveedor Cumplido SA/i)).toBeInTheDocument();
    expect(screen.getByText(/Cliente Nacional SA/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Emitidos por emitir/i }));
    expect(screen.queryByText(/Proveedor Cumplido SA/i)).not.toBeInTheDocument();
    expect(screen.getByText(/Cliente Nacional SA/i)).toBeInTheDocument();
  });
});
