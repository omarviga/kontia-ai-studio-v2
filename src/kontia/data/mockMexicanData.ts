/**
 * KONTIA — Datos Maestros de Prueba y Casos Reales Mexicanos
 * Cumpliendo con el CFF, CFDI 4.0, bancos mexicanos y el padrón del SAT.
 */
import {
  Organization,
  LegalEntity,
  FiscalPeriod,
  BankAccount,
  ChartOfAccount,
  AccountingDimension,
  CfdiDocument,
  ExchangeRate,
  BankTransaction,
  BankImport,
  AuditEvent,
  Membership,
  PaymentComplement,
  PaymentComplementDocument
} from '../types/kontia';
import { generateTransactionContentHash } from '../services/normalization';
import { GENESIS_HASH, calculateEventHash } from '../services/auditService';

export const MOCK_ORG: Organization = {
  id: 'org-gim-01',
  name: 'Grupo Industrial Mty S.A. de C.V.',
  plan_tier: 'enterprise',
  created_at: '2026-01-01T08:00:00Z'
};

export const MOCK_LEGAL_ENTITY: LegalEntity = {
  id: 'ent-gim-01',
  organization_id: MOCK_ORG.id,
  rfc: 'GIM940218AA1',
  legal_name: 'GRUPO INDUSTRIAL MTY SA DE CV',
  tax_regime: '601 - General de Ley Personas Morales',
  fiscal_year: 2026
};

// P0-a: Membresías con Roles y Estados para RLS
export const MOCK_MEMBERSHIPS: Membership[] = [
  {
    id: 'mem-001',
    organization_id: MOCK_ORG.id,
    user_id: 'usr-contador-01',
    email: 'mariana.garza@grupoindustrialmty.com.mx',
    full_name: 'C.P. Mariana Garza',
    role: 'accountant',
    status: 'active',
    created_at: '2026-01-05T09:00:00Z'
  },
  {
    id: 'mem-002',
    organization_id: MOCK_ORG.id,
    user_id: 'usr-owner-02',
    email: 'roberto.sada@grupoindustrialmty.com.mx',
    full_name: 'Ing. Roberto Sada Gómez',
    role: 'owner',
    status: 'active',
    created_at: '2026-01-01T08:00:00Z'
  },
  {
    id: 'mem-003',
    organization_id: MOCK_ORG.id,
    user_id: 'usr-auditor-03',
    email: 'auditoria@despachogarciasada.com.mx',
    full_name: 'Lic. Fernando Treviño',
    role: 'auditor',
    status: 'active',
    created_at: '2026-02-10T11:00:00Z'
  }
];

// P0-c: Complemento de Recepción de Pagos (REP) estructurado correctamente
export const MOCK_PAYMENT_COMPLEMENTS: PaymentComplement[] = [
  {
    id: 'rep-01',
    organization_id: MOCK_ORG.id,
    legal_entity_id: MOCK_LEGAL_ENTITY.id,
    uuid: 'EEAA1122-3344-5566-7788-9900AABBCCDD',
    payment_date: '2026-10-05T12:00:00Z',
    payment_form: '03',
    amount: 75000.0,
    currency: 'MXN',
    xml_storage_path: 'rep/2026/10/EEAA1122.xml',
    created_at: '2026-10-05T12:30:00Z'
  }
];

// P0-c: Detalle de parcialidades N:M vinculando con cfdi_document_id
export const MOCK_PAYMENT_COMPLEMENT_DOCUMENTS: PaymentComplementDocument[] = [
  {
    id: 'rep-doc-01',
    organization_id: MOCK_ORG.id,
    legal_entity_id: MOCK_LEGAL_ENTITY.id,
    payment_complement_id: 'rep-01',
    cfdi_document_id: 'cfdi-03',
    related_cfdi_uuid: 'C451892A-6842-4A73-B110-D82910FE9821',
    partiality_number: 1,
    previous_balance: 220000.0,
    paid_amount: 75000.0,
    remaining_balance: 145000.0,
    created_at: '2026-10-05T12:30:00Z'
  }
];

export const MOCK_FISCAL_PERIODS: FiscalPeriod[] = [
  {
    id: 'fp-2026-10',
    organization_id: MOCK_ORG.id,
    legal_entity_id: MOCK_LEGAL_ENTITY.id,
    fiscal_year: 2026,
    month: 10,
    status: 'open'
  },
  {
    id: 'fp-2026-09',
    organization_id: MOCK_ORG.id,
    legal_entity_id: MOCK_LEGAL_ENTITY.id,
    fiscal_year: 2026,
    month: 9,
    status: 'closed',
    closed_at: '2026-10-05T18:00:00Z',
    closed_by: 'usr-contador-01'
  }
];

