/**
 * KONTIA — Adaptador CfdiUnificado (Entregable 1B.1)
 * ---------------------------------------------------------------------------
 * Capa de integración PURA que ensambla una representación uniforme de un CFDI a partir de las
 * fuentes existentes (cfdi_documents, cfdi_conceptos, sat_metadata_documents, cfdi_relations),
 * la clasificación contable y la fiscal, y el estado de cierre (contratoCierre.ts).
 *
 * REGLAS:
 *   - Lectura pura: no consulta la base, no genera pólizas, no modifica registros.
 *   - No duplica ni crea una segunda fuente de verdad: solo RE-ENSAMBLA lo existente.
 *   - Preserva el XML original (via `xmlHash`), no lo re-escribe.
 *   - Clasificación CONTABLE (cuenta asignada, deducible, contabilizado) y FISCAL (naturaleza,
 *     retenciones) son dimensiones INDEPENDIENTES: asignar cuenta no implica contabilizar.
 *   - El estado de cierre se deriva de EVIDENCIAS presentes en el insumo, con los mismos estados
 *     de `contratoCierre.ts`.
 */
import type { EstadoCierreDocumento } from "./contratoCierre";
import { issuedPaymentFindings } from "@/kontia/services/issuedInvoicesView";
import type { IssuedPaymentFinding } from "@/kontia/services/issuedInvoicesView";

// ---------------------------------------------------------------------------
// Entradas (filas reales de las tablas existentes, tipadas)
// ---------------------------------------------------------------------------
export interface FilaDocumentoCfdi {
  /** Id interno de cfdi_documents. */
  id?: string;
  /** Tipo de comprobante (I/E/N/P/T). */
  cfdiType?: string;
  uuid: string;
  version: string | null;
  issueDate: string | null;
  issuerRfc: string;
  issuerName: string | null;
  receiverRfc: string;
  receiverName: string | null;
  subtotal: number;
  total: number;
  iva: number;
  ieps: number;
  retIsr: number;
  retIva: number;
  currency: string;
  exchangeRate: number | null;
  satStatus: string;
  selloSatStatus: string | null;
  selloSatReason?: string | null;
  xmlHash: string | null;
  /** B15-hallazgos: método/forma de pago para validar público en general. */
  paymentMethod?: string | null;
  paymentForm?: string | null;
  /** `raw_data` trae InformaciónGlobal y su marca de revisada. */
  rawData?: {
    informacion_global?: { periodicidad?: string; meses?: string; anio?: string } | null;
    informacion_global_revisada?: boolean;
  } | null;
  series?: string | null;
  folio?: string | null;
  /** Regimen fiscal del emisor (retenciones PF->PM). */
  issuerTaxRegime?: string | null;
  receiverTaxRegime?: string | null;
  /** UsoCFDI del receptor (G03, S01, I03, D01, etc.). */
  receiverUsoCfdi?: string | null;
}

export interface FilaConceptoCfdi {
  numero: number;
  claveProdServ: string;
  descripcion: string;
  importe: number;
  iva: number;
  descuento: number | null;
}

/** Clasificación CONTABLE de un concepto (independiente de la fiscal). */
export interface ClasificacionContableConcepto {
  /** Cuenta de gasto/costo asignada (independiente de si ya se contabilizó). */
  cuentaId: string | null;
  /** Tratamiento deducible (null = sin determinar). */
  deducible: boolean | null;
  /** ¿La operación ya generó póliza contabilizada? (registro, no asignación). */
  contabilizado: boolean;
}

/** Clasificación FISCAL de un concepto (independiente de la contable). */
export interface ClasificacionFiscalConcepto {
  naturaleza: "bien" | "servicio" | "indeterminado" | null;
  /** Estado de clasificación del concepto (de clasificacionFiscal). */
  estado: string | null;
  /** Códigos de reglas de retención aplicables (ej. ['isr_servicios', 'iva_retenido']). */
  retenciones: string[];
  /** ¿Tiene hallazgo fiscal (no deducible / retención exigible / revisión)? */
  conHallazgo: boolean;
}

