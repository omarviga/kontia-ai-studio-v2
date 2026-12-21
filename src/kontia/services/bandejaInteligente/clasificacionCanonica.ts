// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — BI-04: adaptador DFN → motor único de clasificación
 * ---------------------------------------------------------------------------
 * El DFN no tiene clasificador propio. Este módulo convierte cada concepto al
 * `NormalizedConcept` que espera `clasificarConcepto` (el mismo motor que usa
 * Facturas / classify-cfdi) y arma la decisión por línea + el resumen del
 * documento.
 *
 * Reglas de diseño:
 *   1. Una sola implementación: no hay heurísticas paralelas.
 *   2. Sin regla → `review`, nunca una categoría inventada.
 *   3. El resumen es restrictivo: `ambiguous`/`review` manda sobre `suggested`
 *      y la confianza es la menor de las líneas.
 *   4. `suggestedCategory` es solo una etiqueta derivada; la decisión real es
 *      `satGroupingCode` + `businessContext` + `targetSubmodule`.
 *   5. N (nómina) y P (REP) se rutean ANTES del motor; T va a revisión.
 *
 * Este módulo es PURO: no consulta base, no persiste y no aprende. La
 * persistencia y el aprendizaje siguen en `confirmarClasificacion` (B4).
 */
import type {
  BusinessCategory,
  ClassificationSummary,
  ConceptClassification,
  DfnConcept,
  DocumentClassification,
  FiscalDocument,
  WorkflowStatus,
} from './dfn';
import {
  clasificarConcepto,
  type ClassificationContext,
  type ClassificationSuggestion,
  type NormalizedConcept,
} from '../motorClasificacion';
import type { BusinessContext, TargetSubmodule } from '../satGroupingCatalog';

/** Datos mínimos del documento que el motor necesita. `FiscalDocument` lo cumple. */
export interface DocumentoParaClasificar {
  id: string;
  uuid: string;
  cfdiType: string;
  documentType: string;
  issuer: { rfc: string };
  receiver: { rfc: string; cfdiUse: string };
  amounts: { subtotal: number; taxesTransferred: number };
  concepts: DfnConcept[];
  payment: { paymentMethod: string; paymentForm: string };
}

/** Contexto del motor + RFC de la empresa dueña del CFDI (para la dirección). */
export interface ContextoClasificacionDfn {
  motor: ClassificationContext;
  /** RFC del contribuyente (legal entity) que es dueño del CFDI. */
  empresaRfc?: string;
}

const ORDEN_ESTADO: Record<ClassificationSummary['status'], number> = {
  routed: 0,
  suggested: 1,
  review: 2,
  ambiguous: 3,
};

/** Etiqueta de negocio derivada del submódulo. Nunca es la decisión. */
export function categoriaDesdeSubmodulo(
  submodulo: TargetSubmodule | null | undefined,
): BusinessCategory | null {
  switch (submodulo) {
    case 'ventas': return 'VENTA';
    case 'viaticos': return 'VIATICO';
    case 'caja_chica': return 'CAJA_CHICA';
    case 'activos_fijos': return 'ACTIVO_FIJO';
    case 'inventarios': return 'INVENTARIO';
    case 'compras': return 'COMPRA';
    case 'nomina': return 'NOMINA';
    case 'gastos': return 'GASTO';
    default: return null;
  }
}

function resumenVacio(overrides: Partial<ClassificationSummary> = {}): ClassificationSummary {
  return {
    status: 'review',
    confidence: 0,
    satGroupingCode: null,
    businessContext: null,
    targetSubmodule: null,
    reconciliationRoute: null,
    rulesApplied: [],
    reasons: [],
    suggestedCategory: null,
    confirmedByUser: false,
    confirmedSatGroupingCode: null,
    ...overrides,
  };
}

function decisionRuteada(code: string, motivo: string): ClassificationSuggestion {
  return {
    status: 'review',
    confidence: 0,
    code,
    hierarchy: { segment: code.slice(0, 2), family: code.slice(0, 4), class: code.slice(0, 6) },
    rulesApplied: [motivo],
    reasons: [motivo],
  };
}

/** Reparte el IVA del documento entre las líneas por importe (DFN no lo trae por concepto). */
function ivaProporcional(concepto: DfnConcept, doc: DocumentoParaClasificar): number {
  const subtotal = Number(doc.amounts.subtotal ?? 0);
  if (subtotal <= 0) return 0;
  const proporcion = Number(concepto.amount ?? 0) / subtotal;
  return Math.round(Number(doc.amounts.taxesTransferred ?? 0) * proporcion * 100) / 100;
}

