/**
 * KONTIA — Tipos de Datos Canónicos del Motor de Conciliación Bancaria y Esquema Multi-Tenant
 */

export type TaxRegime = 
  | '601 - General de Ley Personas Morales'
  | '612 - Personas Físicas con Actividades Empresariales y Profesionales'
  | '626 - Régimen Simplificado de Confianza (RESICO)'
  | '605 - Sueldos y Salarios';

export type BankName = 'BBVA' | 'Banorte' | 'Santander' | 'Citibanamex' | 'HSBC' | 'Scotiabank';

export type TransactionType = 'credit' | 'debit'; // credit = abono (depósito), debit = cargo (retiro)

export type TransactionStatus = 
  | 'pending'       // Sin match aún
  | 'matched'       // Con candidato asignado (por aprobar)
  | 'reconciled'    // Conciliado y contabilizado
  | 'in_transit'    // Partida en tránsito
  | 'disputed';     // En aclaración bancaria

export type StrategyType = 
  | 'exact_1_1'       // Monto exacto + RFC + fecha ±72h
  | 'fuzzy'           // Nombre comercial similar + fecha amplia
  | 'fx_tolerance'    // Monto con variación ≤ 0.5% por TC DOF (USD/EUR)
  | 'n_m_global'      // 1 depósito cubre N facturas
  | 'n_m_partial'     // N abonos cubren 1 factura PPD
  | 'contextual'      // Basado en historial recurrente
  | 'compositional'   // Comisión bancaria + IVA sin CFDI
  // Decisión HUMANA: no es una estimación del motor. Se registra con confianza 100 y
  // estado `manual_override`, que el motor automático preserva al re-ejecutar.
  | 'manual';

export type MatchStatus = 'proposed' | 'confirmed' | 'rejected' | 'manual_override';

export type MembershipRole = 'owner' | 'admin' | 'accountant' | 'treasury' | 'auditor' | 'viewer';
export type MembershipStatus = 'active' | 'invited' | 'suspended';

export interface Membership {
  id: string;
  organization_id: string;
  user_id: string;
  email: string;
  full_name: string;
  role: MembershipRole;
  status: MembershipStatus;
  created_at: string;
}

export interface Organization {
  id: string;
  name: string;
  plan_tier: 'pilot' | 'growth' | 'enterprise';
  created_at: string;
}

export interface LegalEntity {
  id: string;
  organization_id: string;
  rfc: string;
  legal_name: string;
  tax_regime: string;
  fiscal_year: number;
}

export interface FiscalPeriod {
  id: string;
  organization_id: string;
  legal_entity_id: string;
  fiscal_year: number;
  month: number; // 1-12
  status: 'open' | 'review' | 'closed' | 'reopened';
  closed_at?: string;
  closed_by?: string;
}

export interface BankAccount {
  id: string;
  organization_id: string;
  legal_entity_id: string;
  bank_name: BankName;
  account_number: string;
  clabe: string;
  currency: 'MXN' | 'USD' | 'EUR';
  current_balance: number;
  initial_balance: number;
}

export interface BankImport {
  id: string;
  organization_id: string;
  legal_entity_id: string;
  bank_account_id: string;
  file_name: string;
  file_hash: string;
  file_size_bytes: number;
  file_storage_path: string;
  imported_by: string;
  imported_at: string;
  row_count: number;
  rows_imported: number;
  rows_duplicated: number;
  rows_failed: number;
  status: 'processing' | 'completed' | 'failed' | 'partial';
}


export interface BankTransaction {
  id: string;
  organization_id: string;
  legal_entity_id: string;
  bank_account_id: string;
  import_id: string;
  transaction_date: string; // YYYY-MM-DD
  value_date?: string;
  description: string;
  normalized_description: string;
  reference?: string;
  extracted_spei_reference?: string;
  operation_number?: string;
  transaction_type: TransactionType;
  amount: number;
  balance_after: number;
  status: TransactionStatus;
  content_hash: string;
  raw_data: Record<string, unknown>;
  created_at: string;
}

