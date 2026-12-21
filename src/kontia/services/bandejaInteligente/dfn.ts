// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/** DFN: contrato único entre motores. Ningún módulo consume XML CFDI directamente. */
import type {
  ClassificationSuggestion,
  ClassificationStatus,
  ReconciliationRoute,
} from "../motorClasificacion";
import type { BusinessContext, TargetSubmodule } from "../satGroupingCatalog";

export type WorkflowStatus =
  | "NEW"
  | "CLASSIFIED"
  | "DEDUCTIBILITY_EVALUATED"
  | "POLICY_DRAFTED"
  | "APPROVED"
  | "POSTED"
  | "REJECTED";
/**
 * Etiqueta de negocio derivada de la decisión canónica.
 * NUNCA es la decisión: se calcula a partir de `targetSubmodule`/`cfdiType` y
 * solo cuando el motor ya emitió una sugerencia. `REEMBOLSO` no sale del
 * clasificador: vive en `businessOrigin` como contexto operativo.
 */
export type BusinessCategory =
  | "VIATICO"
  | "CAJA_CHICA"
  | "COMPRA"
  | "REEMBOLSO"
  | "INVENTARIO"
  | "ACTIVO_FIJO"
  | "NOMINA"
  | "VENTA"
  | "PAGO"
  | "GASTO";
export type DeductibilityStatus =
  "DEDUCTIBLE" | "PARCIALMENTE_DEDUCIBLE" | "OBSERVADO" | "NO_DEDUCIBLE" | "NOT_APPLICABLE";
export interface DfnConcept {
  productServiceCode: string;
  description: string;
  quantity: number;
  unitPrice: number;
  amount: number;
  unitCode?: string;
  /** Naturaleza confirmada (bien/servicio) si viene de cfdi_conceptos. */ naturaleza?:
    "bien" | "servicio" | null;
}

/** Decisión canónica de UNA línea del documento (la misma que devuelve el motor único). */
export interface ConceptClassification {
  numero: number;
  code: string;
  description: string;
  decision: ClassificationSuggestion;
}

/** Estado del documento: el del motor + `routed` para N/P previos al motor. */
export type DocumentClassificationStatus = ClassificationStatus | "routed";

/**
 * Resumen del documento derivado de las decisiones por línea.
 * Regla: gana el estado más restrictivo (`ambiguous`/`review` sobre
 * `suggested`) y la confianza es la menor de las líneas.
 */
export interface ClassificationSummary {
  status: DocumentClassificationStatus;
  confidence: number;
  /** Cuenta agrupadora SAT del dictamen (solo si hay sugerencia). */
  satGroupingCode: string | null;
  businessContext: BusinessContext | null;
  targetSubmodule: TargetSubmodule | null;
  reconciliationRoute: ReconciliationRoute | null;
  rulesApplied: string[];
  reasons: string[];
  /**
   * Etiqueta de negocio derivada. Solo existe cuando hay una sugerencia
   * (`status === 'suggested'`) o un ruteo por tipo (N/P). Nunca se persiste
   * como decisión.
   * @deprecated Usa `targetSubmodule`/`businessContext`/`satGroupingCode`.
   */
  suggestedCategory: BusinessCategory | null;
  confirmedByUser: boolean;
  /** Cuenta SAT confirmada por el humano (si ya se confirmó). */
  confirmedSatGroupingCode?: string | null;
  /** true cuando alguna línea proviene del catálogo semilla en modo sombra. */
  isShadow?: boolean;
  /** Código de referencia en modo sombra (no vinculante). */
  shadowSatGroupingCode?: string | null;
}

