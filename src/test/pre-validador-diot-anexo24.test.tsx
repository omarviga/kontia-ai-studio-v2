import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PreValidadorDiotAnexo24Panel } from "@/kontia/components/contabilidad/PreValidadorDiotAnexo24Panel";
import {
  construirCsvPreValidacion,
  construirDefinicionPdfPreValidacion,
} from "@/kontia/services/preValidadorExport";
import type { ResultadoPreValidacionFiscal } from "@/kontia/services/preValidadorFiscalService";
import {
  evaluarPreValidacionDiotAnexo24,
  manejarPeticionPreValidador,
  preValidarTxtDiotConSat,
  type PreValidacionInput,
} from "@/kontia/server/satPreValidador";
import type { VerificacionSatContribuyente } from "@/kontia/server/satContribuyenteApi";

vi.mock("@/kontia/lib/supabase", () => ({
  getSupabase: () => ({
    auth: { getSession: async () => ({ data: { session: null } }) },
  }),
}));

function buildInputLimpio(): PreValidacionInput {
  return {
    organizationId: "org-despacho-1",
    legalEntityId: "ent-1",
    entidadRfc: "DESP200101AB1",
    entidadNombre: "Servicios Integrales del Norte SA",
    regimen: "601",
    periodo: "2026-11",
    tiposAnexo24: ["CT", "BN"],
    accounts: [
      {
        id: "cta-bancos",
        account_code: "102.01",
        account_name: "Bancos nacionales",
        account_type: "asset",
        sat_grouping_code: "102.01",
        is_active: true,
      },
      {
        id: "cta-iva",
        account_code: "118.01",
        account_name: "IVA acreditable pagado",
        account_type: "asset",
        sat_grouping_code: "118.01",
        tax_role: "iva_acreditable",
        is_active: true,
      },
      {
        id: "cta-gasto",
        account_code: "601.01",
        account_name: "Gastos de administración",
        account_type: "expense",
        sat_grouping_code: "601.01",
        is_active: true,
      },
    ],
    entries: [
      {
        id: "pol-1",
        entry_date: "2026-11-10",
        entry_number: 1,
        sat_poliza_type: "Eg",
        concept: "Pago proveedor servicios",
        status: "posted",
      },
    ],
    lines: [
      {
        journal_entry_id: "pol-1",
        line_number: 1,
        account_id: "cta-gasto",
        debit: 10000,
        credit: 0,
      },
      {
        journal_entry_id: "pol-1",
        line_number: 2,
        account_id: "cta-iva",
        debit: 1600,
        credit: 0,
      },
      {
        journal_entry_id: "pol-1",
        line_number: 3,
        account_id: "cta-bancos",
        debit: 0,
        credit: 11600,
      },
    ],
    cfdis: [
      {
        id: "cfdi-1",
        uuid: "11111111-1111-4111-8111-111111111111",
        cfdi_type: "I",
        sat_status: "vigente",
        issue_date: "2026-11-10",
        issuer_rfc: "PROV180505CD2",
        issuer_name: "Proveedor Limpio SA de CV",
        receiver_rfc: "DESP200101AB1",
        subtotal_amount: 10000,
        iva_amount: 1600,
        total_amount: 11600,
        currency: "MXN",
        payment_method: "PUE",
        payment_form: "03",
      },
    ],
  };
}

