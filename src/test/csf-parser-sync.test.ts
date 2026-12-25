import { describe, expect, it } from "vitest";
import {
  calcularVigenciaCsf,
  parsearCsfDesdeItems,
  parsearCsfDesdeTexto,
  type CsfPdfPageItems,
} from "@/kontia/services/csf/csfParser";
import {
  sincronizarObligacionesDesdeCsf,
  sincronizarRegimenesYActividadesDesdeCsf,
  validarCsfContraCfdi,
} from "@/kontia/services/csf/csfSyncService";

/**
 * Fixture sintético y anónimo con la geometría real de una CSF multi-página
 * del SAT (tabla de actividades partida, domicilio en 2 columnas, régimen 601,
 * 9 obligaciones multilínea y cadena/sello digital). No contiene datos reales.
 */
function buildSyntheticCsfPages(): CsfPdfPageItems[] {
  return [
    {
      pageNumber: 1,
      items: [
        { str: "idCIF: 99001122334", x: 60, y: 740, width: 120 },
        { str: "Lugar y Fecha de Emisión", x: 310, y: 730, width: 140 },
        { str: "LEON, GUANAJUATO A 21 DE DICIEMBRE DE 2026", x: 310, y: 712, width: 220 },
        { str: "Datos de Identificación del Contribuyente:", x: 40, y: 690, width: 220 },
        { str: "RFC: EJM900101AB1", x: 40, y: 672, width: 140 },
        {
          str: "Denominación/Razón Social: COMERCIALIZADORA EJEMPLO DEL BAJIO",
          x: 40,
          y: 656,
          width: 320,
        },
        { str: "Régimen Capital: SOCIEDAD ANONIMA DE CAPITAL VARIABLE", x: 40, y: 640, width: 300 },
        { str: "Nombre Comercial: EJEMPLO DEL BAJIO", x: 40, y: 624, width: 200 },
        { str: "Fecha inicio de operaciones: 15/03/2015", x: 40, y: 608, width: 220 },
        { str: "Estatus en el padrón: ACTIVO", x: 40, y: 592, width: 180 },
        { str: "Fecha de último cambio de estado: 15/03/2015", x: 40, y: 576, width: 240 },

        { str: "Datos del domicilio registrado", x: 40, y: 550, width: 200 },
        { str: "Código Postal: 37000", x: 40, y: 532, width: 130 },
        { str: "Tipo de Vialidad: AVENIDA", x: 310, y: 532, width: 140 },
        { str: "Nombre de Vialidad: REFORMA NORTE", x: 40, y: 516, width: 180 },
        { str: "Número Exterior: 100", x: 310, y: 516, width: 120 },
        { str: "Número Interior:", x: 40, y: 500, width: 100 },
        { str: "Nombre de la Colonia: CENTRO", x: 310, y: 500, width: 160 },
        { str: "Nombre de la Localidad: LEON", x: 40, y: 484, width: 160 },
        { str: "Municipio o Demarcación Territorial: LEON", x: 310, y: 484, width: 200 },
        { str: "Nombre de la Entidad Federativa: GUANAJUATO", x: 40, y: 468, width: 220 },
        { str: "Entre Calle: HIDALGO", x: 310, y: 468, width: 140 },
        { str: "Y Calle: MADERO", x: 40, y: 452, width: 140 },

        { str: "Actividades Económicas:", x: 40, y: 424, width: 160 },
        {
          str: "Orden Actividad Económica Porcentaje Fecha Inicio Fecha Fin",
          x: 40,
          y: 408,
          width: 500,
        },
        { str: "1", x: 45, y: 392, width: 15 },
        { str: "Comercio al por mayor de insumos", x: 85, y: 392, width: 200 },
        { str: "100", x: 365, y: 392, width: 25 },
        { str: "15/03/2015", x: 440, y: 392, width: 55 },
        { str: "industriales", x: 85, y: 378, width: 90 },
      ],
    },
    {
      pageNumber: 2,
      items: [
        { str: "Página 2 de 2", x: 480, y: 780, width: 80 },
        { str: "Regímenes:", x: 40, y: 730, width: 120 },
        { str: "Régimen Fecha Inicio Fecha Fin", x: 40, y: 714, width: 480 },
        { str: "Régimen General de Ley Personas Morales", x: 40, y: 696, width: 260 },
        { str: "15/03/2015", x: 440, y: 696, width: 55 },

        { str: "Obligaciones:", x: 40, y: 660, width: 120 },
        {
          str: "Descripción de la Obligación Descripción Vencimiento Fecha Inicio Fecha Fin",
          x: 40,
          y: 644,
          width: 520,
        },

        {
          str: "Pago provisional mensual de ISR personas morales régimen general",
          x: 40,
          y: 626,
          width: 210,
        },
        {
          str: "A más tardar el día 17 del mes inmediato posterior al periodo que corresponda.",
          x: 270,
          y: 626,
          width: 160,
        },
        { str: "15/03/2015", x: 445, y: 626, width: 55 },

        { str: "Pago definitivo mensual de IVA.", x: 40, y: 604, width: 200 },
        {
          str: "A más tardar el día 17 del mes inmediato posterior al periodo que corresponda.",
          x: 270,
          y: 604,
          width: 160,
        },
        { str: "15/03/2015", x: 445, y: 604, width: 55 },

        {
          str: "Entero de retenciones mensuales de ISR por sueldos y salarios.",
          x: 40,
          y: 582,
          width: 200,
        },
        {
          str: "A más tardar el día 17 del mes inmediato posterior al periodo que corresponda.",
          x: 270,
          y: 582,
          width: 160,
        },
        { str: "15/03/2015", x: 445, y: 582, width: 55 },

        {
          str: "Entero de retención de ISR por servicios profesionales.",
          x: 40,
          y: 560,
          width: 200,
        },
        {
          str: "A más tardar el día 17 del mes inmediato posterior al periodo que corresponda.",
          x: 270,
          y: 560,
          width: 160,
        },
        { str: "15/03/2015", x: 445, y: 560, width: 55 },

        { str: "Entero de retenciones de IVA.", x: 40, y: 538, width: 200 },
        {
          str: "A más tardar el día 17 del mes inmediato posterior al periodo que corresponda.",
          x: 270,
          y: 538,
          width: 160,
        },
        { str: "15/03/2015", x: 445, y: 538, width: 55 },

        {
          str: "Presentar la declaración de proveedores de IVA (DIOT).",
          x: 40,
          y: 516,
          width: 200,
        },
        {
          str: "A más tardar el último día del mes inmediato posterior al periodo que corresponda.",
          x: 270,
          y: 516,
          width: 160,
        },
        { str: "15/03/2015", x: 445, y: 516, width: 55 },

        {
          str: "Declaración anual de ISR del ejercicio Personas morales.",
          x: 40,
          y: 494,
          width: 200,
        },
        {
          str: "Dentro de los tres meses siguientes al cierre del ejercicio.",
          x: 270,
          y: 494,
          width: 160,
        },
        { str: "15/03/2015", x: 445, y: 494, width: 55 },

        { str: "Declaración informativa anual de retenciones de ISR.", x: 40, y: 472, width: 200 },
        { str: "A más tardar el 15 de febrero del año siguiente.", x: 270, y: 472, width: 160 },
        { str: "15/03/2015", x: 445, y: 472, width: 55 },

        { str: "Declaración informativa de IVA con la anual de ISR.", x: 40, y: 450, width: 200 },
        {
          str: "Dentro de los tres meses siguientes al cierre del ejercicio.",
          x: 270,
          y: 450,
          width: 160,
        },
        { str: "15/03/2015", x: 445, y: 450, width: 55 },

        { str: "Cadena Original Sello:", x: 40, y: 410, width: 110 },
        {
          str: "||2026/12/21|EJM900101AB1|CONSTANCIA DE SITUACION FISCAL|99001122334||",
          x: 170,
          y: 410,
          width: 350,
        },
        { str: "Sello Digital:", x: 40, y: 390, width: 110 },
        {
          str: "MIICXgIBAAKBgQC8selloSinteticoDePruebaParaValidacionDeParserCsfKontia2026==",
          x: 170,
          y: 390,
          width: 360,
        },
      ],
    },
  ];
}

