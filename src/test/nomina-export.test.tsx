import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import XLSX from "xlsx-js-style";
import {
  agruparRecibosPorPeriodo,
  construirDefinicionPdfNominaPeriodos,
  construirWorkbookNominaPeriodos,
  exportarNominaPeriodosXlsx,
  mapearDfnAReciboExportable,
  type ReciboNominaExportable,
} from "@/kontia/services/nominaExportService";
import * as nominaExportService from "@/kontia/services/nominaExportService";
import { NominaRecibosExportPanel } from "@/kontia/components/nomina/NominaRecibosExportPanel";

const reciboFixture = (
  overrides: Partial<ReciboNominaExportable> = {},
): ReciboNominaExportable => ({
  id: "rec-1",
  uuid: "11111111-2222-3333-4444-555555555555",
  periodo: "2026-11",
  fechaPago: "2026-11-15",
  periodicidad: "Quincenal",
  numEmpleado: "001",
  nombre: "ANA GARCIA LOPEZ",
  rfc: "GALA850101ABC",
  departamento: "Administración",
  puesto: "Contadora",
  percepciones: 12000,
  gravado: 11500,
  exento: 500,
  deducciones: 1850.25,
  isrRetenido: 1320.5,
  imssObrero: 329.75,
  infonavit: 200,
  otrosPagos: 150,
  neto: 10299.75,
  estatusSat: "VIGENTE",
  origen: "cfdi_dfn",
  ...overrides,
});

