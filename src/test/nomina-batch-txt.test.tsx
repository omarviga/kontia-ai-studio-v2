import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReciboNominaExportable } from "@/kontia/services/nominaExportService";
import {
  construirBatchNominaTxt,
  enriquecerClabesDesdeDispersion,
} from "@/kontia/services/nominaBatchTxt";
import { parsearDispersion, type DispersionListada } from "@/kontia/services/nominaService";

const mockCargarRecibos = vi.fn();
const mockListarLineas = vi.fn();

vi.mock("@/kontia/services/nominaExportService", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/kontia/services/nominaExportService")>();
  return {
    ...actual,
    cargarRecibosNominaPorPeriodo: (...args: unknown[]) => mockCargarRecibos(...args),
  };
});

vi.mock("@/kontia/services/nominaService", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/kontia/services/nominaService")>();
  return {
    ...actual,
    listarLineasDispersion: (...args: unknown[]) => mockListarLineas(...args),
  };
});

import { NominaSuaBatchExport } from "@/kontia/components/nomina/NominaSuaBatchExport";

const RECIBOS_REALES: ReciboNominaExportable[] = [
  {
    id: "rec-1",
    uuid: "A5972074-370A-4501-846E-0DCCD6500001",
    periodo: "2026-11",
    fechaPago: "2026-11-30",
    periodicidad: "Quincenal",
    numEmpleado: "300",
    nombre: "ALAN GERARDO MAGAÑA",
    rfc: "MAGA980329A38",
    departamento: "Operación",
    puesto: "Repartidor",
    percepciones: 4950.0,
    gravado: 4950.0,
    exento: 0,
    deducciones: 227.0,
    isrRetenido: 187.5,
    imssObrero: 39.5,
    infonavit: 0,
    otrosPagos: 0,
    neto: 4723.0,
    estatusSat: "Vigente",
    origen: "cfdi_dfn",
  },
  {
    id: "rec-2",
    uuid: "941D86EA-37E4-4FB6-8FE1-352E9C000002",
    periodo: "2026-11",
    fechaPago: "2026-11-15",
    periodicidad: "Quincenal",
    numEmpleado: "056",
    nombre: "GILBERTO SANCHEZ",
    rfc: "SACG930708TF1",
    departamento: "Producción",
    puesto: "Operador",
    percepciones: 5100.25,
    gravado: 5100.25,
    exento: 0,
    deducciones: 241.05,
    isrRetenido: 201.05,
    imssObrero: 40.0,
    infonavit: 0,
    otrosPagos: 0,
    neto: 4859.2,
    estatusSat: "Vigente",
    origen: "cfdi_dfn",
  },
  {
    id: "rec-cancelado",
    uuid: "00000000-0000-0000-0000-000000000003",
    periodo: "2026-11",
    fechaPago: "2026-11-15",
    periodicidad: "Quincenal",
    numEmpleado: "099",
    nombre: "RECIBO CANCELADO",
    rfc: "CANC900101AA1",
    departamento: "",
    puesto: "",
    percepciones: 9000,
    gravado: 9000,
    exento: 0,
    deducciones: 500,
    isrRetenido: 400,
    imssObrero: 100,
    infonavit: 0,
    otrosPagos: 0,
    neto: 8500,
    estatusSat: "Cancelado",
    origen: "cfdi_dfn",
  },
];