describe("parsearCsfDesdeItems (fixture sintético multi-página SAT)", () => {
  it("extracts identification, address, split activity table, regime 601, 9 obligations, and digital seal", () => {
    const pages = buildSyntheticCsfPages();
    const csf = parsearCsfDesdeItems(pages, "Csf_EJM900101AB1.pdf", "2026-12-21");

    expect(csf.rfc).toBe("EJM900101AB1");
    expect(csf.idCif).toBe("99001122334");
    expect(csf.razonSocial).toBe("COMERCIALIZADORA EJEMPLO DEL BAJIO");
    expect(csf.regimenCapital).toBe("SOCIEDAD ANONIMA DE CAPITAL VARIABLE");
    expect(csf.fechaEmision).toBe("2026-12-21");
    expect(csf.fechaInicioOperaciones).toBe("2015-03-15");
    expect(csf.estatusPadron).toBe("ACTIVO");
    expect(csf.estatusNormalizado).toBe("active");
    expect(csf.vigencia.nivel).toBe("vigente");

    expect(csf.domicilio.codigoPostal).toBe("37000");
    expect(csf.domicilio.nombreVialidad).toBe("REFORMA NORTE");
    expect(csf.domicilio.numeroExterior).toBe("100");
    expect(csf.domicilio.colonia).toBe("CENTRO");
    expect(csf.domicilio.municipio).toBe("LEON");
    expect(csf.domicilio.entidadFederativa).toBe("GUANAJUATO");
    expect(csf.domicilio.entreCalle).toBe("HIDALGO");
    expect(csf.domicilio.yCalle).toBe("MADERO");

    expect(csf.actividades).toHaveLength(1);
    expect(csf.actividades[0]).toMatchObject({
      orden: 1,
      descripcion: "Comercio al por mayor de insumos industriales",
      porcentaje: 100,
      fechaInicio: "2015-03-15",
    });

    expect(csf.regimenes).toHaveLength(1);
    expect(csf.regimenes[0]).toMatchObject({
      codigoSat: "601",
      fechaInicio: "2015-03-15",
    });

    expect(csf.obligaciones).toHaveLength(9);
    const claves = csf.obligaciones.map((o) => o.claveKontia);
    expect(claves).toContain("isr_provisional");
    expect(claves).toContain("iva_mensual");
    expect(claves).toContain("retenciones_isr_sueldos");
    expect(claves).toContain("retenciones_isr");
    expect(claves).toContain("retenciones_iva");
    expect(claves).toContain("diot");
    expect(claves).toContain("declaracion_anual");
    expect(claves).toContain("informativa_anual_retenciones");
    expect(claves).toContain("informativa_iva_anual");

    expect(csf.cadenaOriginal).toContain("EJM900101AB1");
    expect(csf.selloDigital.length).toBeGreaterThan(20);
  });

  it("flags CSFs older than 90 days as expired", () => {
    expect(calcularVigenciaCsf("2026-01-01", "2026-04-20").nivel).toBe("vencida");
    expect(calcularVigenciaCsf("2026-01-01", "2026-03-20").nivel).toBe("por_vencer");
    expect(calcularVigenciaCsf("2026-01-01", "2026-02-01").nivel).toBe("vigente");
  });

  it("falls back cleanly to plain-text parsing for OCR output", () => {
    const csf = parsearCsfDesdeTexto(
      [
        "idCIF: 999888777",
        "RFC: EKU9003173C9",
        "Denominación/Razón Social: ESCUELA KEMPER URGATE",
        "Estatus en el padrón: ACTIVO",
        "Código Postal: 42501",
        "Régimen General de Ley Personas Morales 01/01/2020",
      ].join("\n"),
      "scan.pdf",
      "ocr",
      "2026-12-21",
    );
    expect(csf.rfc).toBe("EKU9003173C9");
    expect(csf.idCif).toBe("999888777");
    expect(csf.domicilio.codigoPostal).toBe("42501");
    expect(csf.regimenes[0]?.codigoSat).toBe("601");
  });
});