function aConceptoNormalizado(
  concepto: DfnConcept,
  doc: DocumentoParaClasificar,
  contexto: ContextoClasificacionDfn,
): NormalizedConcept {
  const ivaAmount = ivaProporcional(concepto, doc);
  const empresaRfc = String(contexto.empresaRfc ?? '').toUpperCase();
  const emisorRfc = String(doc.issuer.rfc ?? '').toUpperCase();
  const receptorRfc = String(doc.receiver.rfc ?? '').toUpperCase();
  return {
    productServiceCode: String(concepto.productServiceCode ?? ''),
    description: String(concepto.description ?? ''),
    unitPrice: Number(concepto.unitPrice ?? 0),
    lineTotal: Number(concepto.amount ?? 0),
    cfdiUse: String(doc.receiver.cfdiUse ?? ''),
    paymentForm: String(doc.payment.paymentForm ?? ''),
    // El contrato del motor tipa PUE/PPD; el DFN puede traer vacío. El motor
    // degrada con honestidad si el valor no es PUE/PPD.
    paymentMethod: String(doc.payment.paymentMethod ?? 'PUE') as 'PUE' | 'PPD',
    // cfdi_conceptos no persiste objeto_imp; mismo criterio que classify-cfdi.
    objetoImp: '02',
    ivaAmount,
    // Si no hay IVA se asume tasa 0 legítima (ventas/exportación), igual que
    // classify-cfdi. Si el XML trae tasas reales, el importador las aportará.
    ivaRate: ivaAmount === 0 ? 0 : undefined,
    cfdiType: String(doc.cfdiType ?? ''),
    // Nunca asumir 'recibida': si no se puede determinar (RFC vacío, emisor ==
    // receptor), se deja undefined y el motor devuelve DIRECCION_INDETERMINADA.
    direccion: empresaRfc && emisorRfc === empresaRfc ? 'emitida'
      : empresaRfc && receptorRfc === empresaRfc && emisorRfc !== empresaRfc ? 'recibida'
      : undefined,
    issuerRfc: emisorRfc,
  };
}

/** Elige la línea más restrictiva; empata por menor confianza y luego por orden. */
function lineaMasRestrictiva(
  porConcepto: ConceptClassification[],
): ConceptClassification | null {
  if (porConcepto.length === 0) return null;
  return [...porConcepto].sort((a, b) => {
    const porEstado = ORDEN_ESTADO[b.decision.status] - ORDEN_ESTADO[a.decision.status];
    if (porEstado !== 0) return porEstado;
    return a.decision.confidence - b.decision.confidence;
  })[0]!;
}

function resumenDesdeLineas(porConcepto: ConceptClassification[]): ClassificationSummary {
  const peor = lineaMasRestrictiva(porConcepto);
  if (!peor) return resumenVacio({ reasons: ['El documento no tiene conceptos que clasificar.'] });

  const rulesApplied = [...new Set(porConcepto.flatMap((l) => l.decision.rulesApplied))];
  const reasons = porConcepto.flatMap((l) =>
    l.decision.reasons.map((r) => `L${l.numero}: ${r}`),
  );
  const confidence = Math.min(...porConcepto.map((l) => l.decision.confidence));
  const decision = peor.decision;
  const sugerida = decision.status === 'suggested';
  const anyShadow = porConcepto.some((l) => l.decision.isShadow === true);
  const targetSubmodule = sugerida ? (decision.targetSubmodule ?? null) : null;

  return resumenVacio({
    status: decision.status,
    confidence: Math.round(confidence * 100) / 100,
    satGroupingCode: sugerida ? (decision.satGroup?.code ?? null) : null,
    businessContext: sugerida ? (decision.businessContext ?? null) : null,
    targetSubmodule,
    reconciliationRoute: decision.reconciliationRoute ?? null,
    rulesApplied,
    reasons,
    suggestedCategory: sugerida ? categoriaDesdeSubmodulo(targetSubmodule) : null,
    ...(anyShadow ? { isShadow: true, shadowSatGroupingCode: decision.satGroup?.code ?? null } : {}),
  });
}

function decisionNomina(doc: DocumentoParaClasificar): DocumentClassification {
  const perConcept = doc.concepts.map((c, i) => ({
    numero: i + 1,
    code: String(c.productServiceCode ?? ''),
    description: String(c.description ?? ''),
    decision: decisionRuteada(String(c.productServiceCode ?? ''), 'CFDI_NOMINA'),
  }));
  return {
    perConcept,
    summary: resumenVacio({
      status: 'routed',
      confidence: 1,
      targetSubmodule: 'nomina',
      rulesApplied: ['TIPO_N'],
      reasons: ['CFDI tipo N (nómina): se enruta a Nómina, no se clasifica como gasto.'],
      suggestedCategory: 'NOMINA',
    }),
  };
}

