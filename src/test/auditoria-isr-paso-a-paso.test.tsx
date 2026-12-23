import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  TOLERANCIA_ISR_PESOS,
  calcularDesgloseIsrAnexo8,
  calcularIsrAnexo8,
  mapearPeriodicidadNomina,
  obtenerTablaIsrAnexo8,
} from "@/kontia/services/validadorIsrNomina";
import { AuditoriaIsrPasoAPasoPanel } from "@/kontia/components/nomina/AuditoriaIsrPasoAPasoPanel";
import { ValidacionIsrNominaPanel } from "@/kontia/components/nomina/ValidacionIsrNominaPanel";
import type { ReciboNominaExportable } from "@/kontia/services/nominaExportService";

const cargarRecibosMock = vi.fn();

vi.mock("@/kontia/services/nominaExportService", async () => {
  const actual = await vi.importActual<typeof import("@/kontia/services/nominaExportService")>(
    "@/kontia/services/nominaExportService",
  );
  return {
    ...actual,
    cargarRecibosNominaPorPeriodo: (...args: unknown[]) => cargarRecibosMock(...args),
  };
});

function crearReciboCfdi(override: Partial<ReciboNominaExportable> = {}): ReciboNominaExportable {
  return {
    id: "dfn-1",
    uuid: "11111111-2222-3333-4444-555555555555",
    origen: "cfdi_dfn",
    periodo: "2026-11",
    fechaPago: "2026-11-15",
    periodicidad: "04",
    numEmpleado: "101",
    nombre: "ANA GARCIA LOPEZ",
    rfc: "GALA900101ABC",
    departamento: "Administración",
    puesto: "Analista",
    percepciones: 8500,
    gravado: 8500,
    exento: 0,
    deducciones: 850,
    isrRetenido: 850,
    imssObrero: 0,
    infonavit: 0,
    otrosPagos: 0,
    neto: 7650,
    estatusSat: "Vigente",
    ...override,
  };
}