export interface InsumoAdaptadorCfdi {
  /** sat_metadata_documents: indica si está cancelado (null = no hay metadata). */
  metadataCancelado: boolean | null;
  /** cfdi_documents (null = metadata sin XML). */
  documento: FilaDocumentoCfdi | null;
  /** cfdi_conceptos. */
  conceptos: FilaConceptoCfdi[];
  /** true si el CFDI tiene una propuesta contabilizada (accounting_proposals source_key cfdi: posted). */
  polizaContabilizada?: boolean;
  /** cfdi_relations: UUID que SUSTITUYE a este comprobante (null = no sustituido). */
  sustituidoPor: string | null;
  /** Clasificación contable por número de concepto. */
  contablePorConcepto: ReadonlyMap<number, ClasificacionContableConcepto>;
  /** Clasificación fiscal por número de concepto. */
  fiscalPorConcepto: ReadonlyMap<number, ClasificacionFiscalConcepto>;
}

// ---------------------------------------------------------------------------
// Salida
// ---------------------------------------------------------------------------
export interface ConceptoUnificado {
  numero: number;
  claveProdServ: string;
  descripcion: string;
  importe: number;
  iva: number;
  descuento: number | null;
  contable: ClasificacionContableConcepto;
  fiscal: ClasificacionFiscalConcepto;
}

export interface CfdiUnificado {
  uuid: string;
  /** Id interno de cfdi_documents. Necesario para RPCs que lo exigen. */
  id: string;
  /** Tipo de comprobante (I/E/N/P/T). Necesario para filtrar por tipo. */
  cfdiType: string;
  /** 'metadata' = solo universo SAT; 'xml' = con XML importado. */
  origen: "metadata" | "xml";
  tieneXml: boolean;
  /** Preserva el XML original (hash), no el contenido. */
  xmlHash: string | null;
  cancelado: boolean;
  sustituidoPor: string | null;
  fecha: string | null;
  emisor: { rfc: string; nombre: string | null };
  receptor: { rfc: string; nombre: string | null };
  moneda: string;
  tipoCambio: number | null;
  subtotal: number;
  total: number;
  impuestos: {
    trasladados: { iva: number; ieps: number };
    retenidos: { isr: number; iva: number };
  };
  conceptos: ConceptoUnificado[];
  estadoCierre: EstadoCierreDocumento;
  /**
   * Hallazgos fiscales del CFDI (público en general, método/forma, InformaciónGlobal).
   * Se calculan UNA vez al mapear para que drawer y lista los lean sin consultar
   * de nuevo ni recalcular por fila. Vacío = sin hallazgos.
   */
  hallazgosFiscales: IssuedPaymentFinding[];
  /** Regimen fiscal del emisor y receptor, para el motor de retenciones. */
  emisorRegimen: string | null;
  receptorRegimen: string | null;
  /** Metodo de pago real (PUE/PPD); sin esto PPD no se difiere. */
  paymentMethod: string | null;
  /** Forma de pago (01 efectivo, 03 transferencia, 99 por definir, etc.). */
  paymentForm?: string | null;
  /** UsoCFDI del receptor (G03, S01, I03, etc.). */
  usoCfdi?: string | null;
}

const CONTABLE_VACIO: ClasificacionContableConcepto = {
  cuentaId: null,
  deducible: null,
  contabilizado: false,
};
const FISCAL_VACIO: ClasificacionFiscalConcepto = {
  naturaleza: null,
  estado: null,
  retenciones: [],
  conHallazgo: false,
};

/** Deriva el estado de cierre a partir de las EVIDENCIAS presentes (no de pantallas). */
export function derivarEstadoCierre(insumo: InsumoAdaptadorCfdi): EstadoCierreDocumento {
  // Operativo: metadata → descargado; XML → importado; conceptos → clasificado.
  let operativo: EstadoCierreDocumento["operativo"] = "no_descargado";
  if (insumo.documento) {
    operativo = insumo.conceptos.length > 0 ? "clasificado" : "importado";
  } else if (insumo.metadataCancelado !== null) {
    operativo = "descargado";
  }

  // Contable: contabilizado si algún concepto ya generó póliza contabilizada.
  const algunContabilizado =
    insumo.polizaContabilizada === true ||
    [...insumo.contablePorConcepto.values()].some((c) => c.contabilizado);
  const contable: EstadoCierreDocumento["contable"] = algunContabilizado
    ? "contabilizada"
    : "sin_poliza";

  // Fiscal: hallazgo → con_hallazgo; naturaleza resuelta en todos → validado; si no, pendiente.
  const fiscales = [...insumo.fiscalPorConcepto.values()];
  let fiscal: EstadoCierreDocumento["fiscal"] = "pendiente_validacion";
  if (fiscales.some((f) => f.conHallazgo)) fiscal = "con_hallazgo";
  else if (
    fiscales.length > 0 &&
    fiscales.every((f) => f.naturaleza === "bien" || f.naturaleza === "servicio")
  )
    fiscal = "validado";

  return {
    uuid: insumo.documento?.uuid ?? "",
    operativo,
    contable,
    fiscal,
  };
}

