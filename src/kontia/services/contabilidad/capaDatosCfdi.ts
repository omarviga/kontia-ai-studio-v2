// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Capa de datos de la bandeja CFDI unificada (Entregable 1B.2-A)
 * ---------------------------------------------------------------------------
 * Consulta por LOTES las fuentes y las entrega tipadas al adaptador `construirCfdiUnificado`.
 * No tiene UI, no modifica el esquema, no genera efectos contables. El XML sigue siendo la fuente
 * fiscal; la metadata SAT no lo sustituye. La ausencia de información se representa explícitamente.
 */
import { diaSiguiente } from "@/kontia/lib/periodo";
import { getSupabase } from "@/kontia/lib/supabase";
import { requestDeadline } from "@/kontia/services/requestDeadline";

const DEADLINE_BANDEJA = {
  timeoutMs: 20000,
  timeoutMessage: "La bandeja no respondió en 20 segundos. Revisa tu conexión y reintenta.",
};
import {
  construirCfdiUnificado,
  type CfdiUnificado,
  type ClasificacionContableConcepto,
  type ClasificacionFiscalConcepto,
  type FilaConceptoCfdi,
  type FilaDocumentoCfdi,
  type InsumoAdaptadorCfdi,
} from "./adaptadorCfdi";

// ---------------------------------------------------------------------------
// Filtros y resultado
// ---------------------------------------------------------------------------
export interface FiltrosBandejaCfdi {
  organizationId: string;
  legalEntityId: string;
  /** Período: fecha de emisión desde (YYYY-MM-DD). */
  desde?: string;
  hasta?: string;
  cfdiType?: "I" | "E" | "P";
  /** Dirección real: emitida (issuer = entidad) o recibida (receiver = entidad). */
  direccion?: "emitida" | "recibida";
  /** UUID fiscal del CFDI (columna `cfdi_documents.uuid`). */
  uuid?: string;
  /**
   * Id interno de `cfdi_documents` (llave primaria). NO es el UUID fiscal:
   * la vista `reglas_faltantes_por_clase` devuelve este id en `cfdi_ejemplo_id`.
   */
  id?: string;
  /** Solo con XML / solo metadata / todos. */
  disponibilidadXml?: "con_xml" | "sin_xml";
  /** Estados operativos/contable/fiscal (filtro posterior sobre el resultado mapeado). */
  estadoOperativo?: string;
  estadoContable?: string;
  estadoFiscal?: string;
  /** RFC de la empresa activa para calcular conteos reales Emitidas/Recibidas. */
  rfc?: string;
  /** Cuando es true, pagina y carga todos los registros del filtro/periodo desde servidor. */
  cargarTodo?: boolean;
  /** Tope de seguridad cuando cargarTodo es true (default 2000). */
  maxFilas?: number;
  /** Paginación. */
  limite?: number;
  offset?: number;
}

export interface ConteosDireccionCfdi {
  todas: number;
  emitidas: number;
  recibidas: number;
}

export interface ResultadoBandejaCfdi {
  items: CfdiUnificado[];
  total: number;
  limite: number;
  offset: number;
  conteos?: ConteosDireccionCfdi;
  truncado?: boolean;
}

// ---------------------------------------------------------------------------
// Filas crudas (resultado de las consultas por lote)
// ---------------------------------------------------------------------------
export interface FilasBandejaCfdi {
  documentos: Array<FilaDocumentoCfdi & { id: string; cfdiType: string }>;
  conceptos: Array<{
    cfdiDocumentId: string;
    numero: number;
    claveProdServ: string;
    descripcion: string;
    importe: number;
    iva: number;
    descuento: number | null;
    clasificacionNaturaleza: string | null;
    naturalezaConfirmada: string | null;
  }>;
  metadata: Array<{ uuid: string; cancelado: boolean }>;
  relaciones: Array<{ uuid: string; uuidRelacionado: string; tipoRelacion: string }>;
  /** ids de cfdi_documents con propuesta contabilizada (source_key cfdi: posted). */
  polizasContabilizadas?: string[];
  expenses: Array<{
    cfdiUuid: string;
    sourceLine: number | null;
    cuentaId: string | null;
    deducible: boolean | null;
    polizaId: string | null;
  }>;
  taxClassifications: Array<{ cfdiDocumentId: string; result: string; status: string }>;
}

