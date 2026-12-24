import { describe, expect, it } from "vitest";
import { detectarTipoCfdi, etiquetaDestino } from "../kontia/services/xml/enrutarCfdiXml";
import { derivarEstadoPeriodo } from "../kontia/services/contabilidad/cierreMensualService";
import {
  aprobarDfnsPorEmpresa,
  type SupabaseLike,
} from "../kontia/services/bandejaInteligente/dfnRepository";

function xmlConTipo(tipo: "I" | "E" | "P" | "N" | "T", extra = ""): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<cfdi:Comprobante xmlns:cfdi="http://www.sat.gob.mx/cfd/4" Version="4.0" TipoDeComprobante="${tipo}" Fecha="2026-04-01T10:00:00" Total="100.00" SubTotal="100.00" Moneda="MXN">
  <cfdi:Emisor Rfc="AAA010101AAA" Nombre="EMISOR SA" />
  <cfdi:Receptor Rfc="BBB010101BBB" Nombre="RECEPTOR SA" />
  <cfdi:Complemento>${extra}</cfdi:Complemento>
</cfdi:Comprobante>`;
}

describe("detectarTipoCfdi", () => {
  it("detecta correctamente comprobantes I, E, P, N y T", () => {
    expect(detectarTipoCfdi(xmlConTipo("I"))).toBe("I");
    expect(detectarTipoCfdi(xmlConTipo("E"))).toBe("E");
    expect(
      detectarTipoCfdi(
        xmlConTipo(
          "P",
          '<pago20:Pagos xmlns:pago20="http://www.sat.gob.mx/Pagos20" Version="2.0" />',
        ),
      ),
    ).toBe("P");
    expect(
      detectarTipoCfdi(
        xmlConTipo(
          "N",
          '<nomina12:Nomina xmlns:nomina12="http://www.sat.gob.mx/nomina12" Version="1.2" />',
        ),
      ),
    ).toBe("N");
    expect(detectarTipoCfdi(xmlConTipo("T"))).toBe("T");
  });

  it("expone etiquetas legibles por destino", () => {
    expect(etiquetaDestino("facturas_dfn")).toBe("Facturas + DFN");
    expect(etiquetaDestino("rep")).toBe("Complemento REP");
    expect(etiquetaDestino("nomina_dfn")).toBe("Nómina (DFN)");
    expect(etiquetaDestino("traslado_dfn")).toBe("Traslado / Carta Porte (DFN)");
  });
});

describe("derivarEstadoPeriodo con pendientes cruzados", () => {
  const base = {
    cfdiTotal: 10,
    cfdiSinClasificar: 0,
    polizasBorrador: 0,
    polizasContabilizadas: 10,
    bancoPendiente: 0,
    obligacionesPendientes: 0,
    dfnPendientes: 0,
    ppdSinRep: 0,
  };

  it("marca operativo como importado si hay DFN pendientes", () => {
    expect(derivarEstadoPeriodo({ ...base, dfnPendientes: 3 }).operativo).toBe("importado");
  });

  it("marca operativo como importado si hay facturas PPD sin REP", () => {
    expect(derivarEstadoPeriodo({ ...base, ppdSinRep: 2 }).operativo).toBe("importado");
  });

  it("marca operativo como conciliado cuando todos los pendientes están en cero", () => {
    expect(derivarEstadoPeriodo(base).operativo).toBe("conciliado");
  });
});

describe("aprobarDfnsPorEmpresa", () => {
  it("aprueba solo elegibles de la empresa y omite APPROVED, POSTED, REJECTED o de otra empresa", async () => {
    const docs = new Map<
      string,
      { id: string; tenant_id: string; legal_entity_id: string; workflow_status: string }
    >([
      [
        "d-new",
        { id: "d-new", tenant_id: "org-1", legal_entity_id: "ent-1", workflow_status: "NEW" },
      ],
      [
        "d-class",
        {
          id: "d-class",
          tenant_id: "org-1",
          legal_entity_id: "ent-1",
          workflow_status: "CLASSIFIED",
        },
      ],
      [
        "d-app",
        { id: "d-app", tenant_id: "org-1", legal_entity_id: "ent-1", workflow_status: "APPROVED" },
      ],
      [
        "d-post",
        { id: "d-post", tenant_id: "org-1", legal_entity_id: "ent-1", workflow_status: "POSTED" },
      ],
      [
        "d-rej",
        { id: "d-rej", tenant_id: "org-1", legal_entity_id: "ent-1", workflow_status: "REJECTED" },
      ],
      [
        "d-other",
        { id: "d-other", tenant_id: "org-1", legal_entity_id: "ent-2", workflow_status: "NEW" },
      ],
    ]);
    const events: Record<string, unknown>[] = [];

    const mockSb = {
      from(table: string) {
        if (table === "fiscal_documents") {
          return {
            select() {
              const filters: Record<string, string> = {};
              const builder = {
                eq(col: string, val: string) {
                  filters[col] = val;
                  return builder;
                },
                async maybeSingle() {
                  const id = filters["id"];
                  const row = id ? docs.get(id) : undefined;
                  if (
                    row &&
                    row.tenant_id === filters["tenant_id"] &&
                    row.legal_entity_id === filters["legal_entity_id"]
                  ) {
                    return {
                      data: { id: row.id, workflow_status: row.workflow_status },
                      error: null,
                    };
                  }
                  return { data: null, error: null };
                },
              };
              return builder;
            },
            update(patch: Record<string, unknown>) {
              const filters: Record<string, string> = {};
              const builder = {
                eq(col: string, val: string) {
                  filters[col] = val;
                  const id = filters["id"];
                  if (id && filters["tenant_id"] && filters["legal_entity_id"]) {
                    const row = docs.get(id);
                    if (
                      row &&
                      row.tenant_id === filters["tenant_id"] &&
                      row.legal_entity_id === filters["legal_entity_id"]
                    ) {
                      row.workflow_status = String(patch["workflow_status"]);
                    }
                    return Promise.resolve({ error: null });
                  }
                  return builder;
                },
              };
              return builder;
            },
            insert() {
              return { select: () => ({ single: async () => ({ data: null, error: null }) }) };
            },
            upsert: async () => ({ error: null }),
            delete: () => ({ eq: async () => ({ error: null }) }),
          };
        }
        return {
          insert(fila: Record<string, unknown>) {
            events.push(fila);
            return {
              select: () => ({
                single: async () => ({ data: { id: `evt-${events.length}` }, error: null }),
              }),
            };
          },
          upsert: async () => ({ error: null }),
          update: () => ({ eq: async () => ({ error: null }) }),
          delete: () => ({ eq: async () => ({ error: null }) }),
          select: () => ({ eq: async () => ({ data: null, error: null }) }),
        };
      },
    } as unknown as SupabaseLike;

    const res = await aprobarDfnsPorEmpresa(mockSb, {
      tenantId: "org-1",
      legalEntityId: "ent-1",
      ids: ["d-new", "d-class", "d-app", "d-post", "d-rej", "d-other", "d-new"],
      actorId: "user-1",
      comments: "Aprobación de prueba",
    });

    expect(res.errors).toEqual([]);
    expect(res.approvedIds).toEqual(["d-new", "d-class"]);
    expect(res.skippedIds).toEqual(["d-app", "d-post", "d-rej", "d-other"]);
    expect(docs.get("d-new")?.workflow_status).toBe("APPROVED");
    expect(docs.get("d-class")?.workflow_status).toBe("APPROVED");
    expect(docs.get("d-other")?.workflow_status).toBe("NEW");
    expect(docs.get("d-rej")?.workflow_status).toBe("REJECTED");
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({
      fiscal_document_id: "d-new",
      new_status: "APPROVED",
      previous_status: "NEW",
      performed_by: "user-1",
    });
    expect(events[1]).toMatchObject({
      fiscal_document_id: "d-class",
      new_status: "APPROVED",
      previous_status: "CLASSIFIED",
      performed_by: "user-1",
    });
  });
});
