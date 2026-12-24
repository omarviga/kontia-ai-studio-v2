import { describe, expect, it } from "vitest";
import {
  construirAsientoDesdeDfn,
  generarPolizasBorradorDesdeDfns,
  resolverCuentaCatalogo,
  type CuentaCatalogoMin,
} from "@/kontia/services/bandejaInteligente/generarPolizasDesdeDfn";
import { agruparErroresImportacion } from "@/kontia/lib/erroresImportacion";
import { generarCsv } from "@/kontia/lib/csvExport";

const CATALOGO: CuentaCatalogoMin[] = [
  {
    id: "acc-105",
    account_code: "105.01",
    account_name: "Clientes nacionales",
    account_type: "asset",
    sat_grouping_code: "105.01",
    is_active: true,
  },
  {
    id: "acc-113",
    account_code: "113.01",
    account_name: "Impuestos retenidos a favor",
    account_type: "asset",
    sat_grouping_code: "113.01",
    is_active: true,
  },
  {
    id: "acc-118",
    account_code: "118.01",
    account_name: "IVA acreditable pagado",
    account_type: "asset",
    sat_grouping_code: "118.01",
    is_active: true,
  },
  {
    id: "acc-201",
    account_code: "201.01",
    account_name: "Proveedores nacionales",
    account_type: "liability",
    sat_grouping_code: "201.01",
    is_active: true,
  },
  {
    id: "acc-208",
    account_code: "208.01",
    account_name: "IVA trasladado cobrado",
    account_type: "liability",
    sat_grouping_code: "208.01",
    is_active: true,
  },
  {
    id: "acc-216",
    account_code: "216.01",
    account_name: "Impuestos retenidos por pagar",
    account_type: "liability",
    sat_grouping_code: "216.01",
    is_active: true,
  },
  {
    id: "acc-401",
    account_code: "401.01",
    account_name: "Ventas y/o servicios gravados",
    account_type: "revenue",
    sat_grouping_code: "401.01",
    is_active: true,
  },
  {
    id: "acc-601",
    account_code: "601.84",
    account_name: "Otros gastos generales",
    account_type: "expense",
    sat_grouping_code: "601.84",
    is_active: true,
  },
  {
    id: "acc-inactiva",
    account_code: "601.99",
    account_name: "Cuenta inactiva",
    account_type: "expense",
    sat_grouping_code: "601.99",
    is_active: false,
  },
];

function createFakeSupabase(seed: {
  docs: Array<Record<string, unknown>>;
  parties?: Array<Record<string, unknown>>;
  existingLines?: Array<Record<string, unknown>>;
  accounts?: CuentaCatalogoMin[];
}) {
  const insertedEntries: Array<Record<string, unknown>> = [];
  const insertedLines: Array<Record<string, unknown>> = [];
  const updatedDocs: Array<{ filters: Record<string, unknown>; payload: Record<string, unknown> }> =
    [];
  const workflowEvents: Array<Record<string, unknown>> = [];

  const sb = {
    rpc: async () => ({ data: "period-2026-04", error: null }),
    from: (table: string) => {
      const filters: Record<string, unknown> = {};
      let isInsert = false;
      let isUpdate = false;
      let payload: unknown = null;

      const resolve = async () => {
        if (table === "chart_of_accounts") {
          return { data: seed.accounts ?? CATALOGO, error: null };
        }
        if (table === "fiscal_documents") {
          if (isUpdate) {
            updatedDocs.push({
              filters: { ...filters },
              payload: payload as Record<string, unknown>,
            });
            return { data: null, error: null };
          }
          const match = seed.docs.find(
            (d) =>
              d["id"] === filters["id"] &&
              d["tenant_id"] === filters["tenant_id"] &&
              d["legal_entity_id"] === filters["legal_entity_id"],
          );
          return { data: match ?? null, error: null };
        }
        if (table === "journal_lines") {
          if (isInsert) {
            const rows = Array.isArray(payload) ? payload : [payload];
            insertedLines.push(...(rows as Array<Record<string, unknown>>));
            return { data: rows, error: null };
          }
          const matching = (seed.existingLines ?? []).filter(
            (l) =>
              l["organization_id"] === filters["organization_id"] &&
              l["legal_entity_id"] === filters["legal_entity_id"] &&
              l["uuid_cfdi"] === filters["uuid_cfdi"],
          );
          return { count: matching.length, data: matching, error: null };
        }
        if (table === "fiscal_document_parties") {
          return {
            data: (seed.parties ?? []).filter(
              (p) => p["fiscal_document_id"] === filters["fiscal_document_id"],
            ),
            error: null,
          };
        }
        if (table === "accounting_policy_drafts") {
          return { data: null, error: null };
        }
        if (table === "journal_entries") {
          if (isInsert) {
            const row = {
              id: `je-${insertedEntries.length + 1}`,
              ...(payload as Record<string, unknown>),
            };
            insertedEntries.push(row);
            return { data: row, error: null };
          }
          return { data: insertedEntries, error: null };
        }
        if (table === "workflow_events") {
          if (isInsert) {
            const row = {
              id: `we-${workflowEvents.length + 1}`,
              ...(payload as Record<string, unknown>),
            };
            workflowEvents.push(row);
            return { data: row, error: null };
          }
          return { data: workflowEvents, error: null };
        }
        return { data: null, error: null };
      };

      const builder = {
        select: () => builder,
        eq: (k: string, v: unknown) => {
          filters[k] = v;
          return builder;
        },
        order: () => builder,
        limit: () => resolve(),
        maybeSingle: () => resolve(),
        single: () => resolve(),
        insert: (p: unknown) => {
          isInsert = true;
          payload = p;
          return builder;
        },
        update: (p: unknown) => {
          isUpdate = true;
          payload = p;
          return builder;
        },
        delete: () => builder,
        then: (onFulfilled: (v: unknown) => unknown, onRejected?: (e: unknown) => unknown) =>
          resolve().then(onFulfilled, onRejected),
      };
      return builder;
    },
  };

  return { sb, insertedEntries, insertedLines, updatedDocs, workflowEvents };
}

