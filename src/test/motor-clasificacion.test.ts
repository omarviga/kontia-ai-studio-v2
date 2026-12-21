import { describe, expect, it } from "vitest";
import {
  clasificarConcepto,
  UMBRAL_AUTO_APROBACION,
  UMBRAL_SUGERIDO,
  type ClassificationContext,
  type NormalizedConcept,
} from "@/kontia/services/motorClasificacion";
import { validateRule, type ClassificationRule } from "@/kontia/services/classificationRules";
import type { SatGroup } from "@/kontia/services/satGroupingCatalog";
import {
  decidirReglaAprendida,
  decidirReglaAprendidaPorConcepto,
  decidirReglasAprendidasMixtas,
} from "@/kontia/services/contabilidad/reglaAprendida";

const SAT_GROUPS: SatGroup[] = [
  {
    code: "401.02",
    name: "Ventas y/o servicios gravados a la tasa general",
    level: 2,
    parentCode: "401",
    isPostable: true,
    nature: "acreedora",
    releaseVersion: "2026-01",
  },
  {
    code: "502.01",
    name: "Compras nacionales",
    level: 2,
    parentCode: "502",
    isPostable: true,
    nature: "deudora",
    releaseVersion: "2026-01",
  },
  {
    code: "601.32",
    name: "Servicios administrativos",
    level: 2,
    parentCode: "601",
    isPostable: true,
    nature: "deudora",
    releaseVersion: "2026-01",
  },
  {
    code: "601.48",
    name: "Combustibles y lubricantes",
    level: 2,
    parentCode: "601",
    isPostable: true,
    nature: "deudora",
    releaseVersion: "2026-01",
  },
  {
    code: "601.49",
    name: "Viáticos y gastos de viaje",
    level: 2,
    parentCode: "601",
    isPostable: true,
    nature: "deudora",
    releaseVersion: "2026-01",
  },
  {
    code: "601.50",
    name: "Teléfono, internet",
    level: 2,
    parentCode: "601",
    isPostable: true,
    nature: "deudora",
    releaseVersion: "2026-01",
  },
  {
    code: "601.55",
    name: "Papelería y artículos de oficina",
    level: 2,
    parentCode: "601",
    isPostable: true,
    nature: "deudora",
    releaseVersion: "2026-01",
  },
  {
    code: "602.56",
    name: "Propaganda y publicidad",
    level: 2,
    parentCode: "602",
    isPostable: true,
    nature: "deudora",
    releaseVersion: "2026-01",
  },
  {
    code: "160.01",
    name: "Otros activos fijos",
    level: 2,
    parentCode: "160",
    isPostable: true,
    nature: "deudora",
    releaseVersion: "2026-01",
  },
];

function baseConcept(overrides: Partial<NormalizedConcept> = {}): NormalizedConcept {
  return {
    productServiceCode: "81112101",
    description: "Servicio de internet empresarial",
    unitPrice: 1200,
    lineTotal: 1200,
    cfdiUse: "G03",
    paymentForm: "03",
    paymentMethod: "PUE",
    objetoImp: "02",
    ivaAmount: 192,
    ivaRate: 0.16,
    cfdiType: "I",
    direccion: "recibida",
    issuerRfc: "TEL900101AAA",
    ...overrides,
  };
}

function baseContext(overrides: Partial<ClassificationContext> = {}): ClassificationContext {
  return {
    tenantId: "org-1",
    clientRfc: "CLI010101BBB",
    satGroups: SAT_GROUPS,
    rules: [],
    defaultBusinessContext: "gasto_general",
    activoFijoThreshold: 5000,
    ...overrides,
  };
}