describe("validadorIsrNomina — motor paso a paso Anexo 8 RMF", () => {
  it("devuelve las 11 tarifas ordenadas con límite superior consecutivo", () => {
    for (const p of ["semanal", "quincenal", "mensual"] as const) {
      const tabla = obtenerTablaIsrAnexo8(p);
      expect(tabla).toHaveLength(11);
      expect(tabla[0]?.rango).toBe(1);
      expect(tabla[0]?.limiteInferior).toBe(0.01);
      expect(tabla[10]?.limiteSuperior).toBeNull();
      expect(tabla[0]?.limiteSuperior).toBeCloseTo((tabla[1]?.limiteInferior ?? 0) - 0.01, 2);
    }
  });

  it("normaliza claves SAT y etiquetas de periodicidad CFDI", () => {
    expect(mapearPeriodicidadNomina("02")).toEqual({
      periodicidad: "semanal",
      exacta: true,
    });
    expect(mapearPeriodicidadNomina("Quincenal")).toEqual({
      periodicidad: "quincenal",
      exacta: true,
    });
    expect(mapearPeriodicidadNomina("05")).toEqual({
      periodicidad: "mensual",
      exacta: true,
    });
    expect(mapearPeriodicidadNomina("99")).toEqual({
      periodicidad: "quincenal",
      exacta: false,
    });
  });

  it("desglosa pasos 1 a 6 y coincide con calcularIsrAnexo8", () => {
    const base = 8500;
    const esperado = calcularIsrAnexo8(base, "quincenal");
    const d = calcularDesgloseIsrAnexo8(base, "quincenal", esperado.isrEsperado);

    expect(d.rangoIndex).toBe(5);
    expect(d.limiteInferior).toBe(7225.96);
    expect(d.excedente).toBeCloseTo(1274.04, 2);
    expect(d.tasaMarginal).toBe(17.92);
    expect(d.impuestoMarginal).toBeCloseTo(228.31, 2);
    expect(d.cuotaFija).toBe(660.75);
    expect(d.isrEsperado).toBeCloseTo(esperado.isrEsperado, 2);
    expect(d.diferencia).toBe(0);
    expect(d.estado).toBe("correcto");
    expect(d.tolerancia).toBe(TOLERANCIA_ISR_PESOS);
    expect(d.pasos).toHaveLength(6);
    expect(d.pasos.map((p) => p.numero)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("maneja base gravada en cero y sin ISR declarado (5 pasos)", () => {
    const d = calcularDesgloseIsrAnexo8(0, "semanal");
    expect(d.baseGravada).toBe(0);
    expect(d.excedente).toBe(0);
    expect(d.impuestoMarginal).toBe(0);
    expect(d.isrEsperado).toBe(0);
    expect(d.tasaEfectiva).toBe(0);
    expect(d.estado).toBeNull();
    expect(d.pasos).toHaveLength(5);
  });

  it("clasifica faltante, exceso y correcto con tolerancia de ±$0.50", () => {
    const ref = calcularDesgloseIsrAnexo8(8500, "quincenal").isrEsperado;
    expect(calcularDesgloseIsrAnexo8(8500, "quincenal", ref + 0.5).estado).toBe("correcto");
    expect(calcularDesgloseIsrAnexo8(8500, "quincenal", ref - 10).estado).toBe("faltante");
    expect(calcularDesgloseIsrAnexo8(8500, "quincenal", ref + 10).estado).toBe("exceso");
  });
});

describe("AuditoriaIsrPasoAPasoPanel", () => {
  beforeEach(() => {
    cargarRecibosMock.mockReset();
  });

  it("carga recibos CFDI tipo N reales, muestra desglose paso a paso y resalta el renglón aplicado en la tarifa", async () => {
    const isrExacto = calcularDesgloseIsrAnexo8(3500, "semanal").isrEsperado;
    cargarRecibosMock.mockResolvedValue({
      recibos: [
        crearReciboCfdi({
          id: "dfn-ok",
          nombre: "JUAN PEREZ",
          periodicidad: "02",
          gravado: 3500,
          percepciones: 3500,
          isrRetenido: isrExacto,
        }),
        crearReciboCfdi({
          id: "dfn-dif",
          uuid: "99999999-8888-7777-6666-555555555555",
          nombre: "MARIA LOPEZ",
          periodicidad: "04",
          gravado: 8500,
          percepciones: 8500,
          isrRetenido: 850,
        }),
        crearReciboCfdi({
          id: "disp-ignorar",
          origen: "dispersion",
          nombre: "NO DEBE APARECER",
        }),
      ],
      origenPrincipal: "cfdi_dfn",
      totalServidor: 3,
      truncado: false,
      conteos: { total: 3, vigentes: 3, cancelados: 0 },
    });

    render(<AuditoriaIsrPasoAPasoPanel organizationId="org-1" legalEntityId="ent-1" />);

    await waitFor(() => {
      expect(screen.getByText("JUAN PEREZ")).toBeInTheDocument();
    });

    expect(cargarRecibosMock).toHaveBeenCalledWith({
      organizationId: "org-1",
      legalEntityId: "ent-1",
      cargarTodo: true,
    });
    expect(screen.queryByText("NO DEBE APARECER")).not.toBeInTheDocument();

    // Seleccionar el segundo recibo (con diferencia)
    fireEvent.click(screen.getByRole("button", { name: /MARIA LOPEZ/i }));
    expect(screen.getByText("ISR faltante")).toBeInTheDocument();
    expect(screen.getByText("Ubicación del renglón en Anexo 8 RMF")).toBeInTheDocument();
    expect(screen.getByText("Conciliación contra ISR retenido declarado")).toBeInTheDocument();

    // Desplegar tabla oficial Anexo 8 y validar renglón aplicado (rango 5)
    fireEvent.click(
      screen.getByRole("button", {
        name: /Ver tarifa completa Anexo 8 \(quincenal\)/i,
      }),
    );
    const filaActiva = screen
      .getAllByRole("row")
      .find((row) => row.getAttribute("aria-current") === "true");
    expect(filaActiva).toBeDefined();
    expect(filaActiva?.textContent).toContain("Aplicado");
    expect(filaActiva?.textContent).toContain("17.92%");
  });

  it("permite auditar manualmente cambiando base, periodicidad e ISR declarado", async () => {
    cargarRecibosMock.mockResolvedValue({
      recibos: [],
      origenPrincipal: "ninguno",
      totalServidor: 0,
      truncado: false,
      conteos: { total: 0, vigentes: 0, cancelados: 0 },
    });

    render(<AuditoriaIsrPasoAPasoPanel organizationId="org-1" legalEntityId="ent-1" />);

    await waitFor(() => {
      expect(screen.getByText(/No hay recibos CFDI de nómina tipo N/i)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("tab", { name: /Cálculo manual/i }));

    const baseInput = screen.getByLabelText("Base gravada para auditoría manual");
    const periodSelect = screen.getByLabelText("Periodicidad para auditoría manual");
    const declInput = screen.getByLabelText("ISR declarado para auditoría manual");

    fireEvent.change(baseInput, { target: { value: "18000" } });
    fireEvent.change(periodSelect, { target: { value: "mensual" } });
    const esperado = calcularDesgloseIsrAnexo8(18000, "mensual").isrEsperado;
    fireEvent.change(declInput, { target: { value: String(esperado) } });

    expect(screen.getByText("Correcto (RMF)")).toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: /Ver tarifa completa Anexo 8 \(mensual\)/i,
      }),
    ).toBeInTheDocument();
  });
});

describe("ValidacionIsrNominaPanel — recibos CFDI tipo N reales y Auditar inline", () => {
  beforeEach(() => {
    cargarRecibosMock.mockReset();
  });

  it("carga recibos CFDI tipo N reales sin muestra hardcodeada y expande el desglose paso a paso", async () => {
    const isrExacto = calcularDesgloseIsrAnexo8(3500, "semanal").isrEsperado;
    cargarRecibosMock.mockResolvedValue({
      recibos: [
        crearReciboCfdi({
          id: "dfn-ok",
          nombre: "JUAN PEREZ GOMEZ",
          periodicidad: "02",
          gravado: 3500,
          percepciones: 3500,
          isrRetenido: isrExacto,
        }),
        crearReciboCfdi({
          id: "disp-skip",
          origen: "dispersion",
          nombre: "SOLO DISPERSION",
        }),
      ],
      origenPrincipal: "cfdi_dfn",
      totalServidor: 2,
      truncado: false,
      conteos: { total: 2, vigentes: 2, cancelados: 0 },
    });

    render(<ValidacionIsrNominaPanel organizationId="org-1" legalEntityId="ent-1" />);

    await waitFor(() => {
      expect(screen.getByText("JUAN PEREZ GOMEZ")).toBeInTheDocument();
    });

    expect(cargarRecibosMock).toHaveBeenCalledWith({
      organizationId: "org-1",
      legalEntityId: "ent-1",
      cargarTodo: true,
    });
    expect(screen.queryByText("Cargar Muestra RMF")).not.toBeInTheDocument();
    expect(screen.queryByText("SOLO DISPERSION")).not.toBeInTheDocument();

    const botonesAuditar = screen.getAllByRole("button", { name: "Auditar" });
    expect(botonesAuditar).toHaveLength(1);

    const primero = botonesAuditar[0];
    if (!primero) throw new Error("Falta botón Auditar");
    fireEvent.click(primero);
    expect(screen.getByText(/Auditoría paso a paso · JUAN PEREZ GOMEZ/i)).toBeInTheDocument();
    expect(
      screen.getByRole("list", { name: /Pasos del cálculo de ISR Anexo 8 RMF/i }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Ocultar" }));
    expect(screen.queryByText(/Auditoría paso a paso · JUAN PEREZ GOMEZ/i)).not.toBeInTheDocument();
  });

  it("muestra estado vacío real cuando no hay CFDI tipo N y permite cotejo manual opcional", async () => {
    cargarRecibosMock.mockResolvedValue({
      recibos: [],
      origenPrincipal: "ninguno",
      totalServidor: 0,
      truncado: false,
      conteos: { total: 0, vigentes: 0, cancelados: 0 },
    });

    render(<ValidacionIsrNominaPanel organizationId="org-1" legalEntityId="ent-1" />);

    await waitFor(() => {
      expect(
        screen.getByText(/Aún no hay recibos CFDI de nómina tipo N registrados/i),
      ).toBeInTheDocument();
    });

    fireEvent.change(screen.getByPlaceholderText("Nombre del trabajador"), {
      target: { value: "PEDRO RUIZ" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Validar Recibo" }));

    expect(screen.getByText("PEDRO RUIZ")).toBeInTheDocument();
    expect(screen.getByText("Manual")).toBeInTheDocument();
  });
});