export const MOCK_BANK_ACCOUNTS: BankAccount[] = [
  {
    id: 'bacc-bbva-01',
    organization_id: MOCK_ORG.id,
    legal_entity_id: MOCK_LEGAL_ENTITY.id,
    bank_name: 'BBVA',
    account_number: '0129384756',
    clabe: '012580001293847561',
    currency: 'MXN',
    current_balance: 3421500.0,
    initial_balance: 2980000.0
  },
  {
    id: 'bacc-banorte-02',
    organization_id: MOCK_ORG.id,
    legal_entity_id: MOCK_LEGAL_ENTITY.id,
    bank_name: 'Banorte',
    account_number: '0451892341',
    clabe: '072580004518923412',
    currency: 'MXN',
    current_balance: 890200.0,
    initial_balance: 750000.0
  },
  {
    id: 'bacc-santander-03',
    organization_id: MOCK_ORG.id,
    legal_entity_id: MOCK_LEGAL_ENTITY.id,
    bank_name: 'Santander',
    account_number: '6550198273',
    clabe: '014580006550198273',
    currency: 'USD',
    current_balance: 142500.0,
    initial_balance: 120000.0
  }
];

export const MOCK_EXCHANGE_RATES: ExchangeRate[] = [
  {
    id: 'fx-20261014',
    rate_date: '2026-10-14',
    from_currency: 'USD',
    to_currency: 'MXN',
    rate_dof: 19.5032,
    rate_sat: 19.5032,
    source: 'DOF',
    fetched_at: '2026-10-14T06:00:00Z'
  },
  {
    id: 'fx-20261012',
    rate_date: '2026-10-12',
    from_currency: 'USD',
    to_currency: 'MXN',
    rate_dof: 19.489,
    rate_sat: 19.489,
    source: 'DOF',
    fetched_at: '2026-10-12T06:00:00Z'
  }
];

export const MOCK_CHARTS_OF_ACCOUNTS: ChartOfAccount[] = [
  {
    id: 'acc-1120001',
    organization_id: MOCK_ORG.id,
    legal_entity_id: MOCK_LEGAL_ENTITY.id,
    account_code: '112000100000',
    display_code: '1120-001-000',
    account_name: 'Bancos Nacionales - BBVA Operativa MXN',
    account_type: 'asset',
    sat_grouping_code: '102.01'
  },
  {
    id: 'acc-1150001',
    organization_id: MOCK_ORG.id,
    legal_entity_id: MOCK_LEGAL_ENTITY.id,
    account_code: '115000100000',
    display_code: '1150-001-000',
    account_name: 'Clientes Nacionales - Cartera General',
    account_type: 'asset',
    sat_grouping_code: '105.01'
  },
  {
    id: 'acc-2110001',
    organization_id: MOCK_ORG.id,
    legal_entity_id: MOCK_LEGAL_ENTITY.id,
    account_code: '211000100000',
    display_code: '2110-001-000',
    account_name: 'Proveedores Nacionales - Cuentas por Pagar',
    account_type: 'liability',
    sat_grouping_code: '201.01'
  },
  {
    id: 'acc-1180001',
    organization_id: MOCK_ORG.id,
    legal_entity_id: MOCK_LEGAL_ENTITY.id,
    account_code: '118000100000',
    display_code: '1180-001-000',
    account_name: 'IVA Acreditable Efectivamente Pagado',
    account_type: 'asset',
    sat_grouping_code: '118.01'
  },
  {
    id: 'acc-2180001',
    organization_id: MOCK_ORG.id,
    legal_entity_id: MOCK_LEGAL_ENTITY.id,
    account_code: '218000100000',
    display_code: '2180-001-000',
    account_name: 'IVA Trasladado Efectivamente Cobrado',
    account_type: 'liability',
    sat_grouping_code: '208.01'
  },
  {
    id: 'acc-6100001',
    organization_id: MOCK_ORG.id,
    legal_entity_id: MOCK_LEGAL_ENTITY.id,
    account_code: '610000100000',
    display_code: '6100-001-000',
    account_name: 'Gastos Financieros - Comisiones Bancarias',
    account_type: 'expense',
    sat_grouping_code: '601.84'
  }
];

