// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Lectura de la Bandeja Inteligente desde Supabase
 * ---------------------------------------------------------------------------
 * La vista de la Bandeja necesita LISTAR los DFN, no solo buscar por UUID (lo
 * único que expone `dfnRepository`). Este servicio hace las consultas de lectura
 * y mapea las tablas del DFN (0209) a un resumen apto para la tabla.
 *
 * BI-04: la clasificación ya NO se lee de `business_classifications` (esa tabla
 * deja de guardar una categoría independiente). El adaptador reconstruye la
 * decisión canónica con el MISMO motor que Facturas (`decidirClasificacionDocumento`)
 * a partir de los conceptos persistidos y de `classification_rules`.
 *
 * No duplica motores: la escritura sigue siendo `ingerirXmlsPersistente` y
 * `dfnRepository.guardarDfn`. Aquí solo se lee.
 */
import { getSupabase } from "@/kontia/lib/supabase";
import type { DfnConcept, DocumentClassification, FiscalDocument, WorkflowStatus } from "./dfn";
import {
  decidirClasificacionDocumento,
  type ContextoClasificacionDfn,
  type DocumentoParaClasificar,
} from "./clasificacionCanonica";
import type { ClassificationRule, MatchLevel } from "@/kontia/services/classificationRules";
import type { SupplierClassificationHistory } from "@/kontia/services/motorClasificacion";
import type {
  BusinessContext,
  SatGroup,
  TargetSubmodule,
} from "@/kontia/services/satGroupingCatalog";
import {
  chequearViaticoCfdi,
  derivarViajeDeCfdi,
  type CfdiParaViatico,
  type ConceptoParaViatico,
  type ChequeoViatico,
} from "@/kontia/services/viaticosDesdeCfdi";

export interface DfnResumen {
  id: string;
  uuid: string;
  legalEntityId?: string | null;
  cfdiDocumentId?: string | null;
  issueDate: string | null;
  cfdiType: string;
  documentType: string;
  total: number;
  currency: string;
  issuerRfc: string;
  issuerName: string;
  receiverRfc: string;
  workflowStatus: string;
  satStatus?: string | null;
  isCancelled?: boolean;
  /** Decisión canónica completa (por línea + resumen restrictivo). */
  classification: DocumentClassification | null;
  deductibilityStatus: string | null;
  deductibleAmount: number;
  nonDeductibleAmount: number;
  policyDraftId: string | null;
  createdAt: string;
}

interface FilaConcepto {
  fiscal_document_id: string;
  product_service_code: string | null;
  unit_code: string | null;
  quantity: number | string | null;
  description: string | null;
  unit_price: number | string | null;
  amount: number | string | null;
}

interface FilaParte {
  fiscal_document_id: string;
  role: string;
  rfc: string;
  business_name: string | null;
  cfdi_use: string | null;
  tax_regime: string | null;
  zip_code: string | null;
}

const AGRUPADOR_POR_DEFECTO = "gasto_general";
const UMBRAL_ACTIVO_FIJO = 5000;

