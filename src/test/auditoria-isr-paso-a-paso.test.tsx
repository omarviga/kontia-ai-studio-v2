import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  TOLERANCIA_ISR_PESOS,
  calcularDesgloseIsrAnexo8,
  calcularIsrAnexo8,
  mapearPeriodicidadNomina,
  obtenerTablaIsrAnexo8,
  validarRetencionesIsrNomina,
} from "@/kontia/services/validadorIsrNomina";
import { AuditoriaIsrPasoAPasoPanel } from "@/kontia/components/nomina/AuditoriaIsrPasoAPasoPanel";
import { ValidacionIsrNominaPanel } from "@/kontia/components/nomina/ValidacionIsrNominaPanel";
import {
  mapearDfnAReciboExportable,
  type ReciboNominaExportable,
} from "@/kontia/services/nominaExportService";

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

  it("preserva deducciones asociadas, subsidio al empleo y fuentes de datos al mapear DFN real", () => {
    const recibo = mapearDfnAReciboExportable({
      id: "doc-real-1",
      uuid_cfdi: "aaaa1111-bbbb-2222-cccc-333333333333",
      issue_date: "2026-11-15T10:00:00",
      subtotal: 9000,
      total: 7400,
      fiscal_document_parties: [
        { role: "RECEIVER", rfc: "PEGJ800101XYZ", business_name: "JUAN PEREZ REAL" },
      ],
      sat_metadata: { sat_status: "Vigente", cancelled: false },
      document_complements: [
        {
          payload: {
            nomina: {
              accounting: { fiscalYear: 2026, month: 11, periodicity: "04" },
              employee: { employeeNumber: "42", rfc: "PEGJ800101XYZ" },
              earnings: [
                {
                  code: "001",
                  description: "Sueldo",
                  taxableAmount: 8500,
                  exemptAmount: 500,
                  amount: 9000,
                },
              ],
              deductions: [
                { code: "002", description: "ISR retenido", amount: 889.06 },
                { code: "001", description: "IMSS obrero", amount: 210.94 },
                { code: "010", description: "Crédito vivienda", amount: 400 },
                { code: "018", description: "Caja de ahorro", amount: 150 },
                { code: "071", description: "Ajuste en subsidio ISR", amount: 25 },
              ],
              otherPayments: [{ code: "002", description: "Subsidio para el empleo", amount: 75 }],
              totals: {
                totalEarnings: 9000,
                taxableAmount: 0, // fuerza suma por percepciones
                exemptAmount: 0,
                totalDeductions: 1675,
                totalOtherPayments: 75,
                netAmount: 7400,
              },
            },
          },
        },
      ],
    });

    expect(recibo.gravado).toBe(8500);
    expect(recibo.exento).toBe(500);
    expect(recibo.fuenteGravado).toBe("suma_percepciones");
    expect(recibo.fuenteIsr).toBe("deduccion_002");
    expect(recibo.isrRetenido).toBe(889.06); // no duplica clave 071
    expect(recibo.imssObrero).toBe(210.94);
    expect(recibo.infonavit).toBe(400);
    expect(recibo.otrasDeducciones).toBe(175); // 150 + 25
    expect(recibo.subsidioEmpleo).toBe(75);
    expect(recibo.sumaDeduccionesDetalle).toBe(1675);
    expect(recibo.deduccionesDetalle).toHaveLength(5);
    expect(recibo.otrosPagosDetalle).toHaveLength(1);
    expect(recibo.periodicidadClave).toBe("04");
  });

  it("detecta alertas de integridad y suma deducciones asociadas en validarRetencionesIsrNomina", () => {
    const reporte = validarRetencionesIsrNomina([
      {
        id: "r1",
        nombre: "TRABAJADOR CATORCENAL",
        baseGravada: 8500,
        periodicidad: "quincenal",
        periodicidadOriginal: "Catorcenal",
        periodicidadExacta: false,
        isrDeclarado: 500,
        imssObrero: 200,
        infonavit: 300,
        otrasDeducciones: 100,
        totalDeduccionesCfdi: 1150,
        sumaDeduccionesDetalle: 1100,
        subsidioEmpleo: 50,
        fuenteIsr: "respaldo_taxes_withheld",
        fuenteGravado: "fallback_percepciones",
        deduccionesDetalle: [
          { code: "002", description: "ISR", amount: 500, category: "ISR" },
          { code: "001", description: "IMSS", amount: 200, category: "IMSS" },
          { code: "010", description: "INFONAVIT", amount: 300, category: "INFONAVIT" },
          { code: "018", description: "Ahorro", amount: 100, category: "OTRO" },
        ],
      },
    ]);

    expect(reporte.totalConAlertas).toBe(1);
    expect(reporte.totalDescuadresDeducciones).toBe(1);
    expect(reporte.sumaImssObrero).toBe(200);
    expect(reporte.sumaInfonavit).toBe(300);
    expect(reporte.sumaOtrasDeducciones).toBe(100);
    expect(reporte.sumaSubsidioEmpleo).toBe(50);

    const codigos = reporte.detalles[0]?.alertas.map((a) => a.codigo) ?? [];
    expect(codigos).toContain("periodicidad_aproximada");
    expect(codigos).toContain("base_inferida");
    expect(codigos).toContain("isr_respaldo");
    expect(codigos).toContain("subsidio_aplicado");
    expect(codigos).toContain("descuadre_deducciones");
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

  it("carga recibos CFDI tipo N reales, excluye cancelados por defecto y despliega deducciones asociadas", async () => {
    const isrExacto = calcularDesgloseIsrAnexo8(3500, "semanal").isrEsperado;
    cargarRecibosMock.mockResolvedValue({
      recibos: [
        crearReciboCfdi({
          id: "dfn-ok",
          nombre: "JUAN PEREZ GOMEZ",
          periodicidad: "Semanal",
          periodicidadClave: "02",
          gravado: 3500,
          percepciones: 3800,
          exento: 300,
          isrRetenido: isrExacto,
          imssObrero: 120,
          infonavit: 250,
          otrasDeducciones: 80,
          deducciones: isrExacto + 450,
          sumaDeduccionesDetalle: isrExacto + 450,
          subsidioEmpleo: 40,
          fuenteIsr: "deduccion_002",
          fuenteGravado: "cfdi_total_gravado",
          deduccionesDetalle: [
            { code: "002", description: "ISR retenido", amount: isrExacto, category: "ISR" },
            { code: "001", description: "IMSS obrero", amount: 120, category: "IMSS" },
            { code: "010", description: "Crédito vivienda", amount: 250, category: "INFONAVIT" },
            { code: "018", description: "Caja de ahorro", amount: 80, category: "OTRO" },
          ],
          otrosPagosDetalle: [{ code: "002", description: "Subsidio para el empleo", amount: 40 }],
        }),
        crearReciboCfdi({
          id: "dfn-canc",
          nombre: "RECIBO CANCELADO SAT",
          estatusSat: "CANCELADO",
        }),
        crearReciboCfdi({
          id: "disp-skip",
          origen: "dispersion",
          nombre: "SOLO DISPERSION",
        }),
      ],
      origenPrincipal: "cfdi_dfn",
      totalServidor: 3,
      truncado: false,
      conteos: { total: 3, vigentes: 2, cancelados: 1 },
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
    expect(screen.queryByText("RECIBO CANCELADO SAT")).not.toBeInTheDocument();

    // Activar cancelados los muestra etiquetados
    fireEvent.click(screen.getByLabelText(/Incluir cancelados \(1\)/i));
    expect(screen.getByText("RECIBO CANCELADO SAT")).toBeInTheDocument();
    expect(screen.getByText("Cancelado")).toBeInTheDocument();

    // Volver a excluir cancelados y auditar el vigente
    fireEvent.click(screen.getByLabelText(/Incluir cancelados \(1\)/i));
    const botonesAuditar = screen.getAllByRole("button", { name: "Auditar" });
    expect(botonesAuditar).toHaveLength(1);

    const primero = botonesAuditar[0];
    if (!primero) throw new Error("Falta botón Auditar");
    fireEvent.click(primero);
    expect(screen.getByText(/Auditoría paso a paso · JUAN PEREZ GOMEZ/i)).toBeInTheDocument();
    expect(
      screen.getByRole("list", { name: /Pasos del cálculo de ISR Anexo 8 RMF/i }),
    ).toBeInTheDocument();
    expect(screen.getByText("Deducciones asociadas del CFDI tipo N")).toBeInTheDocument();
    expect(screen.getByText("Suma cuadrada")).toBeInTheDocument();
    expect(screen.getByText("Crédito vivienda")).toBeInTheDocument();
    expect(screen.getByText(/ISR neto efectivo/i)).toBeInTheDocument();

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

    fireEvent.click(screen.getByRole("button", { name: /Agregar recibo manual para cotejar/i }));
    fireEvent.change(screen.getByPlaceholderText("Nombre del trabajador"), {
      target: { value: "PEDRO RUIZ" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Validar Recibo" }));

    expect(screen.getByText("PEDRO RUIZ")).toBeInTheDocument();
    expect(screen.getByText("Manual")).toBeInTheDocument();
  });
});