/** Decisión completa del documento: por línea + resumen restrictivo. */
export interface DocumentClassification {
  perConcept: ConceptClassification[];
  summary: ClassificationSummary;
}
export interface DfnTax {
  tax: "IVA" | "ISR" | "IEPS";
  rate: number;
  amount: number;
}
export interface RuleResult {
  ruleCode: string;
  result: "PASS" | "FAIL" | "WARN";
  message: string;
  fundamentoLegal?: string;
  accionCorrectiva?: string;
}
export interface PolicyEntry {
  account: string;
  accountName: string;
  debit: number;
  credit: number;
  description: string;
}
export interface FiscalDocument {
  id: string;
  uuid: string;
  tenantId: string;
  documentType: string;
  cfdiType: string;
  source: string;
  createdAt: string;
  issueDate: string;
  /**
   * Contribuyente dueño del DFN. Necesario para confirmar/rechazar con
   * aislamiento: el UUID solo no identifica una fila. Opcional porque los
   * documentos demo (en memoria) no lo tienen.
   */
  legalEntityId?: string;
  /** Nómina: expediente laboral derivado del CFDI (HU-INT-003). */
  nominaExpediente?: { creable: boolean; employeeRfc: string; faltantes: string[] } | null;
  /** Nómina: borrador de pago (CA-INT-004). */
  paymentDraft?: {
    status: "DRAFT" | "APPROVED" | "POSTED" | "REJECTED" | null;
    templateCode: string | null;
    entries: PolicyEntry[];
  } | null;
  issuer: { rfc: string; name: string; taxRegime: string };
  receiver: { rfc: string; name: string; zipCode: string; cfdiUse: string };
  amounts: {
    subtotal: number;
    discount: number;
    taxesTransferred: number;
    taxesWithheld: number;
    total: number;
    currency: string;
    exchangeRate: number;
  };
  concepts: DfnConcept[];
  taxes: { transferred: DfnTax[]; withheld: DfnTax[] };
  payment: {
    paymentMethod: string;
    paymentForm: string;
    paymentFormDescription: string;
    bankAccount: string;
  };
  classification: DocumentClassification;
  deductibility: {
    status: DeductibilityStatus | null;
    deductibleAmount: number;
    nonDeductibleAmount: number;
    ivaAccreditable: number;
    ivaNonAccreditable: number;
    ivaDiferidoPpd?: number;
    porcentajeDeducible?: number;
    tipoSupuestoEspecial?: string | null;
    fundamentosLegales?: string[];
    accionesCorrectivas?: string[];
    rulesApplied: RuleResult[];
    observations: string[];
  };
  businessOrigin: {
    type: BusinessCategory | null;
    expenseReportId?: string;
    tripId?: string;
    cashFundId?: string;
    employeeId?: string;
  };
  policyDraft: {
    status: "DRAFT" | "APPROVED" | "POSTED" | "REJECTED" | null;
    templateCode: string | null;
    entries: PolicyEntry[];
  };
  satMetadata: {
    satStatus: string;
    downloadSource: string;
    downloadDate: string;
    xmlHash: string;
    isCancelled: boolean;
    replacementUuid: string | null;
  };
  complements: { nomina: unknown; pagos: unknown; cartaPorte: unknown; comercioExterior: unknown };
  workflow: {
    currentStatus: WorkflowStatus;
    history: { status: WorkflowStatus; timestamp: string; by?: string; comments?: string }[];
  };
}
export const WORKFLOW_ORDER: WorkflowStatus[] = [
  "NEW",
  "CLASSIFIED",
  "DEDUCTIBILITY_EVALUATED",
  "POLICY_DRAFTED",
  "APPROVED",
  "POSTED",
];
const SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];
/** SHA-256 real (FIPS 180-4) en TS puro: sirve en navegador y en Node sin dependencias. */
export function sha256Hex(texto: string): string {
  const bytes = new TextEncoder().encode(texto);
  const bitLen = bytes.length * 8;
  const totalLen = (((bytes.length + 8) >> 6) + 1) << 6;
  const msg = new Uint8Array(totalLen);
  msg.set(bytes);
  msg[bytes.length] = 0x80;
  const view = new DataView(msg.buffer);
  view.setUint32(totalLen - 4, bitLen >>> 0);
  view.setUint32(totalLen - 8, Math.floor(bitLen / 4294967296));
  let h0 = 0x6a09e667,
    h1 = 0xbb67ae85,
    h2 = 0x3c6ef372,
    h3 = 0xa54ff53a;
  let h4 = 0x510e527f,
    h5 = 0x9b05688c,
    h6 = 0x1f83d9ab,
    h7 = 0x5be0cd19;
  const w = new Int32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let block = 0; block < totalLen; block += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getInt32(block + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }
    let a = h0,
      b = h1,
      c = h2,
      d = h3,
      e = h4,
      f = h5,
      g = h6,
      h = h7;
    for (let i = 0; i < 64; i++) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + s1 + ch + SHA256_K[i] + w[i]) | 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (s0 + maj) | 0;
      h = g;
      g = f;
      f = e;
      e = (d + t1) | 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) | 0;
    }
    h0 = (h0 + a) | 0;
    h1 = (h1 + b) | 0;
    h2 = (h2 + c) | 0;
    h3 = (h3 + d) | 0;
    h4 = (h4 + e) | 0;
    h5 = (h5 + f) | 0;
    h6 = (h6 + g) | 0;
    h7 = (h7 + h) | 0;
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((x) => (x >>> 0).toString(16).padStart(8, "0"))
    .join("");
}