export const MOCK_DIMENSIONS: AccountingDimension[] = [
  {
    id: 'dim-01',
    organization_id: MOCK_ORG.id,
    legal_entity_id: MOCK_LEGAL_ENTITY.id,
    type: 'cost_center',
    code: 'CC-MTY-01',
    name: 'Planta Monterrey Operaciones'
  },
  {
    id: 'dim-02',
    organization_id: MOCK_ORG.id,
    legal_entity_id: MOCK_LEGAL_ENTITY.id,
    type: 'project',
    code: 'PRJ-BAJIO-26',
    name: 'Expansión Logística Bajío'
  }
];

export const MOCK_CFDIS: CfdiDocument[] = [
  // 1. CFDI Exacto 1:1 PUE
  {
    id: 'cfdi-01',
    organization_id: MOCK_ORG.id,
    legal_entity_id: MOCK_LEGAL_ENTITY.id,
    uuid: '4A8F9C21-817E-4F23-9021-38A2D984F102',
    cfdi_type: 'I',
    issuer_rfc: 'GIM940218AA1',
    issuer_name: 'GRUPO INDUSTRIAL MTY SA DE CV',
    receiver_rfc: 'DNO180211K91',
    receiver_name: 'DISTRIBUIDORA DEL NORTE SA DE CV',
    issue_date: '2026-10-12T14:30:00Z',
    total_amount: 185600.0,
    subtotal_amount: 160000.0,
    iva_amount: 25600.0,
    ret_isr: 0,
    ret_iva: 0,
    payment_method: 'PUE',
    payment_form: '03',
    currency: 'MXN',
    exchange_rate: 1.0,
    sat_status: 'vigente',
    is_69b_risk: false,
    rep_status: 'not_applicable',
    reconciled_amount: 0,
    xml_storage_path: 'cfdi/2026/10/4A8F9C21.xml',
    xml_hash: '9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a0b9c8d7e6f5a4b3c2d1e0f9a8b'
  },
  // 2. CFDI 69-B Definitivo (Riesgo Crítico EFOS)
  {
    id: 'cfdi-02',
    organization_id: MOCK_ORG.id,
    legal_entity_id: MOCK_LEGAL_ENTITY.id,
    uuid: '89BD20FA-3341-4C55-A912-78E298B012F4',
    cfdi_type: 'I',
    issuer_rfc: 'ADN080522HN9',
    issuer_name: 'ACEROS DEL NORTE SA DE CV',
    receiver_rfc: 'GIM940218AA1',
    receiver_name: 'GRUPO INDUSTRIAL MTY SA DE CV',
    issue_date: '2026-10-08T09:15:00Z',
    total_amount: 847220.0,
    subtotal_amount: 730362.07,
    iva_amount: 116857.93,
    ret_isr: 0,
    ret_iva: 0,
    payment_method: 'PUE',
    payment_form: '03',
    currency: 'MXN',
    exchange_rate: 1.0,
    sat_status: 'vigente',
    is_69b_risk: true, // ¡Publicado en 69-B Definitivo!
    rep_status: 'not_applicable',
    reconciled_amount: 0,
    xml_storage_path: 'cfdi/2026/10/89BD20FA.xml',
    xml_hash: '8f7e6d5c4b3a2f1e0d9c8b7a6f5e4d3c2b1a0f9e8d7c6b5a4f3e2d1c0b9a8f7e'
  },
  // 3. CFDI PPD con REP Faltante (Alerta fiscal)
  {
    id: 'cfdi-03',
    organization_id: MOCK_ORG.id,
    legal_entity_id: MOCK_LEGAL_ENTITY.id,
    uuid: 'C451892A-6842-4A73-B110-D82910FE9821',
    cfdi_type: 'I',
    issuer_rfc: 'PIA090312HN2',
    issuer_name: 'PROVEEDORA INDUSTRIAL ACEROS SA DE CV',
    receiver_rfc: 'GIM940218AA1',
    receiver_name: 'GRUPO INDUSTRIAL MTY SA DE CV',
    issue_date: '2026-09-28T11:20:00Z',
    total_amount: 220000.0,
    subtotal_amount: 189655.17,
    iva_amount: 30344.83,
    ret_isr: 0,
    ret_iva: 0,
    payment_method: 'PPD',
    payment_form: '99',
    currency: 'MXN',
    exchange_rate: 1.0,
    sat_status: 'vigente',
    is_69b_risk: false,
    rep_status: 'pending', // REP no emitido
    reconciled_amount: 0,
    xml_storage_path: 'cfdi/2026/09/C451892A.xml',
    xml_hash: '7e6d5c4b3a2f1e0d9c8b7a6f5e4d3c2b1a0f9e8d7c6b5a4f3e2d1c0b9a8f7e6d'
  },
  // 4. CFDI en USD (Tolerancia Tipo de Cambio DOF)
  {
    id: 'cfdi-04',
    organization_id: MOCK_ORG.id,
    legal_entity_id: MOCK_LEGAL_ENTITY.id,
    uuid: 'F819203B-5510-4821-9923-418290FEBC10',
    cfdi_type: 'I',
    issuer_rfc: 'IMI990101XX1',
    issuer_name: 'INDUSTRIAL MACHINERY CORP',
    receiver_rfc: 'GIM940218AA1',
    receiver_name: 'GRUPO INDUSTRIAL MTY SA DE CV',
    issue_date: '2026-10-12T10:00:00Z',
    total_amount: 4850.0, // $4,850 USD
    subtotal_amount: 4850.0,
    iva_amount: 0,
    ret_isr: 0,
    ret_iva: 0,
    payment_method: 'PUE',
    currency: 'USD',
    exchange_rate: 19.489,
    sat_status: 'vigente',
    is_69b_risk: false,
    rep_status: 'not_applicable',
    reconciled_amount: 0,
    xml_storage_path: 'cfdi/2026/10/F819203B.xml',
    xml_hash: '6d5c4b3a2f1e0d9c8b7a6f5e4d3c2b1a0f9e8d7c6b5a4f3e2d1c0b9a8f7e6d5c'
  },
  // 5, 6, 7. Tres facturas de Metales del Bajío para Pago Global N:M
  {
    id: 'cfdi-05',
    organization_id: MOCK_ORG.id,
    legal_entity_id: MOCK_LEGAL_ENTITY.id,
    uuid: '11112222-3333-4444-5555-666677778888',
    cfdi_type: 'I',
    issuer_rfc: 'GIM940218AA1',
    issuer_name: 'GRUPO INDUSTRIAL MTY SA DE CV',
    receiver_rfc: 'MBA170412KJ9',
    receiver_name: 'METALES DEL BAJIO SA DE CV',
    issue_date: '2026-10-09T08:00:00Z',
    total_amount: 116000.0,
    subtotal_amount: 100000.0,
    iva_amount: 16000.0,
    ret_isr: 0,
    ret_iva: 0,
    payment_method: 'PUE',
    currency: 'MXN',
    exchange_rate: 1.0,
    sat_status: 'vigente',
    is_69b_risk: false,
    rep_status: 'not_applicable',
    reconciled_amount: 0,
    xml_storage_path: 'cfdi/2026/10/11112222.xml',
    xml_hash: '5c4b3a2f1e0d9c8b7a6f5e4d3c2b1a0f9e8d7c6b5a4f3e2d1c0b9a8f7e6d5c4b'
  },
  {
    id: 'cfdi-06',
    organization_id: MOCK_ORG.id,
    legal_entity_id: MOCK_LEGAL_ENTITY.id,
    uuid: '22223333-4444-5555-6666-777788889999',
    cfdi_type: 'I',
    issuer_rfc: 'GIM940218AA1',
    issuer_name: 'GRUPO INDUSTRIAL MTY SA DE CV',
    receiver_rfc: 'MBA170412KJ9',
    receiver_name: 'METALES DEL BAJIO SA DE CV',
    issue_date: '2026-10-10T09:00:00Z',
    total_amount: 116000.0,
    subtotal_amount: 100000.0,
    iva_amount: 16000.0,
    ret_isr: 0,
    ret_iva: 0,
    payment_method: 'PUE',
    currency: 'MXN',
    exchange_rate: 1.0,
    sat_status: 'vigente',
    is_69b_risk: false,
    rep_status: 'not_applicable',
    reconciled_amount: 0,
    xml_storage_path: 'cfdi/2026/10/22223333.xml',
    xml_hash: '4b3a2f1e0d9c8b7a6f5e4d3c2b1a0f9e8d7c6b5a4f3e2d1c0b9a8f7e6d5c4b3a'
  },
  {
    id: 'cfdi-07',
    organization_id: MOCK_ORG.id,
    legal_entity_id: MOCK_LEGAL_ENTITY.id,
    uuid: '33334444-5555-6666-7777-888899990000',
    cfdi_type: 'I',
    issuer_rfc: 'GIM940218AA1',
    issuer_name: 'GRUPO INDUSTRIAL MTY SA DE CV',
    receiver_rfc: 'MBA170412KJ9',
    receiver_name: 'METALES DEL BAJIO SA DE CV',
    issue_date: '2026-10-11T10:00:00Z',
    total_amount: 116000.0,
    subtotal_amount: 100000.0,
    iva_amount: 16000.0,
    ret_isr: 0,
    ret_iva: 0,
    payment_method: 'PUE',
    currency: 'MXN',
    exchange_rate: 1.0,
    sat_status: 'vigente',
    is_69b_risk: false,
    rep_status: 'not_applicable',
    reconciled_amount: 0,
    xml_storage_path: 'cfdi/2026/10/33334444.xml',
    xml_hash: '3a2f1e0d9c8b7a6f5e4d3c2b1a0f9e8d7c6b5a4f3e2d1c0b9a8f7e6d5c4b3a2f'
  },
  // 8. Factura de TI y Licenciamiento
  {
    id: 'cfdi-08',
    organization_id: MOCK_ORG.id,
    legal_entity_id: MOCK_LEGAL_ENTITY.id,
    uuid: '992144AA-8172-4DFB-8812-771239BF0192',
    cfdi_type: 'I',
    issuer_rfc: 'TSE120411PD2',
    issuer_name: 'TECNOLOGIA Y SOFTWARE EMPRESARIAL SA DE CV',
    receiver_rfc: 'GIM940218AA1',
    receiver_name: 'GRUPO INDUSTRIAL MTY SA DE CV',
    issue_date: '2026-10-13T16:40:00Z',
    total_amount: 45240.0,
    subtotal_amount: 39000.0,
    iva_amount: 6240.0,
    ret_isr: 0,
    ret_iva: 0,
    payment_method: 'PUE',
    currency: 'MXN',
    exchange_rate: 1.0,
    sat_status: 'vigente',
    is_69b_risk: false,
    rep_status: 'not_applicable',
    reconciled_amount: 0,
    xml_storage_path: 'cfdi/2026/10/992144AA.xml',
    xml_hash: '2f1e0d9c8b7a6f5e4d3c2b1a0f9e8d7c6b5a4f3e2d1c0b9a8f7e6d5c4b3a2f1e'
  }
];

