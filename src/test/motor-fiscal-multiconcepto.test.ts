import { describe, expect, it } from "vitest";
import {
  conciliarRetencionesPorCfdi,
  type RetencionConceptoEvaluada,
} from "@/kontia/services/motorFiscal";

function makeEval(
  overrides: Partial<RetencionConceptoEvaluada> & {
    cfdiId?: string;
    conceptoId?: string;
    resultado: RetencionConceptoEvaluada["resultado"];
  },
): RetencionConceptoEvaluada {
  const cfdiId = overrides.cfdiId ?? "cfdi-1";
  const conceptoId = overrides.conceptoId ?? "conc-1";
  return {
    cfdiId,
    conceptoId,
    comunes: overrides.comunes ?? {
      organization_id: "org-1",
      legal_entity_id: "ent-1",
      cfdi_document_id: cfdiId,
      concepto_id: conceptoId,
      catalogo_version: "2026-01",
      reglas_version: "2026-01",
      estado: "abierto",
    },
    resultado: overrides.resultado,
  };
}

describe("conciliarRetencionesPorCfdi", () => {
  it("no genera falsos positivos cuando dos conceptos de servicio suman exactamente el ISR retenido del CFDI", () => {
    const res = conciliarRetencionesPorCfdi({
      evaluaciones: [
        makeEval({
          conceptoId: "c1",
          resultado: {
            regla: "RET-ISR-RESICO-125",
            impuesto: "ISR",
            estado: "calculada",
            importe_observado: 125,
            importe_exigible: 125,
            motivo: "ISR RESICO 1.25% sobre 10,000.00.",
            fundamento: "Art. 113-J LISR",
          },
        }),
        makeEval({
          conceptoId: "c2",
          resultado: {
            regla: "RET-ISR-RESICO-125",
            impuesto: "ISR",
            estado: "calculada",
            importe_observado: 125,
            importe_exigible: 125,
            motivo: "ISR RESICO 1.25% sobre 10,000.00.",
            fundamento: "Art. 113-J LISR",
          },
        }),
      ],
      declaradoPorCfdi: new Map([["cfdi-1", { iva: 0, isr: 250 }]]),
    });

    expect(res.porConcepto).toHaveLength(0);
    expect(res.porCfdi).toHaveLength(0);
  });

  it("emite un solo hallazgo consolidado a nivel CFDI cuando varios conceptos con la misma regla tienen faltante real", () => {
    const res = conciliarRetencionesPorCfdi({
      evaluaciones: [
        makeEval({
          conceptoId: "c1",
          resultado: {
            regla: "RET-ISR-RESICO-125",
            impuesto: "ISR",
            estado: "calculada",
            importe_observado: 125,
            importe_exigible: 125,
            motivo: "Concepto 1.",
            fundamento: "Art. 113-J LISR",
          },
        }),
        makeEval({
          conceptoId: "c2",
          resultado: {
            regla: "RET-ISR-RESICO-125",
            impuesto: "ISR",
            estado: "calculada",
            importe_observado: 125,
            importe_exigible: 125,
            motivo: "Concepto 2.",
            fundamento: "Art. 113-J LISR",
          },
        }),
      ],
      declaradoPorCfdi: new Map([["cfdi-1", { iva: 0, isr: 100 }]]),
    });

    expect(res.porConcepto).toHaveLength(0);
    expect(res.porCfdi).toHaveLength(1);
    expect(res.porCfdi[0]).toMatchObject({
      concepto_id: null,
      regla_codigo: "RET-ISR-RESICO-125",
      regla_codigo_exigible: "RET-ISR-RESICO-125",
      severidad: "error",
      estado_retencion: "calculada",
      importe_observado: 250,
      importe_exigible: 250,
      fundamento: "Art. 113-J LISR",
    });
    expect(res.porCfdi[0]!.motivo).toContain("diferencia de 150.00");
  });

  it("usa RET-IVA-CONSOLIDADA y combina fundamentos cuando multiples conceptos aplican reglas distintas del mismo impuesto", () => {
    const res = conciliarRetencionesPorCfdi({
      evaluaciones: [
        makeEval({
          conceptoId: "c1",
          resultado: {
            regla: "RET-IVA-2TERCIOS",
            impuesto: "IVA",
            estado: "calculada",
            importe_observado: 106.67,
            importe_exigible: 106.67,
            motivo: "Honorarios.",
            fundamento: "Art. 1-A fr. II inc. a) LIVA",
          },
        }),
        makeEval({
          conceptoId: "c2",
          resultado: {
            regla: "RET-IVA-FLETE-4",
            impuesto: "IVA",
            estado: "calculada",
            importe_observado: 40,
            importe_exigible: 40,
            motivo: "Autotransporte.",
            fundamento: "Art. 1-A fr. II inc. c) LIVA",
          },
        }),
      ],
      declaradoPorCfdi: new Map([["cfdi-1", { iva: 100, isr: 0 }]]),
    });

    expect(res.porConcepto).toHaveLength(0);
    expect(res.porCfdi).toHaveLength(1);
    expect(res.porCfdi[0]!.concepto_id).toBeNull();
    expect(res.porCfdi[0]!.regla_codigo).toBe("RET-IVA-CONSOLIDADA");
    expect(res.porCfdi[0]!.regla_codigo_exigible).toBe("RET-IVA-CONSOLIDADA");
    expect(res.porCfdi[0]!.importe_observado).toBe(146.67);
    expect(res.porCfdi[0]!.importe_exigible).toBe(146.67);
    expect(res.porCfdi[0]!.fundamento).toBe(
      "Art. 1-A fr. II inc. a) LIVA | Art. 1-A fr. II inc. c) LIVA",
    );
    expect(res.porCfdi[0]!.motivo).toContain("diferencia de 46.67");
  });

  it("mantiene anclado al concepto_id cuando un solo concepto de servicio tiene faltante real", () => {
    const res = conciliarRetencionesPorCfdi({
      evaluaciones: [
        makeEval({
          conceptoId: "c-unico",
          resultado: {
            regla: "RET-IVA-2TERCIOS",
            impuesto: "IVA",
            estado: "calculada",
            importe_observado: 106.67,
            importe_exigible: 106.67,
            motivo: "Servicio profesional.",
            fundamento: "Art. 1-A LIVA",
          },
        }),
      ],
      declaradoPorCfdi: new Map([["cfdi-1", { iva: 0, isr: 0 }]]),
    });

    expect(res.porCfdi).toHaveLength(0);
    expect(res.porConcepto).toHaveLength(1);
    expect(res.porConcepto[0]).toMatchObject({
      concepto_id: "c-unico",
      regla_codigo: "RET-IVA-2TERCIOS",
      severidad: "error",
      importe_observado: 106.67,
      importe_exigible: 106.67,
    });
    expect(res.porConcepto[0]!.motivo).toContain("diferencia de 106.67");
  });

  it("tolera diferencias de redondeo de hasta ±0.01 sin emitir hallazgos", () => {
    const res = conciliarRetencionesPorCfdi({
      evaluaciones: [
        makeEval({
          conceptoId: "c1",
          resultado: {
            regla: "RET-IVA-2TERCIOS",
            impuesto: "IVA",
            estado: "calculada",
            importe_observado: 106.67,
            importe_exigible: 106.67,
            motivo: "Servicio profesional.",
            fundamento: "Art. 1-A LIVA",
          },
        }),
      ],
      declaradoPorCfdi: new Map([["cfdi-1", { iva: 106.66, isr: 0 }]]),
    });

    expect(res.porConcepto).toHaveLength(0);
    expect(res.porCfdi).toHaveLength(0);
  });

  it("deja SIN-CLASIFICACION, SIN-REGLA y requiere_revision por concepto sin contaminar la conciliacion aprobada", () => {
    const res = conciliarRetencionesPorCfdi({
      evaluaciones: [
        makeEval({
          conceptoId: "c-sin-clas",
          resultado: {
            regla: "SIN-CLASIFICACION",
            impuesto: "ISR",
            estado: "requiere_revision",
            importe_observado: 0,
            importe_exigible: null,
            motivo: "Clave sin clasificar.",
            fundamento: "",
          },
        }),
        makeEval({
          conceptoId: "c-sin-regla",
          resultado: {
            regla: "SIN-REGLA",
            impuesto: "IVA",
            estado: "requiere_revision",
            importe_observado: 0,
            importe_exigible: null,
            motivo: "Sin regla aplicable.",
            fundamento: "",
          },
        }),
        makeEval({
          conceptoId: "c-borrador",
          resultado: {
            regla: "RET-ISR-BORRADOR",
            impuesto: "ISR",
            estado: "requiere_revision",
            importe_observado: 50,
            importe_exigible: null,
            motivo: "Regla en borrador.",
            fundamento: "Borrador interno",
          },
        }),
        makeEval({
          conceptoId: "c-aprobado-1",
          resultado: {
            regla: "RET-ISR-RESICO-125",
            impuesto: "ISR",
            estado: "calculada",
            importe_observado: 125,
            importe_exigible: 125,
            motivo: "Aprobado 1.",
            fundamento: "Art. 113-J LISR",
          },
        }),
        makeEval({
          conceptoId: "c-aprobado-2",
          resultado: {
            regla: "RET-ISR-RESICO-125",
            impuesto: "ISR",
            estado: "calculada",
            importe_observado: 125,
            importe_exigible: 125,
            motivo: "Aprobado 2.",
            fundamento: "Art. 113-J LISR",
          },
        }),
      ],
      declaradoPorCfdi: new Map([["cfdi-1", { iva: 0, isr: 250 }]]),
    });

    expect(res.porCfdi).toHaveLength(0);
    expect(res.porConcepto).toHaveLength(3);
    expect(res.porConcepto.map((h) => [h.concepto_id, h.regla_codigo, h.severidad])).toEqual([
      ["c-sin-clas", "SIN-CLASIFICACION", "info"],
      ["c-sin-regla", "SIN-REGLA", "info"],
      ["c-borrador", "RET-ISR-BORRADOR", "advertencia"],
    ]);
  });
});