/** Ensambla la representación unificada (lectura pura, sin efectos secundarios). */
export function construirCfdiUnificado(insumo: InsumoAdaptadorCfdi): CfdiUnificado {
  const doc = insumo.documento;
  const uuid = doc?.uuid ?? "";

  const cancelado =
    insumo.metadataCancelado === true || (doc?.satStatus ?? "").toLowerCase() === "cancelado";

  const conceptos: ConceptoUnificado[] = (insumo.conceptos ?? []).map((c) => ({
    numero: c.numero,
    claveProdServ: c.claveProdServ,
    descripcion: c.descripcion,
    importe: c.importe,
    iva: c.iva,
    descuento: c.descuento,
    contable: insumo.contablePorConcepto.get(c.numero) ?? CONTABLE_VACIO,
    fiscal: insumo.fiscalPorConcepto.get(c.numero) ?? FISCAL_VACIO,
  }));

  return {
    uuid,
    id: (doc as { id?: string } | null)?.id ?? "",
    cfdiType: doc?.cfdiType ?? "",
    origen: doc ? "xml" : "metadata",
    // El XML existe solo si la fila tiene hash; un documento demo sin archivo no lo tiene.
    tieneXml: doc?.xmlHash != null,
    xmlHash: doc?.xmlHash ?? null,
    cancelado,
    sustituidoPor: insumo.sustituidoPor,
    fecha: doc?.issueDate ?? null,
    emisor: { rfc: doc?.issuerRfc ?? "", nombre: doc?.issuerName ?? null },
    receptor: { rfc: doc?.receiverRfc ?? "", nombre: doc?.receiverName ?? null },
    moneda: doc?.currency ?? "MXN",
    tipoCambio: doc?.exchangeRate ?? null,
    subtotal: doc?.subtotal ?? 0,
    total: doc?.total ?? 0,
    impuestos: {
      trasladados: { iva: doc?.iva ?? 0, ieps: doc?.ieps ?? 0 },
      retenidos: { isr: doc?.retIsr ?? 0, iva: doc?.retIva ?? 0 },
    },
    conceptos,
    estadoCierre: derivarEstadoCierre(insumo),
    hallazgosFiscales: calcularHallazgosFiscales(insumo, conceptos),
    emisorRegimen: doc?.issuerTaxRegime ?? null,
    receptorRegimen: doc?.receiverTaxRegime ?? null,
    paymentMethod: doc?.paymentMethod ?? null,
    paymentForm: doc?.paymentForm ?? null,
    usoCfdi: doc?.receiverUsoCfdi ?? null,
  };
}

/**
 * B15-hallazgos: reutiliza `issuedPaymentFindings` (fuente única de las reglas de
 * público en general) construyendo la vista `IssuedInvoice` mínima que necesita.
 * Se calcula una sola vez al mapear para que drawer y lista no recalculen.
 */
function calcularHallazgosFiscales(
  insumo: InsumoAdaptadorCfdi,
  conceptos: ConceptoUnificado[],
): IssuedPaymentFinding[] {
  const doc = insumo.documento;
  if (!doc) return [];
  const infoGlobal = doc.rawData?.informacion_global ?? null;
  const revisada = doc.rawData?.informacion_global_revisada === true;
  return issuedPaymentFindings({
    id: doc.id ?? "",
    uuid: doc.uuid ?? "",
    cfdi_type: doc.cfdiType ?? "",
    series: doc.series ?? null,
    folio: doc.folio ?? null,
    issue_date: doc.issueDate ?? "",
    issuer_rfc: doc.issuerRfc ?? "",
    issuer_name: doc.issuerName ?? null,
    receiver_rfc: doc.receiverRfc ?? "",
    receiver_name: doc.receiverName ?? null,
    subtotal_amount: doc.subtotal ?? 0,
    iva_amount: doc.iva ?? 0,
    total_amount: doc.total ?? 0,
    ret_isr: doc.retIsr ?? null,
    ret_iva: doc.retIva ?? null,
    currency: doc.currency ?? "MXN",
    payment_method: doc.paymentMethod ?? null,
    payment_form: doc.paymentForm ?? null,
    sat_status: doc.satStatus ?? null,
    sello_sat_status: doc.selloSatStatus ?? null,
    sello_sat_reason: doc.selloSatReason ?? null,
    raw_data: { informacion_global: infoGlobal, informacion_global_revisada: revisada },
  });
}
