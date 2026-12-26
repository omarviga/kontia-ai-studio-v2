import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buscarCuentaPorCodigoSat,
  resolverCodigoSatPorRegla,
  resolverCuentaConceptoCfdi,
} from "@/kontia/services/contabilidad/constructorPolizaCfdi";
import {
  conceptoMencionaCfdi,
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

describe("regenerar CFDI — resolución de clasificación 601.51 sobre 602.84 stale", () => {
  const cuentas = [
    {
      id: "acc-60284",
      account_code: "602.84",
      sat_grouping_code: "602.84",
      account_name: "Otros gastos de venta",
      is_active: true,
    },
    {
      id: "acc-60151",
      account_code: "601510000000",
      sat_grouping_code: "601.51",
      account_name: "Asistencia técnica",
      is_active: true,
    },
    {
      id: "acc-inactiva",
      account_code: "601.51",
      sat_grouping_code: "601.51",
      account_name: "Inactiva",
      is_active: false,
    },
  ];

  it("encuentra cuenta activa por agrupador SAT o código normalizado", () => {
    expect(buscarCuentaPorCodigoSat(cuentas, "601.51")).toBe("acc-60151");
    expect(buscarCuentaPorCodigoSat(cuentas, "60151")).toBe("acc-60151");
    expect(buscarCuentaPorCodigoSat(cuentas, "602.84")).toBe("acc-60284");
    expect(buscarCuentaPorCodigoSat(cuentas, "999.99")).toBeNull();
  });

  it("prefiere clasificación confirmada 601.51 del CFDI cuando cfdi_conceptos.cuenta_id quedó en 602.84 stale", () => {
    const res = resolverCuentaConceptoCfdi({
      concepto: {
        numero: 1,
        cuenta_id: "acc-60284",
        cuenta_origen: "sugerida",
        clave_prodserv: "80101500",
      },
      clasificacionDoc: {
        status: "confirmed",
        satGroup: "601.51",
        classifiedAt: "2026-12-20T12:00:00Z",
        perConcept: [],
      },
      reglasFijasPorClave: new Map(),
      reglasClasificacion: [],
      direccion: "recibida",
      cuentas,
    });
    expect(res.cuentaId).toBe("acc-60151");
    expect(res.origen).toBe("doc_confirmado");
  });

  it("prefiere clasificación confirmada más reciente del documento incluso sobre confirmación previa del concepto", () => {
    const res = resolverCuentaConceptoCfdi({
      concepto: {
        numero: 1,
        cuenta_id: "acc-60284",
        cuenta_origen: "confirmada",
        cuenta_confirmado_en: "2026-12-01T10:00:00Z",
        clave_prodserv: "80101500",
      },
      clasificacionDoc: {
        status: "confirmed",
        satGroup: "601.51",
        classifiedAt: "2026-12-24T15:00:00Z",
        perConcept: [],
      },
      reglasFijasPorClave: new Map(),
      reglasClasificacion: [],
      direccion: "recibida",
      cuentas,
    });
    expect(res.cuentaId).toBe("acc-60151");
  });

  it("aplica regla de classification_rules más específica si no hay confirmación en documento", () => {
    const codigo = resolverCodigoSatPorRegla(
      [
        {
          product_service_prefix: "8010",
          match_level: "family",
          direccion: "recibida",
          sat_grouping_code: "602.84",
          priority: 100,
        },
        {
          product_service_prefix: "801015",
          match_level: "class",
          direccion: "recibida",
          sat_grouping_code: "601.51",
          priority: 100,
        },
      ],
      "80101500",
      "recibida",
    );
    expect(codigo).toBe("601.51");
  });

  it("lanza error claro si el CFDI confirmado apunta a un código SAT inexistente en el catálogo", () => {
    expect(() =>
      resolverCuentaConceptoCfdi({
        concepto: {
          numero: 1,
          cuenta_id: "acc-60284",
          cuenta_origen: "sugerida",
          clave_prodserv: "80101500",
        },
        clasificacionDoc: {
          status: "confirmed",
          satGroup: "601.99",
          classifiedAt: "2026-12-24T15:00:00Z",
          perConcept: [],
        },
        reglasFijasPorClave: new Map(),
        reglasClasificacion: [],
        direccion: "recibida",
        cuentas,
      }),
    ).toThrow(/601\.99/);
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

  it("detecta pólizas legacy con uuid_cfdi NULL cuyo concepto menciona el prefijo 8-hex (AC224264)", () => {
    expect(
      conceptoMencionaCfdi(
        "Gasto CFDI ac224264 — Proveedor SA",
        "AC224264-1111-2222-3333-444444444444",
      ),
    ).toBe(true);
    expect(
      conceptoMencionaCfdi(
        "Gasto CFDI AC224264FF — Otro folio",
        "AC224264-1111-2222-3333-444444444444",
      ),
    ).toBe(false);
    expect(
      conceptoMencionaCfdi("Póliza de nómina quincena 1", "AC224264-1111-2222-3333-444444444444"),
    ).toBe(false);
  });

  it("bloquea draft por journal_lines.uuid_cfdi, propuesta posted con otro source_key y concepto legacy", () => {
    const draftPorLinea: PropuestaDraftItem = {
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

    const draftPorConceptoLegacy: PropuestaDraftItem = {
      id: "draft-ac224264",
      source_key: "cfdi:doc-ac",
      source_data: { uuid: "AC224264-0000-0000-0000-000000000000" },
      concept: "Gasto CFDI AC224264 — viejo 602.84",
      status: "draft",
      entry_date: "2026-11-03",
      journal_entry_id: null,
      lines: [],
    };

    const draftPorPropuestaOtroKey: PropuestaDraftItem = {
      id: "draft-otro-key",
      source_key: "cfdi:doc-3",
      source_data: { uuid: "33333333-3333-3333-3333-333333333333" },
      concept: "Draft original",
      status: "draft",
      entry_date: "2026-11-04",
      journal_entry_id: null,
      lines: [],
    };

    const draftLimpio: PropuestaDraftItem = {
      id: "draft-ok",
      source_key: "cfdi:doc-2",
      source_data: { uuid: "22222222-2222-2222-2222-222222222222" },
      concept: "Gasto pendiente",
      status: "draft",
      entry_date: "2026-11-05",
      journal_entry_id: null,
      lines: [],
    };

    const conflictos = mapearConflictosCfdiPosteados({
      propuestas: [draftPorLinea, draftPorConceptoLegacy, draftPorPropuestaOtroKey, draftLimpio],
      cfdiIdToUuid: new Map([
        ["doc-1", "11111111-1111-1111-1111-111111111111"],
        ["doc-ac", "AC224264-0000-0000-0000-000000000000"],
        ["doc-3", "33333333-3333-3333-3333-333333333333"],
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
      propuestasPosteadasPorSourceKey: new Map(),
      propuestasPosteadasPorCfdiUuid: new Map([
        [
          "33333333-3333-3333-3333-333333333333",
          { id: "posted-limpia-3", source_key: "manual:limpia-3", journal_entry_id: "je-3" },
        ],
      ]),
      entriesPosteadasVigentes: [
        {
          id: "je-legacy-ac",
          entry_number: 44,
          entry_date: "2026-11-03",
          concept: "Gasto CFDI AC224264 — Póliza limpia 601.51",
        },
      ],
    });

    expect(conflictos["draft-dup"]?.entryNumber).toBe(12);
    expect(conflictos["draft-ac224264"]?.entryNumber).toBe(44);
    expect(conflictos["draft-otro-key"]?.proposalId).toBe("posted-limpia-3");
    expect(conflictos["draft-ok"]).toBeUndefined();
  });
});

describe("limpieza de drafts — contrato SQL idempotente", () => {
  const sqlRaw = readFileSync(
    resolve(process.cwd(), "db/kontia/fix_drafts_limpieza_hielo_polar.sql"),
    "utf-8",
  );
  const sql = quitarComentariosSql(sqlRaw);

  it("define los 4 RPCs requeridos, fallback por concepto legacy, cadena SHA-256 y preserva apertura", () => {
    expect(sql).toMatch(/create or replace function public\.save_cfdi_accounting_proposal\(/i);
    expect(sql).toMatch(/on conflict \(legal_entity_id, source_key\) do update/i);
    expect(sql).toMatch(/create or replace function public\.update_accounting_proposal_draft\(/i);
    expect(sql).toMatch(/create or replace function public\.discard_accounting_proposal_draft\(/i);
    expect(sql).toMatch(/create or replace function public\.approve_accounting_proposal\(/i);
    expect(sql).toMatch(/insert into public\.audit_events/i);
    expect(sql).toMatch(/pg_catalog\.sha256/i);
    expect(sql).toMatch(/upper\(jl\.uuid_cfdi::text\)\s*=\s*v_uuid/i);
    expect(sql).toMatch(/upper\(coalesce\(j\.concept, ''\)\)/i);
    expect(sql).toMatch(/upper\(coalesce\(ap\.source_data->>'uuid', ''\)\)/i);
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