export const MOCK_IMPORT: BankImport = {
  id: 'imp-bbva-202610-01',
  organization_id: MOCK_ORG.id,
  legal_entity_id: MOCK_LEGAL_ENTITY.id,
  bank_account_id: 'bacc-bbva-01',
  file_name: 'Extracto_BBVA_Operativa_Oct2026.csv',
  file_hash: 'a1b2c3d4e5f60718293a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e',
  file_size_bytes: 48920,
  file_storage_path: 'imports/2026/10/Extracto_BBVA_Oct2026.csv',
  imported_by: 'usr-contador-01',
  imported_at: '2026-10-14T08:00:00Z',
  row_count: 10,
  rows_imported: 10,
  rows_duplicated: 0,
  rows_failed: 0,
  status: 'completed'
};

// 10 Movimientos representativos con hash criptográfico normalizado
export const MOCK_BANK_TRANSACTIONS: BankTransaction[] = [
  // 1. Caso Exacto 1:1 ($185,600.00 MXN)
  {
    id: 'tx-001',
    organization_id: MOCK_ORG.id,
    legal_entity_id: MOCK_LEGAL_ENTITY.id,
    bank_account_id: 'bacc-bbva-01',
    import_id: MOCK_IMPORT.id,
    transaction_date: '2026-10-13',
    value_date: '2026-10-13',
    description: 'SPEI RECIBIDO DISTRIBUIDORA DEL NORTE SA DE CV 882049103948',
    normalized_description: 'SPEI RECIBIDO DISTRIBUIDORA DEL NORTE SA DE CV 882049103948',
    reference: '882049103948',
    extracted_spei_reference: '882049103948',
    operation_number: 'OP-10491',
    transaction_type: 'credit',
    amount: 185600.0,
    balance_after: 3165600.0,
    status: 'pending',
    content_hash: generateTransactionContentHash({
      legalEntityId: MOCK_LEGAL_ENTITY.id,
      bankAccountId: 'bacc-bbva-01',
      transactionDate: '2026-10-13',
      amount: 185600.0,
      extractedSpeiReference: '882049103948',
      balanceAfter: 3165600.0
    }),
    raw_data: { rawRow: '13/10/2026,SPEI RECIBIDO DISTRIBUIDORA DEL NORTE,185600.00,3165600.00,882049103948' },
    created_at: '2026-10-13T10:00:00Z'
  },
  // 2. Caso 69-B Definitivo ($847,220.00 MXN)
  {
    id: 'tx-002',
    organization_id: MOCK_ORG.id,
    legal_entity_id: MOCK_LEGAL_ENTITY.id,
    bank_account_id: 'bacc-bbva-01',
    import_id: MOCK_IMPORT.id,
    transaction_date: '2026-10-09',
    description: 'PAGO SPEI A ACEROS DEL NORTE SA DE CV COMPRA ACERO 9901827461',
    normalized_description: 'PAGO SPEI A ACEROS DEL NORTE SA DE CV COMPRA ACERO 9901827461',
    reference: '9901827461',
    extracted_spei_reference: '9901827461',
    transaction_type: 'debit',
    amount: 847220.0,
    balance_after: 2318380.0,
    status: 'pending',
    content_hash: generateTransactionContentHash({
      legalEntityId: MOCK_LEGAL_ENTITY.id,
      bankAccountId: 'bacc-bbva-01',
      transactionDate: '2026-10-09',
      amount: 847220.0,
      extractedSpeiReference: '9901827461',
      balanceAfter: 2318380.0
    }),
    raw_data: { rawRow: '09/10/2026,PAGO SPEI A ACEROS DEL NORTE,847220.00,2318380.00,9901827461' },
    created_at: '2026-10-09T11:00:00Z'
  },
  // 3. Caso N:M Pago Global ($348,000.00 MXN que liquida 3 facturas de $116k)
  {
    id: 'tx-003',
    organization_id: MOCK_ORG.id,
    legal_entity_id: MOCK_LEGAL_ENTITY.id,
    bank_account_id: 'bacc-bbva-01',
    import_id: MOCK_IMPORT.id,
    transaction_date: '2026-10-12',
    description: 'TRANSFERENCIA METALES DEL BAJIO LIQUIDACION FACTURAS OCTUBRE',
    normalized_description: 'TRANSFERENCIA METALES DEL BAJIO LIQUIDACION FACTURAS OCTUBRE',
    reference: '77218390',
    extracted_spei_reference: '77218390',
    transaction_type: 'credit',
    amount: 348000.0,
    balance_after: 2666380.0,
    status: 'pending',
    content_hash: generateTransactionContentHash({
      legalEntityId: MOCK_LEGAL_ENTITY.id,
      bankAccountId: 'bacc-bbva-01',
      transactionDate: '2026-10-12',
      amount: 348000.0,
      extractedSpeiReference: '77218390',
      balanceAfter: 2666380.0
    }),
    raw_data: { rawRow: '12/10/2026,TRANSFERENCIA METALES DEL BAJIO,348000.00,2666380.00,77218390' },
    created_at: '2026-10-12T14:00:00Z'
  },
  // 4. Caso Tolerancia Tipo de Cambio DOF ($94,575.00 MXN vs $4,850 USD @ 19.50)
  {
    id: 'tx-004',
    organization_id: MOCK_ORG.id,
    legal_entity_id: MOCK_LEGAL_ENTITY.id,
    bank_account_id: 'bacc-bbva-01',
    import_id: MOCK_IMPORT.id,
    transaction_date: '2026-10-12',
    description: 'TRANSFERENCIA INTERNACIONAL INDUSTRIAL MACHINERY REF 4850USD',
    normalized_description: 'TRANSFERENCIA INTERNACIONAL INDUSTRIAL MACHINERY REF 4850USD',
    reference: '4850USD',
    extracted_spei_reference: '4850',
    transaction_type: 'debit',
    amount: 94575.0,
    balance_after: 2571805.0,
    status: 'pending',
    content_hash: generateTransactionContentHash({
      legalEntityId: MOCK_LEGAL_ENTITY.id,
      bankAccountId: 'bacc-bbva-01',
      transactionDate: '2026-10-12',
      amount: 94575.0,
      extractedSpeiReference: '4850',
      balanceAfter: 2571805.0
    }),
    raw_data: { rawRow: '12/10/2026,TRANSF INT INDUSTRIAL MACHINERY,94575.00,2571805.00,4850USD' },
    created_at: '2026-10-12T15:00:00Z'
  },
  // 5. Caso Composicional: Comisión por Manejo de Cuenta ($450.00)
  {
    id: 'tx-005',
    organization_id: MOCK_ORG.id,
    legal_entity_id: MOCK_LEGAL_ENTITY.id,
    bank_account_id: 'bacc-bbva-01',
    import_id: MOCK_IMPORT.id,
    transaction_date: '2026-10-14',
    description: 'COMISION POR MANEJO DE CUENTA MENSUALIDAD BBVA',
    normalized_description: 'COMISION POR MANEJO DE CUENTA MENSUALIDAD BBVA',
    reference: 'CARGO-AUT-COM',
    extracted_spei_reference: '',
    transaction_type: 'debit',
    amount: 450.0,
    balance_after: 2571355.0,
    status: 'pending',
    content_hash: generateTransactionContentHash({
      legalEntityId: MOCK_LEGAL_ENTITY.id,
      bankAccountId: 'bacc-bbva-01',
      transactionDate: '2026-10-14',
      amount: 450.0,
      extractedSpeiReference: '',
      balanceAfter: 2571355.0
    }),
    raw_data: { rawRow: '14/10/2026,COMISION POR MANEJO DE CUENTA,450.00,2571355.00,CARGO-AUT-COM' },
    created_at: '2026-10-14T01:00:00Z'
  },
  // 6. Caso Composicional: IVA de Comisión ($72.00)
  {
    id: 'tx-006',
    organization_id: MOCK_ORG.id,
    legal_entity_id: MOCK_LEGAL_ENTITY.id,
    bank_account_id: 'bacc-bbva-01',
    import_id: MOCK_IMPORT.id,
    transaction_date: '2026-10-14',
    description: 'IVA COMISION POR MANEJO DE CUENTA 16%',
    normalized_description: 'IVA COMISION POR MANEJO DE CUENTA 16%',
    reference: 'CARGO-AUT-IVA',
    extracted_spei_reference: '',
    transaction_type: 'debit',
    amount: 72.0,
    balance_after: 2571283.0,
    status: 'pending',
    content_hash: generateTransactionContentHash({
      legalEntityId: MOCK_LEGAL_ENTITY.id,
      bankAccountId: 'bacc-bbva-01',
      transactionDate: '2026-10-14',
      amount: 72.0,
      extractedSpeiReference: '',
      balanceAfter: 2571283.0
    }),
    raw_data: { rawRow: '14/10/2026,IVA COMISION POR MANEJO DE CUENTA,72.00,2571283.00,CARGO-AUT-IVA' },
    created_at: '2026-10-14T01:00:05Z'
  },
  // 7. Caso PPD con REP Pendiente ($220,000.00)
  {
    id: 'tx-007',
    organization_id: MOCK_ORG.id,
    legal_entity_id: MOCK_LEGAL_ENTITY.id,
    bank_account_id: 'bacc-bbva-01',
    import_id: MOCK_IMPORT.id,
    transaction_date: '2026-10-01',
    description: 'PAGO SPEI PROVEEDORA INDUSTRIAL ACEROS SA 55219083',
    normalized_description: 'PAGO SPEI PROVEEDORA INDUSTRIAL ACEROS SA 55219083',
    reference: '55219083',
    extracted_spei_reference: '55219083',
    transaction_type: 'debit',
    amount: 220000.0,
    balance_after: 2351283.0,
    status: 'pending',
    content_hash: generateTransactionContentHash({
      legalEntityId: MOCK_LEGAL_ENTITY.id,
      bankAccountId: 'bacc-bbva-01',
      transactionDate: '2026-10-01',
      amount: 220000.0,
      extractedSpeiReference: '55219083',
      balanceAfter: 2351283.0
    }),
    raw_data: { rawRow: '01/10/2026,PAGO SPEI PROVEEDORA INDUSTRIAL,220000.00,2351283.00,55219083' },
    created_at: '2026-10-01T12:00:00Z'
  },
  // 8. Caso Exacto / Fuzzy Software TI ($45,240.00)
  {
    id: 'tx-008',
    organization_id: MOCK_ORG.id,
    legal_entity_id: MOCK_LEGAL_ENTITY.id,
    bank_account_id: 'bacc-bbva-01',
    import_id: MOCK_IMPORT.id,
    transaction_date: '2026-10-14',
    description: 'TRANSFERENCIA TSE TECNOLOGIA SOFTWARE LICENCIAMIENTO CLOUD',
    normalized_description: 'TRANSFERENCIA TSE TECNOLOGIA SOFTWARE LICENCIAMIENTO CLOUD',
    reference: '44910283',
    extracted_spei_reference: '44910283',
    transaction_type: 'debit',
    amount: 45240.0,
    balance_after: 2306043.0,
    status: 'pending',
    content_hash: generateTransactionContentHash({
      legalEntityId: MOCK_LEGAL_ENTITY.id,
      bankAccountId: 'bacc-bbva-01',
      transactionDate: '2026-10-14',
      amount: 45240.0,
      extractedSpeiReference: '44910283',
      balanceAfter: 2306043.0
    }),
    raw_data: { rawRow: '14/10/2026,TRANSF TECNOLOGIA SOFTWARE,45240.00,2306043.00,44910283' },
    created_at: '2026-10-14T09:00:00Z'
  },
  // 9. Depósito en Tránsito ($115,457.00) - No tiene CFDI aún
  {
    id: 'tx-009',
    organization_id: MOCK_ORG.id,
    legal_entity_id: MOCK_LEGAL_ENTITY.id,
    bank_account_id: 'bacc-bbva-01',
    import_id: MOCK_IMPORT.id,
    transaction_date: '2026-10-14',
    description: 'DEPOSITO SALVO BUEN COBRO PRACTICAJA SUCURSAL SAN PEDRO',
    normalized_description: 'DEPOSITO SALVO BUEN COBRO PRACTICAJA SUCURSAL SAN PEDRO',
    reference: 'PKJ-9921',
    extracted_spei_reference: '9921',
    transaction_type: 'credit',
    amount: 115457.0,
    balance_after: 3421500.0,
    status: 'in_transit',
    content_hash: generateTransactionContentHash({
      legalEntityId: MOCK_LEGAL_ENTITY.id,
      bankAccountId: 'bacc-bbva-01',
      transactionDate: '2026-10-14',
      amount: 115457.0,
      extractedSpeiReference: '9921',
      balanceAfter: 3421500.0
    }),
    raw_data: { rawRow: '14/10/2026,DEPOSITO PRACTICAJA SAN PEDRO,115457.00,3421500.00,PKJ-9921' },
    created_at: '2026-10-14T11:00:00Z'
  }
];

