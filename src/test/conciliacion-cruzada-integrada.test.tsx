import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { strFromU8, unzipSync } from "fflate";
import {
  construirComparacionCruzadaIvaIsr,
  type ResumenComparacionCruzada,
} from "@/kontia/services/comparacionCruzadaIvaIsrService";
import { construirDefinicionPdfConciliacionCruzada } from "@/kontia/services/conciliacionCruzadaPdfService";
import {
  construirPaqueteMensualZip,
  sha256Hex,
  type ManifiestoPaqueteMensual,
} from "@/kontia/services/paqueteMensualExportService";
import type { PaqueteMensual } from "@/kontia/services/paqueteMensualService";

const cargarMock = vi.fn();
const descargarPdfMock = vi.fn();

vi.mock("@/kontia/services/comparacionCruzadaIvaIsrService", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/kontia/services/comparacionCruzadaIvaIsrService")>();
  return {
    ...actual,
    cargarComparacionCruzadaIvaIsr: (...args: unknown[]) => cargarMock(...args),
  };
});

vi.mock("@/kontia/services/conciliacionCruzadaPdfService", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/kontia/services/conciliacionCruzadaPdfService")>();
  return {
    ...actual,
    descargarPdfConciliacionCruzada: (...args: unknown[]) => descargarPdfMock(...args),
  };
});

import { ComparacionCruzadaIvaIsrPanel } from "@/kontia/components/obligaciones/ComparacionCruzadaIvaIsrPanel";

function resumenBase(): ResumenComparacionCruzada {
  return construirComparacionCruzadaIvaIsr({
    periodo: "2026-06",
    rfcEntidad: "EMP010101AAA",
    toleranciaCentavos: 100,
    ivaBalanza: {
      trasladadoCentavos: 160000,
      acreditableCentavos: 120000,
      retenidoCentavos: 0,
      tieneCuentasTrasladado: true,
      tieneCuentasAcreditable: true,
    },
    cfdis: [
      {
        id: "e-1",
        uuid: "UUID-EMI-0001",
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
        uuid: "UUID-REC-0001",
        direccion: "recibido",
        cfdiType: "I",
        satStatus: "vigente",
        issueDate: "2026-06-15T12:00:00Z",
        issuerRfc: "LOPM800101ABC",
        issuerName: "Maria Lopez",
        receiverRfc: "EMP010101AAA",
        subtotalCentavos: 1000000,
        ivaCentavos: 160000,
        retIsrCentavos: 0,
        retIvaCentavos: 0,
        paymentMethod: "PUE",
        currency: "MXN",
      },
    ],
    analisisRetenciones: null,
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
        calculatedAmount: 0,
        presentedAmount: 0,
      },
    ],
  });
}

function paqueteMinimo(): PaqueteMensual {
  return {
    encabezado: {
      legalEntityId: "ent-1",
      rfc: "EMP010101AAA",
      nombre: "Empresa Demo SA de CV",
      regimen: "601",
      anio: 2026,
      mes: 6,
      periodoId: "per-2026-06",
      periodoEstado: "open",
    },
    declaracion: {
      iva: {
        trasladadoCentavos: 160000,
        acreditableCentavos: 120000,
        retenidoCentavos: 0,
        saldoAFavorAnteriorCentavos: 0,
        aCargoCentavos: 40000,
        aFavorCentavos: 0,
        advertencias: [],
      },
      isr: {
        ingresosMesCentavos: 1000000,
        coeficienteUtilidad: 0.12,
        utilidadEstimadaCentavos: 120000,
        isrCentavos: 36000,
        advertencias: [],
      },
      advertencias: [],
    } as unknown as PaqueteMensual["declaracion"],
    diot: {
      filas: [],
      resumen: {
        proveedores: 0,
        base16: 0,
        iva16: 0,
        retIva: 0,
        retIsr: 0,
        base0: 0,
        baseImportacion16: 0,
        ivaImportacion16: 0,
        sinClasificar: 0,
        notasNetea: 0,
        pagosPpd: 0,
        conAdvertencias: 0,
      },
      validacion: { valido: true, errores: [] },
    },
    anexo24: {
      archivos: [],
      errores: [],
      cuentas: 0,
      polizas: 0,
    },
    obligaciones: {
      rows: [],
      resumen: {
        total: 0,
        pendientes: 0,
        presentadas: 0,
        vencidas: 0,
        porVencer: 0,
      } as unknown as PaqueteMensual["obligaciones"]["resumen"],
    },
    nomina: { estado: "Sin CFDI de nómina en el período" },
    listo: true,
    razones: [],
  };
}