describe("csfSyncService (obligations, regimes, activities, CFDI 4.0 validation)", () => {
  it("syncs tax_registrations, economic_activities, and tax_obligations idempotently", async () => {
    const pages = buildSyntheticCsfPages();
    const csf = parsearCsfDesdeItems(pages, "Csf_EJM900101AB1.pdf", "2026-12-21");

    const regs: Array<Record<string, unknown>> = [];
    const acts: Array<Record<string, unknown>> = [];
    const obs: Array<Record<string, unknown>> = [];

    const sb = {
      from: (table: string) => {
        const filters: Record<string, unknown> = {};
        let isInsert = false;
        let isUpdate = false;
        let payload: unknown = null;

        const resolve = async () => {
          if (table === "tax_registrations") {
            if (isInsert) {
              const row = { id: `reg-${regs.length + 1}`, ...(payload as Record<string, unknown>) };
              regs.push(row);
              return { data: row, error: null };
            }
            if (isUpdate) return { data: null, error: null };
            const found = regs.find((r) => r["regime_code"] === filters["regime_code"]);
            return { data: found ?? null, error: null };
          }
          if (table === "economic_activities") {
            if (isInsert) {
              const row = { id: `act-${acts.length + 1}`, ...(payload as Record<string, unknown>) };
              acts.push(row);
              return { data: row, error: null };
            }
            if (isUpdate) return { data: null, error: null };
            const found = acts.find((a) => a["name"] === filters["name"]);
            return { data: found ?? null, error: null };
          }
          if (table === "tax_obligations") {
            if (isInsert) {
              const rows = Array.isArray(payload) ? payload : [payload];
              obs.push(...(rows as Array<Record<string, unknown>>));
              return { data: rows, error: null };
            }
            return {
              data: obs.filter(
                (o) =>
                  o["period_year"] === filters["period_year"] &&
                  o["period_month"] === filters["period_month"],
              ),
              error: null,
            };
          }
          return { data: [], error: null };
        };

        const b = {
          select: () => b,
          eq: (k: string, v: unknown) => {
            filters[k] = v;
            return b;
          },
          maybeSingle: () => resolve(),
          single: () => resolve(),
          insert: (p: unknown) => {
            isInsert = true;
            payload = p;
            return b;
          },
          update: (p: unknown) => {
            isUpdate = true;
            payload = p;
            return b;
          },
          then: (ok: (v: unknown) => unknown, err?: (e: unknown) => unknown) =>
            resolve().then(ok, err),
        };
        return b;
      },
    };

    const regRes = await sincronizarRegimenesYActividadesDesdeCsf(
      {
        organizationId: "org-1",
        legalEntityId: "ent-1",
        actorId: "user-1",
        csf,
      },
      sb,
    );
    expect(regRes.advertencias).toEqual([]);
    expect(regRes.regimenesSincronizados).toBe(1);
    expect(regRes.actividadesSincronizadas).toBe(1);
    expect(regs[0]?.["regime_code"]).toBe("601");
    expect(acts[0]?.["name"]).toBe("Comercio al por mayor de insumos industriales");

    const obRes1 = await sincronizarObligacionesDesdeCsf(
      {
        organizationId: "org-1",
        legalEntityId: "ent-1",
        actorId: "user-1",
        csf,
        anio: 2026,
        mes: 12,
      },
      sb,
    );
    expect(obRes1.creadas).toBe(6);
    expect(obRes1.advertencias).toEqual([]);

    // Re-running is idempotent: creates 0 duplicates.
    const obRes2 = await sincronizarObligacionesDesdeCsf(
      {
        organizationId: "org-1",
        legalEntityId: "ent-1",
        actorId: "user-1",
        csf,
        anio: 2026,
        mes: 12,
      },
      sb,
    );
    expect(obRes2.creadas).toBe(0);
    expect(obRes2.existentes).toBe(6);
  });

  it("detects CFDI 4.0 discrepancies in legal name, tax regime, and postal code", async () => {
    const pages = buildSyntheticCsfPages();
    const csf = parsearCsfDesdeItems(pages, "Csf_EJM900101AB1.pdf", "2026-12-21");

    const sb = {
      from: () => {
        const filters: Record<string, unknown> = {};
        const b = {
          select: () => b,
          eq: (k: string, v: unknown) => {
            filters[k] = v;
            return b;
          },
          limit: async () => {
            if (filters["issuer_rfc"]) {
              return {
                data: [
                  {
                    issuer_rfc: "EJM900101AB1",
                    issuer_name: "COMERCIALIZADORA EJEMPLO DEL BAJIO SA DE CV",
                    issuer_tax_regime: "603",
                    lugar_expedicion: "38000",
                  },
                ],
                error: null,
              };
            }
            return { data: [], error: null };
          },
        };
        return b;
      },
    };

    const res = await validarCsfContraCfdi("org-1", "ent-1", csf, sb);
    expect(res.totalCfdisRevisados).toBe(1);
    expect(res.hallazgos.every((h) => h.nivel === "alerta")).toBe(true);
    expect(res.hallazgos.map((h) => h.campo)).toEqual([
      "razon_social",
      "regimen_fiscal",
      "codigo_postal",
    ]);
  });
});