const esNaturaleza = (v: string | null): ClasificacionFiscalConcepto["naturaleza"] =>
  v === "bien" || v === "servicio" ? v : v === "indeterminado" ? "indeterminado" : null;

/** Mapeo PURO: convierte las filas por lote en `CfdiUnificado[]` (agrupando por documento). */
export function mapearFilasACfdisUnificados(filas: FilasBandejaCfdi): CfdiUnificado[] {
  const metadataPorUuid = new Map(filas.metadata.map((m) => [m.uuid, m]));
  const relacionPorUuid = new Map<string, string>();
  for (const r of filas.relaciones) {
    if (r.tipoRelacion === "04" || String(r.tipoRelacion).toLowerCase().includes("sustit")) {
      relacionPorUuid.set(r.uuid, r.uuidRelacionado);
    }
  }
  const gastoPorUuid = new Map<string, typeof filas.expenses>();
  for (const e of filas.expenses) {
    const lista = gastoPorUuid.get(e.cfdiUuid) ?? [];
    lista.push(e);
    gastoPorUuid.set(e.cfdiUuid, lista);
  }
  const fiscalPorDoc = new Map<string, typeof filas.taxClassifications>();
  for (const t of filas.taxClassifications) {
    const lista = fiscalPorDoc.get(t.cfdiDocumentId) ?? [];
    lista.push(t);
    fiscalPorDoc.set(t.cfdiDocumentId, lista);
  }
  const conceptosPorDoc = new Map<string, typeof filas.conceptos>();
  for (const c of filas.conceptos) {
    const lista = conceptosPorDoc.get(c.cfdiDocumentId) ?? [];
    lista.push(c);
    conceptosPorDoc.set(c.cfdiDocumentId, lista);
  }

  return filas.documentos.map((doc) => {
    const conceptos = (conceptosPorDoc.get(doc.id) ?? []).sort((a, b) => a.numero - b.numero);
    const gastos = gastoPorUuid.get(doc.uuid) ?? [];
    const fiscales = fiscalPorDoc.get(doc.id) ?? [];

    const contablePorConcepto = new Map<number, ClasificacionContableConcepto>();
    for (const g of gastos) {
      if (g.sourceLine === null) continue;
      contablePorConcepto.set(g.sourceLine, {
        cuentaId: g.cuentaId,
        deducible: g.deducible,
        contabilizado: g.polizaId !== null,
      });
    }

    const fiscalPorConcepto = new Map<number, ClasificacionFiscalConcepto>();
    for (const c of conceptos) {
      const naturaleza = esNaturaleza(c.naturalezaConfirmada ?? c.clasificacionNaturaleza);
      fiscalPorConcepto.set(c.numero, {
        naturaleza,
        estado: naturaleza ? "classification_confirmed" : null,
        retenciones: [],
        conHallazgo: false,
      });
    }
    // Hallazgo fiscal a nivel CFDI (no_deducible / revisión) marca todos los conceptos.
    const hayHallazgo = fiscales.some(
      (f) =>
        f.status === "approved" &&
        ["no_deducible", "iva_no_acreditable", "revision"].includes(f.result),
    );
    if (hayHallazgo) {
      for (const c of conceptos) {
        const actual = fiscalPorConcepto.get(c.numero);
        if (actual) fiscalPorConcepto.set(c.numero, { ...actual, conHallazgo: true });
      }
    }

    const meta = metadataPorUuid.get(doc.uuid);
    const insumo: InsumoAdaptadorCfdi = {
      polizaContabilizada: (filas.polizasContabilizadas ?? []).includes(doc.id),
      metadataCancelado: meta?.cancelado ?? null,
      documento: doc,
      conceptos: conceptos.map((c): FilaConceptoCfdi => ({
        numero: c.numero,
        claveProdServ: c.claveProdServ,
        descripcion: c.descripcion,
        importe: c.importe,
        iva: c.iva,
        descuento: c.descuento,
      })),
      sustituidoPor: relacionPorUuid.get(doc.uuid) ?? null,
      contablePorConcepto,
      fiscalPorConcepto,
    };
    return construirCfdiUnificado(insumo);
  });
}