describe("Pre-validador fiscal DIOT 2025 y Anexo 24", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("aprueba un escenario limpio, genera TXT DIOT de 54 campos y habilita CT/BN", () => {
    const res = evaluarPreValidacionDiotAnexo24(buildInputLimpio());
    expect(res.estadoGlobal).toBe("listo_para_sat");
    expect(res.resumen.bloqueantes).toBe(0);
    expect(res.resumen.anexo24Listo).toBe(true);
    expect(res.resumen.diotListo).toBe(true);
    expect(res.resumen.balanzaCuadra).toBe(true);
    expect(res.resumen.diotProveedores).toBe(1);
    expect(res.resumen.diotIvaAcreditableMxn).toBe(1600);
    expect(res.archivosAnexo24.every((a) => a.listo)).toBe(true);
    expect(res.txtDiotGenerado).toBeTruthy();
    expect(res.txtDiotGenerado!.trim().split("|")).toHaveLength(54);
  });

  it("detecta bloqueos en Anexo 24 y DIOT: falta CodAgrup, borrador, descuadre, efectivo > $2,000, nota E sin relación y EFOS 69-B", () => {
    const base = buildInputLimpio();
    base.tiposAnexo24 = ["CT", "BN", "BC", "PL"];
    base.tipoSolicitud = "AF";
    base.numOrden = "INVALIDO";
    base.accounts.push({
      id: "cta-sin-agrup",
      account_code: "601.99",
      account_name: "Gastos sin agrupador",
      account_type: "expense",
      sat_grouping_code: null,
      is_active: true,
    });
    base.entries.push(
      {
        id: "pol-borr",
        entry_date: "2026-11-15",
        entry_number: 2,
        sat_poliza_type: "Dr",
        concept: "Borrador pendiente",
        status: "draft",
      },
      {
        id: "pol-descuadre",
        entry_date: "2026-11-18",
        entry_number: 3,
        sat_poliza_type: "Eg",
        concept: "Póliza descuadrada",
        status: "posted",
      },
    );
    base.lines.push(
      {
        journal_entry_id: "pol-descuadre",
        line_number: 1,
        account_id: "cta-gasto",
        debit: 500,
        credit: 0,
      },
      {
        journal_entry_id: "pol-descuadre",
        line_number: 2,
        account_id: "cta-bancos",
        debit: 0,
        credit: 400,
      },
    );
    base.cfdis.push(
      {
        id: "cfdi-efos",
        uuid: "22222222-2222-4222-8222-222222222222",
        cfdi_type: "I",
        sat_status: "vigente",
        issue_date: "2026-11-12",
        issuer_rfc: "EFOS190101XX1",
        issuer_name: "Facturera Definitiva SA",
        receiver_rfc: "DESP200101AB1",
        subtotal_amount: 5000,
        iva_amount: 800,
        total_amount: 5800,
        currency: "MXN",
        payment_method: "PUE",
        payment_form: "01", // efectivo > 2000
      },
      {
        id: "cfdi-nota-e",
        uuid: "33333333-3333-4333-8333-333333333333",
        cfdi_type: "E",
        sat_status: "vigente",
        issue_date: "2026-11-14",
        issuer_rfc: "PROV180505CD2",
        issuer_name: "Proveedor Limpio SA de CV",
        receiver_rfc: "DESP200101AB1",
        subtotal_amount: 1000,
        iva_amount: 160,
        ret_isr: 100,
        total_amount: 1060,
        currency: "MXN",
        relacionados: [],
      },
    );

    const estados69b = new Map<string, VerificacionSatContribuyente>([
      [
        "EFOS190101XX1",
        {
          rfc: "EFOS190101XX1",
          razonSocialSat: "Facturera Definitiva SA",
          tipoPersona: "persona_moral",
          estructuraRfcValida: true,
          detalleEstructura: "OK",
          estado69b: {
            rfc: "EFOS190101XX1",
            definitivo: true,
            presunto: false,
            estuvoEnListados: true,
            situacionVigente: "definitivo",
            fechaVigente: "2026-06-01",
            historial: [
              {
                rfc: "EFOS190101XX1",
                nombre: "Facturera Definitiva SA",
                situacion: "definitivo",
                situacionOriginal: "Definitivo",
                oficio: "500-05-2026-123",
                fechaPublicacion: "2026-06-01",
              },
            ],
            riesgo: 100,
            explicacion: "Contribuyente definitivo en Art. 69-B.",
          },
          estatus69b: {
            codigo: "definitivo",
            etiqueta: "Definitivo 69-B",
            bloqueaLote: true,
            oficio: "500-05-2026-123",
            fechaPublicacion: "2026-06-01",
            detalle: "Publicado como definitivo en el DOF.",
          },
          cfdiSat: null,
          semaforoFiscal: "bloqueado",
          resumenFiscal: "Definitivo Art. 69-B",
          fuente: "sat_api_en_vivo",
          fechaActualizacionSat: "2026-12-01",
          verificadoEn: "2026-12-16T00:00:00Z",
        },
      ],
    ]);

    const res = evaluarPreValidacionDiotAnexo24(base, { estados69bPorRfc: estados69b });
    const codigos = new Set(res.hallazgos.map((h) => h.codigo));

    expect(res.estadoGlobal).toBe("bloqueado");
    expect(res.resumen.anexo24Listo).toBe(false);
    expect(res.resumen.diotListo).toBe(false);
    expect(res.resumen.proveedores69bDefinitivos).toBe(1);
    expect(res.resumen.ivaRiesgo69bMxn).toBe(800);
    expect(codigos.has("A24_FALTA_COD_AGRUP")).toBe(true);
    expect(codigos.has("A24_POLIZAS_BORRADOR")).toBe(true);
    expect(codigos.has("A24_POLIZAS_DESCUADRADAS")).toBe(true);
    expect(codigos.has("A24_BALANZA_DESCUADRADA")).toBe(true);
    expect(codigos.has("A24_BC_FECHA_MODIFICACION")).toBe(true);
    expect(codigos.has("A24_NUM_ORDEN_INVALIDO")).toBe(true);
    expect(codigos.has("DIOT_EGRESO_SIN_RELACION")).toBe(true);
    expect(codigos.has("DIOT_EFECTIVO_MAYOR_2000")).toBe(true);
    expect(codigos.has("DIOT_PROVEEDOR_69B_DEFINITIVO")).toBe(true);
    expect(codigos.has("CRUCE_IVA_DIOT_VS_BALANZA")).toBe(true);

    // Exportadores CSV y PDF
    const csv = construirCsvPreValidacion({ resultado: res, despachoNombre: "Despacho Norte" });
    expect(csv).toContain("Despacho Norte");
    expect(csv).toContain("EFOS190101XX1");
    expect(csv).toContain("A24_FALTA_COD_AGRUP");

    const pdfDef = construirDefinicionPdfPreValidacion({
      resultado: res,
      despachoNombre: "Despacho Norte",
    });
    expect(pdfDef.pageOrientation).toBe("landscape");
  });

  it("valida un TXT DIOT externo de 54 campos e identifica excedente del 16% de IVA y EFOS SAT", async () => {
    const campos = Array(54).fill("");
    campos[0] = "04";
    campos[1] = "85";
    campos[2] = "EFOS190101XX1";
    campos[11] = "1000";
    campos[21] = "300"; // Excede 16% de 1000 (max 160)
    campos[53] = "01";
    const contenidoTxt = campos.join("|") + "\r\n";

    const csvSat = [
      "Listado Completo Articulo 69-B",
      "No,RFC,Nombre,Situacion",
      "1,EFOS190101XX1,FACTURERA DEFINITIVA SA,Definitivo",
    ].join("\n");

    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("Listado_Completo_69-B.csv")) {
        return new Response(new TextEncoder().encode(csvSat), { status: 200 });
      }
      return new Response("", { status: 404 });
    }) as unknown as typeof fetch;

    const validacion = await preValidarTxtDiotConSat({
      contenido: contenidoTxt,
      nombreArchivo: "DIOT_202611.txt",
      organizationId: "org-1",
      fetchImpl: mockFetch,
    });

    expect(validacion.valido).toBe(false);
    expect(validacion.registros).toBe(1);
    expect(validacion.proveedoresDefinitivos69b).toBe(1);
    expect(validacion.ivaEnRiesgo69bMxn).toBe(300);
    expect(validacion.errores.some((e) => e.includes("supera el 16 %"))).toBe(true);
    expect(validacion.errores.some((e) => e.includes("DEFINITIVO Art. 69-B"))).toBe(true);
  });

  it("expone endpoints /api/sat/pre-validador/run y valida parámetros obligatorios", async () => {
    const reqBad = new Request("http://localhost:3000/api/sat/pre-validador/run", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ organizationId: "org-1" }),
    });
    const resBad = await manejarPeticionPreValidador(reqBad);
    expect(resBad.status).toBe(400);

    const input = buildInputLimpio();
    const reqOk = new Request("http://localhost:3000/api/sat/pre-validador/run", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        organizationId: input.organizationId,
        legalEntityId: input.legalEntityId,
        periodo: input.periodo,
        tiposAnexo24: input.tiposAnexo24,
        verificar69bSat: false,
        datosFallback: input,
      }),
    });
    const resOk = await manejarPeticionPreValidador(reqOk);
    expect(resOk.status).toBe(200);
    const data = (await resOk.json()) as ResultadoPreValidacionFiscal;
    expect(data.estadoGlobal).toBe("listo_para_sat");
    expect(data.resumen.anexo24Listo).toBe(true);
  });

  it("renderiza PreValidadorDiotAnexo24Panel, ejecuta pre-validación y muestra pestañas", async () => {
    const limpio = evaluarPreValidacionDiotAnexo24(buildInputLimpio());

    const fetchStub = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/sat/pre-validador/status")) {
        return new Response(JSON.stringify({ ok: true, ultimoResultado: null }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("/api/sat/pre-validador/run")) {
        return new Response(JSON.stringify(limpio), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchStub);

    render(
      <PreValidadorDiotAnexo24Panel
        organizationId="org-despacho-1"
        legalEntityId="ent-1"
        entidadRfc="DESP200101AB1"
        despachoNombre="Despacho Demo"
        periodo="2026-11"
        tiposAnexo24={["CT", "BN"]}
      />,
    );

    const boton = screen.getByRole("button", { name: /Pre-validar DIOT y Anexo 24/i });
    fireEvent.click(boton);

    expect(await screen.findByText(/Listo para generar y presentar/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^TXT DIOT$/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Proveedores DIOT/i }));
    expect(await screen.findByText("PROV180505CD2")).toBeInTheDocument();
  });
});