describe("Mejora 1: Memoria por proveedor (RFC + ClaveProdServ)", () => {
  it("prioriza una regla específica con issuerRfc sobre una regla general de clase", () => {
    const generalRule: ClassificationRule = {
      id: "r-gen",
      tenantId: "org-1",
      clientRfc: "CLI010101BBB",
      productServicePrefix: "811121",
      matchLevel: "class",
      direccion: "recibida",
      businessContext: "gasto_general",
      satGroupingCode: "601.32",
      targetSubmodule: "gastos",
      priority: 100,
      isActive: true,
    };
    const supplierRule: ClassificationRule = {
      id: "r-prov",
      tenantId: "org-1",
      clientRfc: "CLI010101BBB",
      issuerRfc: "TEL900101AAA",
      productServicePrefix: "811121",
      matchLevel: "class",
      direccion: "recibida",
      businessContext: "gasto_general",
      satGroupingCode: "601.50",
      targetSubmodule: "gastos",
      priority: 100,
      isActive: true,
    };

    const res = clasificarConcepto(
      baseConcept(),
      baseContext({ rules: [generalRule, supplierRule] }),
    );
    expect(res.status).toBe("suggested");
    expect(res.satGroup?.code).toBe("601.50");
    expect(res.suggestionOrigin).toBe("supplier_rule");
    expect(res.confidence).toBeGreaterThanOrEqual(UMBRAL_AUTO_APROBACION);
  });

  it("usa supplierHistory para resolver excepciones por proveedor y claves 01010101", () => {
    const res = clasificarConcepto(
      baseConcept({
        productServiceCode: "01010101",
        description: "Consumo mensual",
        issuerRfc: "PRO850505CCC",
      }),
      baseContext({
        supplierHistory: [
          {
            issuerRfc: "PRO850505CCC",
            productServiceCode: "01010101",
            direccion: "recibida",
            satGroupingCode: "601.50",
            businessContext: "gasto_general",
            targetSubmodule: "gastos",
            confirmationsCount: 3,
          },
        ],
      }),
    );

    expect(res.status).toBe("suggested");
    expect(res.satGroup?.code).toBe("601.50");
    expect(res.suggestionOrigin).toBe("supplier_history");
    expect(res.confidence).toBeGreaterThanOrEqual(UMBRAL_SUGERIDO);
    expect(res.confidence).toBeLessThan(UMBRAL_AUTO_APROBACION);
  });

  it("envía a review cuando el proveedor tiene antecedentes en conflicto", () => {
    const res = clasificarConcepto(
      baseConcept({ issuerRfc: "PRO850505CCC" }),
      baseContext({
        supplierHistory: [
          {
            issuerRfc: "PRO850505CCC",
            productServiceCode: "81112101",
            direccion: "recibida",
            satGroupingCode: "601.50",
            businessContext: "gasto_general",
            targetSubmodule: "gastos",
          },
          {
            issuerRfc: "PRO850505CCC",
            productServiceCode: "81112101",
            direccion: "recibida",
            satGroupingCode: "601.32",
            businessContext: "gasto_general",
            targetSubmodule: "gastos",
          },
        ],
      }),
    );
    expect(res.status).toBe("review");
    expect(res.rulesApplied.some((r) => r.includes("CONFLICT"))).toBe(true);
  });

  it("valida formato de issuerRfc en validateRule", () => {
    expect(() =>
      validateRule({
        tenantId: "org-1",
        clientRfc: "CLI010101BBB",
        issuerRfc: "RFC_MAL",
        productServicePrefix: "811121",
        matchLevel: "class",
        direccion: "recibida",
        businessContext: "gasto_general",
        satGroupingCode: "601.50",
        targetSubmodule: "gastos",
        priority: 100,
        isActive: true,
      }),
    ).toThrow(/RFC/);
  });
});

describe("Mejora 2: Aprendizaje por concepto en CFDIs mixtos", () => {
  it("mantiene el candado a nivel documento si no se desglosan conceptos", () => {
    const res = decidirReglaAprendida({
      conceptos: [{ claveProdServ: "14111500" }, { claveProdServ: "15101506" }],
      businessContext: "gasto_general",
      targetSubmodule: "gastos",
      satGroupingCode: "601.55",
      direccion: "recibida",
    });
    expect(res.aprender).toBe(false);
  });

  it("aprende reglas independientes por cada clase en un CFDI mixto confirmado por concepto", () => {
    const res = decidirReglasAprendidasMixtas({
      direccion: "recibida",
      conceptos: [
        {
          numero: 1,
          claveProdServ: "14111500",
          satGroupingCode: "601.55",
          businessContext: "gasto_general",
          targetSubmodule: "gastos",
        },
        {
          numero: 2,
          claveProdServ: "15101506",
          satGroupingCode: "601.48",
          businessContext: "gasto_general",
          targetSubmodule: "gastos",
        },
      ],
    });
    expect(res.omitidas).toHaveLength(0);
    expect(res.reglas).toHaveLength(2);
    expect(res.reglas.map((r) => `${r.productServicePrefix}->${r.satGroupingCode}`)).toEqual([
      "141115->601.55",
      "151015->601.48",
    ]);
  });

  it("omite clases contradictorias dentro del mismo CFDI mixto", () => {
    const res = decidirReglasAprendidasMixtas({
      direccion: "recibida",
      conceptos: [
        {
          numero: 1,
          claveProdServ: "14111501",
          satGroupingCode: "601.55",
          businessContext: "gasto_general",
          targetSubmodule: "gastos",
        },
        {
          numero: 2,
          claveProdServ: "14111502",
          satGroupingCode: "601.32",
          businessContext: "gasto_general",
          targetSubmodule: "gastos",
        },
      ],
    });
    expect(res.reglas).toHaveLength(0);
    expect(res.omitidas).toHaveLength(1);
  });

  it("protege 01010101 contra reglas globales y solo permite key con RFC de proveedor", () => {
    const sinRfc = decidirReglaAprendidaPorConcepto({
      direccion: "recibida",
      concepto: {
        claveProdServ: "01010101",
        satGroupingCode: "601.50",
        businessContext: "gasto_general",
        targetSubmodule: "gastos",
      },
    });
    expect(sinRfc.aprender).toBe(false);

    const conRfc = decidirReglaAprendidaPorConcepto({
      direccion: "recibida",
      concepto: {
        claveProdServ: "01010101",
        satGroupingCode: "601.50",
        businessContext: "gasto_general",
        targetSubmodule: "gastos",
        issuerRfc: "TEL900101AAA",
      },
    });
    expect(conRfc.aprender).toBe(true);
    if (conRfc.aprender) {
      expect(conRfc.regla.matchLevel).toBe("key");
      expect(conRfc.regla.issuerRfc).toBe("TEL900101AAA");
    }
  });
});

