import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MonitorCfdiRecibidosPanel } from "@/kontia/components/facturas/MonitorCfdiRecibidosPanel";
import {
  construirCsvMonitorCfdi,
  construirDefinicionPdfMonitorCfdi,
} from "@/kontia/services/cfdiMonitorExport";
import type { IssuedInvoice } from "@/kontia/services/issuedInvoicesView";
import type { EstadoMonitorCfdi } from "@/kontia/services/satCfdiMonitorService";
import {
  configurarMonitorCfdi,
  ejecutarBarridoMonitorCfdiRecibidos,
  ejecutarTareasVencidasMonitorCfdi,
  manejarPeticionMonitorCfdi,
  reiniciarMonitorCfdiParaTests,
} from "@/kontia/server/satCfdiMonitor";
import { evaluar69B } from "@/kontia/shared69b/listas69b";

vi.mock("@/kontia/lib/supabase", () => ({
  getSupabase: () => ({
    auth: { getSession: async () => ({ data: { session: null } }) },
  }),
}));

const facturasRecibidasSample: IssuedInvoice[] = [
  {
    id: "inv-ok-1",
    uuid: "11111111-1111-1111-1111-111111111111",
    cfdi_type: "I",
    series: "A",
    folio: "101",
    issue_date: "2026-12-05T10:00:00",
    issuer_rfc: "PROV010101AA1",
    issuer_name: "Papelería Cumplida SA",
    receiver_rfc: "EMP010101XXX",
    receiver_name: "Mi Empresa Cliente SA",
    subtotal_amount: 1000,
    iva_amount: 160,
    total_amount: 1160,
    ret_isr: null,
    ret_iva: null,
    currency: "MXN",
    payment_method: "PUE",
    payment_form: "03",
    sat_status: "vigente",
    sello_sat_status: null,
    sello_sat_reason: null,
  },
  {
    id: "inv-cancel-2",
    uuid: "22222222-2222-2222-2222-222222222222",
    cfdi_type: "I",
    series: "B",
    folio: "202",
    issue_date: "2026-12-06T12:00:00",
    issuer_rfc: "PROV020202BB2",
    issuer_name: "Servicios Cancelados SA",
    receiver_rfc: "EMP010101XXX",
    receiver_name: "Mi Empresa Cliente SA",
    subtotal_amount: 10000,
    iva_amount: 1600,
    total_amount: 11600,
    ret_isr: null,
    ret_iva: null,
    currency: "MXN",
    payment_method: "PUE",
    payment_form: "03",
    sat_status: "vigente",
    sello_sat_status: null,
    sello_sat_reason: null,
  },
  {
    id: "inv-69b-3",
    uuid: "33333333-3333-3333-3333-333333333333",
    cfdi_type: "I",
    series: "F",
    folio: "303",
    issue_date: "2026-12-07T14:00:00",
    issuer_rfc: "EFOS010101AAA",
    issuer_name: "Facturera 69B SA",
    receiver_rfc: "EMP010101XXX",
    receiver_name: "Mi Empresa Cliente SA",
    subtotal_amount: 5000,
    iva_amount: 800,
    total_amount: 5800,
    ret_isr: null,
    ret_iva: null,
    currency: "MXN",
    payment_method: "PUE",
    payment_form: "03",
    sat_status: "vigente",
    sello_sat_status: null,
    sello_sat_reason: null,
  },
  {
    id: "inv-cash-4",
    uuid: "44444444-4444-4444-4444-444444444444",
    cfdi_type: "I",
    series: "T",
    folio: "404",
    issue_date: "2026-12-08T09:00:00",
    issuer_rfc: "PROV040404DD4",
    issuer_name: "Comercial Efectivo SA",
    receiver_rfc: "EMP010101XXX",
    receiver_name: "Mi Empresa Cliente SA",
    subtotal_amount: 2500,
    iva_amount: 400,
    total_amount: 2900,
    ret_isr: null,
    ret_iva: null,
    currency: "MXN",
    payment_method: "PUE",
    payment_form: "01",
    sat_status: "vigente",
    sello_sat_status: null,
    sello_sat_reason: null,
  },
];

