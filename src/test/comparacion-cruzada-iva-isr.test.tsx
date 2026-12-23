import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  construirComparacionCruzadaIvaIsr,
  generarCsvComparacionCruzada,
  type EntradaComparacionCruzada,
} from "@/kontia/services/comparacionCruzadaIvaIsrService";

const cargarMock = vi.fn();

vi.mock("@/kontia/services/comparacionCruzadaIvaIsrService", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/kontia/services/comparacionCruzadaIvaIsrService")>();
  return {
    ...actual,
    cargarComparacionCruzadaIvaIsr: (...args: unknown[]) => cargarMock(...args),
  };
});

import { ComparacionCruzadaIvaIsrPanel } from "@/kontia/components/obligaciones/ComparacionCruzadaIvaIsrPanel";

function entradaBase(
  overrides: Partial<EntradaComparacionCruzada> = {},
): EntradaComparacionCruzada {
  return {
    periodo: "2026-06",
    rfcEntidad: "EMP010101AAA",
    toleranciaCentavos: 100,
    ivaBalanza: {
      trasladadoCentavos: 160000,
      acreditableCentavos: 160000,
      retenidoCentavos: 0,
      tieneCuentasTrasladado: true,
      tieneCuentasAcreditable: true,
    },
    cfdis: [
      {
        id: "e-1",
        uuid: "UUID-EMI-1",
        direccion: "emitido",
        cfdiType: "I",
        satStatus: "vigente",
        issueDate: "2026-06-10T12:00:00Z",
        issuerRfc: "EMP010101AAA",
        issuerName: "Empresa Demo SA de CV",
        receiverRfc: "CLI010101BBB",
        subtotalCentavos: 1000000,
        ivaCentavos: 160000,
        retIsrCentavos: 0,
        retIvaCentavos: 0,
        paymentMethod: "PUE",
        currency: "MXN",
      },
      {
        id: "r-1",
        uuid: "UUID-REC-1",
        direccion: "recibido",
        cfdiType: "I",
        satStatus: "vigente",
        issueDate: "2026-06-12T12:00:00Z",
        issuerRfc: "LOPM800101ABC",
        issuerName: "Maria Lopez",
        receiverRfc: "EMP010101AAA",
        subtotalCentavos: 1000000,
        ivaCentavos: 160000,
        retIsrCentavos: 100000,
        retIvaCentavos: 106667,
        paymentMethod: "PUE",
        currency: "MXN",
      },
    ],
    analisisRetenciones: {
      documentos: [
        {
          id: "r-1",
          uuid: "UUID-REC-1",
          tipo: "I",
          estatusSat: "vigente",
          fecha: "2026-06-12",
          emisorRfc: "LOPM800101ABC",
          emisorNombre: "Maria Lopez",
          emisorRegimen: "612",
          receptorRfc: "EMP010101AAA",
          metodoPago: "PUE",
          retencionDiferida: false,
          incluido: true,
          motivoExclusion: null,
          subtotalCentavos: 1000000,
          ivaCentavos: 160000,
          retIsrCentavos: 100000,
          retIvaCentavos: 106667,
          relacionados: [],
          baseServiciosCentavos: 1000000,
          ivaServiciosCentavos: 160000,
          esperadoIsrCentavos: 100000,
          esperadoIvaCentavos: 106667,
          observadoIsrCentavos: 0,
          observadoIvaCentavos: 0,
          diferenciaIsrCentavos: 0,
          diferenciaIvaCentavos: 0,
          estadoIsr: "consistente",
          estadoIva: "consistente",
          estado: "consistente",
          requiereRevisionIsr: false,
          requiereRevisionIva: false,
          reglas: ["RET-ISR-HON-10"],
          conceptos: [],
          advertencias: [],
        },
      ],
      pagosPpd: [],
      resumen: {
        documentos: 1,
        documentosIngresoVigente: 1,
        documentosConServicios: 1,
        documentosConRetencion: 1,
        documentosConRetencionDiferida: 0,
        pagosPpdAnalizados: 0,
        pagosPpdConServicios: 0,
        pagosPpdConRetencion: 0,
        pagosPpdConsistentes: 0,
        pagosPpdFaltantes: 0,
        pagosPpdExcesos: 0,
        pagosPpdIndeterminados: 0,
        pagosPpdNoAplica: 0,
        pagosPpdRequierenRevision: 0,
        esperadoIsrCentavos: 100000,
        esperadoIvaCentavos: 106667,
        declaradoIsrCentavos: 100000,
        declaradoIvaCentavos: 106667,
        faltanteIsrCentavos: 0,
        faltanteIvaCentavos: 0,
        excesoIsrCentavos: 0,
        excesoIvaCentavos: 0,
        observadoIsrCentavos: 0,
        observadoIvaCentavos: 0,
        consistentes: 1,
        faltantes: 0,
        excesos: 0,
        indeterminados: 0,
        noAplica: 0,
        requierenRevision: 0,
        advertencias: [],
      },
    },
    obligaciones: [
      {
        obligationKey: "retenciones_isr",
        obligationName: "Retenciones ISR",
        status: "presentada",
        calculatedAmount: 1000,
        presentedAmount: 1000,
      },
      {
        obligationKey: "retenciones_iva",
        obligationName: "Retenciones IVA",
        status: "presentada",
        calculatedAmount: 1066.67,
        presentedAmount: 1066.67,
      },
    ],
    ...overrides,
  };
}