export interface ChartOfAccount {
  id: string;
  organization_id: string;
  legal_entity_id: string;
  account_code: string; // ej. 112000100000 para CONTPAQi
  display_code: string; // ej. 1120-001-000
  account_name: string;
  account_type: 'asset' | 'liability' | 'equity' | 'revenue' | 'expense';
  sat_grouping_code?: string;
}

export interface AccountingDimension {
  id: string;
  organization_id: string;
  legal_entity_id: string;
  type: 'cost_center' | 'project' | 'branch' | 'department';
  code: string;
  name: string;
}

export interface CfdiDocument {
  id: string;
  organization_id: string;
  legal_entity_id: string;
  uuid: string;
  cfdi_type: 'I' | 'E' | 'P' | 'N' | 'T'; // Ingreso, Egreso, Pago, Nómina, Traslado
  issuer_rfc: string;
  issuer_name: string;
  receiver_rfc: string;
  receiver_name: string;
  issue_date: string;
  total_amount: number;
  subtotal_amount: number;
  iva_amount: number;
  ret_isr: number;
  ret_iva: number;
  payment_method: 'PUE' | 'PPD';
  payment_form?: string; // 01, 03, 04...
  currency: 'MXN' | 'USD';
  exchange_rate: number;
  sat_status: 'vigente' | 'cancelado';
  is_69b_risk: boolean;
  rep_status: 'not_applicable' | 'pending' | 'received';
  reconciled_amount: number;
  xml_storage_path: string;
  xml_hash: string;
}

/**
 * P0-c: payment_complements representa un CFDI tipo 'P' emitido o recibido.
 * No tiene cfdi_document_id singular porque un REP puede amparar múltiples pagos y facturas.
 */
export interface PaymentComplement {
  id: string;
  organization_id: string;
  legal_entity_id: string;
  uuid: string;
  payment_date: string;
  payment_form: string;
  amount: number;
  currency: string;
  xml_storage_path?: string;
  created_at: string;
}

/**
 * P0-c: payment_complement_documents desglosa cada factura PPD relacionada,
 * con FK al documento CFDI (cfdi_document_id), número de parcialidad y saldos insolutos.
 */
export interface PaymentComplementDocument {
  id: string;
  organization_id: string;
  legal_entity_id: string;
  payment_complement_id: string;
  cfdi_document_id?: string; // FK a cfdi_documents(id)
  related_cfdi_uuid: string;
  partiality_number: number;
  previous_balance: number;
  paid_amount: number;
  remaining_balance: number;
  created_at: string;
}

export interface ExchangeRate {
  id: string;
  rate_date: string;
  from_currency: string;
  to_currency: string;
  rate_dof: number;
  rate_sat?: number;
  source: string;
  fetched_at: string;
}

export interface ScoreBreakdown {
  amount: number;   // Max 30
  rfc: number;      // Max 25
  date: number;     // Max 15
  fiscal: number;   // Max 15
  history: number;  // Max 10
  sat: number;      // Max 5
  total: number;    // 0-100
}

export interface MatchCfdiLink {
  id: string;
  organization_id: string;
  legal_entity_id: string;
  match_id: string;
  cfdi_document_id: string;
  allocated_amount: number;
  cfdi?: CfdiDocument;
}

export interface ReconciliationMatch {
  id: string;
  organization_id: string;
  legal_entity_id: string;
  session_id: string;
  bank_transaction_id: string;
  strategy: StrategyType;
  confidence_score: number;
  score_breakdown: ScoreBreakdown;
  explanation: string;
  status: MatchStatus;
  cfdi_links: MatchCfdiLink[];
  created_at: string;
}

export interface JournalLine {
  id: string;
  organization_id: string;
  legal_entity_id: string;
  journal_entry_id: string;
  account_id: string;
  account?: ChartOfAccount;
  dimension_id?: string;
  dimension?: AccountingDimension;
  concept: string;
  debit: number;
  credit: number;
  uuid_cfdi?: string;
  rfc?: string;
  line_number: number;
}

export interface JournalEntry {
  id: string;
  organization_id: string;
  legal_entity_id: string;
  fiscal_period_id: string;
  entry_number: number;
  entry_date: string;
  entry_type: 'ingreso' | 'egreso' | 'diario';
  concept: string;
  status: 'draft' | 'posted' | 'reversed';
  reconciliation_match_id?: string;
  lines: JournalLine[];
  posted_at?: string;
  created_at: string;
}