/** Catálogo SAT + reglas + historial por proveedor del tenant, listos para el motor. */
async function cargarCatalogoYReglas(tenantId: string): Promise<{
  satGroups: SatGroup[];
  rules: ClassificationRule[];
  supplierHistory: SupplierClassificationHistory[];
}> {
  const sb = getSupabase();
  const [groupsRes, rulesRes, histDocsRes] = await Promise.all([
    sb.from("sat_account_groups").select("code,name,level,parent_code,nature,is_postable"),
    sb.from("classification_rules").select("*").eq("tenant_id", tenantId).eq("is_active", true),
    sb
      .from("cfdi_documents")
      .select(
        "id,issuer_rfc,receiver_rfc,classification_sat_group,classification_context,submodule",
      )
      .eq("organization_id", tenantId)
      .eq("classification_status", "confirmed")
      .order("classified_at", { ascending: false })
      .limit(100),
  ]);
  if (groupsRes.error) throw new Error("Leyendo catálogo SAT: " + groupsRes.error.message);
  if (rulesRes.error) throw new Error("Leyendo reglas de clasificación: " + rulesRes.error.message);

  const satGroups: SatGroup[] = (groupsRes.data ?? []).map((g) => ({
    code: String(g.code),
    name: String(g.name),
    level: Number(g.level) === 2 ? 2 : 1,
    parentCode: g.parent_code === null ? null : String(g.parent_code),
    isPostable: g.is_postable === true,
    nature: String(g.nature ?? "deudora") as SatGroup["nature"],
    releaseVersion: "2026-01",
  }));
  const rules: ClassificationRule[] = (rulesRes.data ?? []).map((r) => ({
    id: String(r.id),
    tenantId: String(r.tenant_id),
    clientRfc: String(r.client_rfc),
    productServicePrefix: String(r.product_service_prefix),
    matchLevel: String(r.match_level) as MatchLevel,
    direccion: (String(r.direccion ?? "recibida") === "emitida"
      ? "emitida"
      : "recibida") as ClassificationRule["direccion"],
    businessContext: String(r.business_context) as BusinessContext,
    satGroupingCode: String(r.sat_grouping_code),
    targetSubmodule: String(r.target_submodule) as ClassificationRule["targetSubmodule"],
    priority: Number(r.priority ?? 100),
    isActive: r.is_active === true,
  }));

  const supplierHistory: SupplierClassificationHistory[] = [];
  const histDocs = histDocsRes.data ?? [];
  if (histDocs.length > 0) {
    const docIds = histDocs.map((d) => String(d.id));
    const { data: histConceptos } = await sb
      .from("cfdi_conceptos")
      .select("cfdi_document_id,clave_prodserv")
      .in("cfdi_document_id", docIds);
    const docMap = new Map(histDocs.map((d) => [String(d.id), d]));
    const countMap = new Map<string, SupplierClassificationHistory>();
    for (const hc of histConceptos ?? []) {
      const parent = docMap.get(String(hc.cfdi_document_id));
      if (!parent) continue;
      const clave = String(hc.clave_prodserv ?? "").trim();
      const issuer = String(parent.issuer_rfc ?? "")
        .trim()
        .toUpperCase();
      const satCode = parent.classification_sat_group
        ? String(parent.classification_sat_group)
        : "";
      const bCtx = parent.classification_context as BusinessContext | null;
      const subMod = parent.submodule as TargetSubmodule | null;
      if (!issuer || !/^\d{6,}$/.test(clave) || !satCode || !bCtx || !subMod) continue;
      const key = `${issuer}|${clave}|${satCode}|${bCtx}|${subMod}`;
      const existing = countMap.get(key);
      if (existing) {
        existing.confirmationsCount = (existing.confirmationsCount ?? 1) + 1;
      } else {
        countMap.set(key, {
          issuerRfc: issuer,
          productServiceCode: clave,
          satGroupingCode: satCode,
          businessContext: bCtx,
          targetSubmodule: subMod,
          confirmationsCount: 1,
        });
      }
    }
    supplierHistory.push(...countMap.values());
  }

  return { satGroups, rules, supplierHistory };
}

function contextoPara(
  tenantId: string,
  empresaRfc: string,
  catalogo: {
    satGroups: SatGroup[];
    rules: ClassificationRule[];
    supplierHistory: SupplierClassificationHistory[];
  },
): ContextoClasificacionDfn {
  return {
    empresaRfc,
    motor: {
      tenantId,
      clientRfc: empresaRfc,
      satGroups: catalogo.satGroups,
      rules: catalogo.rules,
      defaultBusinessContext: AGRUPADOR_POR_DEFECTO,
      activoFijoThreshold: UMBRAL_ACTIVO_FIJO,
      supplierHistory: catalogo.supplierHistory,
      enableSeedFallback: true,
    },
  };
}

function conceptosDesdeFilas(filas: FilaConcepto[]): DfnConcept[] {
  return filas.map((c) => ({
    productServiceCode: String(c.product_service_code ?? ""),
    description: String(c.description ?? ""),
    quantity: Number(c.quantity ?? 0),
    unitPrice: Number(c.unit_price ?? 0),
    amount: Number(c.amount ?? 0),
    unitCode: c.unit_code === null ? undefined : String(c.unit_code),
  }));
}