// Evento Génesis y Cadena de Auditoría Inicial
const genesisPayload = {
  version: '1.0.0-MVP',
  cffArticulos: ['Art. 28 CFF', 'Art. 69-B CFF', 'Art. 32-D CFF'],
  empresa: 'GIM940218AA1'
};
const genesisHash = calculateEventHash(
  GENESIS_HASH,
  'system_genesis',
  genesisPayload,
  'usr-sys-001',
  '2026-10-14T00:00:00.000Z'
);

const importPayload = {
  importId: MOCK_IMPORT.id,
  fileName: MOCK_IMPORT.file_name,
  fileHash: MOCK_IMPORT.file_hash,
  rowsImported: 9,
  bankAccountId: 'bacc-bbva-01'
};
const importHash = calculateEventHash(
  genesisHash,
  'import_statement',
  importPayload,
  'usr-contador-01',
  '2026-10-14T08:00:00.000Z'
);

export const MOCK_AUDIT_CHAIN: AuditEvent[] = [
  {
    id: 'evt-genesis-0001',
    organization_id: MOCK_ORG.id,
    legal_entity_id: MOCK_LEGAL_ENTITY.id,
    event_type: 'system_genesis',
    actor_id: 'usr-sys-001',
    actor_name: 'Sistema KONTIA Custodia Fiscal',
    ip_address: '127.0.0.1',
    previous_hash: GENESIS_HASH,
    current_hash: genesisHash,
    payload: genesisPayload,
    created_at: '2026-10-14T00:00:00.000Z'
  },
  {
    id: 'evt-import-0002',
    organization_id: MOCK_ORG.id,
    legal_entity_id: MOCK_LEGAL_ENTITY.id,
    event_type: 'import_statement',
    actor_id: 'usr-contador-01',
    actor_name: 'C.P. Mariana Garza',
    ip_address: '189.204.142.98',
    previous_hash: genesisHash,
    current_hash: importHash,
    payload: importPayload,
    created_at: '2026-10-14T08:00:00.000Z'
  }
];