describe("comparacionCruzadaIvaIsrService", () => {
  it("reporta estado correcto cuando balanza, CFDI, reglas y obligaciones coinciden", () => {
    const res = construirComparacionCruzadaIvaIsr(entradaBase());
    expect(res.estadoGeneral).toBe("correcto");
    expect(res.totalDiscrepancias).toBe(0);
    expect(res.totalAdvertencias).toBe(0);
    expect(res.cfdisPfSinRetencionIsr).toBe(0);
  });

  it("detecta discrepancias de IVA trasladado, acreditable y retenciones ISR vs obligación", () => {
    const base = entradaBase();
    const res = construirComparacionCruzadaIvaIsr({
      ...base,
      ivaBalanza: {
        ...base.ivaBalanza,
        trasladadoCentavos: 120000,
        acreditableCentavos: 140000,
      },
      obligaciones: [
        {
          obligationKey: "retenciones_isr",
          obligationName: "Retenciones ISR",
          status: "presentada",
          calculatedAmount: 800,
          presentedAmount: 800,
        },
        {
          obligationKey: "retenciones_iva",
          obligationName: "Retenciones IVA",
          status: "presentada",
          calculatedAmount: 1066.67,
          presentedAmount: 1066.67,
        },
      ],
    });

    expect(res.estadoGeneral).toBe("discrepancia");
    expect(res.totalDiscrepancias).toBe(3);

    const tras = res.cruces.find((c) => c.codigo === "IVA-TRAS-CFDI-VS-BAL");
    expect(tras?.diferenciaCentavos).toBe(40000);
    expect(tras?.estado).toBe("discrepancia");

    const acred = res.cruces.find((c) => c.codigo === "IVA-ACRED-CFDI-VS-BAL");
    expect(acred?.diferenciaCentavos).toBe(20000);
    expect(acred?.estado).toBe("discrepancia");

    const retIsr = res.cruces.find((c) => c.codigo === "RET-ISR-CFDI-VS-OBLIG");
    expect(retIsr?.diferenciaCentavos).toBe(20000);
    expect(retIsr?.estado).toBe("discrepancia");
  });

  it("explica diferencia de IVA trasladado cuando corresponde íntegramente a facturas PPD", () => {
    const base = entradaBase();
    const res = construirComparacionCruzadaIvaIsr({
      ...base,
      ivaBalanza: {
        ...base.ivaBalanza,
        trasladadoCentavos: 160000,
      },
      cfdis: [
        ...base.cfdis,
        {
          id: "e-ppd",
          uuid: "UUID-EMI-PPD",
          direccion: "emitido",
          cfdiType: "I",
          satStatus: "vigente",
          issueDate: "2026-06-15T12:00:00Z",
          issuerRfc: "EMP010101AAA",
          issuerName: "Empresa Demo SA de CV",
          receiverRfc: "CLI010101BBB",
          subtotalCentavos: 500000,
          ivaCentavos: 80000,
          retIsrCentavos: 0,
          retIvaCentavos: 0,
          paymentMethod: "PPD",
          currency: "MXN",
        },
      ],
    });

    const tras = res.cruces.find((c) => c.codigo === "IVA-TRAS-CFDI-VS-BAL");
    expect(tras?.estado).toBe("advertencia");
    expect(tras?.diferenciaCentavos).toBe(80000);
    expect(tras?.diagnostico).toContain("PPD");
  });

  it("alerta CFDI PUE de persona física con IVA acreditable y sin retención ISR declarada", () => {
    const base = entradaBase();
    const res = construirComparacionCruzadaIvaIsr({
      ...base,
      analisisRetenciones: null,
      cfdis: [
        ...base.cfdis,
        {
          id: "r-pf-sin-ret",
          uuid: "UUID-PF-SIN-RET",
          direccion: "recibido",
          cfdiType: "I",
          satStatus: "vigente",
          issueDate: "2026-06-18T12:00:00Z",
          issuerRfc: "PEPJ900101XYZ",
          issuerName: "Juan Perez",
          receiverRfc: "EMP010101AAA",
          subtotalCentavos: 200000,
          ivaCentavos: 32000,
          retIsrCentavos: 0,
          retIvaCentavos: 0,
          paymentMethod: "PUE",
          currency: "MXN",
        },
      ],
    });

    expect(res.cfdisPfSinRetencionIsr).toBe(1);
    const detalle = res.detallesCfdi.find((d) => d.uuid === "UUID-PF-SIN-RET");
    expect(detalle?.tipoDiscrepancia).toBe("sin_retencion_isr_pf");
    expect(detalle?.severidad).toBe("advertencia");
  });

  it("genera CSV UTF-8 con BOM que incluye cruces y detalle por CFDI", () => {
    const res = construirComparacionCruzadaIvaIsr(entradaBase());
    const csv = generarCsvComparacionCruzada(res);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain("IVA-TRAS-CFDI-VS-BAL");
    expect(csv).toContain("UUID-REC-1");
  });
});

