import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import {
  calcularVigenciaCsf,
  parsearCsfDesdeItems,
  parsearCsfDesdeTexto,
  type CsfPdfPageItems,
  type CsfPdfTextItem,
} from "@/kontia/services/csf/csfParser";
import {
  sincronizarObligacionesDesdeCsf,
  sincronizarRegimenesYActividadesDesdeCsf,
  validarCsfContraCfdi,
} from "@/kontia/services/csf/csfSyncService";

async function loadRealCsfPages(relativePath: string): Promise<CsfPdfPageItems[]> {
  const fullPath = path.resolve(process.cwd(), relativePath);
  const bytes = new Uint8Array(fs.readFileSync(fullPath));
  const task = pdfjs.getDocument({ data: bytes });
  const doc = await task.promise;
  const paginas: CsfPdfPageItems[] = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const content = await page.getTextContent();
    const items: CsfPdfTextItem[] = [];
    for (const raw of content.items as Array<{
      str?: string;
      transform?: number[];
      width?: number;
    }>) {
      if (!raw.str?.trim()) continue;
      items.push({
        str: raw.str,
        x: raw.transform?.[4] ?? 0,
        y: raw.transform?.[5] ?? 0,
        width: raw.width ?? 0,
      });
    }
    paginas.push({ pageNumber: p, items });
  }
  await task.destroy();
  return paginas;
}

describe("parsearCsfDesdeItems (PDF real HRA811221Q94)", () => {
  it("extracts identification, address, split activity table, regime 601, 9 obligations, and digital seal", async () => {
    const pages = await loadRealCsfPages("public/assets/aistudio/Csf_HRA811221Q94_03b9e6d2.pdf");
    const csf = parsearCsfDesdeItems(pages, "Csf_HRA811221Q94.pdf", "2026-12-21");

    expect(csf.rfc).toBe("HRA811221Q94");
    expect(csf.idCif).toBe("14071241467");
    expect(csf.razonSocial).toBe("HIELO Y REFRIGERACION DE ACAMBARO LA POLAR");
    expect(csf.regimenCapital).toBe("SOCIEDAD ANONIMA DE CAPITAL VARIABLE");
    expect(csf.fechaEmision).toBe("2026-12-21");
    expect(csf.fechaInicioOperaciones).toBe("1981-12-21");
    expect(csf.estatusPadron).toBe("ACTIVO");
    expect(csf.estatusNormalizado).toBe("active");
    expect(csf.vigencia.nivel).toBe("vigente");

    expect(csf.domicilio.codigoPostal).toBe("38620");
    expect(csf.domicilio.nombreVialidad).toBe("PROL ZARAGOZA");
    expect(csf.domicilio.numeroExterior).toBe("615");
    expect(csf.domicilio.colonia).toBe("RANCHO GRANDE");
    expect(csf.domicilio.municipio).toBe("ACAMBARO");
    expect(csf.domicilio.entidadFederativa).toBe("GUANAJUATO");
    expect(csf.domicilio.entreCalle).toBe("20 DE NOVIEMBRE");
    expect(csf.domicilio.yCalle).toBe("MOCTEZUMA");

    expect(csf.actividades).toHaveLength(1);
    expect(csf.actividades[0]).toMatchObject({
      orden: 1,
      descripcion: "Elaboración de hielo",
      porcentaje: 100,
      fechaInicio: "1981-12-21",
    });

    expect(csf.regimenes).toHaveLength(1);
    expect(csf.regimenes[0]).toMatchObject({
      codigoSat: "601",
      fechaInicio: "2002-03-31",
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

    expect(csf.cadenaOriginal).toContain("HRA811221Q94");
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
    const pages = await loadRealCsfPages("public/assets/aistudio/Csf_HRA811221Q94_03b9e6d2.pdf");
    const csf = parsearCsfDesdeItems(pages, "Csf_HRA811221Q94.pdf", "2026-12-21");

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
            const found = regs.find((r) => r.regime_code === filters.regime_code);
            return { data: found ?? null, error: null };
          }
          if (table === "economic_activities") {
            if (isInsert) {
              const row = { id: `act-${acts.length + 1}`, ...(payload as Record<string, unknown>) };
              acts.push(row);
              return { data: row, error: null };
            }
            if (isUpdate) return { data: null, error: null };
            const found = acts.find((a) => a.name === filters.name);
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
                  o.period_year === filters.period_year && o.period_month === filters.period_month,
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
    expect(regs[0].regime_code).toBe("601");
    expect(acts[0].name).toBe("Elaboración de hielo");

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
    const pages = await loadRealCsfPages("public/assets/aistudio/Csf_HRA811221Q94_03b9e6d2.pdf");
    const csf = parsearCsfDesdeItems(pages, "Csf_HRA811221Q94.pdf", "2026-12-21");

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
            if (filters.issuer_rfc) {
              return {
                data: [
                  {
                    issuer_rfc: "HRA811221Q94",
                    issuer_name: "HIELO Y REFRIGERACION DE ACAMBARO LA POLAR SA DE CV",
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