const TAMANO_PAGINA_PERIODO = 200;
const TAMANO_LOTE_IN = 100;

function enLotes<T>(lista: T[], tamano = TAMANO_LOTE_IN): T[][] {
  const salida: T[][] = [];
  for (let i = 0; i < lista.length; i += tamano) {
    salida.push(lista.slice(i, i + tamano));
  }
  return salida;
}

/**
 * Obtiene los conteos exactos del servidor (Todas, Emitidas, Recibidas)
 * respetando el filtro de fechas activo (`desde` / `hasta`).
 */
export async function cargarConteosCfdisPorDireccion(opts: {
  organizationId: string;
  legalEntityId: string;
  rfc?: string;
  desde?: string;
  hasta?: string;
}): Promise<ConteosDireccionCfdi> {
  const sb = getSupabase();
  const baseQuery = () => {
    let q = sb
      .from("cfdi_documents")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", opts.organizationId)
      .eq("legal_entity_id", opts.legalEntityId);
    if (opts.desde) q = q.gte("issue_date", opts.desde);
    if (opts.hasta) q = q.lt("issue_date", diaSiguiente(opts.hasta));
    return q;
  };

  let rfcNorm = (opts.rfc ?? "").trim().toUpperCase();
  if (!rfcNorm) {
    const { data: entidad } = await sb
      .from("legal_entities")
      .select("rfc")
      .eq("id", opts.legalEntityId)
      .eq("organization_id", opts.organizationId)
      .maybeSingle();
    rfcNorm = String(entidad?.rfc ?? "")
      .trim()
      .toUpperCase();
  }

  const [todasRes, emitidasRes, recibidasRes] = await requestDeadline(
    (signal) =>
      Promise.all([
        baseQuery().abortSignal(signal),
        rfcNorm
          ? baseQuery().eq("issuer_rfc", rfcNorm).abortSignal(signal)
          : Promise.resolve({ count: 0, error: null }),
        rfcNorm
          ? baseQuery().eq("receiver_rfc", rfcNorm).neq("issuer_rfc", rfcNorm).abortSignal(signal)
          : Promise.resolve({ count: 0, error: null }),
      ]),
    DEADLINE_BANDEJA,
  );

  if (todasRes.error) throw new Error(`Contando CFDI: ${todasRes.error.message}`);
  if (emitidasRes.error) throw new Error(`Contando emitidas: ${emitidasRes.error.message}`);
  if (recibidasRes.error) throw new Error(`Contando recibidas: ${recibidasRes.error.message}`);

  return {
    todas: todasRes.count ?? 0,
    emitidas: emitidasRes.count ?? 0,
    recibidas: recibidasRes.count ?? 0,
  };
}