function documentoParaClasificar(
  doc: Record<string, unknown>,
  partes: FilaParte[],
  conceptos: DfnConcept[],
): DocumentoParaClasificar {
  const emisor = partes.find((p) => p.role === "ISSUER");
  const receptor = partes.find((p) => p.role === "RECEIVER");
  return {
    id: String(doc.id ?? ""),
    uuid: String(doc.uuid_cfdi ?? ""),
    cfdiType: String(doc.cfdi_type ?? ""),
    documentType: String(doc.document_type ?? ""),
    issuer: { rfc: emisor?.rfc ?? String(doc.issuer_rfc ?? "") },
    receiver: {
      rfc: receptor?.rfc ?? String(doc.receiver_rfc ?? ""),
      cfdiUse: receptor?.cfdi_use ?? String(doc.receiver_uso_cfdi ?? ""),
    },
    amounts: {
      subtotal: Number(doc.subtotal ?? 0),
      taxesTransferred: Number(doc.taxes_transferred ?? 0),
    },
    concepts: conceptos,
    payment: {
      paymentMethod: String(doc.payment_method ?? ""),
      paymentForm: String(doc.payment_form ?? ""),
    },
  };
}

/**
 * Lista los DFN de un tenant con emisor, clasificación canónica, deducibilidad
 * y póliza. Se resuelve con consultas por lote (no N+1) y tolera tablas vacías.
 */
