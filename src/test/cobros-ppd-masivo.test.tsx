import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConfirmacionMasivaCobrosPpdPanel } from "@/kontia/components/cobranza/ConfirmacionMasivaCobrosPpdPanel";
import {
  construirCsvCobrosPpd,
  construirDefinicionPdfCobrosPpd,
  itemsExportacionDesdeEvaluados,
} from "@/kontia/services/cobrosPpdExport";
import {
  confirmarCobrosPpdMasivo,
  evaluarCobroPpdSinRep,
  evaluarLoteCobrosPpdSinRep,
  obtenerEstatus69B,
  type CobroPpdMasivoInput,
} from "@/kontia/services/cobrosPpdMasivo";
import {
  aplicarVerificacionSatALote,
  type RespuestaVerificacionSat,
  type VerificacionSatContribuyente,
} from "@/kontia/services/satVerificacionService";
import {
  construirSoapConsultaCfdi,
  ejecutarVerificacionContribuyentesSat,
  parsearCsv69bSat,
  parsearRespuestaSoapCfdi,
  validarEstructuraRfcSat,
} from "@/kontia/server/satContribuyenteApi";
import {
  configurarProgramador69b,
  ejecutarBarridoClientes69b,
  ejecutarTareasVencidas69b,
  manejarPeticionProgramador69b,
  recolectarClientesActivos,
  reiniciarEstadoProgramador69bParaTests,
} from "@/kontia/server/sat69bScheduler";
import type { EstadoProgramador69b } from "@/kontia/services/satSchedulerService";
import { evaluar69B } from "@/kontia/shared69b/listas69b";

const mocks = vi.hoisted(() => ({
  confirmarCobro: vi.fn(async (_id: string) => undefined),
  solicitarExcepcion: vi.fn(async () => ({ id: "exc-1" })),
  autorizarExcepcion: vi.fn(async () => undefined),
  generarPolizaAnticipo: vi.fn(async () => ({ creada: true })),
  confirmedIds: new Set<string>(),
}));

vi.mock("@/kontia/services/paymentCollectionsService", () => ({
  confirmarCobro: mocks.confirmarCobro,
  solicitarExcepcion: mocks.solicitarExcepcion,
  autorizarExcepcion: mocks.autorizarExcepcion,
}));

vi.mock("@/kontia/services/advanceAccountingService", () => ({
  generarPolizaAnticipo: mocks.generarPolizaAnticipo,
}));

vi.mock("@/kontia/lib/supabase", () => {
  const cobrosSeed = [
    {
      id: "col-ok-1",
      collection_number: "COB-PPD-001",
      customer_rfc: "CLI010101AA1",
      customer_name: "Cliente Cumplido SA",
      collection_date: "2026-12-10",
      amount_cents: 500000,
      currency: "MXN",
      payment_form: "03",
      reference: "SPEI-1001",
      application_status: "draft",
      fiscal_status: "draft",
      conciliation_status: "pending",
    },
    {
      id: "col-cash-2",
      collection_number: "COB-PPD-002",
      customer_rfc: "CLI020202BB2",
      customer_name: "Comercial Efectivo SA",
      collection_date: "2026-12-11",
      amount_cents: 250000,
      currency: "MXN",
      payment_form: "01",
      reference: "EFEC-2500",
      application_status: "draft",
      fiscal_status: "draft",
      conciliation_status: "pending",
    },
    {
      id: "col-69b-3",
      collection_number: "COB-PPD-003",
      customer_rfc: "EFOS010101AAA",
      customer_name: "Facturera 69B SA",
      collection_date: "2026-12-12",
      amount_cents: 800000,
      currency: "MXN",
      payment_form: "03",
      reference: "SPEI-9999",
      application_status: "draft",
      fiscal_status: "draft",
      conciliation_status: "pending",
    },
    {
      id: "col-nobank-4",
      collection_number: "COB-PPD-004",
      customer_rfc: "DESV010101CCC",
      customer_name: "Desvirtuado Sin Banco SA",
      collection_date: "2026-12-13",
      amount_cents: 180000,
      currency: "MXN",
      payment_form: "01",
      reference: "EFEC-1800",
      application_status: "draft",
      fiscal_status: "draft",
      conciliation_status: "pending",
    },
  ];

  const from = vi.fn((table: string) => {
    if (table === "payment_collections") {
      return {
        select: () => ({
          eq: () => ({
            eq: () => ({
              eq: () => ({
                eq: () => ({
                  order: () => ({
                    limit: async () => ({
                      data: cobrosSeed.filter((c) => !mocks.confirmedIds.has(c.id)),
                      error: null,
                    }),
                  }),
                }),
              }),
            }),
          }),
        }),
      };
    }

    if (table === "payment_collection_bank_links") {
      return {
        select: () => ({
          in: () => ({
            eq: () => ({
              eq: async () => ({
                data: [
                  { collection_id: "col-ok-1" },
                  { collection_id: "col-cash-2" },
                  { collection_id: "col-69b-3" },
                ],
                error: null,
              }),
            }),
          }),
        }),
      };
    }

    if (table === "payment_exceptions") {
      return {
        select: () => ({
          in: () => ({
            eq: () => ({
              eq: async () => ({ data: [], error: null }),
            }),
          }),
        }),
      };
    }

    if (table === "payment_applications") {
      return {
        select: () => ({
          in: async () => ({
            data: [
              { collection_id: "col-ok-1", payment_complement_document_id: null },
              { collection_id: "col-cash-2", payment_complement_document_id: null },
              { collection_id: "col-69b-3", payment_complement_document_id: null },
              { collection_id: "col-nobank-4", payment_complement_document_id: null },
            ],
            error: null,
          }),
        }),
      };
    }

    if (table === "payment_complement_references") {
      return {
        select: () => ({
          in: () => ({
            eq: async () => ({ data: [], error: null }),
          }),
        }),
      };
    }

    if (table === "sat_listas_69b") {
      return {
        select: () => ({
          in: async (_col: string, rfcs: string[]) => {
            const filas = [];
            if (rfcs.includes("EFOS010101AAA")) {
              filas.push({
                rfc: "EFOS010101AAA",
                nombre_contribuyente: "Facturera 69B SA",
                lista_type: "definitivo",
                fecha_publicacion: "2026-06-01",
                oficio_global: "500-05-2026-01",
              });
            }
            if (rfcs.includes("DESV010101CCC")) {
              filas.push({
                rfc: "DESV010101CCC",
                nombre_contribuyente: "Desvirtuado Sin Banco SA",
                lista_type: "desvirtuado",
                fecha_publicacion: "2026-07-01",
                oficio_global: "500-05-2026-02",
              });
            }
            return { data: filas, error: null };
          },
        }),
      };
    }

    return {
      select: () => ({
        in: async () => ({ data: [], error: null }),
      }),
    };
  });

  const sb = { from };
  return {
    supabase: sb,
    getSupabase: () => sb,
  };
});