// ---------------------------------------------------------------------------
// Capa de datos (consultas por lote, sin N+1)
// ---------------------------------------------------------------------------
export async function cargarCfdisUnificados(
  opts: FiltrosBandejaCfdi,
): Promise<ResultadoBandejaCfdi> {
  const sb = getSupabase();
  const limite = opts.cargarTodo ? (opts.maxFilas ?? 2000) : (opts.limite ?? 50);
  const offset = opts.cargarTodo ? 0 : (opts.offset ?? 0);

  let rfcEntidad = (opts.rfc ?? "").trim().toUpperCase();
  if (opts.direccion && !rfcEntidad) {
    const { data: entidad } = await sb
      .from("legal_entities")
      .select("rfc")
      .eq("id", opts.legalEntityId)
      .eq("organization_id", opts.organizationId)
      .maybeSingle();
    rfcEntidad = String(entidad?.rfc ?? "")
      .trim()
      .toUpperCase();
  }

  const construirQueryDocs = (rangoInicio: number, rangoFin: number, conCount: boolean) => {
    let q = sb
      .from("cfdi_documents")
      .select(
        "id, uuid, version, issue_date, issuer_rfc, issuer_name, receiver_rfc, receiver_name, subtotal_amount, total_amount, iva_amount, ieps_amount, ret_isr, ret_iva, currency, exchange_rate, sat_status, sello_sat_status, sello_sat_reason, xml_hash, cfdi_type, payment_method, payment_form, raw_data, series, folio, issuer_tax_regime, receiver_tax_regime, receiver_uso_cfdi",
        conCount ? { count: "exact" } : undefined,
      )
      .eq("organization_id", opts.organizationId)
      .eq("legal_entity_id", opts.legalEntityId);
    if (opts.cfdiType) q = q.eq("cfdi_type", opts.cfdiType);
    if (opts.direccion && rfcEntidad) {
      q =
        opts.direccion === "emitida"
          ? q.eq("issuer_rfc", rfcEntidad)
          : q.eq("receiver_rfc", rfcEntidad);
    }
    if (opts.uuid) q = q.eq("uuid", opts.uuid);
    if (opts.id) q = q.eq("id", opts.id);
    if (opts.desde) q = q.gte("issue_date", opts.desde);
    // `hasta` es fecha sola (YYYY-MM-DD) e `issue_date` es timestamptz: `<= '2026-01-31'`
    // es `<= 2026-01-31 00:00:00` y deja fuera los CFDI emitidos ese día durante el día.
    if (opts.hasta) q = q.lt("issue_date", diaSiguiente(opts.hasta));
    return q
      .order("issue_date", { ascending: false })
      .order("id")
      .range(rangoInicio, rangoFin);
  };

  let docs: Array<Record<string, unknown>> = [];
  let count: number | null = null;
  let truncado = false;

  if (opts.cargarTodo) {
    const maxFilas = opts.maxFilas ?? 2000;
    for (let inicio = 0; inicio < maxFilas; inicio += TAMANO_PAGINA_PERIODO) {
      const fin = Math.min(inicio + TAMANO_PAGINA_PERIODO - 1, maxFilas - 1);
      const q = construirQueryDocs(inicio, fin, inicio === 0);
      const {
        data: lote,
        error: errLote,
        count: totalLote,
      } = await requestDeadline((signal) => q.abortSignal(signal), DEADLINE_BANDEJA);
      if (errLote) throw new Error(`Leyendo CFDI: ${errLote.message}`);
      if (inicio === 0) count = totalLote ?? null;
      const filasLote = (lote ?? []) as Array<Record<string, unknown>>;
      docs.push(...filasLote);
      if (filasLote.length < fin - inicio + 1) break;
      if (count !== null && docs.length >= count) break;
      if (docs.length >= maxFilas && (count === null || count > maxFilas)) {
        truncado = true;
        break;
      }
    }
  } else {
    const q = construirQueryDocs(offset, offset + limite - 1, true);
    const {
      data: lote,
      error: errDocs,
      count: totalDocs,
    } = await requestDeadline((signal) => q.abortSignal(signal), DEADLINE_BANDEJA);
    if (errDocs) throw new Error(`Leyendo CFDI: ${errDocs.message}`);
    docs = (lote ?? []) as Array<Record<string, unknown>>;
    count = totalDocs ?? null;
  }

  const conteos = opts.cargarTodo
    ? await cargarConteosCfdisPorDireccion({
        organizationId: opts.organizationId,
        legalEntityId: opts.legalEntityId,
        rfc: rfcEntidad || undefined,
        desde: opts.desde,
        hasta: opts.hasta,
      }).catch(() => undefined)
    : undefined;
  const documentos = (docs ?? []).map(
    (d): FilaDocumentoCfdi & { id: string; cfdiType: string } => ({
      id: String(d.id),
      cfdiType: String(d.cfdi_type),
      uuid: String(d.uuid),
      version: d.version === null ? null : String(d.version),
      issueDate: d.issue_date === null ? null : String(d.issue_date).slice(0, 10),
      issuerRfc: String(d.issuer_rfc),
      issuerName: d.issuer_name === null ? null : String(d.issuer_name),
      receiverRfc: String(d.receiver_rfc),
      receiverName: d.receiver_name === null ? null : String(d.receiver_name),
      subtotal: Number(d.subtotal_amount ?? 0),
      total: Number(d.total_amount ?? 0),
      iva: Number(d.iva_amount ?? 0),
      ieps: Number(d.ieps_amount ?? 0),
      retIsr: Number(d.ret_isr ?? 0),
      retIva: Number(d.ret_iva ?? 0),
      currency: String(d.currency ?? "MXN"),
      exchangeRate: d.exchange_rate === null ? null : Number(d.exchange_rate),
      satStatus: String(d.sat_status ?? ""),
      selloSatStatus: d.sello_sat_status === null ? null : String(d.sello_sat_status),
      selloSatReason:
        d.sello_sat_reason === null || d.sello_sat_reason === undefined
          ? null
          : String(d.sello_sat_reason),
      xmlHash: d.xml_hash === null ? null : String(d.xml_hash),
      paymentMethod:
        d.payment_method === null || d.payment_method === undefined
          ? null
          : String(d.payment_method),
      paymentForm:
        d.payment_form === null || d.payment_form === undefined ? null : String(d.payment_form),
      rawData: (d.raw_data ?? null) as FilaDocumentoCfdi["rawData"],
      issuerTaxRegime:
        d.issuer_tax_regime === null || d.issuer_tax_regime === undefined
          ? null
          : String(d.issuer_tax_regime),
      receiverTaxRegime:
        d.receiver_tax_regime === null || d.receiver_tax_regime === undefined
          ? null
          : String(d.receiver_tax_regime),
      receiverUsoCfdi:
        d.receiver_uso_cfdi === null || d.receiver_uso_cfdi === undefined
          ? null
          : String(d.receiver_uso_cfdi),
      series: d.series === null || d.series === undefined ? null : String(d.series),
      folio: d.folio === null || d.folio === undefined ? null : String(d.folio),
    }),
  );
  if (documentos.length === 0) {
    return {
      items: [],
      total: count ?? 0,
      limite,
      offset,
      ...(conteos ? { conteos } : {}),
      ...(truncado ? { truncado } : {}),
    };
  }

  const ids = documentos.map((d) => d.id);
  const uuids = documentos.map((d) => d.uuid);
  // cfdi_relations referencia el documento por id interno; el mapper trabaja con el UUID.
  const uuidPorId = new Map(documentos.map((d) => [d.id, d.uuid]));

  const consultarEnLotes = async <T extends Record<string, unknown>>(
    valores: string[],
    ejecutar: (lote: string[], signal: AbortSignal) => PromiseLike<{ data: T[] | null }>,
  ): Promise<T[]> => {
    const salida: T[] = [];
    for (const lote of enLotes(valores)) {
      const res = await requestDeadline((signal) => ejecutar(lote, signal), DEADLINE_BANDEJA);
      if (Array.isArray(res.data)) salida.push(...res.data);
    }
    return salida;
  };

  const [conceptosData, metadataData, relacionesData, expensesData, taxData, propuestasData] =
    await Promise.all([
      consultarEnLotes(ids, (lote, signal) =>
        sb
          .from("cfdi_conceptos")
          .select(
            "cfdi_document_id, numero, clave_prodserv, descripcion_cfdi, importe, iva_importe, clasificacion_naturaleza, naturaleza_confirmada",
          )
          .in("cfdi_document_id", lote)
          .abortSignal(signal),
      ),
      consultarEnLotes(uuids, (lote, signal) =>
        sb
          .from("sat_metadata_documents")
          .select("uuid, estatus, fecha_cancelacion")
          .in("uuid", lote)
          .abortSignal(signal),
      ),
      consultarEnLotes(ids, (lote, signal) =>
        sb
          .from("cfdi_relations")
          .select("source_cfdi_id, related_cfdi_uuid, relation_type")
          .in("source_cfdi_id", lote)
          .abortSignal(signal),
      ),
      consultarEnLotes(uuids, (lote, signal) =>
        sb
          .from("expenses")
          .select("cfdi_uuid, source_line, cuenta_id, deducible, poliza_id")
          .in("cfdi_uuid", lote)
          .abortSignal(signal),
      ),
      consultarEnLotes(ids, (lote, signal) =>
        sb
          .from("tax_classifications")
          .select("cfdi_document_id, result, status")
          .eq("organization_id", opts.organizationId)
          .in("cfdi_document_id", lote)
          .abortSignal(signal),
      ),
      consultarEnLotes(
        ids.map((id) => "cfdi:" + id),
        (lote, signal) =>
          sb
            .from("accounting_proposals")
            .select("source_key")
            .eq("organization_id", opts.organizationId)
            .eq("legal_entity_id", opts.legalEntityId)
            .eq("status", "posted")
            .in("source_key", lote)
            .abortSignal(signal),
      ),
    ]);

  const conceptosRes = { data: conceptosData };
  const metadataRes = { data: metadataData };
  const relacionesRes = { data: relacionesData };
  const expensesRes = { data: expensesData };
  const taxRes = { data: taxData };
  const propuestasRes = { data: propuestasData };

  const filas: FilasBandejaCfdi = {
    documentos,
    conceptos: (conceptosRes.data ?? []).map((c) => ({
      cfdiDocumentId: String(c.cfdi_document_id),
      numero: Number(c.numero),
      claveProdServ: String(c.clave_prodserv ?? ""),
      descripcion: String(c.descripcion_cfdi ?? ""),
      importe: Number(c.importe ?? 0),
      iva: Number(c.iva_importe ?? 0),
      descuento: null,
      clasificacionNaturaleza:
        c.clasificacion_naturaleza === null ? null : String(c.clasificacion_naturaleza),
      naturalezaConfirmada:
        c.naturaleza_confirmada === null ? null : String(c.naturaleza_confirmada),
    })),
    metadata: (metadataRes.data ?? []).map((m) => ({
      uuid: String(m.uuid),
      cancelado: String(m.estatus) === "Cancelado" || m.fecha_cancelacion !== null,
    })),
    polizasContabilizadas: (propuestasRes.data ?? []).map((r) =>
      String(r.source_key).replace(/^cfdi:/, ""),
    ),
    relaciones: (relacionesRes.data ?? [])
      .filter((r) => uuidPorId.has(String(r.source_cfdi_id)))
      .map((r) => ({
        uuid: uuidPorId.get(String(r.source_cfdi_id)) as string,
        uuidRelacionado: String(r.related_cfdi_uuid),
        tipoRelacion: String(r.relation_type),
      })),
    expenses: (expensesRes.data ?? []).map((e) => ({
      cfdiUuid: String(e.cfdi_uuid),
      sourceLine: e.source_line === null ? null : Number(e.source_line),
      cuentaId: e.cuenta_id === null ? null : String(e.cuenta_id),
      deducible: e.deducible === null ? null : e.deducible === true,
      polizaId: e.poliza_id === null ? null : String(e.poliza_id),
    })),
    taxClassifications: (taxRes.data ?? []).map((t) => ({
      cfdiDocumentId: String(t.cfdi_document_id),
      result: String(t.result),
      status: String(t.status),
    })),
  };

  const items = mapearFilasACfdisUnificados(filas);

  // Filtros de estado (posteriores al mapeo, sin mutar el adaptador).
  const filtrados = items.filter((it) => {
    if (opts.estadoOperativo && it.estadoCierre.operativo !== opts.estadoOperativo) return false;
    if (opts.estadoContable && it.estadoCierre.contable !== opts.estadoContable) return false;
    if (opts.estadoFiscal && it.estadoCierre.fiscal !== opts.estadoFiscal) return false;
    if (opts.disponibilidadXml === "con_xml" && !it.tieneXml) return false;
    if (opts.disponibilidadXml === "sin_xml" && it.tieneXml) return false;
    return true;
  });

  return {
    items: filtrados,
    total: count ?? 0,
    limite,
    offset,
    ...(conteos ? { conteos } : {}),
    ...(truncado ? { truncado } : {}),
  };
}

