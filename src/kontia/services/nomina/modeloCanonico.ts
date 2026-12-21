/**
 * KONTIA — Modelo canónico de eventos contables y fiscales (HT-001)
 * ---------------------------------------------------------------------------
 * El parser NO genera pólizas: genera un documento canónico con `accountingEvents`.
 * El motor contable sólo consume esos eventos; NUNCA lee XML directamente.
 *
 * Hoy el documento canónico representa CFDI de Nómina (NOMINA). Mañana podrá
 * representar Ingreso, Egreso, Complemento de Pago, REP y Carta Porte: todos
 * comparten `{ tenantId, taxpayerRFC, source, documentType, totals, accountingEvents }`.
 *
 * Tres capas separadas: Parser CFDI → Modelo canónico → Motor contable.
 */

export type DocumentType = 'NOMINA' | 'INGRESO' | 'EGRESO' | 'PAGO' | 'CARTA_PORTE';

export type EstatusSat = 'VIGENTE' | 'CANCELADO';

export interface CanonicalDocumentRef {
  /** UUID del CFDI. */
  documentId: string;
  cfdiVersion: '4.0';
  /** Versión del complemento (p. ej. «1.2» en nómina). */
  complementVersion?: string;
  rfcEmisor: string;
  nombreEmisor: string;
  rfcReceptor: string;
  nombreReceptor: string;
  fechaEmision: string;
  fechaPago?: string;
  estatusSAT: EstatusSat;
  /** Totales del comprobante (SubTotal/Total/IVA) cuando aplique. */
  subtotal?: number;
  total?: number;
  moneda?: string;
}

export interface CanonicalEmployee {
  employeeNumber?: string;
  rfc: string;
  curp?: string;
  nss?: string;
  hireDate?: string;
  employeeType?: string;
  unionized?: boolean;
  department?: string;
  position?: string;
  contractType?: string;
  workdayType?: string;
  regimenType?: string;
  riskClass?: string;
  bankAccount?: string;
}

export type TipoGravamen = 'GRAVADO' | 'EXENTO' | 'MIXTO';

export interface CanonicalEarning {
  /** c_TipoPercepcion del SAT. */
  code: string;
  description: string;
  taxType: TipoGravamen;
  taxableAmount: number;
  exemptAmount: number;
  amount: number;
}

export type CategoriaDeduccion = 'IMPUESTO' | 'SEGURIDAD_SOCIAL' | 'OTRO';

export interface CanonicalDeduction {
  /** c_TipoDeduccion del SAT. */
  code: string;
  description: string;
  amount: number;
  category: CategoriaDeduccion;
}

export interface CanonicalOtherPayment {
  /** c_TipoOtroPago del SAT. */
  code: string;
  description: string;
  amount: number;
}

export interface CanonicalIncapacity {
  type: string;
  days: number;
  amount: number;
}

export interface CanonicalTotals {
  /** Sueldo base (TotalSueldos del complemento). */
  grossSalary: number;
  totalEarnings: number;
  totalDeductions: number;
  totalOtherPayments: number;
  netAmount: number;
  taxableAmount: number;
  exemptAmount: number;
}

/** Clasificador contable: evita reprocesar y alimenta el motor de pólizas. */
export type AccountingEventType =
  | 'SALARY'
  | 'ISR_WITHHELD'
  | 'IMSS_WITHHELD'
  | 'INFONAVIT_WITHHELD'
  | 'OTHER_DEDUCTION'
  | 'OTHER_PAYMENT'
  | 'NET_PAYABLE';

export interface AccountingEvent {
  eventType: AccountingEventType;
  /** Concepto legible para la póliza. */
  concept: string;
  amount: number;
  /** Naturaleza contable del evento. */
  side: 'DEBIT' | 'CREDIT';
}

export interface CanonicalDocument {
  tenantId: string;
  taxpayerRFC: string;
  source: 'SAT';
  documentType: DocumentType;
  document: CanonicalDocumentRef;
  employee?: CanonicalEmployee;
  earnings: CanonicalEarning[];
  deductions: CanonicalDeduction[];
  otherPayments: CanonicalOtherPayment[];
  incapacities: CanonicalIncapacity[];
  totals: CanonicalTotals;
  /** Metadata contable (el valor real para el despacho). */
  accounting: {
    fiscalYear: number;
    month: number;
    periodicity?: string;
    companyRFC: string;
    costCenter?: string;
    branch?: string;
    policyTemplate?: string;
  };
  accountingEvents: AccountingEvent[];
}
