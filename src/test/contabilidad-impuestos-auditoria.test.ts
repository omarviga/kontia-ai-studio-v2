import { describe, expect, it } from "vitest";
import {
  aCentavos,
  calcularIvaSugerido,
  clasificarCuenta,
} from "@/kontia/services/calculoImpuestosService";
import { construirDiot, entero } from "@/kontia/services/diotService";
import { calcular601 } from "@/kontia/services/fiscal/motor601";
import { proyectarAlCierre } from "@/kontia/services/proyeccionFiscalService";

describe("Auditoría contabilidad de impuestos — regresiones fiscales", () => {
  it("clasifica cuentas IVA oficiales Anexo 24 (118/208) y legacy (106/203) excluyendo PPD (119/209)", () => {
    expect(clasificarCuenta({ code: "118.01", satGroupingCode: "118.01" }).rol).toBe(
      "iva_acreditable",
    );
    expect(clasificarCuenta({ code: "208.01", satGroupingCode: "208.01" }).rol).toBe(
      "iva_trasladado",
    );
    expect(clasificarCuenta({ code: "110000300000", satGroupingCode: "106.01" }).rol).toBe(
      "iva_acreditable",
    );
    expect(clasificarCuenta({ code: "210000200000", satGroupingCode: "203.01" }).rol).toBe(
      "iva_trasladado",
    );
    expect(clasificarCuenta({ code: "119.01", satGroupingCode: "119.01" }).rol).toBeNull();
    expect(clasificarCuenta({ code: "209.01", satGroupingCode: "209.01" }).rol).toBeNull();

    const iva = calcularIvaSugerido({
      filas: [
        { code: "208.01", satGroupingCode: "208.01", abonos: 1600, cargos: 0 },
        { code: "118.01", satGroupingCode: "118.01", cargos: 800, abonos: 0 },
        { code: "119.01", satGroupingCode: "119.01", cargos: 500, abonos: 0 }, // PPD: no acredita
        { code: "209.01", satGroupingCode: "209.01", abonos: 900, cargos: 0 }, // PPD: no traslada
      ],
    });
    expect(iva.trasladadoCentavos).toBe(160000);
    expect(iva.acreditableCentavos).toBe(80000);
    expect(iva.aCargoCentavos).toBe(80000);
  });

  it("maneja notación científica en aCentavos sin lanzar error", () => {
    expect(aCentavos(1e-7)).toBe(0);
    expect(aCentavos("1.23e2")).toBe(12300);
  });

  it("proyectarAlCierre descuenta saldoAFavorAnterior una sola vez y no lo multiplica por factor", () => {
    // Día 10 de 30 → factor = 3.
    // Flujo real del mes = $5,000 a cargo; saldo a favor anterior = $2,000 → corte = $3,000.
    // Proyección correcta: ($5,000 × 3) − $2,000 = $13,000 (NO $3,000 × 3 = $9,000).
    const res = proyectarAlCierre({
      ivaCorteCentavos: 300000,
      isrCorteCentavos: 100000,
      diasTranscurridos: 10,
      diasMes: 30,
      saldoAFavorAnteriorCentavos: 200000,
    });
    expect(res.factor).toBe(3);
    expect(res.ivaProyectadoCentavos).toBe(1300000);
    expect(res.isrProyectadoCentavos).toBe(300000);
  });

  it("DIOT resta descuentos (Anexo 20), usa ivaBase en tasa mixta y tolera deriva float en entero()", () => {
    expect(entero(1450.5)).toBe(1450);
    expect(entero(1450.5000000000002)).toBe(1450);
    expect(entero(1450.51)).toBe(1451);

    const { filas } = construirDiot(
      [
        {
          uuid: "u-desc",
          tipo: "I",
          estatusSat: "Vigente",
          fecha: "2026-06-10",
          emisorRfc: "AAA010101AAA",
          emisorNombre: "PROVEEDOR DESCUENTO SA",
          subtotal: 10000,
          descuento: 2000,
          iva: 1280, // 16 % sobre $8,000 netos
        },
        {
          uuid: "u-mix",
          tipo: "I",
          estatusSat: "Vigente",
          fecha: "2026-06-11",
          emisorRfc: "BBB010101BBB",
          emisorNombre: "TIENDA TASA MIXTA SA",
          subtotal: 1500,
          ivaBase: 1000,
          iva: 160,
        },
      ],
      { rfcReceptor: "EMP010101EMP" },
    );

    const desc = filas.find((f) => f.rfc === "AAA010101AAA");
    expect(desc?.base16).toBe(8000);
    expect(desc?.iva16Acreditable).toBe(1280);
    expect(desc?.baseNoClasificada).toBe(0);

    const mix = filas.find((f) => f.rfc === "BBB010101BBB");
    expect(mix?.base16).toBe(1000);
    expect(mix?.iva16Acreditable).toBe(160);
    expect(mix?.base0).toBe(500);
    expect(mix?.baseNoClasificada).toBe(0);
    expect(mix?.advertencias.some((a) => a.includes("tasa mixta"))).toBe(true);
  });

  it("motor601 reporta modo provisional en meses 1–11 con coeficiente y anual en mes 12", () => {
    const baseInput = {
      regimeCode: "601",
      registroConfirmado: true,
      lineas: [
        {
          id: "l1",
          entryId: "e1",
          accountType: "revenue",
          debit: 0,
          credit: 100000,
          activityId: "act-1",
        },
      ],
      ivaTrasladadoCentavos: 16000,
      ivaAcreditableCentavos: 10000,
      ivaRetenidoCentavos: 0,
      ivaNoAcreditableCentavos: 7000,
      iva69bDefinitivoCentavos: 5000,
      retencionesIsrCentavos: 0,
      retencionesIvaCentavos: 0,
      coeficienteAnual: 0.25,
    };

    const provisional = calcular601({ ...baseInput, periodo: { year: 2026, month: 6 } });
    expect(provisional.isr.modo).toBe("provisional");
    expect(provisional.iva.acreditableCentavos).toBe(0);

    const anual = calcular601({ ...baseInput, periodo: { year: 2026, month: 12 } });
    expect(anual.isr.modo).toBe("anual");
  });
});