export interface AuditEvent {
  id: string;
  organization_id: string;
  legal_entity_id: string;
  event_type:
    | 'system_genesis'
    | 'import_statement'
    | 'match_proposed'
    | 'match_approved'
    | 'match_rejected'
    | 'journal_posted'
    | 'journal_reversed'
    | 'session_closed'
    // Módulo SAT (migración 0005). La columna es `text` sin restricción check,
    // así que estos valores se aceptan sin migración adicional.
    | 'sat_credential_created'
    | 'sat_credential_updated'
    | 'sat_credential_deleted'
    // Consultas al SAT (migración 0006).
    | 'sat_consulta_69b'
    | 'sat_consulta_rfc'
    | 'sat_consulta_32d'
    | 'sat_listas_sincronizadas'
    // Decisiones fiscales del pilot (sin migración: la columna es `text`).
    | 'concept_reviewed'
    | 'correction_evaluated'
    // Expediente de materialidad (6b).
    | 'evidence_recorded'
    | 'evidence_deleted'
    // Acuse IDSE registrado a mano (migración 0162).
    | 'idse_acuse_registrado'
    // Dispersión bancaria de nómina (integración con Chekdor).
    | 'payroll_disbursement_imported'
    | 'payroll_disbursement_reconciled'
    // Pólizas contables importadas (layout CONTPAQi).
    | 'journal_imported'
    // Cobranza: pagos de clientes importados.
    | 'collection_imported'
    // CRM de proveedores sincronizado desde CFDI recibidos.
    | 'providers_synced'
    // Catálogo contable sembrado (acción explícita del usuario).
    | 'catalog_seeded'
    // Catálogo existente complementado con la semilla (no reemplazado).
    | 'catalog_complemented'
    // Póliza de apertura (saldos iniciales) contabilizada.
    | 'opening_balance_posted'
    | 'opening_balance_adjustment'
    // Cierre / reapertura / autocierre de período fiscal.
    | 'period_closed'
    | 'period_reopened'
    | 'period_auto_closed'
    // Open Banking: conexión, sincronización y revocación.
    | 'bank_connection_created'
    | 'bank_sync_completed'
    | 'bank_connection_revoked'
    // Gastos y viáticos: comprobaciones y anticipos.
    | 'expense_report_created'
    | 'expense_report_submitted'
    | 'expense_report_approved'
    | 'expense_report_rejected'
    | 'expense_report_reimbursed'
    | 'expense_advance_requested'
    | 'expense_advance_authorized'
    | 'expense_advance_paid'
    | 'expense_advance_cancelled'
    // Cálculo sugerido de ISR/IVA: cada cálculo deja evidencia en la cadena de auditoría.
    | 'tax_calculation_registered'
    | 'tax_calculation_recalculated'
    // Modelo fiscal multi-actividad (Hito 1).
    | 'fiscal_registration_confirmed'
    | 'fiscal_registration_superseded'
    | 'fiscal_activity_updated'
    // Certificados SAT (Hito 2).
    | 'sat_certificate_approved'
    | 'sat_certificate_rejected'
    // Clasificación fiscal (Hito 3).
    | 'cfdi_classified'
    | 'cfdi_classification_approved'
    | 'cfdi_classification_rejected';
  actor_id: string;
  actor_name: string;
  /** Tipo e id del objeto afectado (columnas entity_type / entity_id). */
  entity_type?: string | null;
  entity_id?: string | null;
  ip_address?: string;
  user_agent?: string;
  previous_hash: string;
  current_hash: string;
  payload: Record<string, unknown>;
  created_at: string;
}

export interface ReconciliationSession {
  id: string;
  organization_id: string;
  legal_entity_id: string;
  bank_account_id: string;
  fiscal_period_id: string;
  period_start: string;
  period_end: string;
  bank_statement_balance: number;
  ledger_balance: number;
  difference: number;
  status: 'in_progress' | 'closed' | 'approved';
  closed_at?: string;
  closed_by?: string;
  /** Varias sesiones por cuenta+período: se elige la más reciente. */
  created_at?: string;
}