describe("Mejora 3: Catálogo semilla SAT corregido en modo sombra (arranque en frío)", () => {
  it("propone referencia en modo sombra vía catálogo semilla cuando no hay reglas del cliente (sin sugerir ni auto-aprobar)", () => {
    const res = clasificarConcepto(
      baseConcept({
        productServiceCode: "81112101",
        description: "Plan empresarial fibra óptica internet",
      }),
      baseContext(),
    );
    expect(res.status).toBe("review");
    expect(res.isShadow).toBe(true);
    expect(res.satGroup?.code).toBe("601.50");
    expect(res.suggestionOrigin).toBe("seed_catalog");
    expect(res.confidence).toBeLessThanOrEqual(0.6);
    expect(res.confidence).toBeLessThan(UMBRAL_SUGERIDO);
    expect(res.rulesApplied).toContain("MODO_SOMBRA_SEMILLA");
  });

  it("promueve a activos_fijos en modo sombra con UsoCFDI I04 y monto sobre umbral", () => {
    const res = clasificarConcepto(
      baseConcept({
        productServiceCode: "43211508",
        description: "Laptop corporativa 16GB RAM",
        cfdiUse: "I04",
        unitPrice: 24000,
        lineTotal: 24000,
      }),
      baseContext(),
    );
    expect(res.status).toBe("review");
    expect(res.isShadow).toBe(true);
    expect(res.targetSubmodule).toBe("activos_fijos");
    expect(res.satGroup?.code).toBe("160.01");
    expect(res.rulesApplied).toContain("CANDIDATO_ACTIVO_FIJO");
    expect(res.confidence).toBeLessThan(UMBRAL_SUGERIDO);
  });

  it("usa los códigos SAT corregidos para fletes (602.56 fallback) y mantenimiento (601.56 fallback)", () => {
    const satConFletesYMant: SatGroup[] = [
      ...SAT_GROUPS,
      {
        code: "601.56",
        name: "Mantenimiento y conservación",
        level: 2,
        parentCode: "601",
        isPostable: true,
        nature: "deudora",
        releaseVersion: "2026-01",
      },
      {
        code: "601.51",
        name: "Agua",
        level: 2,
        parentCode: "601",
        isPostable: true,
        nature: "deudora",
        releaseVersion: "2026-01",
      },
    ];

    const flete = clasificarConcepto(
      baseConcept({
        productServiceCode: "78101800",
        description: "Flete y paquetería terrestre",
      }),
      baseContext({ satGroups: satConFletesYMant }),
    );
    expect(flete.status).toBe("review");
    expect(flete.isShadow).toBe(true);
    expect(flete.satGroup?.code).toBe("602.56");

    const mantenimiento = clasificarConcepto(
      baseConcept({
        productServiceCode: "72101500",
        description: "Mantenimiento preventivo de oficina",
      }),
      baseContext({ satGroups: satConFletesYMant }),
    );
    expect(mantenimiento.status).toBe("review");
    expect(mantenimiento.isShadow).toBe(true);
    expect(mantenimiento.satGroup?.code).toBe("601.56");
  });

  it("genera sugerencia asistida en modo sombra para clave genérica 01010101 según descripción", () => {
    const res = clasificarConcepto(
      baseConcept({
        productServiceCode: "01010101",
        description: "Renta mensual de enlace de internet y telefonía",
      }),
      baseContext(),
    );
    expect(res.status).toBe("review");
    expect(res.isShadow).toBe(true);
    expect(res.satGroup?.code).toBe("601.50");
    expect(res.suggestionOrigin).toBe("assisted_description");
    expect(res.confidence).toBeLessThan(UMBRAL_SUGERIDO);
    expect(res.rulesApplied).toContain("PRODSERV_GENERICA");
  });

  it("respeta el candado de dirección contraria antes de recurrir a semilla", () => {
    const reglaEmitida: ClassificationRule = {
      id: "r-em",
      tenantId: "org-1",
      clientRfc: "CLI010101BBB",
      productServicePrefix: "811121",
      matchLevel: "class",
      direccion: "emitida",
      businessContext: "ingreso",
      satGroupingCode: "401.02",
      targetSubmodule: "ventas",
      priority: 100,
      isActive: true,
    };
    const res = clasificarConcepto(
      baseConcept({ direccion: "recibida" }),
      baseContext({ rules: [reglaEmitida] }),
    );
    expect(res.status).toBe("review");
    expect(res.confidence).toBe(0);
    expect(res.satGroup).toBeUndefined();
  });

  it("penaliza UsoCFDI S01 o deducción personal D01", () => {
    const res = clasificarConcepto(baseConcept({ cfdiUse: "S01" }), baseContext());
    expect(res.rulesApplied).toContain("CFDI_USE_SIN_EFECTOS_FISCALES");
    expect(res.status).toBe("review");
  });
});