function baseCobro(overrides: Partial<CobroPpdMasivoInput> = {}): CobroPpdMasivoInput {
  return {
    id: "c-1",
    collectionNumber: "COB-001",
    customerRfc: "CLI010101AA1",
    customerName: "Cliente Base SA",
    collectionDate: "2026-12-10",
    amountCents: 150000,
    currency: "MXN",
    paymentForm: "03",
    reference: "SPEI-1",
    applicationStatus: "draft",
    fiscalStatus: "draft",
    conciliationStatus: "pending",
    tieneRep: false,
    tieneBanco: true,
    tieneExcepcionBanco: false,
    estado69b: null,
    facturasCount: 1,
    ...overrides,
  };
}

describe("Confirmación masiva de cobros PPD sin REP con filtros automáticos", () => {
  beforeEach(() => {
    mocks.confirmedIds.clear();
    mocks.confirmarCobro.mockClear();
    mocks.solicitarExcepcion.mockClear();
    mocks.autorizarExcepcion.mockClear();
    mocks.generarPolizaAnticipo.mockClear();
    reiniciarEstadoProgramador69bParaTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    delete process.env["LOVABLE_CRON_SECRET"];
  });

  it("valida correctamente tope de $2,000 en efectivo, listas 69-B (sin falsos positivos por desvirtuado) y REP existente", () => {
    const efectivoExacto = evaluarCobroPpdSinRep(
      baseCobro({ id: "c-2000", paymentForm: "01", amountCents: 200000 }),
    );
    expect(efectivoExacto.elegible).toBe(true);
    expect(efectivoExacto.bloqueadoEfectivo).toBe(false);

    const efectivoExcedido = evaluarCobroPpdSinRep(
      baseCobro({ id: "c-2001", paymentForm: "01", amountCents: 200100 }),
    );
    expect(efectivoExcedido.elegible).toBe(false);
    expect(efectivoExcedido.bloqueadoEfectivo).toBe(true);
    expect(efectivoExcedido.motivosBloqueo[0]?.codigo).toBe("EFECTIVO_MAYOR_2000");

    const r69bDef = evaluarCobroPpdSinRep(
      baseCobro({
        id: "c-69b",
        estado69b: evaluar69B("EFOS010101AAA", [
          {
            rfc: "EFOS010101AAA",
            nombre: "Facturera",
            situacion: "definitivo",
            situacionOriginal: "Definitivo",
            fechaPublicacion: "2026-06-01",
            oficio: "500-01",
          },
        ]),
      }),
    );
    expect(r69bDef.elegible).toBe(false);
    expect(r69bDef.bloqueado69b).toBe(true);
    expect(r69bDef.motivosBloqueo[0]?.codigo).toBe("LISTA_69B_DEFINITIVO");

    const r69bDesv = evaluarCobroPpdSinRep(
      baseCobro({
        id: "c-desv",
        estado69b: evaluar69B("DESV010101CCC", [
          {
            rfc: "DESV010101CCC",
            nombre: "Desvirtuado",
            situacion: "desvirtuado",
            situacionOriginal: "Desvirtuado",
            fechaPublicacion: "2026-07-01",
            oficio: "500-02",
          },
        ]),
      }),
    );
    expect(r69bDesv.elegible).toBe(true);
    expect(r69bDesv.bloqueado69b).toBe(false);

    const conRep = evaluarCobroPpdSinRep(baseCobro({ id: "c-rep", tieneRep: true }));
    expect(conRep.elegible).toBe(false);
    expect(conRep.elegibleConExcepcionBanco).toBe(false);
  });

  it("nunca confirma items bloqueados por efectivo > $2,000 o 69-B aunque se envíen al confirmador", async () => {
    const lote = evaluarLoteCobrosPpdSinRep([
      baseCobro({ id: "ok-1", collectionNumber: "COB-1" }),
      baseCobro({
        id: "cash-2",
        collectionNumber: "COB-2",
        paymentForm: "01",
        amountCents: 300000,
      }),
      baseCobro({
        id: "efos-3",
        collectionNumber: "COB-3",
        estado69b: evaluar69B("EFOS010101AAA", [
          {
            rfc: "EFOS010101AAA",
            nombre: "EFOS",
            situacion: "presunto",
            situacionOriginal: "Presunto",
            fechaPublicacion: "2026-05-01",
            oficio: "500-03",
          },
        ]),
      }),
      baseCobro({ id: "nobank-4", collectionNumber: "COB-4", tieneBanco: false }),
    ]);

    const res = await confirmarCobrosPpdMasivo({
      items: lote.todos,
      organizationId: "org-1",
      legalEntityId: "ent-1",
      autorizarSinBanco: false,
    });

    expect(res.confirmados).toBe(1);
    expect(res.omitidos).toBe(3);
    expect(mocks.confirmarCobro).toHaveBeenCalledTimes(1);
    expect(mocks.confirmarCobro).toHaveBeenCalledWith("ok-1");
  });

  it("renderiza filtros automáticos en el panel, bloquea efectivo > $2,000 y 69-B, y confirma el lote elegible", async () => {
    mocks.confirmarCobro.mockImplementation(async (id: string) => {
      mocks.confirmedIds.add(id);
    });

    render(
      <MemoryRouter>
        <ConfirmacionMasivaCobrosPpdPanel organizationId="org-1" legalEntityId="ent-1" />
      </MemoryRouter>,
    );

    expect(await screen.findByText("COB-PPD-001")).toBeInTheDocument();
    expect(screen.getByText("COB-PPD-002")).toBeInTheDocument();
    expect(screen.getByText("COB-PPD-003")).toBeInTheDocument();
    expect(screen.getByText("COB-PPD-004")).toBeInTheDocument();

    // Solo COB-PPD-001 tiene banco y pasa filtros automáticos por defecto.
    expect(screen.getByLabelText("Seleccionar cobro COB-PPD-001")).toBeChecked();
    expect(screen.queryByLabelText("Seleccionar cobro COB-PPD-002")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Bloqueado COB-PPD-002")).toBeInTheDocument();
    expect(screen.queryByLabelText("Seleccionar cobro COB-PPD-003")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Bloqueado COB-PPD-003")).toBeInTheDocument();

    // Probar filtro automático "Efectivo > $2,000 (1)"
    fireEvent.click(screen.getByRole("button", { name: /Efectivo > \$2,000 \(1\)/i }));
    expect(screen.getByText("COB-PPD-002")).toBeInTheDocument();
    expect(screen.queryByText("COB-PPD-001")).not.toBeInTheDocument();

    // Probar filtro automático "69-B SAT (1)"
    fireEvent.click(screen.getByRole("button", { name: /69-B SAT \(1\)/i }));
    expect(screen.getByText("COB-PPD-003")).toBeInTheDocument();
    expect(screen.queryByText("COB-PPD-002")).not.toBeInTheDocument();

    // Volver a Todos y confirmar el elegible (COB-PPD-001)
    fireEvent.click(screen.getByRole("button", { name: /^Todos \(4\)$/i }));
    fireEvent.click(screen.getByRole("button", { name: /Confirmar 1 cobro\(s\)/i }));

    await waitFor(() => {
      expect(mocks.confirmarCobro).toHaveBeenCalledWith("col-ok-1");
    });
    expect(
      await screen.findByText(/1 cobro\(s\) PPD sin REP confirmado\(s\)/i),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Exportar resultados CSV/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Dictamen PDF del lote/i })).toBeInTheDocument();
  });

  it("resuelve estatus explícito Art. 69-B SAT y genera CSV UTF-8 con BOM y documento PDF moderno", async () => {
    expect(obtenerEstatus69B(null).codigo).toBe("sin_registro");
    expect(obtenerEstatus69B(null).etiqueta).toBe("Sin registro 69-B (Limpio)");

    const presunto = evaluar69B("EFOS010101AAA", [
      {
        rfc: "EFOS010101AAA",
        nombre: "EFOS Presunto",
        situacion: "presunto",
        situacionOriginal: "Presunto",
        fechaPublicacion: "2026-05-15",
        oficio: "500-05-2026-99",
      },
    ]);
    const stPresunto = obtenerEstatus69B(presunto);
    expect(stPresunto.codigo).toBe("presunto");
    expect(stPresunto.etiqueta).toBe("69-B Presunto (Bloqueado)");
    expect(stPresunto.fechaPublicacion).toBe("2026-05-15");
    expect(stPresunto.oficio).toBe("500-05-2026-99");

    const sentencia = evaluar69B("SENT010101BBB", [
      {
        rfc: "SENT010101BBB",
        nombre: "Sentencia Favorable",
        situacion: "sentencia_favorable",
        situacionOriginal: "Sentencia favorable",
        fechaPublicacion: "2026-04-01",
        oficio: "500-05-2026-10",
      },
    ]);
    expect(obtenerEstatus69B(sentencia).codigo).toBe("sentencia_favorable");
    expect(obtenerEstatus69B(sentencia).etiqueta).toBe("69-B Sentencia favorable (Limpio)");

    const lote = evaluarLoteCobrosPpdSinRep([
      baseCobro({ id: "ok-1", collectionNumber: "COB-OK-1" }),
      baseCobro({
        id: "efos-2",
        collectionNumber: "COB-EFOS-2",
        customerRfc: "EFOS010101AAA",
        estado69b: presunto,
      }),
    ]);

    const ejecucion = await confirmarCobrosPpdMasivo({
      items: lote.todos,
      organizationId: "org-1",
      legalEntityId: "ent-1",
    });

    const csv = construirCsvCobrosPpd({
      items: ejecucion.detalles,
      empresaNombre: "Empresa Demo SA de CV",
      empresaRfc: "EDE010101AAA",
      resumenEjecucion: ejecucion,
      generadoEn: "2026-12-15T12:00:00.000Z",
    });

    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain("Estatus Art. 69-B SAT");
    expect(csv).toContain("Fecha publicación 69-B");
    expect(csv).toContain("Sin registro 69-B (Limpio)");
    expect(csv).toContain("69-B Presunto (Bloqueado)");
    expect(csv).toContain("500-05-2026-99");
    expect(csv).toContain("Confirmado en lote");
    expect(csv).toContain("Omitido por filtros automáticos");

    const pdfDef = construirDefinicionPdfCobrosPpd({
      items: itemsExportacionDesdeEvaluados(lote.todos),
      empresaNombre: "Empresa Demo SA de CV",
      empresaRfc: "EDE010101AAA",
      filtroAplicado: "Todos los cobros",
      generadoEn: "2026-12-15T12:00:00.000Z",
    });
    expect(pdfDef.pageOrientation).toBe("landscape");
    const json = JSON.stringify(pdfDef);
    expect(json).toContain("#173b52");
    expect(json).toContain("#a9d8d0");
    expect(json).toContain("Estatus Art. 69-B SAT");
    expect(json).toContain("69-B Presunto (Bloqueado)");
    expect(json).toContain("Pub. 2026-05-15 · Of. 500-05-2026-99");
  });

  it("muestra columna Estatus Art. 69-B SAT y descarga archivo CSV desde el panel", async () => {
    const createObjectUrlSpy = vi.fn(() => "blob:mock-csv");
    const revokeObjectUrlSpy = vi.fn();
    vi.stubGlobal("URL", {
      ...URL,
      createObjectURL: createObjectUrlSpy,
      revokeObjectURL: revokeObjectUrlSpy,
    });
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    render(
      <MemoryRouter>
        <ConfirmacionMasivaCobrosPpdPanel
          organizationId="org-1"
          legalEntityId="ent-1"
          empresaNombre="Empresa Demo SA"
          empresaRfc="EDE010101AAA"
        />
      </MemoryRouter>,
    );

    expect(await screen.findByText("Estatus Art. 69-B SAT")).toBeInTheDocument();
    expect(screen.getAllByText("Sin registro 69-B (Limpio)").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("69-B Definitivo (Bloqueado)")).toBeInTheDocument();
    expect(screen.getByText("69-B Desvirtuado (Limpio)")).toBeInTheDocument();

    const btnCsv = screen.getByRole("button", { name: /Exportar CSV/i });
    const btnPdf = screen.getByRole("button", { name: /Documento PDF/i });
    expect(btnCsv).toBeEnabled();
    expect(btnPdf).toBeEnabled();

    fireEvent.click(btnCsv);
    expect(createObjectUrlSpy).toHaveBeenCalledTimes(1);
    expect(clickSpy).toHaveBeenCalledTimes(1);
  });

  it("valida RFC, parsea CSV 69-B oficial y SOAP ConsultaCFDI del SAT en el servidor", async () => {
    expect(validarEstructuraRfcSat("EDE010101AAA")).toMatchObject({
      valida: true,
      tipoPersona: "persona_moral",
    });
    expect(validarEstructuraRfcSat("GODE561231GR8")).toMatchObject({
      valida: true,
      tipoPersona: "persona_fisica",
    });
    expect(validarEstructuraRfcSat("XAXX010101000")).toMatchObject({
      valida: true,
      tipoPersona: "generico",
    });
    expect(validarEstructuraRfcSat("RFC-MAL")).toMatchObject({
      valida: false,
      tipoPersona: "invalido",
    });

    const csvMuestra = [
      '"Información actualizada al 15 de diciembre de 2026; listado público SAT.",,,,,,,,,,,,,,,,,,,',
      "Listado completo de contribuyentes (Artículo 69-B del CFF),,,,,,,,,,,,,,,,,,,",
      "No,RFC,Nombre del Contribuyente,Situación del contribuyente,Of1,F1,Of2,F2,Of3,F3,Of4,F4,Of5,F5,Of6,F6,Of7,F7,Of8,F8",
      '1,EFOS010101AAA,"FACTURERA DEMO, S.A. DE C.V.",Definitivo,500-01,01/02/2025,500-01,10/02/2025,,,,,500-02,01/05/2025,500-02,15/05/2025,,,,',
    ].join("\n");

    const indice = parsearCsv69bSat(csvMuestra);
    expect(indice.fechaActualizacionSat).toBe("15 de diciembre de 2026");
    expect(indice.totalRegistros).toBe(1);
    expect(indice.porRfc.get("EFOS010101AAA")?.filas[0]).toMatchObject({
      situacion: "definitivo",
      fechaPublicacion: "2025-05-15",
      oficio: "500-02",
    });

    const soapBody = construirSoapConsultaCfdi({
      emisorRfc: "EDE010101AAA",
      receptorRfc: "CLI010101AA1",
      total: "1160.00",
      uuid: "12345678-1234-1234-1234-123456789012",
    });
    expect(soapBody).toContain("?re=EDE010101AAA&rr=CLI010101AA1&tt=1160.00");

    const cfdiRes = parsearRespuestaSoapCfdi(
      "12345678-1234-1234-1234-123456789012",
      `<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><ConsultaResponse><ConsultaResult><a:CodigoEstatus>S - Comprobante obtenido satisfactoriamente.</a:CodigoEstatus><a:Estado>Vigente</a:Estado><a:EsCancelable>Cancelable con aceptación</a:EsCancelable><a:EstatusCancelacion/><a:ValidacionEFOS>200</a:ValidacionEFOS></ConsultaResult></ConsultaResponse></s:Body></s:Envelope>`,
    );
    expect(cfdiRes.estado).toBe("Vigente");
    expect(cfdiRes.validacionEfos).toBe("200");
    expect(cfdiRes.efosDetectado).toBe(false);

    const encoder = new TextEncoder();
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const s = String(url);
      if (s.includes("Listado_Completo_69-B.csv")) {
        return new Response(encoder.encode(csvMuestra), { status: 200 });
      }
      return new Response(
        `<s:Envelope><s:Body><ConsultaResponse><ConsultaResult><a:Estado>Vigente</a:Estado><a:CodigoEstatus>S</a:CodigoEstatus><a:ValidacionEFOS>100</a:ValidacionEFOS></ConsultaResult></ConsultaResponse></s:Body></s:Envelope>`,
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const verificacion = await ejecutarVerificacionContribuyentesSat({
      forzarActualizacion: true,
      fetchImpl: fetchMock,
      contribuyentes: [
        {
          rfc: "EFOS010101AAA",
          collectionId: "col-69b-3",
          cfdi: {
            emisorRfc: "EDE010101AAA",
            receptorRfc: "EFOS010101AAA",
            total: "8000.00",
            uuid: "12345678-1234-1234-1234-123456789012",
          },
        },
        { rfc: "CLI010101AA1", collectionId: "col-ok-1" },
      ],
    });

    expect(verificacion.ok).toBe(true);
    expect(verificacion.resultados[0]).toMatchObject({
      rfc: "EFOS010101AAA",
      semaforoFiscal: "bloqueado",
      fuente: "sat_api_en_vivo",
    });
    expect(verificacion.resultados[0]?.cfdiSat?.efosDetectado).toBe(true);
    expect(verificacion.resultados[1]).toMatchObject({
      rfc: "CLI010101AA1",
      semaforoFiscal: "cumple",
    });

    // Re-evaluación de lote al detectar nuevo Definitivo desde API SAT
    const loteOriginal = evaluarLoteCobrosPpdSinRep([
      baseCobro({ id: "col-x", customerRfc: "CLI010101AA1" }),
    ]);
    expect(loteOriginal.elegibles.length).toBe(1);

    const hallazgoDef: VerificacionSatContribuyente = {
      ...verificacion.resultados[0]!,
      collectionId: "col-x",
      rfc: "CLI010101AA1",
    };
    const loteReevaluado = aplicarVerificacionSatALote(loteOriginal, [hallazgoDef]);
    expect(loteReevaluado.elegibles.length).toBe(0);
    expect(loteReevaluado.bloqueados69b.length).toBe(1);
  });

  it("permite verificación interactiva vía API del SAT por consulta directa de RFC y por fila en el panel", async () => {
    const mockRespuestaDirecta: RespuestaVerificacionSat = {
      ok: true,
      resultados: [
        {
          rfc: "SAT990101XX1",
          razonSocialSat: "CONTRIBUYENTE CONSULTA SAT SA",
          tipoPersona: "persona_moral",
          estructuraRfcValida: true,
          detalleEstructura: "Estructura RFC válida (Persona Moral · 12 caracteres).",
          estado69b: evaluar69B("SAT990101XX1", [
            {
              rfc: "SAT990101XX1",
              nombre: "CONTRIBUYENTE CONSULTA SAT SA",
              situacion: "presunto",
              situacionOriginal: "Presunto",
              fechaPublicacion: "2026-11-01",
              oficio: "500-05-2026-88",
            },
          ]),
          estatus69b: {
            codigo: "presunto",
            etiqueta: "69-B Presunto (Bloqueado)",
            bloqueaLote: true,
            fechaPublicacion: "2026-11-01",
            oficio: "500-05-2026-88",
            detalle: "En listado de presuntos.",
          },
          cfdiSat: null,
          semaforoFiscal: "precaucion",
          resumenFiscal: "Contribuyente en listado PRESUNTO del Art. 69-B del SAT.",
          fuente: "sat_api_en_vivo",
          fechaActualizacionSat: "15 de diciembre de 2026",
          verificadoEn: "2026-12-15T20:00:00.000Z",
        },
      ],
      metadata: {
        fuentePrincipal: "sat_api_en_vivo",
        fechaActualizacionSat: "15 de diciembre de 2026",
        totalRegistros69bSat: 14247,
        consultadoEn: "2026-12-15T20:00:00.000Z",
      },
    };

    const mockRespuestaFila: RespuestaVerificacionSat = {
      ok: true,
      resultados: [
        {
          rfc: "CLI010101AA1",
          collectionId: "col-ok-1",
          razonSocialSat: "Cliente Cumplido SA",
          tipoPersona: "persona_moral",
          estructuraRfcValida: true,
          detalleEstructura: "Estructura RFC válida (Persona Moral · 12 caracteres).",
          estado69b: evaluar69B("CLI010101AA1", []),
          estatus69b: obtenerEstatus69B(null),
          cfdiSat: {
            uuid: "AAAA1111-BBBB-2222-CCCC-333344445555",
            estado: "Vigente",
            codigoEstatus: "S - Comprobante obtenido satisfactoriamente.",
            esCancelable: "Cancelable sin aceptación",
            estatusCancelacion: "",
            validacionEfos: "200",
            efosDetectado: false,
          },
          semaforoFiscal: "cumple",
          resumenFiscal: "RFC válido y sin antecedentes activos en el Art. 69-B del SAT.",
          fuente: "sat_api_en_vivo",
          fechaActualizacionSat: "15 de diciembre de 2026",
          verificadoEn: "2026-12-15T20:01:00.000Z",
        },
      ],
      metadata: {
        fuentePrincipal: "sat_api_en_vivo",
        fechaActualizacionSat: "15 de diciembre de 2026",
        totalRegistros69bSat: 14247,
        consultadoEn: "2026-12-15T20:01:00.000Z",
      },
    };

    const fetchSpy = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const targetUrl = String(url);
      if (targetUrl.includes("/api/sat/69b-scheduler/status")) {
        return new Response(JSON.stringify({ ok: false }), { status: 404 });
      }
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        contribuyentes?: Array<{ rfc: string; collectionId?: string }>;
      };
      const first = body.contribuyentes?.[0];
      const payload = first?.collectionId ? mockRespuestaFila : mockRespuestaDirecta;
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchSpy);

    render(
      <MemoryRouter>
        <ConfirmacionMasivaCobrosPpdPanel organizationId="org-1" legalEntityId="ent-1" />
      </MemoryRouter>,
    );

    expect(await screen.findByText("COB-PPD-001")).toBeInTheDocument();

    // 1. Consulta directa de RFC contra el API del SAT
    fireEvent.change(screen.getByLabelText("Consultar RFC en API SAT"), {
      target: { value: "SAT990101XX1" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Consultar SAT/i }));

    expect(await screen.findByText(/CONTRIBUYENTE CONSULTA SAT SA/i)).toBeInTheDocument();
    expect(screen.getByText(/Requiere revisión/i)).toBeInTheDocument();
    expect(screen.getByText(/Padrón 69-B al 15 de diciembre de 2026/i)).toBeInTheDocument();

    // 2. Verificación interactiva por fila (incluye ConsultaCFDI SOAP)
    fireEvent.click(screen.getByLabelText("Verificar RFC CLI010101AA1 en SAT"));
    expect(await screen.findByText(/Contribuyente regular en SAT/i)).toBeInTheDocument();
    expect(screen.getByText(/Vigente · EFOS 200/i)).toBeInTheDocument();
    const llamadasVerificarSat = fetchSpy.mock.calls.filter(([u]) =>
      String(u).includes("/api/sat/verificar-contribuyente"),
    );
    expect(llamadasVerificarSat).toHaveLength(2);
  });

  it("recolecta todos los clientes activos, evalúa Art. 69-B y registra alertas e historial automático", async () => {
    const mockFromDb = vi.fn((table: string) => {
      if (table === "customers") {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                limit: async () => ({
                  data: [
                    { rfc: "CLI010101AA1", legal_name: "Cliente Cumplido SA" },
                    { rfc: "EFOS010101AAA", legal_name: "Facturera Definitiva SA" },
                  ],
                  error: null,
                }),
              }),
            }),
          }),
        };
      }
      if (table === "payment_collections") {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                neq: () => ({
                  limit: async () => ({
                    data: [
                      { customer_rfc: "CLI010101AA1", customer_name: "Cliente Cumplido SA" },
                      { customer_rfc: "PRES010101BBB", customer_name: "Proveedor Presunto SA" },
                    ],
                    error: null,
                  }),
                }),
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
                  neq: () => ({
                    limit: async () => ({
                      data: [{ receiver_rfc: "DESV010101CCC", receiver_name: "Desvirtuado SA" }],
                      error: null,
                    }),
                  }),
                }),
              }),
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

    const mockRpc = vi.fn(async () => ({ data: "alert-id-1", error: null }));
    const mockSbClient = { from: mockFromDb, rpc: mockRpc } as never;

    const recolectados = await recolectarClientesActivos({
      organizationId: "org-sched",
      legalEntityId: "ent-sched",
      supabaseClient: mockSbClient,
    });
    expect(recolectados.map((c) => c.rfc)).toEqual([
      "CLI010101AA1",
      "EFOS010101AAA",
      "PRES010101BBB",
      "DESV010101CCC",
    ]);

    const csvSat = [
      '"Información actualizada al 15 de diciembre de 2026; listado público SAT.",,,,,,,,,,,,,,,,,,,',
      "Listado completo de contribuyentes (Artículo 69-B del CFF),,,,,,,,,,,,,,,,,,,",
      "No,RFC,Nombre del Contribuyente,Situación del contribuyente,Of1,F1,Of2,F2,Of3,F3,Of4,F4,Of5,F5,Of6,F6,Of7,F7,Of8,F8",
      '1,EFOS010101AAA,"FACTURERA DEFINITIVA SA",Definitivo,,,,,,,,,,,500-02,01/05/2025,500-02,15/05/2025,,,,',
      '2,PRES010101BBB,"PROVEEDOR PRESUNTO SA",Presunto,,,,,500-03,20/09/2026,,,,,,,,,,,,',
      '3,DESV010101CCC,"DESVIRTUADO SA",Desvirtuado,,,,,,,,,500-04,10/10/2026,,,,,,,,',
    ].join("\n");

    const encoder = new TextEncoder();
    const fetchSatMock = vi.fn(
      async () => new Response(encoder.encode(csvSat), { status: 200 }),
    ) as unknown as typeof fetch;

    const estadoBarrido = await ejecutarBarridoClientes69b({
      organizationId: "org-sched",
      legalEntityId: "ent-sched",
      origen: "automatico",
      forzarDescargaSat: true,
      supabaseClient: mockSbClient,
      supabaseAdminClient: mockSbClient,
      fetchImpl: fetchSatMock,
    });

    expect(estadoBarrido.ultimoResumen).toMatchObject({
      totalClientesEvaluados: 4,
      limpios: 1,
      definitivos: 1,
      presuntos: 1,
      desvirtuadosOSentencia: 1,
      alertasGeneradas: 2,
    });
    expect(estadoBarrido.ultimoResumen?.clientesConRiesgo.map((c) => c.rfc)).toEqual([
      "EFOS010101AAA",
      "PRES010101BBB",
    ]);
    expect(mockRpc).toHaveBeenCalledTimes(2);
    expect(mockRpc).toHaveBeenNthCalledWith(
      1,
      "record_monitoring_alert",
      expect.objectContaining({
        p_org: "org-sched",
        p_entity: "ent-sched",
        p_kind: "sat_69b_definitivo",
        p_severity: "critical",
      }),
    );

    // Programación + ejecución de tareas vencidas + autenticación de /cron
    await configurarProgramador69b({
      organizationId: "org-sched",
      legalEntityId: "ent-sched",
      habilitado: true,
      intervaloHoras: 6,
    });
    const vencidas = await ejecutarTareasVencidas69b({
      forzarTodasActivas: true,
      supabaseAdminClient: mockSbClient,
      fetchImpl: fetchSatMock,
    });
    expect(vencidas.ejecutadas).toBe(1);

    process.env["LOVABLE_CRON_SECRET"] = "cron-secret-test-69b";
    const respNoAuth = await manejarPeticionProgramador69b(
      new Request("http://localhost:3000/api/sat/69b-scheduler/cron", { method: "POST" }),
    );
    expect(respNoAuth.status).toBe(401);

    const respAuth = await manejarPeticionProgramador69b(
      new Request("http://localhost:3000/api/sat/69b-scheduler/cron", {
        method: "POST",
        headers: { Authorization: "Bearer cron-secret-test-69b" },
      }),
    );
    expect(respAuth.status).toBe(200);
    const jsonCron = (await respAuth.json()) as { ok: boolean; ejecutadas: number };
    expect(jsonCron.ok).toBe(true);
    expect(jsonCron.ejecutadas).toBe(1);
  });

  it("permite configurar frecuencia y ejecutar barrido automático 69-B desde el panel de cobros PPD", async () => {
    const estadoInicial: EstadoProgramador69b = {
      ok: true,
      configuracion: {
        organizationId: "org-1",
        legalEntityId: "ent-1",
        habilitado: false,
        intervaloHoras: 24,
        forzarDescargaSat: false,
        actualizadoEn: "2026-12-15T18:00:00.000Z",
      },
      enEjecucion: false,
      ultimaEjecucionEn: null,
      proximaEjecucionEn: null,
      ultimoResumen: null,
      historial: [],
    };

    const estadoGuardado: EstadoProgramador69b = {
      ...estadoInicial,
      configuracion: {
        ...estadoInicial.configuracion,
        habilitado: true,
        intervaloHoras: 6,
      },
      proximaEjecucionEn: "2026-12-16T00:00:00.000Z",
    };

    const estadoEjecutado: EstadoProgramador69b = {
      ...estadoGuardado,
      ultimaEjecucionEn: "2026-12-15T21:05:00.000Z",
      proximaEjecucionEn: "2026-12-16T03:05:00.000Z",
      ultimoResumen: {
        ejecutadoEn: "2026-12-15T21:05:00.000Z",
        origen: "manual",
        duracionMs: 120,
        fuenteListado: "sat_api_en_vivo",
        fechaActualizacionSat: "15 de diciembre de 2026",
        totalClientesEvaluados: 4,
        limpios: 2,
        definitivos: 1,
        presuntos: 0,
        desvirtuadosOSentencia: 1,
        alertasGeneradas: 1,
        clientesConRiesgo: [
          {
            rfc: "EFOS010101AAA",
            nombre: "Facturera 69B SA",
            fuente: "cobros_ppd",
            estructuraRfcValida: true,
            estado69b: evaluar69B("EFOS010101AAA", [
              {
                rfc: "EFOS010101AAA",
                nombre: "Facturera 69B SA",
                situacion: "definitivo",
                situacionOriginal: "Definitivo",
                fechaPublicacion: "2026-06-01",
                oficio: "500-05-2026-01",
              },
            ]),
            estatus69b: {
              codigo: "definitivo",
              etiqueta: "69-B Definitivo (Bloqueado)",
              bloqueaLote: true,
              fechaPublicacion: "2026-06-01",
              oficio: "500-05-2026-01",
              detalle: "En listado definitivo.",
            },
            riesgoAlto: true,
            alertaEmitida: true,
            verificadoEn: "2026-12-15T21:05:00.000Z",
          },
        ],
        clientesEvaluados: [],
      },
      historial: [
        {
          id: "run-1",
          ejecutadoEn: "2026-12-15T21:05:00.000Z",
          origen: "manual",
          duracionMs: 120,
          fuenteListado: "sat_api_en_vivo",
          totalClientesEvaluados: 4,
          definitivos: 1,
          presuntos: 0,
          alertasGeneradas: 1,
        },
      ],
    };

    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const target = String(url);
      if (target.includes("/api/sat/69b-scheduler/status")) {
        return new Response(JSON.stringify(estadoInicial), { status: 200 });
      }
      if (target.includes("/api/sat/69b-scheduler/config")) {
        return new Response(JSON.stringify(estadoGuardado), { status: 200 });
      }
      if (target.includes("/api/sat/69b-scheduler/run")) {
        return new Response(JSON.stringify(estadoEjecutado), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: false }), { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <MemoryRouter>
        <ConfirmacionMasivaCobrosPpdPanel organizationId="org-1" legalEntityId="ent-1" />
      </MemoryRouter>,
    );

    expect(await screen.findByText("COB-PPD-001")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Programador 69-B/i }));
    expect(
      await screen.findByText(/Programador automático Art\. 69-B SAT \(clientes activos\)/i),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText(/Activar verificación automática/i));
    fireEvent.change(screen.getByLabelText(/Frecuencia de verificación 69-B/i), {
      target: { value: "6" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Guardar programación/i }));

    expect(
      await screen.findByText(/Programador 69-B activado \(Cada 6 horas\) para clientes activos/i),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Ejecutar verificación ahora/i }));
    expect(
      await screen.findByText(/Barrido 69-B completado para 4 cliente\(s\) activo\(s\)/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Clientes activos detectados en lista Art\. 69-B SAT/i),
    ).toBeInTheDocument();
    expect(screen.getByText(/Historial reciente de barridos automáticos/i)).toBeInTheDocument();
  });
});