describe("resolverCuentaCatalogo", () => {
  it("matches exact code, SAT prefix, and fallback type while skipping inactive accounts", () => {
    expect(resolverCuentaCatalogo("105.01", CATALOGO)?.id).toBe("acc-105");
    expect(resolverCuentaCatalogo("601.50", CATALOGO)?.id).toBe("acc-601");
    expect(resolverCuentaCatalogo("601.99", CATALOGO)?.id).toBe("acc-601");
    expect(resolverCuentaCatalogo("999.99", CATALOGO, "revenue")?.id).toBe("acc-401");
    expect(resolverCuentaCatalogo("999.99", [])).toBeNull();
  });
});

describe("construirAsientoDesdeDfn", () => {
  it("builds balanced egreso entry with IVA and withholding", () => {
    const asiento = construirAsientoDesdeDfn(
      {
        id: "dfn-1",
        uuid: "11111111-1111-1111-1111-111111111111",
        cfdiType: "I",
        issueDate: "2026-04-10",
        subtotal: 1000,
        discount: 0,
        taxesTransferred: 160,
        taxesWithheld: 100,
        total: 1060,
        issuerRfc: "PROV010101AAA",
        issuerName: "Proveedor SA",
        receiverRfc: "EMP010101BBB",
        receiverName: "Empresa SA",
        entityRfc: "EMP010101BBB",
      },
      CATALOGO,
    );
    expect(asiento.entryType).toBe("egreso");
    expect(asiento.balanced).toBe(true);
    expect(asiento.totalDebit).toBe(1160);
    expect(asiento.totalCredit).toBe(1160);
  });

  it("builds balanced ingreso entry with withholding", () => {
    const asiento = construirAsientoDesdeDfn(
      {
        id: "dfn-2",
        uuid: "22222222-2222-2222-2222-222222222222",
        cfdiType: "I",
        issueDate: "2026-04-12",
        subtotal: 2000,
        discount: 0,
        taxesTransferred: 320,
        taxesWithheld: 200,
        total: 2120,
        issuerRfc: "EMP010101BBB",
        issuerName: "Empresa SA",
        receiverRfc: "CLI010101CCC",
        receiverName: "Cliente SA",
        entityRfc: "EMP010101BBB",
      },
      CATALOGO,
    );
    expect(asiento.entryType).toBe("ingreso");
    expect(asiento.balanced).toBe(true);
    expect(asiento.totalDebit).toBe(2320);
    expect(asiento.totalCredit).toBe(2320);
  });

  it("flags missing accounts when catalog cannot map lines", () => {
    const asiento = construirAsientoDesdeDfn(
      {
        id: "dfn-3",
        uuid: "33333333-3333-3333-3333-333333333333",
        cfdiType: "I",
        issueDate: "2026-04-12",
        subtotal: 100,
        discount: 0,
        taxesTransferred: 16,
        taxesWithheld: 0,
        total: 116,
        issuerRfc: "PROV010101AAA",
        issuerName: "Proveedor SA",
        receiverRfc: "EMP010101BBB",
        receiverName: "Empresa SA",
        entityRfc: "EMP010101BBB",
      },
      [],
    );
    expect(asiento.balanced).toBe(false);
    expect(asiento.missingAccounts.length).toBeGreaterThan(0);
  });
});

