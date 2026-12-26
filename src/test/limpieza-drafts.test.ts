import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  extraerCfdiDocumentId,
  extraerUuidsCfdiDePropuesta,
  formatearCentavos,
  mapearConflictosCfdiPosteados,
  type PropuestaDraftItem,
  validarLineasDraft,
} from "@/kontia/services/contabilidad/propuestasDraftService";

const quitarComentariosSql = (sql: string): string =>
  sql
    .split("\n")
    .filter((linea) => !linea.trim().startsWith("--"))
    .join("\n");

describe("limpieza de drafts — validación de partidas", () => {
  it("acepta partidas cuadradas en centavos exactos con un solo lado positivo", () => {
    const res = validarLineasDraft([
      { account_id: "acc-gasto", debit: "1000.00", credit: "0.00" },
      { account_id: "acc-iva", debit: "160.00", credit: "0.00" },
      { account_id: "acc-prov", debit: "0.00", credit: "1160.00" },
    ]);
    expect(res.ok).toBe(true);
    expect(res.totalDebe).toBe(116000n);
    expect(res.totalHaber).toBe(116000n);
    expect(formatearCentavos(res.totalDebe)).toBe("1160.00");
  });

  it("rechaza propuestas descuadradas, doble lado, menos de 2 partidas o sin cuenta", () => {
    expect(validarLineasDraft([{ account_id: "acc-1", debit: "100.00", credit: "0.00" }]).ok).toBe(
      false,
    );

    expect(
      validarLineasDraft([
        { account_id: "", debit: "100.00", credit: "0.00" },
        { account_id: "acc-2", debit: "0.00", credit: "100.00" },
      ]).ok,
    ).toBe(false);

    expect(
      validarLineasDraft([
        { account_id: "acc-1", debit: "100.00", credit: "10.00" },
        { account_id: "acc-2", debit: "0.00", credit: "90.00" },
      ]).ok,
    ).toBe(false);

    expect(
      validarLineasDraft([
        { account_id: "acc-1", debit: "100.01", credit: "0.00" },
        { account_id: "acc-2", debit: "0.00", credit: "100.00" },
      ]).ok,
    ).toBe(false);
  });

  it("rechaza más de dos decimales", () => {
    const res = validarLineasDraft([
      { account_id: "acc-1", debit: "10.123", credit: "0.00" },
      { account_id: "acc-2", debit: "0.00", credit: "10.123" },
    ]);
    expect(res.ok).toBe(false);
  });
});