describe("nominaBatchTxt (generación real de TXT)", () => {
  it("genera TSV con encabezados sin datos de ejemplo y compatible con parsearDispersion", () => {
    const vigentes = RECIBOS_REALES.slice(0, 2);
    const res = construirBatchNominaTxt({
      recibos: vigentes,
      periodo: "2026-11",
      formato: "detalle_tsv",
      empresaRfc: "HRA811221Q94",
    });

    expect(res.nombreArchivo).toBe("lote-nomina-HRA811221Q94-2026-11.txt");
    expect(res.contenido).not.toContain("TRABAJADOR EJEMPLO");
    expect(res.contenido).not.toContain("XAXX010101000");
    expect(res.contenido).not.toContain("012180001234567890");
    expect(res.contenido).toContain("MAGA980329A38");
    expect(res.contenido).toContain("SACG930708TF1");
    expect(res.contenido).toContain("4723.00");
    expect(res.contenido).toContain("4859.20");
    expect(res.resumen.recibos).toBe(2);
    expect(res.resumen.neto).toBe(9582.2);
    expect(res.resumen.isrRetenido).toBe(388.55);
    expect(res.resumen.imssObrero).toBe(79.5);

    const parsed = parsearDispersion(res.contenido);
    expect(parsed.formato).toBe("delimitado");
    expect(parsed.errores).toHaveLength(0);
    expect(parsed.dispersion.lineas).toHaveLength(2);
    expect(parsed.dispersion.total).toBe(9582.2);
  });

  it("enriquece CLABEs reales desde dispersiones y genera layout pipe de 6 campos válido", () => {
    const vigentes = RECIBOS_REALES.slice(0, 2);
    const clabes = enriquecerClabesDesdeDispersion(vigentes, [
      {
        sec: 1,
        clabe: "012215004440248502",
        monto: 4723.0,
        nombre: "ALAN GERARDO MAGAÑA",
        concepto: "NOMINA",
        rfc: "MAGA980329A38",
        fechaPago: "2026-11-30",
      },
      {
        sec: 2,
        clabe: "002180009998887776",
        monto: 4859.2,
        nombre: "GILBERTO SANCHEZ",
        concepto: "NOMINA",
        rfc: "SACG930708TF1",
        fechaPago: "2026-11-15",
      },
    ]);

    expect(clabes.size).toBe(2);
    const res = construirBatchNominaTxt({
      recibos: vigentes,
      periodo: "2026-11",
      formato: "dispersion_pipe_6",
      empresaRfc: "HRA811221Q94",
      clabesPorRecibo: clabes,
    });

    expect(res.nombreArchivo).toBe("dispersion-nomina-HRA811221Q94-2026-11.txt");
    const parsed = parsearDispersion(res.contenido);
    expect(parsed.formato).toBe("chekdor_pipe");
    expect(parsed.errores).toHaveLength(0);
    expect(parsed.dispersion.lineas).toHaveLength(2);
    expect(parsed.dispersion.total).toBe(9582.2);
  });

  it("bloquea layout pipe de 6 campos cuando faltan CLABEs reales en lugar de inventarlas", () => {
    expect(() =>
      construirBatchNominaTxt({
        recibos: RECIBOS_REALES.slice(0, 1),
        periodo: "2026-11",
        formato: "dispersion_pipe_6",
        clabesPorRecibo: new Map(),
      }),
    ).toThrow(/faltan datos obligatorios/i);
  });
});

describe("NominaSuaBatchExport", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("carga recibos vigentes, excluye cancelados, selecciona 2026-11 y descarga TXT real", async () => {
    mockCargarRecibos.mockResolvedValue({
      recibos: RECIBOS_REALES,
      origenPrincipal: "cfdi_dfn",
    });
    mockListarLineas.mockResolvedValue([]);

    let blobCapturado: Blob | null = null;
    const createObjectUrlSpy = vi
      .spyOn(URL, "createObjectURL")
      .mockImplementation((obj: Blob | MediaSource) => {
        blobCapturado = obj as Blob;
        return "blob:test-nomina";
      });
    const revokeSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    const dispersiones: DispersionListada[] = [];

    render(
      <MemoryRouter>
        <NominaSuaBatchExport
          organizationId="org-1"
          legalEntityId="ent-1"
          empresaRfc="HRA811221Q94"
          dispersiones={dispersiones}
        />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText(/\$9,582\.20/)).toBeInTheDocument();
    });

    // Excluye el recibo cancelado de $8,500.00
    expect(screen.queryByText(/\$18,082\.20/)).not.toBeInTheDocument();

    const btn = screen.getByRole("button", { name: /Descargar TXT real/i });
    expect(btn).toBeEnabled();
    fireEvent.click(btn);

    expect(createObjectUrlSpy).toHaveBeenCalledTimes(1);
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(blobCapturado).not.toBeNull();

    const texto = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result ?? ""));
      reader.onerror = () => reject(reader.error ?? new Error("No se pudo leer el Blob"));
      reader.readAsText(blobCapturado!);
    });
    expect(texto).not.toContain("TRABAJADOR EJEMPLO");
    expect(texto).not.toContain("XAXX010101000");
    expect(texto).not.toContain("RECIBO CANCELADO");
    expect(texto).toContain("ALAN GERARDO MAGAÑA");
    expect(texto).toContain("GILBERTO SANCHEZ");
    expect(texto).toContain("4723.00");
    expect(texto).toContain("4859.20");

    // Al cambiar a dispersión pipe de 6 campos sin CLABEs reales, deshabilita la descarga
    const selectFormato = screen.getByLabelText(/Formato TXT/i);
    fireEvent.change(selectFormato, { target: { value: "dispersion_pipe_6" } });
    expect(screen.getByRole("button", { name: /Descargar TXT real/i })).toBeDisabled();
    expect(screen.getByText(/exige CLABE real de 18 dígitos/i)).toBeInTheDocument();

    createObjectUrlSpy.mockRestore();
    revokeSpy.mockRestore();
    clickSpy.mockRestore();
  });

  it("muestra estado vacío honesto y deshabilita descarga cuando no hay recibos reales", async () => {
    mockCargarRecibos.mockResolvedValue({
      recibos: [],
      origenPrincipal: "vacio",
    });

    render(
      <MemoryRouter>
        <NominaSuaBatchExport
          organizationId="org-1"
          legalEntityId="ent-1"
          empresaRfc="HRA811221Q94"
        />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(
        screen.getByText(/No hay recibos de nómina vigentes ni dispersiones importadas/i),
      ).toBeInTheDocument();
    });
    expect(screen.getByRole("button", { name: /Descargar TXT real/i })).toBeDisabled();
  });
});