describe("generarPolizasBorradorDesdeDfns", () => {
  it("creates draft-only entries, skips non-APPROVED and duplicates, and logs workflow_events", async () => {
    const { sb, insertedEntries, insertedLines, updatedDocs, workflowEvents } = createFakeSupabase({
      docs: [
        {
          id: "dfn-ok",
          tenant_id: "org-1",
          legal_entity_id: "ent-1",
          uuid_cfdi: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
          cfdi_type: "I",
          issue_date: "2026-04-15",
          subtotal: 500,
          discount: 0,
          taxes_transferred: 80,
          taxes_withheld: 0,
          total: 580,
          workflow_status: "APPROVED",
        },
        {
          id: "dfn-new",
          tenant_id: "org-1",
          legal_entity_id: "ent-1",
          uuid_cfdi: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
          cfdi_type: "I",
          issue_date: "2026-04-15",
          subtotal: 100,
          discount: 0,
          taxes_transferred: 16,
          taxes_withheld: 0,
          total: 116,
          workflow_status: "NEW",
        },
        {
          id: "dfn-dup",
          tenant_id: "org-1",
          legal_entity_id: "ent-1",
          uuid_cfdi: "cccccccc-cccc-cccc-cccc-cccccccccccc",
          cfdi_type: "I",
          issue_date: "2026-04-15",
          subtotal: 100,
          discount: 0,
          taxes_transferred: 16,
          taxes_withheld: 0,
          total: 116,
          workflow_status: "APPROVED",
        },
      ],
      parties: [
        {
          fiscal_document_id: "dfn-ok",
          role: "ISSUER",
          rfc: "PROV010101AAA",
          business_name: "Proveedor",
        },
        {
          fiscal_document_id: "dfn-ok",
          role: "RECEIVER",
          rfc: "EMP010101BBB",
          business_name: "Empresa",
        },
      ],
      existingLines: [
        {
          organization_id: "org-1",
          legal_entity_id: "ent-1",
          uuid_cfdi: "CCCCCCCC-CCCC-CCCC-CCCC-CCCCCCCCCCCC",
        },
      ],
    });

    const res = await generarPolizasBorradorDesdeDfns(sb, {
      organizationId: "org-1",
      legalEntityId: "ent-1",
      entityRfc: "EMP010101BBB",
      dfnIds: ["dfn-ok", "dfn-new", "dfn-dup"],
      actorId: "user-1",
    });

    expect(res.errors).toEqual([]);
    expect(res.created).toHaveLength(1);
    expect(res.skipped).toHaveLength(2);
    expect(insertedEntries[0]?.["status"]).toBe("draft");
    expect(insertedLines).toHaveLength(3);
    expect(updatedDocs[0]?.payload["workflow_status"]).toBe("POLICY_DRAFTED");
    expect(workflowEvents[0]?.["new_status"]).toBe("POLICY_DRAFTED");
    expect(workflowEvents[0]?.["performed_by"]).toBe("user-1");
  });
});

describe("agruparErroresImportacion", () => {
  it("collapses repeated table/column/UUID errors with actionable SQL hints", () => {
    const errores = [
      ...Array.from({ length: 5 }, (_, i) => ({
        name: `f${i}.xml`,
        error: "Could not find the table 'public.cfdi_documents' in the schema cache",
      })),
      {
        name: "rep1.xml",
        error:
          "Buscando versiones del complemento 5234A2F0-0AEB-49C1-98C4-F4A41F3C163D: Could not find the table 'public.payment_complements' in the schema cache",
      },
      {
        name: "rep2.xml",
        error:
          "Buscando versiones del complemento DA427002-886F-42D5-AE4B-65CEE9C66EA7: Could not find the table 'public.payment_complements' in the schema cache",
      },
      {
        name: "c1.xml",
        error: "Could not find the 'cantidad' column of 'cfdi_conceptos' in the schema cache",
      },
    ];

    const grupos = agruparErroresImportacion(errores);
    expect(grupos).toHaveLength(3);
    expect(grupos[0]!.cantidad).toBe(5);
    expect(grupos[0]!.archivosEjemplo).toEqual(["f0.xml", "f1.xml", "f2.xml"]);
    expect(grupos[0]!.sqlHint).toContain("esquema_facturas_pkrxf.sql");
    expect(grupos[1]!.cantidad).toBe(2);
    expect(grupos[1]!.sqlHint).toContain("esquema_facturas_pkrxf.sql");
    expect(grupos[2]!.cantidad).toBe(1);
    expect(grupos[2]!.sqlHint).toContain("0021_cfdi_dfn_unify_soft_cancel.sql");
  });
});

describe("generarCsv", () => {
  it("quotes commas, double quotes, and newlines according to RFC 4180", () => {
    const csv = generarCsv(["Empresa", "Nota"], [['Acme, "SA"', "Línea 1\nLínea 2"]]);
    expect(csv).toBe('Empresa,Nota\r\n"Acme, ""SA""","Línea 1\nLínea 2"');
  });
});