describe("limpieza de drafts — detección de CFDI ya contabilizado", () => {
  it("extrae cfdi_document_id y UUIDs de source_data y líneas", () => {
    expect(extraerCfdiDocumentId("cfdi:doc-123")).toBe("doc-123");
    expect(extraerCfdiDocumentId("manual:abc")).toBeNull();

    const p: PropuestaDraftItem = {
      id: "prop-1",
      source_key: "cfdi:doc-123",
      source_data: { uuid: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee" },
      concept: "Gasto CFDI",
      status: "draft",
      entry_date: "2026-11-05",
      journal_entry_id: null,
      lines: [
        {
          account_id: "acc-1",
          debit: "100.00",
          credit: "0.00",
          uuid_cfdi: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
        },
        { account_id: "acc-2", debit: "0.00", credit: "100.00" },
      ],
    };
    expect(extraerUuidsCfdiDePropuesta(p)).toEqual(["AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE"]);
  });

  it("bloquea draft cuyo CFDI ya tiene póliza posteada vigente y deja pasar drafts limpios", () => {
    const draftDuplicado: PropuestaDraftItem = {
      id: "draft-dup",
      source_key: "cfdi:doc-1",
      source_data: { uuid: "11111111-1111-1111-1111-111111111111" },
      concept: "Gasto 602.84 viejo",
      status: "draft",
      entry_date: "2026-11-02",
      journal_entry_id: null,
      lines: [
        { account_id: "acc-60284", debit: "100.00", credit: "0.00" },
        { account_id: "acc-prov", debit: "0.00", credit: "100.00" },
      ],
    };

    const draftLimpio: PropuestaDraftItem = {
      id: "draft-ok",
      source_key: "cfdi:doc-2",
      source_data: { uuid: "22222222-2222-2222-2222-222222222222" },
      concept: "Gasto pendiente",
      status: "draft",
      entry_date: "2026-11-03",
      journal_entry_id: null,
      lines: [
        { account_id: "acc-gasto", debit: "50.00", credit: "0.00" },
        { account_id: "acc-prov", debit: "0.00", credit: "50.00" },
      ],
    };

    const draftManualConPostedSourceKey: PropuestaDraftItem = {
      id: "draft-same-key",
      source_key: "manual:dup-iva",
      source_data: null,
      concept: "Manual IVA duplicado",
      status: "draft",
      entry_date: "2026-11-04",
      journal_entry_id: null,
      lines: [],
    };

    const conflictos = mapearConflictosCfdiPosteados({
      propuestas: [draftDuplicado, draftLimpio, draftManualConPostedSourceKey],
      cfdiIdToUuid: new Map([
        ["doc-1", "11111111-1111-1111-1111-111111111111"],
        ["doc-2", "22222222-2222-2222-2222-222222222222"],
      ]),
      lineasPosteadas: [
        {
          uuid_cfdi: "11111111-1111-1111-1111-111111111111",
          journal_entry_id: "je-limpia-1",
          entry_number: 12,
          entry_date: "2026-11-02",
        },
      ],
      propuestasPosteadasPorSourceKey: new Map([
        ["manual:dup-iva", { id: "posted-other", journal_entry_id: "je-manual-9" }],
      ]),
    });

    expect(conflictos["draft-dup"]).toBeDefined();
    expect(conflictos["draft-dup"]?.entryNumber).toBe(12);
    expect(conflictos["draft-same-key"]).toBeDefined();
    expect(conflictos["draft-ok"]).toBeUndefined();
  });
});

describe("limpieza de drafts — contrato SQL idempotente", () => {
  const sqlRaw = readFileSync(
    resolve(process.cwd(), "db/kontia/fix_drafts_limpieza_hielo_polar.sql"),
    "utf-8",
  );
  const sql = quitarComentariosSql(sqlRaw);

  it("define los 4 RPCs requeridos, cadena SHA-256 en audit_events y preserva apertura", () => {
    expect(sql).toMatch(/create or replace function public\.save_cfdi_accounting_proposal\(/i);
    expect(sql).toMatch(/on conflict \(legal_entity_id, source_key\) do update/i);
    expect(sql).toMatch(/create or replace function public\.update_accounting_proposal_draft\(/i);
    expect(sql).toMatch(/create or replace function public\.discard_accounting_proposal_draft\(/i);
    expect(sql).toMatch(/create or replace function public\.approve_accounting_proposal\(/i);
    expect(sql).toMatch(/insert into public\.audit_events/i);
    expect(sql).toMatch(/pg_catalog\.sha256/i);
    expect(sql).toMatch(/upper\(jl\.uuid_cfdi::text\)\s*=\s*upper\(btrim\(p_cfdi_uuid\)\)/i);
    expect(sql).toMatch(/accounting_reversals/i);
    expect(sql).toMatch(/sat_poliza_type/i);
    expect(sql).toMatch(/created_by/i);
    expect(sql).toMatch(/posted_by/i);
  });

  it("no aprueba ni borra drafts automáticamente en la migración", () => {
    expect(sql).not.toMatch(/select\s+public\.approve_accounting_proposal/i);
    const deletes = sql.match(/delete\s+from\s+public\.accounting_proposals[^;]*/gi) ?? [];
    expect(deletes).toHaveLength(1);
    expect(deletes[0]).toMatch(/where\s+id\s*=\s*p_id\s+and\s+status\s*=\s*'draft'/i);
  });
});