// ---------------------------------------------------------------------------
// Metadata sin XML (universo de faltantes: sat_metadata_documents sin cfdi_documents)
// ---------------------------------------------------------------------------
export interface MetadataSinXml {
  uuid: string;
  rfcEmisor: string;
  nombreEmisor: string | null;
  rfcReceptor: string;
  monto: number | null;
  efecto: string;
  estatus: string;
  fechaEmision: string | null;
  fechaCancelacion: string | null;
}

/** Diferencia pura: metadata cuyos UUID no están en el universo de XML. */
export function filtrarMetadataSinXml(
  metadataUuids: string[],
  xmlUuids: ReadonlySet<string>,
): string[] {
  return [...new Set(metadataUuids)].filter((u) => !xmlUuids.has(u));
}

/** Consulta (2 por lote) la metadata que NO tiene XML, sin duplicar UUID. */
export async function cargarMetadataSinXml(opts: {
  organizationId: string;
  legalEntityId: string;
  desde?: string;
  hasta?: string;
  limite?: number;
  offset?: number;
}): Promise<{ items: MetadataSinXml[]; total: number }> {
  const sb = getSupabase();
  const limite = opts.limite ?? 50;
  const offset = opts.offset ?? 0;

  let metaQ = sb
    .from("sat_metadata_documents")
    .select(
      "uuid, rfc_emisor, nombre_emisor, rfc_receptor, monto, efecto, estatus, fecha_emision, fecha_cancelacion",
      { count: "exact" },
    )
    .eq("organization_id", opts.organizationId)
    .eq("legal_entity_id", opts.legalEntityId);
  if (opts.desde) metaQ = metaQ.gte("fecha_emision", opts.desde);
  // Igual que `issue_date` arriba: `fecha_emision` es timestamptz y `hasta` es fecha sola.
  if (opts.hasta) metaQ = metaQ.lt("fecha_emision", diaSiguiente(opts.hasta));
  metaQ = metaQ.order("fecha_emision", { ascending: false }).range(offset, offset + limite - 1);

  const [{ data: meta, error: errMeta, count }, { data: docs }] = await Promise.all([
    metaQ,
    sb
      .from("cfdi_documents")
      .select("uuid")
      .eq("organization_id", opts.organizationId)
      .eq("legal_entity_id", opts.legalEntityId),
  ]);
  if (errMeta) throw new Error(`Leyendo metadata: ${errMeta.message}`);

  const xmlUuids = new Set((docs ?? []).map((d) => String(d.uuid)));
  const sinXml = filtrarMetadataSinXml(
    (meta ?? []).map((m) => String(m.uuid)),
    xmlUuids,
  );
  const items = (meta ?? [])
    .filter((m) => sinXml.includes(String(m.uuid)))
    .map((m): MetadataSinXml => ({
      uuid: String(m.uuid),
      rfcEmisor: String(m.rfc_emisor),
      nombreEmisor: m.nombre_emisor === null ? null : String(m.nombre_emisor),
      rfcReceptor: String(m.rfc_receptor),
      monto: m.monto === null ? null : Number(m.monto),
      efecto: String(m.efecto ?? ""),
      estatus: String(m.estatus ?? ""),
      fechaEmision: m.fecha_emision === null ? null : String(m.fecha_emision).slice(0, 10),
      fechaCancelacion:
        m.fecha_cancelacion === null ? null : String(m.fecha_cancelacion).slice(0, 10),
    }));

  return { items, total: count ?? 0 };
}