describe("ComparacionCruzadaIvaIsrPanel", () => {
  beforeEach(() => {
    cargarMock.mockReset();
  });

  it("muestra KPIs, matriz de cruces y permite filtrar el detalle por CFDI", async () => {
    const base = entradaBase();
    const resumenConPf = construirComparacionCruzadaIvaIsr({
      ...base,
      analisisRetenciones: null,
      cfdis: [
        ...base.cfdis,
        {
          id: "r-pf",
          uuid: "UUID-PF-999",
          direccion: "recibido",
          cfdiType: "I",
          satStatus: "vigente",
          issueDate: "2026-06-20T12:00:00Z",
          issuerRfc: "GOML850505ABC",
          issuerName: "Luis Gomez",
          receiverRfc: "EMP010101AAA",
          subtotalCentavos: 300000,
          ivaCentavos: 48000,
          retIsrCentavos: 0,
          retIvaCentavos: 0,
          paymentMethod: "PUE",
          currency: "MXN",
        },
      ],
    });
    cargarMock.mockResolvedValue(resumenConPf);

    render(
      <ComparacionCruzadaIvaIsrPanel
        organizationId="org-1"
        legalEntityId="ent-1"
        rfcEntidad="EMP010101AAA"
        periodo="2026-06"
        obligaciones={base.obligaciones}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText("IVA trasladado: CFDI emitidos vs. Balanza")).toBeTruthy();
    });
    expect(screen.getByText(/Matriz de cruces \(7\)/)).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: /Detalle por CFDI/i }));
    await waitFor(() => {
      expect(screen.getByText("Luis Gomez")).toBeTruthy();
      expect(screen.getByText("Maria Lopez")).toBeTruthy();
    });

    fireEvent.change(screen.getByLabelText("Filtrar CFDI por tipo de hallazgo"), {
      target: { value: "pf_sin_ret" },
    });
    expect(screen.getByText("Luis Gomez")).toBeTruthy();
    expect(screen.queryByText("Maria Lopez")).toBeNull();

    fireEvent.change(screen.getByLabelText("Tolerancia de conciliación fiscal"), {
      target: { value: "1" },
    });
    await waitFor(() => {
      expect(cargarMock).toHaveBeenCalledTimes(2);
    });
  });

  it("muestra estado de error con botón de reintento si falla la carga", async () => {
    cargarMock.mockRejectedValueOnce(new Error("Fallo de red simulado"));
    render(
      <ComparacionCruzadaIvaIsrPanel
        organizationId="org-1"
        legalEntityId="ent-1"
        rfcEntidad="EMP010101AAA"
        periodo="2026-06"
        obligaciones={[]}
      />,
    );

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("Fallo de red simulado");
    });

    cargarMock.mockResolvedValueOnce(
      construirComparacionCruzadaIvaIsr(
        entradaBase({
          cfdis: [],
          ivaBalanza: {
            trasladadoCentavos: 0,
            acreditableCentavos: 0,
            retenidoCentavos: 0,
            tieneCuentasTrasladado: false,
            tieneCuentasAcreditable: false,
          },
          analisisRetenciones: null,
          obligaciones: [],
        }),
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    await waitFor(() => {
      expect(screen.getByText(/Sin movimientos de IVA ni retenciones para 2026-06/i)).toBeTruthy();
    });
  });
});