describe("Monitor automático SAT de CFDIs recibidos para despachos contables", () => {
  beforeEach(() => {
    reiniciarMonitorCfdiParaTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    delete process.env["LOVABLE_CRON_SECRET"];
  });

  it("detecta cancelaciones post-emisión en SAT, proveedores 69-B y efectivo > $2,000, sincroniza alertas y genera CSV/PDF", async () => {
    const mockCfdiRows = [
      {
        id: "inv-ok-1",
        uuid: "11111111-1111-1111-1111-111111111111",
        cfdi_type: "I",
        series: "A",
        folio: "101",
        issue_date: "2026-12-05",
        issuer_rfc: "PROV010101AA1",
        issuer_name: "Papelería Cumplida SA",
        receiver_rfc: "EMP010101XXX",
        subtotal_amount: 1000,
        iva_amount: 160,
        total_amount: 1160,
        currency: "MXN",
        payment_method: "PUE",
        payment_form: "03",
        sat_status: "vigente",
      },
      {
        id: "inv-cancel-2",
        uuid: "22222222-2222-2222-2222-222222222222",
        cfdi_type: "I",
        series: "B",
        folio: "202",
        issue_date: "2026-12-06",
        issuer_rfc: "PROV020202BB2",
        issuer_name: "Servicios Cancelados SA",
        receiver_rfc: "EMP010101XXX",
        subtotal_amount: 10000,
        iva_amount: 1600,
        total_amount: 11600,
        currency: "MXN",
        payment_method: "PUE",
        payment_form: "03",
        sat_status: "vigente",
      },
      {
        id: "inv-69b-3",
        uuid: "33333333-3333-3333-3333-333333333333",
        cfdi_type: "I",
        series: "F",
        folio: "303",
        issue_date: "2026-12-07",
        issuer_rfc: "EFOS010101AAA",
        issuer_name: "Facturera 69B SA",
        receiver_rfc: "EMP010101XXX",
        subtotal_amount: 5000,
        iva_amount: 800,
        total_amount: 5800,
        currency: "MXN",
        payment_method: "PUE",
        payment_form: "03",
        sat_status: "vigente",
      },
      {
        id: "inv-cash-4",
        uuid: "44444444-4444-4444-4444-444444444444",
        cfdi_type: "I",
        series: "T",
        folio: "404",
        issue_date: "2026-12-08",
        issuer_rfc: "PROV040404DD4",
        issuer_name: "Comercial Efectivo SA",
        receiver_rfc: "EMP010101XXX",
        subtotal_amount: 2500,
        iva_amount: 400,
        total_amount: 2900,
        currency: "MXN",
        payment_method: "PUE",
        payment_form: "01",
        sat_status: "vigente",
      },
    ];

    const updatesCfdi: Array<Record<string, unknown>> = [];
    const mockFromDb = vi.fn((table: string) => {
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
                  in: () => ({
                    order: () => ({
                      limit: async () => ({ data: mockCfdiRows, error: null }),
                    }),
                  }),
                }),
              }),
            }),
          }),
          update: (payload: Record<string, unknown>) => {
            updatesCfdi.push(payload);
            return {
              eq: () => ({
                eq: () => ({
                  eq: async () => ({ error: null }),
                }),
              }),
            };
          },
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

    const mockRpc = vi.fn(async () => ({ data: "alert-id", error: null }));
    const mockSb = { from: mockFromDb, rpc: mockRpc } as never;

    const csvSat = [
      '"Información actualizada al 16 de diciembre de 2026; listado público SAT.",,,,,,,,,,,,,,,,,,,',
      "Listado completo de contribuyentes (Artículo 69-B del CFF),,,,,,,,,,,,,,,,,,,",
      "No,RFC,Nombre del Contribuyente,Situación del contribuyente,Of1,F1,Of2,F2,Of3,F3,Of4,F4,Of5,F5,Of6,F6,Of7,F7,Of8,F8",
      '1,EFOS010101AAA,"FACTURERA 69B SA",Definitivo,,,,,,,,,,,500-02,01/05/2025,500-02,15/05/2025,,,,',
    ].join("\n");

    const encoder = new TextEncoder();
    const fetchSatMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).includes("Listado_Completo_69-B.csv")) {
        return new Response(encoder.encode(csvSat), { status: 200 });
      }
      const bodyStr = String(init?.body ?? "");
      const esCancelado = bodyStr.includes("22222222-2222-2222-2222-222222222222");
      const estado = esCancelado ? "Cancelado" : "Vigente";
      const efos = bodyStr.includes("33333333-3333-3333-3333-333333333333") ? "100" : "200";
      return new Response(
        `<s:Envelope><s:Body><ConsultaResponse><ConsultaResult><a:Estado>${estado}</a:Estado><a:CodigoEstatus>S</a:CodigoEstatus><a:ValidacionEFOS>${efos}</a:ValidacionEFOS></ConsultaResult></ConsultaResponse></s:Body></s:Envelope>`,
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const estado = await ejecutarBarridoMonitorCfdiRecibidos({
      organizationId: "org-1",
      legalEntityId: "ent-1",
      origen: "automatico",
      verificarSoapSat: true,
      actualizarEstadoSatDb: true,
      forzarDescargaSat: true,
      supabaseClient: mockSb,
      supabaseAdminClient: mockSb,
      fetchImpl: fetchSatMock,
    });

    const res = estado.ultimoResumen!;
    expect(res.totalEvaluados).toBe(4);
    expect(res.vigentesSinHallazgos).toBe(1);
    expect(res.canceladosEnSat).toBe(1);
    expect(res.canceladosPostEmision).toBe(1);
    expect(res.proveedores69bDefinitivos).toBe(1);
    expect(res.efectivoNoDeducible).toBe(1);
    expect(res.conHallazgos).toBe(3);
    expect(res.ivaEnRiesgoTotal).toBe(2800); // 1600 + 800 + 400
    expect(res.subtotalEnRiesgoTotal).toBe(17500); // 10000 + 5000 + 2500
    expect(updatesCfdi).toEqual([{ sat_status: "cancelled" }]);
    expect(mockRpc).toHaveBeenCalledTimes(3);

    // Exportación CSV & PDF para el cliente
    const csvCliente = construirCsvMonitorCfdi({
      resumen: res,
      soloHallazgos: true,
      empresaNombre: "Mi Empresa Cliente SA",
      empresaRfc: "EMP010101XXX",
    });
    expect(csvCliente.startsWith("\uFEFF")).toBe(true);
    expect(csvCliente).toContain("Cancelado en SAT (post-emisión)");
    expect(csvCliente).toContain("69-B Definitivo (Bloqueado)");
    expect(csvCliente).toContain("Acción recomendada para el cliente");
    expect(csvCliente).not.toContain("11111111-1111-1111-1111-111111111111");

    const pdfDef = construirDefinicionPdfMonitorCfdi({
      resumen: res,
      soloHallazgos: true,
      empresaNombre: "Mi Empresa Cliente SA",
      empresaRfc: "EMP010101XXX",
    });
    expect(pdfDef.pageOrientation).toBe("landscape");
    expect(JSON.stringify(pdfDef)).toContain("REPORTE FISCAL PARA EL CLIENTE");

    // Cron autenticado
    await configurarMonitorCfdi({
      organizationId: "org-1",
      legalEntityId: "ent-1",
      habilitado: true,
      intervaloHoras: 12,
    });
    const auto = await ejecutarTareasVencidasMonitorCfdi({
      forzarTodasActivas: true,
      supabaseAdminClient: mockSb,
      fetchImpl: fetchSatMock,
    });
    expect(auto.ejecutadas).toBe(1);

    process.env["LOVABLE_CRON_SECRET"] = "cron-cfdi-secret";
    const respNoAuth = await manejarPeticionMonitorCfdi(
      new Request("http://localhost:3000/api/sat/cfdi-monitor/cron", { method: "POST" }),
    );
    expect(respNoAuth.status).toBe(401);

    const respAuth = await manejarPeticionMonitorCfdi(
      new Request("http://localhost:3000/api/sat/cfdi-monitor/cron", {
        method: "POST",
        headers: { Authorization: "Bearer cron-cfdi-secret" },
      }),
    );
    expect(respAuth.status).toBe(200);
  });

  it("permite programar y ejecutar la auditoría SAT desde MonitorCfdiRecibidosPanel", async () => {
    const estadoInicial: EstadoMonitorCfdi = {
      ok: true,
      configuracion: {
        organizationId: "org-1",
        legalEntityId: "ent-1",
        habilitado: false,
        intervaloHoras: 24,
        verificarSoapSat: true,
        actualizarEstadoSatDb: true,
        actualizadoEn: "2026-12-16T00:00:00.000Z",
      },
      enEjecucion: false,
      ultimaEjecucionEn: null,
      proximaEjecucionEn: null,
      ultimoResumen: null,
      historial: [],
    };

    const estadoEjecutado: EstadoMonitorCfdi = {
      ...estadoInicial,
      ultimaEjecucionEn: "2026-12-16T00:10:00.000Z",
      ultimoResumen: {
        ejecutadoEn: "2026-12-16T00:10:00.000Z",
        origen: "manual",
        periodo: "2026-12",
        duracionMs: 145,
        fuenteListado69b: "sat_api_en_vivo",
        fechaActualizacionSat: "16 de diciembre de 2026",
        totalEvaluados: 4,
        vigentesSinHallazgos: 2,
        canceladosEnSat: 1,
        canceladosPostEmision: 1,
        proveedores69bDefinitivos: 1,
        proveedores69bPresuntos: 0,
        efectivoNoDeducible: 0,
        conHallazgos: 2,
        ivaEnRiesgoTotal: 2400,
        subtotalEnRiesgoTotal: 15000,
        alertasGeneradas: 2,
        hallazgos: [
          {
            id: "inv-cancel-2",
            uuid: "22222222-2222-2222-2222-222222222222",
            serieFolio: "B-202",
            issueDate: "2026-12-06",
            issuerRfc: "PROV020202BB2",
            issuerName: "Servicios Cancelados SA",
            receiverRfc: "EMP010101XXX",
            subtotalAmount: 10000,
            ivaAmount: 1600,
            totalAmount: 11600,
            currency: "MXN",
            paymentMethod: "PUE",
            paymentForm: "03",
            satStatusLocal: "vigente",
            cfdiSat: {
              uuid: "22222222-2222-2222-2222-222222222222",
              estado: "Cancelado",
              codigoEstatus: "S",
              esCancelable: "No cancelable",
              estatusCancelacion: "Cancelado sin aceptación",
              validacionEfos: "200",
              efosDetectado: false,
            },
            canceladoEnSat: true,
            canceladoPostEmision: true,
            estado69b: evaluar69B("PROV020202BB2", []),
            estatus69b: {
              codigo: "sin_registro",
              etiqueta: "Sin registro 69-B (Limpio)",
              bloqueaLote: false,
              fechaPublicacion: null,
              oficio: null,
              detalle: "Limpio",
            },
            efectivoMayor2000: false,
            severidad: "critico",
            deducibleFiscalmente: false,
            ivaEnRiesgo: 1600,
            subtotalEnRiesgo: 10000,
            hallazgos: [
              {
                codigo: "CANCELADO_EN_SAT",
                severidad: "critico",
                titulo: "Cancelado en el SAT después de su emisión",
                accionCliente: "Solicitar comprobante sustituto vigente.",
              },
            ],
            accionRecomendada: "Solicitar comprobante sustituto vigente.",
            verificadoEn: "2026-12-16T00:10:00.000Z",
          },
        ],
        resultados: [],
      },
      historial: [],
    };

    const onUpdatedSpy = vi.fn();
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const target = String(url);
      if (target.includes("/api/sat/cfdi-monitor/status")) {
        return new Response(JSON.stringify(estadoInicial), { status: 200 });
      }
      if (target.includes("/api/sat/cfdi-monitor/config")) {
        return new Response(
          JSON.stringify({
            ...estadoInicial,
            configuracion: { ...estadoInicial.configuracion, habilitado: true, intervaloHoras: 6 },
          }),
          { status: 200 },
        );
      }
      if (target.includes("/api/sat/cfdi-monitor/run")) {
        return new Response(JSON.stringify(estadoEjecutado), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: false }), { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <MonitorCfdiRecibidosPanel
        organizationId="org-1"
        legalEntityId="ent-1"
        empresaNombre="Mi Empresa Cliente SA"
        empresaRfc="EMP010101XXX"
        cfdisVisibles={facturasRecibidasSample}
        periodoFiltro="2026-12"
        onUpdated={onUpdatedSpy}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /Programar monitor/i }));
    expect(
      await screen.findByText(/Programación automática de revisión ante el SAT/i),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText(/Activar monitoreo automático/i));
    fireEvent.change(screen.getByLabelText(/Frecuencia de monitoreo CFDI SAT/i), {
      target: { value: "6" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Guardar programación/i }));
    expect(
      await screen.findByText(/Monitor automático de CFDIs recibidos activado/i),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Verificar lote en SAT/i }));
    expect(await screen.findByText(/Servicios Cancelados SA/i)).toBeInTheDocument();
    expect(screen.getByText(/Solicitar comprobante sustituto vigente/i)).toBeInTheDocument();
    await waitFor(() => {
      expect(onUpdatedSpy).toHaveBeenCalledTimes(1);
    });
  });
});