export async function listarDfnResumen(
  tenantId: string,
  limiteOrOpts: number | { limite?: number; legalEntityId?: string | null } = 500,
): Promise<DfnResumen[]> {
  const limite = typeof limiteOrOpts === "number" ? limiteOrOpts : (limiteOrOpts.limite ?? 500);
  const legalEntityId =
    typeof limiteOrOpts === "number" ? null : (limiteOrOpts.legalEntityId ?? null);
  const sb = getSupabase();
  let query = sb
    .from("fiscal_documents")
    .select(
      "id,uuid_cfdi,legal_entity_id,cfdi_document_id,issue_date,cfdi_type,document_type,total,subtotal,taxes_transferred,currency,payment_method,payment_form,workflow_status,created_at",
    )
    .eq("tenant_id", tenantId);
  if (legalEntityId) query = query.eq("legal_entity_id", legalEntityId);
  let { data: docs, error } = await query.order("created_at", { ascending: false }).limit(limite);
  // Compatibilidad si la BD aún no aplica la columna cfdi_document_id.
  if (error && /cfdi_document_id/i.test(error.message)) {
    let fallbackQuery = sb
      .from("fiscal_documents")
      .select(
        "id,uuid_cfdi,legal_entity_id,issue_date,cfdi_type,document_type,total,subtotal,taxes_transferred,currency,payment_method,payment_form,workflow_status,created_at",
      )
      .eq("tenant_id", tenantId);
    if (legalEntityId) fallbackQuery = fallbackQuery.eq("legal_entity_id", legalEntityId);
    const fb = await fallbackQuery.order("created_at", { ascending: false }).limit(limite);
    docs = fb.data as typeof docs;
    error = fb.error;
  }
  if (error) throw new Error("Leyendo la bandeja: " + error.message);
  if (!docs || docs.length === 0) return [];

  const ids = docs.map((d) => String(d.id));
  const entidadIds = [...new Set(docs.map((d) => String(d.legal_entity_id ?? "")).filter(Boolean))];

  const [parties, deducciones, polizas, conceptos, entidades, satMetaRes, catalogo] =
    await Promise.all([
      sb
        .from("fiscal_document_parties")
        .select("fiscal_document_id,role,rfc,business_name,cfdi_use,tax_regime,zip_code")
        .in("fiscal_document_id", ids),
      sb
        .from("deductibility_evaluations")
        .select("fiscal_document_id,status,deductible_amount,non_deductible_amount")
        .in("fiscal_document_id", ids),
      sb
        .from("accounting_policy_drafts")
        .select("fiscal_document_id,id")
        .in("fiscal_document_id", ids),
      sb
        .from("fiscal_document_concepts")
        .select(
          "fiscal_document_id,product_service_code,unit_code,quantity,description,unit_price,amount",
        )
        .in("fiscal_document_id", ids),
      entidadIds.length > 0
        ? sb.from("legal_entities").select("id,rfc").in("id", entidadIds)
        : Promise.resolve({ data: [], error: null }),
      sb
        .from("sat_metadata")
        .select("fiscal_document_id,sat_status,cancelled")
        .in("fiscal_document_id", ids),
      cargarCatalogoYReglas(tenantId),
    ]);

  const satPorDoc = new Map<string, { satStatus: string | null; isCancelled: boolean }>();
  for (const sm of (satMetaRes.data ?? []) as Array<{
    fiscal_document_id: string;
    sat_status: string | null;
    cancelled: boolean | null;
  }>) {
    satPorDoc.set(String(sm.fiscal_document_id), {
      satStatus: sm.sat_status ? String(sm.sat_status) : null,
      isCancelled:
        sm.cancelled === true || String(sm.sat_status ?? "").toUpperCase() === "CANCELADO",
    });
  }

  const partesPorDoc = new Map<string, FilaParte[]>();
  for (const p of (parties.data ?? []) as FilaParte[]) {
    const lista = partesPorDoc.get(p.fiscal_document_id) ?? [];
    lista.push(p);
    partesPorDoc.set(p.fiscal_document_id, lista);
  }
  const conceptosPorDoc = new Map<string, FilaConcepto[]>();
  for (const c of (conceptos.data ?? []) as FilaConcepto[]) {
    const lista = conceptosPorDoc.get(c.fiscal_document_id) ?? [];
    lista.push(c);
    conceptosPorDoc.set(c.fiscal_document_id, lista);
  }
  const rfcPorEntidad = new Map<string, string>();
  for (const e of (entidades.data ?? []) as Array<{ id: string; rfc: string | null }>) {
    rfcPorEntidad.set(String(e.id), String(e.rfc ?? "").toUpperCase());
  }
  const porDeduccion = new Map<
    string,
    { status: string; deducible: number; noDeducible: number }
  >();
  for (const d of deducciones.data ?? []) {
    const fila = d as {
      fiscal_document_id: string;
      status: string;
      deductible_amount: number;
      non_deductible_amount: number;
    };
    porDeduccion.set(fila.fiscal_document_id, {
      status: fila.status,
      deducible: Number(fila.deductible_amount ?? 0),
      noDeducible: Number(fila.non_deductible_amount ?? 0),
    });
  }
  const porPoliza = new Map<string, string>();
  for (const p of polizas.data ?? []) {
    const fila = p as { fiscal_document_id: string; id: string };
    porPoliza.set(fila.fiscal_document_id, fila.id);
  }

  return docs.map((d) => {
    const id = String(d.id);
    const partes = partesPorDoc.get(id) ?? [];
    const emisor = partes.find((p) => p.role === "ISSUER");
    const receptor = partes.find((p) => p.role === "RECEIVER");
    const de = porDeduccion.get(id);
    const empresaRfc = rfcPorEntidad.get(String(d.legal_entity_id ?? "")) ?? "";
    const conceptosDoc = conceptosDesdeFilas(conceptosPorDoc.get(id) ?? []);
    let classification: DocumentClassification | null = null;
    try {
      classification = decidirClasificacionDocumento(
        documentoParaClasificar(d as Record<string, unknown>, partes, conceptosDoc),
        contextoPara(tenantId, empresaRfc, catalogo),
      );
    } catch {
      // El resumen no debe romper la bandeja: si el motor falla, queda sin decisión.
      classification = null;
    }
    const sm = satPorDoc.get(id);
    return {
      id,
      uuid: String(d.uuid_cfdi),
      legalEntityId: d.legal_entity_id ? String(d.legal_entity_id) : null,
      cfdiDocumentId: (d as Record<string, unknown>).cfdi_document_id
        ? String((d as Record<string, unknown>).cfdi_document_id)
        : null,
      issueDate: d.issue_date ? String(d.issue_date) : null,
      cfdiType: String(d.cfdi_type),
      documentType: String(d.document_type),
      total: Number(d.total ?? 0),
      currency: String(d.currency ?? "MXN"),
      issuerRfc: emisor?.rfc ?? "",
      issuerName: emisor?.business_name ?? emisor?.rfc ?? "",
      receiverRfc: receptor?.rfc ?? "",
      workflowStatus: String(d.workflow_status),
      satStatus: sm?.satStatus ?? null,
      isCancelled: sm?.isCancelled ?? false,
      classification,
      deductibilityStatus: de?.status ?? null,
      deductibleAmount: de?.deducible ?? 0,
      nonDeductibleAmount: de?.noDeducible ?? 0,
      policyDraftId: porPoliza.get(id) ?? null,
      createdAt: String(d.created_at),
    };
  });
}

