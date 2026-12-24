import { describe, expect, it } from "vitest";
import {
  obtenerParametrosEjercicio,
  resolverSubsidioParaFecha,
  resolverUmaParaFecha,
} from "@/kontia/data/parametrosFiscales";
import { auditarRecibo } from "@/kontia/services/auditorIsrCfdi";
import { CEAV_2027, CEAV_POR_ANIO, tasaCEAV } from "@/kontia/services/imssCalculo";
import { simularNomina } from "@/kontia/services/simuladorNomina";
import { calcularSubsidioEmpleo2026 } from "@/kontia/services/validadorIsrNomina";

const recibo = (gravado: number, isr: number, periodicity = "04", fecha = "2027-01-15") =>
  ({
    document: { fechaPago: fecha },
    accounting: { periodicity },
    earnings: [{ code: "001", taxableAmount: gravado }],
    deductions: [{ code: "002", amount: isr }],
    otherPayments: [],
  }) as unknown as Parameters<typeof auditarRecibo>[0];

describe("Parámetros fiscales por ejercicio (2026 y 2027)", () => {
  it("expone SMG y CEAV oficiales de 2027 y marca UMA feb-dic y subsidio como pendientes DOF", () => {
    const p2027 = obtenerParametrosEjercicio(2027);
    expect(p2027.salariosMinimos.general).toBe(348.12);
    expect(p2027.salariosMinimos.zlfn).toBe(462.91);
    expect(p2027.salariosMinimos.estado).toBe("oficial");
    expect(p2027.ceavPatronal).toEqual(CEAV_2027);
    expect(p2027.ceavEstado).toBe("oficial");
    expect(p2027.tarifaIsrAnexo8.estado).toBe("sin_cambio_art152");
    expect(p2027.subsidio.configurado).toBe(false);
    expect(p2027.subsidio.estado).toBe("pendiente_dof");

    const umaEne2027 = resolverUmaParaFecha("2027-01-15");
    expect(umaEne2027.diaria).toBe(117.31);
    expect(umaEne2027.provisional).toBe(false);

    const umaFeb2027 = resolverUmaParaFecha("2027-02-15");
    expect(umaFeb2027.diaria).toBe(117.31);
    expect(umaFeb2027.provisional).toBe(true);
    expect(umaFeb2027.estado).toBe("pendiente_dof");

    const sub2027 = resolverSubsidioParaFecha(2027, "2027-01-15");
    expect(sub2027.configurado).toBe(false);
  });

  it("aplica tasas CEAV 2027 progresivas correctamente", () => {
    expect(tasaCEAV(348.12, 117.31, 348.12, CEAV_POR_ANIO, 2027)).toBe(3.15);
    expect(tasaCEAV(600, 117.31, 348.12, CEAV_POR_ANIO, 2027)).toBe(8.603);
  });

  it("audita recibos 2027 sin subsidio y envía a revisión solo los sujetos a subsidio pendiente", () => {
    const alto = auditarRecibo(recibo(8000, 799.46, "04", "2027-01-15"));
    expect(alto.estado).toBe("correcto");
    expect(alto.ejercicio).toBe(2027);
    expect(alto.notas.some((n) => n.includes("Art. 152 LISR"))).toBe(true);

    const bajo = auditarRecibo(recibo(4000, 0, "04", "2027-01-15"));
    expect(bajo.estado).toBe("revisar");
    expect(bajo.notas.some((n) => n.toLowerCase().includes("subsidio"))).toBe(true);

    const subValidador = calcularSubsidioEmpleo2026(4000, "quincenal", 250, "2027-01-15");
    expect(subValidador.aplica).toBe(false);
    expect(subValidador.subsidioAplicable).toBe(0);
    expect(subValidador.fundamento).toContain("pendiente");
  });

  it("simula nómina 2027 con SMG oficial ($348.12 / $462.91) y CEAV 2027", () => {
    expect(() =>
      simularNomina({
        salario: 315.04,
        fecha: "2027-01-15",
        ingreso: "2025-01-01",
        periodicidad: "quincenal",
        zona: 2,
        oficio: 0,
        aguinaldo: 15,
        primaVacacional: 25,
        riesgo: 0.5,
      }),
    ).toThrow(/348\.12/);

    expect(() =>
      simularNomina({
        salario: 440.87,
        fecha: "2027-01-15",
        ingreso: "2025-01-01",
        periodicidad: "quincenal",
        zona: 3,
        oficio: 0,
        aguinaldo: 15,
        primaVacacional: 25,
        riesgo: 0.5,
      }),
    ).toThrow(/462\.91/);

    const ene2027 = simularNomina({
      salario: 600,
      fecha: "2027-01-15",
      ingreso: "2025-01-01",
      periodicidad: "quincenal",
      zona: 2,
      oficio: 0,
      aguinaldo: 15,
      primaVacacional: 25,
      riesgo: 0.5,
    });
    expect(ene2027.ejercicio).toBe(2027);
    expect(ene2027.minimo).toBe(348.12);
    expect(ene2027.uma).toBe(117.31);
    expect(ene2027.tasaCeavPatronal).toBe(8.603);
    expect(ene2027.advertencias.some((a) => a.includes("UMA 2027"))).toBe(false);

    const feb2027 = simularNomina({
      salario: 600,
      fecha: "2027-02-15",
      ingreso: "2025-01-01",
      periodicidad: "quincenal",
      zona: 2,
      oficio: 0,
      aguinaldo: 15,
      primaVacacional: 25,
      riesgo: 0.5,
    });
    expect(feb2027.advertencias.some((a) => a.includes("UMA 2027"))).toBe(true);
  });
});
