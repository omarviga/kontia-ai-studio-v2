import { describe, expect, it } from "vitest";
import {
  DIAS_POR_PERIODICIDAD,
  SECCION_ANEXO8_RMF,
  SUBSIDIO_EMPLEO_2026,
  TARIFAS_ISR_ANEXO8_2026,
  TARIFAS_ISR_MOTOR_FISCAL,
  calcularIsrConSubsidioUma,
  mapearPeriodicidadNomina,
} from "@/kontia/services/motorFiscal";

describe("motorFiscal — tarifas ISR Anexo 8 RMF 2026 y subsidio UMA", () => {
  it("expone tarifas completas mensual (B.V), quincenal (B.IV) y decenal (B.III) con límites consecutivos", () => {
    for (const p of ["mensual", "quincenal", "decenal"] as const) {
      const tabla = TARIFAS_ISR_MOTOR_FISCAL[p];
      expect(tabla).toHaveLength(11);
      expect(tabla).toEqual(TARIFAS_ISR_ANEXO8_2026[p]);
      expect(tabla[0]?.limiteInferior).toBe(0.01);
      expect(tabla[0]?.tasaMarginal).toBe(1.92);
      expect(tabla[10]?.limiteSuperior).toBeNull();
      expect(tabla[10]?.tasaMarginal).toBe(35);
      for (let i = 0; i < tabla.length - 1; i++) {
        expect(tabla[i]?.limiteSuperior).toBe(
          Math.round(((tabla[i + 1]?.limiteInferior ?? 0) - 0.01) * 100) / 100,
        );
      }
    }

    // Valores exactos DOF 28/12/2025 — Apartado B, Fracción III (decenal, 10 días)
    expect(TARIFAS_ISR_MOTOR_FISCAL.decenal[1]).toMatchObject({
      limiteInferior: 277.81,
      limiteSuperior: 2358.1,
      cuotaFija: 5.3,
      tasaMarginal: 6.4,
    });
    expect(TARIFAS_ISR_MOTOR_FISCAL.decenal[10]).toMatchObject({
      limiteInferior: 140013.81,
      limiteSuperior: null,
      cuotaFija: 43910.7,
      tasaMarginal: 35,
    });
    expect(DIAS_POR_PERIODICIDAD.decenal).toBe(10);
    expect(SECCION_ANEXO8_RMF.decenal).toBe("B.III (decenal, 10 días)");
  });

  it("mapea clave SAT 10 y etiqueta Decenal con exactitud", () => {
    expect(mapearPeriodicidadNomina("10")).toEqual({
      periodicidad: "decenal",
      exacta: true,
    });
    expect(mapearPeriodicidadNomina("Decenal")).toEqual({
      periodicidad: "decenal",
      exacta: true,
    });
  });

  it("calcula ISR decenal con subsidio UMA 2026 (enero transitorio y feb–dic general) y concilia", () => {
    // Base decenal $3,000 → ingreso mens. equiv. $9,120.00 <= $11,492.66 (aplica subsidio)
    // Renglón 3 decenal: lím. inf. 2358.11, cuota fija 138.50, tasa 10.88% → ISR bruto 208.34
    const ene = calcularIsrConSubsidioUma({
      baseGravada: 3000,
      periodicidad: "decenal",
      fechaPago: "2026-01-10",
    });
    expect(ene.isrEsperado).toBe(208.34);
    expect(ene.subsidio.esEnero).toBe(true);
    expect(ene.subsidio.umaMensual).toBe(SUBSIDIO_EMPLEO_2026.enero.umaMensual);
    expect(ene.subsidio.subsidioTeoricoPeriodo).toBe(176.39);
    expect(ene.subsidio.subsidioAplicable).toBe(176.39);
    expect(ene.isrNetoEsperado).toBe(31.95);

    const feb = calcularIsrConSubsidioUma({
      baseGravada: 3000,
      periodicidad: "decenal",
      fechaPago: "2026-06-10",
      isrDeclarado: 32.14,
    });
    expect(feb.subsidio.esEnero).toBe(false);
    expect(feb.subsidio.umaMensual).toBe(SUBSIDIO_EMPLEO_2026.general.umaMensual);
    expect(feb.subsidio.subsidioTeoricoPeriodo).toBe(176.2);
    expect(feb.isrNetoEsperado).toBe(32.14);
    expect(feb.estado).toBe("correcto");
    expect(feb.fundamento).toContain("B.III (decenal, 10 días)");
  });

  it("calcula ISR quincenal y mensual respetando tope de subsidio al empleo UMA 2026", () => {
    // Quincenal bajo ($1,500): subsidio teórico > ISR bruto → tope al ISR bruto (ISR neto = 0)
    const quinBajo = calcularIsrConSubsidioUma({
      baseGravada: 1500,
      periodicidad: "quincenal",
      fechaPago: "2026-05-15",
    });
    expect(quinBajo.subsidio.aplica).toBe(true);
    expect(quinBajo.subsidio.subsidioAplicable).toBe(quinBajo.isrEsperado);
    expect(quinBajo.isrNetoEsperado).toBe(0);

    // Mensual arriba del tope ($12,000 > $11,492.66): no aplica subsidio
    const menAlto = calcularIsrConSubsidioUma({
      baseGravada: 12000,
      periodicidad: "mensual",
      fechaPago: "2026-05-31",
    });
    expect(menAlto.subsidio.aplica).toBe(false);
    expect(menAlto.subsidio.subsidioAplicable).toBe(0);
    expect(menAlto.isrNetoEsperado).toBe(menAlto.isrEsperado);
  });
});