/**
 * Puente DFN → motor de viáticos: deriva el viaje y corre el chequeo fiscal.
 * `viajero` y `distanciaKm` son entradas humanas (no vienen en el CFDI), así que
 * se pasan como parámetros; sin ellos el chequeo queda en revisión.
 */
export function chequearViaticoDeDfn(
  dfn: FiscalDocument,
  opts: { viajeroNombre?: string | null; distanciaKm?: number | null } = {},
): ChequeoViatico {
  const iva = dfn.taxes.transferred
    .filter((t) => t.tax === "IVA")
    .reduce((s, t) => s + t.amount, 0);
  const ieps = dfn.taxes.transferred
    .filter((t) => t.tax === "IEPS")
    .reduce((s, t) => s + t.amount, 0);
  const retIsr = dfn.taxes.withheld
    .filter((t) => t.tax === "ISR")
    .reduce((s, t) => s + t.amount, 0);
  const retIva = dfn.taxes.withheld
    .filter((t) => t.tax === "IVA")
    .reduce((s, t) => s + t.amount, 0);

  const cfdi: CfdiParaViatico = {
    id: dfn.id,
    uuid: dfn.uuid,
    fecha: dfn.issueDate,
    satVigente: dfn.satMetadata.satStatus === "VIGENTE",
    lugarExpedicion: null,
    moneda: dfn.amounts.currency,
    subtotal: dfn.amounts.subtotal,
    iva,
    ieps,
    total: dfn.amounts.total,
    retIsr,
    retIva,
    localesTrasladados: 0,
    localesRetenidos: 0,
    emisorNombre: dfn.issuer.name,
    emisorRfc: dfn.issuer.rfc,
  };
  const conceptos: ConceptoParaViatico[] = dfn.concepts.map((c) => ({
    claveProdServ: c.productServiceCode,
    importe: c.amount,
    cuentaId: null,
  }));
  const viaje = derivarViajeDeCfdi(cfdi, conceptos);
  return chequearViaticoCfdi({
    viaje,
    satVigente: cfdi.satVigente,
    viajeroNombre: opts.viajeroNombre ?? null,
    distanciaKm: opts.distanciaKm ?? null,
  });
}

/**
 * Carga un DFN completo para el panel de detalle: partes, conceptos, impuestos,
 * deducibilidad con sus reglas, póliza con sus asientos, línea de tiempo del
 * workflow y la decisión canónica de clasificación (BI-04).
 */