describe("conciliación fiscal cruzada integrada en declaraciones y cierres", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    descargarPdfMock.mockResolvedValue("conciliacion-iva-isr-EMP010101AAA-2026-06.pdf");
  });

  it("construye el PDF horizontal con KPIs, los 7 cruces y alertas CFDI", () => {
    const resumen = resumenBase();
    const doc = construirDefinicionPdfConciliacionCruzada(resumen, {
      empresaNombre: "Empresa Demo SA de CV",
      generadoEn: "23/12/2026 10:00",
    });

    expect(doc.pageOrientation).toBe("landscape");
    const json = JSON.stringify(doc.content);
    expect(json).toContain("Empresa Demo SA de CV");
    expect(json).toContain("EMP010101AAA");
    expect(json).toContain("2026-06");
    for (const cruce of resumen.cruces) {
      expect(json).toContain(cruce.codigo);
    }
    expect(json).toContain("LOPM800101ABC");
  });

  it("avisa cuando no existen alertas individuales de CFDI en el PDF", () => {
    const resumen = construirComparacionCruzadaIvaIsr({
      periodo: "2026-06",
      rfcEntidad: "EMP010101AAA",
      ivaBalanza: {
        trasladadoCentavos: 160000,
        acreditableCentavos: 0,
        retenidoCentavos: 0,
        tieneCuentasTrasladado: true,
        tieneCuentasAcreditable: true,
      },
      cfdis: [
        {
          id: "e-1",
          uuid: "UUID-EMI-OK",
          direccion: "emitido",
          cfdiType: "I",
          satStatus: "vigente",
          issueDate: "2026-06-10T12:00:00Z",
          issuerRfc: "EMP010101AAA",
          issuerName: "Empresa Demo",
          receiverRfc: "CLI010101BBB",
          subtotalCentavos: 1000000,
          ivaCentavos: 160000,
          retIsrCentavos: 0,
          retIvaCentavos: 0,
          paymentMethod: "PUE",
          currency: "MXN",
        },
      ],
      analisisRetenciones: null,
      obligaciones: [],
    });

    const doc = construirDefinicionPdfConciliacionCruzada(resumen);
    expect(JSON.stringify(doc.content)).toContain(
      "No se detectaron discrepancias individuales a nivel de CFDI en el período.",
    );
  });

  it("permite montar ComparacionCruzadaIvaIsrPanel sin obligaciones, notifica onResumenCargado y exporta PDF", async () => {
    const resumen = resumenBase();
    cargarMock.mockResolvedValue(resumen);
    const onResumenCargado = vi.fn();

    render(
      <ComparacionCruzadaIvaIsrPanel
        organizationId="org-1"
        legalEntityId="ent-1"
        rfcEntidad="EMP010101AAA"
        empresaNombre="Empresa Demo SA de CV"
        periodo="2026-06"
        onResumenCargado={onResumenCargado}
      />,
    );

    await waitFor(() => {
      expect(cargarMock).toHaveBeenCalledWith(
        expect.objectContaining({
          organizationId: "org-1",
          legalEntityId: "ent-1",
          rfcEntidad: "EMP010101AAA",
          anio: 2026,
          mes: 6,
        }),
      );
      expect(onResumenCargado).toHaveBeenCalledWith(resumen);
    });

    const btnPdf = await screen.findByRole("button", { name: /Exportar PDF/i });
    fireEvent.click(btnPdf);

    await waitFor(() => {
      expect(descargarPdfMock).toHaveBeenCalledWith(resumen, {
        empresaNombre: "Empresa Demo SA de CV",
      });
    });
  });

  it("incluye el CSV de conciliación cruzada y su SHA-256 dentro del paquete mensual ZIP", async () => {
    const resumen = resumenBase();
    const res = await construirPaqueteMensualZip(paqueteMinimo(), {
      conciliacionCruzada: resumen,
    });

    const entradas = unzipSync(res.bytes);
    const rutaCsv = "conciliacion/conciliacion_iva_isr_EMP010101AAA_202606.csv";
    expect(entradas[rutaCsv]).toBeDefined();

    const rawCsv = entradas[rutaCsv]!;
    expect(Array.from(rawCsv.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
    const csv = strFromU8(rawCsv);
    expect(csv).toContain("IVA-TRAS-CFDI-VS-BAL");
    expect(csv).toContain("RET-ISR-CFDI-VS-OBLIG");

    const manifiesto = JSON.parse(
      strFromU8(entradas["MANIFIESTO.json"]!),
    ) as ManifiestoPaqueteMensual;
    expect(manifiesto.conciliacionCruzada).toEqual({
      estadoGeneral: resumen.estadoGeneral,
      totalCruces: resumen.totalCruces,
      totalCorrectos: resumen.totalCorrectos,
      totalAdvertencias: resumen.totalAdvertencias,
      totalDiscrepancias: resumen.totalDiscrepancias,
      cfdisPfSinRetencionIsr: resumen.cfdisPfSinRetencionIsr,
      toleranciaCentavos: resumen.toleranciaCentavos,
    });

    const registroCsv = manifiesto.archivos.find((a) => a.ruta === rutaCsv);
    expect(registroCsv).toBeDefined();
    expect(await sha256Hex(entradas[rutaCsv]!)).toBe(registroCsv!.sha256);
  });

  it("mantiene conciliacionCruzada en null si no se pasa en el paquete mensual ZIP", async () => {
    const res = await construirPaqueteMensualZip(paqueteMinimo());
    const entradas = unzipSync(res.bytes);
    expect(Object.keys(entradas).some((k) => k.startsWith("conciliacion/"))).toBe(false);
    const manifiesto = JSON.parse(
      strFromU8(entradas["MANIFIESTO.json"]!),
    ) as ManifiestoPaqueteMensual;
    expect(manifiesto.conciliacionCruzada).toBeNull();
  });
});