describe("Exportación de recibos de nómina por periodo (PDF y Excel)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("mapea un documento DFN de Nómina 1.2 con desglose de ISR, IMSS e INFONAVIT", () => {
    const dfnRow = {
      id: "dfn-10",
      uuid_cfdi: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      issue_date: "2026-10-31T12:00:00Z",
      subtotal: 15000,
      discount: 2100,
      taxes_withheld: 1600,
      total: 12900,
      fiscal_document_parties: [
        { role: "RECEIVER", rfc: "PERJ900202XYZ", business_name: "JUAN PEREZ" },
      ],
      sat_metadata: { sat_status: "VIGENTE", cancelled: false },
      document_complements: {
        payload: {
          nomina: {
            document: {
              documentId: "AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE",
              rfcReceptor: "PERJ900202XYZ",
              nombreReceptor: "JUAN PEREZ",
              fechaPago: "2026-10-30",
              fechaEmision: "2026-10-31",
              estatusSAT: "VIGENTE",
            },
            employee: {
              employeeNumber: "042",
              rfc: "PERJ900202XYZ",
              department: "Operaciones",
              position: "Supervisor",
            },
            deductions: [
              { code: "002", description: "ISR retenido", amount: 1500, category: "IMPUESTO" },
              {
                code: "001",
                description: "IMSS obrero",
                amount: 400,
                category: "SEGURIDAD_SOCIAL",
              },
              { code: "009", description: "Crédito Infonavit", amount: 200, category: "OTRO" },
            ],
            totals: {
              grossSalary: 15000,
              totalEarnings: 15000,
              taxableAmount: 14500,
              exemptAmount: 500,
              totalDeductions: 2100,
              totalOtherPayments: 100,
              netAmount: 13000,
            },
            accounting: {
              fiscalYear: 2026,
              month: 10,
              periodicity: "04",
              companyRFC: "EMP010101AAA",
            },
          },
        },
      },
    };

    const recibo = mapearDfnAReciboExportable(dfnRow);
    expect(recibo.uuid).toBe("AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE");
    expect(recibo.periodo).toBe("2026-10");
    expect(recibo.fechaPago).toBe("2026-10-30");
    expect(recibo.periodicidad).toBe("Quincenal");
    expect(recibo.isrRetenido).toBe(1500);
    expect(recibo.imssObrero).toBe(400);
    expect(recibo.infonavit).toBe(200);
    expect(recibo.otrosPagos).toBe(100);
    expect(recibo.neto).toBe(13000);
    expect(recibo.origen).toBe("cfdi_dfn");
  });

  it("agrupa recibos por periodo descendente y calcula totales exactos", () => {
    const grupos = agruparRecibosPorPeriodo([
      reciboFixture({
        id: "1",
        periodo: "2026-10",
        fechaPago: "2026-10-15",
        neto: 5000.1,
        isrRetenido: 600.05,
      }),
      reciboFixture({
        id: "2",
        periodo: "2026-11",
        fechaPago: "2026-11-15",
        neto: 7000.2,
        isrRetenido: 800.15,
      }),
      reciboFixture({
        id: "3",
        periodo: "2026-11",
        fechaPago: "2026-11-30",
        neto: 7000.25,
        isrRetenido: 800.1,
      }),
    ]);

    expect(grupos.map((g) => g.periodo)).toEqual(["2026-11", "2026-10"]);
    expect(grupos[0]!.etiqueta).toBe("Noviembre 2026");
    expect(grupos[0]!.totales.recibos).toBe(2);
    expect(grupos[0]!.totales.neto).toBe(14000.45);
    expect(grupos[0]!.totales.isrRetenido).toBe(1600.25);
    expect(grupos[1]!.totales.recibos).toBe(1);
    expect(grupos[1]!.totales.neto).toBe(5000.1);
  });

  it("genera un libro Excel (.xlsx) con Resumen, Detalle general y una hoja por periodo", async () => {
    const grupos = agruparRecibosPorPeriodo([
      reciboFixture({ id: "1", periodo: "2026-11", neto: 10000 }),
      reciboFixture({ id: "2", periodo: "2026-10", neto: 8000 }),
    ]);

    const wb = await construirWorkbookNominaPeriodos(grupos, {
      empresaNombre: "EMPRESA DEMO SA DE CV",
      empresaRfc: "EDE010101AAA",
      generadoEn: "2026-12-22T12:00:00Z",
    });

    expect(wb.SheetNames).toEqual([
      "Resumen por periodo",
      "Detalle general",
      "Nom_2026-11",
      "Nom_2026-10",
    ]);

    const sheetResumen = wb.Sheets["Resumen por periodo"];
    expect(sheetResumen).toBeDefined();
    const resumenRows = XLSX.utils.sheet_to_json<Array<string | number>>(sheetResumen!, {
      header: 1,
    });
    const filaTotal = resumenRows[resumenRows.length - 1]!;
    expect(filaTotal[0]).toBe("TOTAL GENERAL");
    expect(filaTotal[2]).toBe(2); // 2 recibos
    expect(filaTotal[11]).toBe(18000); // Neto total

    const buffer = await exportarNominaPeriodosXlsx(grupos, { empresaRfc: "EDE010101AAA" });
    expect(buffer.byteLength).toBeGreaterThan(500);
  });

  it("construye la definición PDF horizontal con KPIs y secciones por periodo", () => {
    const grupos = agruparRecibosPorPeriodo([
      reciboFixture({ id: "1", periodo: "2026-11", nombre: "ANA GARCIA", neto: 10299.75 }),
      reciboFixture({ id: "2", periodo: "2026-10", nombre: "LUIS TORRES", neto: 9500 }),
    ]);

    const doc = construirDefinicionPdfNominaPeriodos(grupos, {
      empresaNombre: "EMPRESA DEMO SA DE CV",
      empresaRfc: "EDE010101AAA",
      generadoEn: "2026-12-22T12:00:00Z",
    });

    expect(doc.pageOrientation).toBe("landscape");
    expect(doc.pageSize).toBe("LETTER");
    expect(Array.isArray(doc.content)).toBe(true);
    const json = JSON.stringify(doc.content);
    expect(json).toContain("Noviembre 2026 (2026-11)");
    expect(json).toContain("Octubre 2026 (2026-10)");
    expect(json).toContain("TOTAL 2026-11");
    expect(json).toContain("ANA GARCIA");
    expect(() => construirDefinicionPdfNominaPeriodos([])).toThrow();
  });

  it("renderiza NominaRecibosExportPanel, expande un periodo y dispara descargas PDF/Excel", async () => {
    const recibos = [
      reciboFixture({ id: "1", periodo: "2026-11", nombre: "ANA GARCIA" }),
      reciboFixture({ id: "2", periodo: "2026-10", nombre: "LUIS TORRES", neto: 9000 }),
    ];

    vi.spyOn(nominaExportService, "cargarRecibosNominaPorPeriodo").mockResolvedValue({
      recibos,
      origenPrincipal: "cfdi_dfn",
    });
    const spyPdf = vi
      .spyOn(nominaExportService, "descargarNominaPeriodosPdf")
      .mockResolvedValue("recibos-nomina-EDE010101AAA-todos-periodos.pdf");
    const spyXlsx = vi
      .spyOn(nominaExportService, "descargarNominaPeriodosXlsx")
      .mockResolvedValue("recibos-nomina-EDE010101AAA-2026-11.xlsx");

    render(
      <MemoryRouter>
        <NominaRecibosExportPanel
          organizationId="org-1"
          legalEntityId="ent-1"
          empresaNombre="EMPRESA DEMO"
          empresaRfc="EDE010101AAA"
        />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText("Noviembre 2026")).toBeInTheDocument();
      expect(screen.getByText("Octubre 2026")).toBeInTheDocument();
    });

    // Expandir detalle de Noviembre 2026
    fireEvent.click(screen.getByRole("button", { name: /Noviembre 2026/i }));
    expect(screen.getByText("ANA GARCIA")).toBeInTheDocument();

    // Exportar PDF (todos los periodos)
    fireEvent.click(screen.getByRole("button", { name: /Exportar PDF/i }));
    await waitFor(() => expect(spyPdf).toHaveBeenCalledTimes(1));
    expect(spyPdf.mock.calls[0]?.[0]).toHaveLength(2);
    expect(await screen.findByText(/PDF generado:/i)).toBeInTheDocument();

    // Filtrar un periodo y exportar Excel
    fireEvent.change(screen.getByLabelText(/Filtrar periodo/i), {
      target: { value: "2026-11" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Exportar Excel/i }));
    await waitFor(() => expect(spyXlsx).toHaveBeenCalledTimes(1));
    expect(spyXlsx.mock.calls[0]?.[0]).toHaveLength(1);
    expect(spyXlsx.mock.calls[0]?.[0][0]?.periodo).toBe("2026-11");
    expect(await screen.findByText(/Excel generado:/i)).toBeInTheDocument();
  });
});