export async function cargarDfnDetalle(id: string): Promise<FiscalDocument | null> {
  const sb = getSupabase();
  const { data: doc, error } = await sb
    .from("fiscal_documents")
    .select("*")
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error("Leyendo DFN: " + error.message);
  if (!doc) return null;

  const [
    parties,
    conceptos,
    impuestos,
    deduccion,
    poliza,
    eventos,
    complementos,
    satMetaRes,
    entidad,
  ] = await Promise.all([
    sb
      .from("fiscal_document_parties")
      .select("role,rfc,business_name,cfdi_use,tax_regime,zip_code")
      .eq("fiscal_document_id", id),
    sb
      .from("fiscal_document_concepts")
      .select("product_service_code,unit_code,quantity,description,unit_price,amount")
      .eq("fiscal_document_id", id),
    sb
      .from("fiscal_document_taxes")
      .select("tax_type,rate,amount,flow")
      .eq("fiscal_document_id", id),
    sb
      .from("deductibility_evaluations")
      .select(
        "id,status,deductible_amount,non_deductible_amount,iva_accreditable,iva_non_accreditable,observations",
      )
      .eq("fiscal_document_id", id)
      .maybeSingle(),
    sb.from("accounting_policy_drafts").select("id").eq("fiscal_document_id", id).maybeSingle(),
    sb
      .from("workflow_events")
      .select("new_status,created_at,performed_by")
      .eq("fiscal_document_id", id)
      .order("created_at"),
    sb.from("document_complements").select("payload").eq("fiscal_document_id", id).maybeSingle(),
    sb
      .from("sat_metadata")
      .select("sat_status,download_source,download_date,xml_hash,replacement_uuid,cancelled")
      .eq("fiscal_document_id", id)
      .maybeSingle(),
    doc.legal_entity_id
      ? sb.from("legal_entities").select("rfc").eq("id", String(doc.legal_entity_id)).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
  ]);

  const reglas = deduccion.data?.id
    ? ((
        await sb
          .from("deductibility_rule_results")
          .select("rule_code,result,message")
          .eq("evaluation_id", String(deduccion.data.id))
      ).data ?? [])
    : [];
  const asientos = poliza.data?.id
    ? ((
        await sb
          .from("accounting_policy_entries")
          .select("account_number,account_name,debit,credit")
          .eq("draft_id", String(poliza.data.id))
      ).data ?? [])
    : [];

  const d = doc as Record<string, unknown>;
  const partes = (parties.data ?? []) as FilaParte[];
  const emisor = partes.find((p) => p.role === "ISSUER");
  const receptor = partes.find((p) => p.role === "RECEIVER");
  const de = deduccion.data as Record<string, unknown> | null;
  const eventoHistorial = (eventos.data ?? []).map((e) => {
    const fila = e as { new_status: string; created_at: string; performed_by: string | null };
    return {
      status: fila.new_status as WorkflowStatus,
      timestamp: String(fila.created_at),
      by: fila.performed_by ?? undefined,
    };
  });

  const conceptosDfn = conceptosDesdeFilas((conceptos.data ?? []) as unknown as FilaConcepto[]);
  const empresaRfc = String(
    (entidad.data as { rfc?: string | null } | null)?.rfc ?? "",
  ).toUpperCase();
  const tenantId = String(d.tenant_id ?? "");
  let classification: DocumentClassification;
  try {
    const catalogo = await cargarCatalogoYReglas(tenantId);
    classification = decidirClasificacionDocumento(
      documentoParaClasificar(d, partes, conceptosDfn),
      contextoPara(tenantId, empresaRfc, catalogo),
    );
  } catch {
    classification = {
      perConcept: [],
      summary: {
        status: "review",
        confidence: 0,
        satGroupingCode: null,
        businessContext: null,
        targetSubmodule: null,
        reconciliationRoute: null,
        rulesApplied: [],
        reasons: ["No se pudo cargar el contexto de clasificación para este DFN."],
        suggestedCategory: null,
        confirmedByUser: false,
        confirmedSatGroupingCode: null,
      },
    };
  }

  const transferidos = (impuestos.data ?? [])
    .filter((t) => (t as { flow: string }).flow === "TRANSFERRED")
    .map((t) => {
      const fila = t as { tax_type: string; rate: number | null; amount: number };
      return {
        tax: fila.tax_type as "IVA" | "ISR" | "IEPS",
        rate: Number(fila.rate ?? 0),
        amount: Number(fila.amount ?? 0),
      };
    });
  const retenidos = (impuestos.data ?? [])
    .filter((t) => (t as { flow: string }).flow === "WITHHELD")
    .map((t) => {
      const fila = t as { tax_type: string; rate: number | null; amount: number };
      return {
        tax: fila.tax_type as "IVA" | "ISR" | "IEPS",
        rate: Number(fila.rate ?? 0),
        amount: Number(fila.amount ?? 0),
      };
    });

  return {
    id,
    uuid: String(d.uuid_cfdi ?? ""),
    tenantId,
    legalEntityId: d.legal_entity_id ? String(d.legal_entity_id) : undefined,
    source: String(d.source ?? "SAT"),
    cfdiType: String(d.cfdi_type ?? ""),
    documentType: String(d.document_type ?? ""),
    createdAt: String(d.created_at ?? ""),
    issueDate: d.issue_date ? String(d.issue_date) : "",
    issuer: {
      rfc: emisor?.rfc ?? "",
      name: emisor?.business_name ?? "",
      taxRegime: emisor?.tax_regime ?? "",
    },
    receiver: {
      rfc: receptor?.rfc ?? "",
      name: receptor?.business_name ?? "",
      zipCode: receptor?.zip_code ?? "",
      cfdiUse: receptor?.cfdi_use ?? "",
    },
    amounts: {
      subtotal: Number(d.subtotal ?? 0),
      discount: Number(d.discount ?? 0),
      taxesTransferred: Number(d.taxes_transferred ?? 0),
      taxesWithheld: Number(d.taxes_withheld ?? 0),
      total: Number(d.total ?? 0),
      currency: String(d.currency ?? "MXN"),
      exchangeRate: Number(d.exchange_rate ?? 1),
    },
    payment: {
      paymentMethod: String(d.payment_method ?? ""),
      paymentForm: String(d.payment_form ?? ""),
      paymentFormDescription: "",
      bankAccount: "",
    },
    classification,
    concepts: conceptosDfn,
    taxes: { transferred: transferidos, withheld: retenidos },
    deductibility: {
      status: (de?.status as FiscalDocument["deductibility"]["status"]) ?? "NOT_APPLICABLE",
      deductibleAmount: Number(de?.deductible_amount ?? 0),
      nonDeductibleAmount: Number(de?.non_deductible_amount ?? 0),
      ivaAccreditable: Number(de?.iva_accreditable ?? 0),
      ivaNonAccreditable: Number(de?.iva_non_accreditable ?? 0),
      rulesApplied: (
        reglas as Array<{ rule_code: string; result: "PASS" | "WARN" | "FAIL"; message: string }>
      ).map((r) => ({ ruleCode: r.rule_code, result: r.result, message: r.message })),
      observations: Array.isArray(de?.observations) ? (de!.observations as string[]) : [],
    },
    policyDraft: {
      status: asientos.length > 0 ? "DRAFT" : null,
      templateCode: null,
      entries: (
        asientos as Array<{
          account_number: string;
          account_name: string;
          debit: number;
          credit: number;
        }>
      ).map((a) => ({
        account: a.account_number,
        accountName: a.account_name,
        debit: Number(a.debit ?? 0),
        credit: Number(a.credit ?? 0),
        description: "",
      })),
    },
    workflow: {
      currentStatus: (d.workflow_status as WorkflowStatus) ?? "NEW",
      history: eventoHistorial,
    },
    satMetadata: {
      satStatus: String(
        (satMetaRes.data as Record<string, unknown> | null)?.sat_status ?? "VIGENTE",
      ),
      downloadSource: String(
        (satMetaRes.data as Record<string, unknown> | null)?.download_source ?? "SAT",
      ),
      downloadDate: String(
        (satMetaRes.data as Record<string, unknown> | null)?.download_date ?? d.created_at ?? "",
      ),
      xmlHash: String((satMetaRes.data as Record<string, unknown> | null)?.xml_hash ?? ""),
      replacementUuid: (satMetaRes.data as Record<string, unknown> | null)?.replacement_uuid
        ? String((satMetaRes.data as Record<string, unknown>).replacement_uuid)
        : null,
      isCancelled: Boolean((satMetaRes.data as Record<string, unknown> | null)?.cancelled),
    },
    complements: ((complementos.data as { payload?: unknown } | null)
      ?.payload as FiscalDocument["complements"]) ?? {
      nomina: null,
      pagos: null,
      cartaPorte: null,
      comercioExterior: null,
    },
    businessOrigin: { type: null },
  } as FiscalDocument;
}