function decisionPago(): DocumentClassification {
  return {
    perConcept: [],
    summary: resumenVacio({
      status: 'routed',
      confidence: 1,
      rulesApplied: ['TIPO_P'],
      reasons: ['Complemento de pago (REP): su tratamiento es de cobranza/bancos, no de gasto.'],
      suggestedCategory: 'PAGO',
    }),
  };
}

function decisionTraslado(): DocumentClassification {
  return {
    perConcept: [],
    summary: resumenVacio({
      status: 'review',
      rulesApplied: ['TIPO_T'],
      reasons: ['CFDI de traslado: no es gasto ni venta, requiere revisión manual.'],
    }),
  };
}

/**
 * Decide la clasificación de un documento sin tocar workflow ni persistencia.
 * Es la función que comparten Facturas, la Bandeja y los adaptadores.
 */
export function decidirClasificacionDocumento(
  doc: DocumentoParaClasificar,
  contexto: ContextoClasificacionDfn | null,
): DocumentClassification {
  const tipo = String(doc.cfdiType ?? '').toUpperCase();
  if (tipo === 'N' || doc.documentType === 'NOMINA') return decisionNomina(doc);
  if (tipo === 'P' || doc.documentType === 'PAGO') return decisionPago();
  if (tipo === 'T' || doc.documentType === 'TRASLADO') return decisionTraslado();

  if (!contexto) {
    return {
      perConcept: [],
      summary: resumenVacio({
        reasons: [
          'Sin contexto de clasificación (catálogo SAT + reglas): no se inventa una categoría.',
        ],
      }),
    };
  }

  const porConcepto: ConceptClassification[] = doc.concepts.map((c, i) => ({
    numero: i + 1,
    code: String(c.productServiceCode ?? ''),
    description: String(c.description ?? ''),
    decision: clasificarConcepto(aConceptoNormalizado(c, doc, contexto), contexto.motor),
  }));

  return { perConcept: porConcepto, summary: resumenDesdeLineas(porConcepto) };
}

/** Estados que permiten avanzar el workflow a CLASSIFIED. */
export function puedeMarcarClasificado(decision: DocumentClassification): boolean {
  return decision.summary.status === 'suggested' || decision.summary.status === 'routed';
}

/**
 * Confirma la decisión con la cuenta/rama/submódulo que eligió el humano.
 * No persiste ni aprende: la ruta real es `confirmarClasificacion` (B4).
 */
export function confirmarDecisionEnMemoria(
  dfn: FiscalDocument,
  params: {
    satGroupingCode: string;
    businessContext?: BusinessContext | null;
    targetSubmodule?: TargetSubmodule | null;
    usuario?: string;
  },
): FiscalDocument {
  const { summary } = dfn.classification;
  const submodulo = params.targetSubmodule ?? summary.targetSubmodule ?? null;
  summary.confirmedByUser = true;
  summary.confirmedSatGroupingCode = params.satGroupingCode;
  summary.satGroupingCode = params.satGroupingCode;
  if (params.businessContext !== undefined) summary.businessContext = params.businessContext;
  if (submodulo) summary.targetSubmodule = submodulo;
  summary.suggestedCategory = categoriaDesdeSubmodulo(summary.targetSubmodule);
  summary.rulesApplied = [...summary.rulesApplied, 'CONFIRMADO_POR:' + (params.usuario ?? 'usuario')];
  return dfn;
}

/** Orden de workflow compartido (evita import circular con `motores`). */
const ORDEN_WORKFLOW: WorkflowStatus[] = ['NEW', 'CLASSIFIED', 'DEDUCTIBILITY_EVALUATED', 'POLICY_DRAFTED', 'APPROVED', 'POSTED'];

/** Avanza el workflow sin retroceder. */
export function avanzarWorkflowClasificacion(
  dfn: FiscalDocument,
  nuevo: WorkflowStatus,
  por?: string,
  comentarios?: string,
): FiscalDocument {
  const actual = dfn.workflow.currentStatus;
  if (nuevo !== 'REJECTED' && actual !== 'REJECTED' && ORDEN_WORKFLOW.indexOf(nuevo) < ORDEN_WORKFLOW.indexOf(actual)) return dfn;
  dfn.workflow.history.push({ status: nuevo, timestamp: new Date().toISOString(), by: por, comments: comentarios });
  dfn.workflow.currentStatus = nuevo;
  return dfn;
}
