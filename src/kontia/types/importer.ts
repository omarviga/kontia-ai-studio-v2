/**
 * KONTIA — Tipos canónicos de importación (Fase 2)
 * ---------------------------------------------------------------------------
 * Estructuras neutras que producen los parsers de extractos bancarios y de CFDI,
 * y que consume `importService` para persistir en Supabase.
 */

export interface CanonicalTransaction {
  transaction_date: string; // YYYY-MM-DD
  value_date?: string;
  description: string;
  normalized_description: string;
  reference?: string;
  extracted_spei_reference?: string;
  operation_number?: string;
  transaction_type: 'credit' | 'debit';
  amount: number;
  /**
   * Saldo después del movimiento. El esquema lo declara `not null`, así que si un
   * extracto no trae columna de saldo, `importService` lo deriva del movimiento
   * anterior en lugar de enviar `undefined`.
   */
  balance_after?: number;
  raw_data: Record<string, string>;
}

export interface ParseError {
  row: number;
  field: string;
  value: string;
  message: string;
}

export interface ParseResult {
  transactions: CanonicalTransaction[];
  errors: ParseError[];
  metadata: {
    bank_name: string;
    rows_read: number;
    rows_parsed: number;
    rows_failed: number;
    /** true cuando el texto proviene de OCR (PDF → imagen → texto). */
    ocr?: boolean;
    /** Páginas procesadas del PDF. */
    paginas?: number;
    /** Advertencias no bloqueantes del OCR/parseo. */
    advertencias?: string[];
  };
}

export interface CanonicalCfdi {
  invoice_presentation_v1?: import('../services/invoicePaper').InvoicePaperData;
  uuid: string;
  cfdi_type: 'I' | 'E' | 'P' | 'N' | 'T';
  version: string;
  series?: string;
  folio?: string;
  issuer_rfc: string;
  issuer_name: string;
  issuer_tax_regime?: string;
  receiver_rfc: string;
  receiver_name: string;
  receiver_tax_regime?: string;
  receiver_uso_cfdi?: string;
  /**
   * Código postal del domicilio fiscal del receptor (CFDI 4.0,
   * `DomicilioFiscalReceptor`). Es SÓLO el código postal, no la dirección
   * completa: esa sólo existe en la Constancia de Situación Fiscal.
   */
  receiver_domicilio_cp?: string;
  issue_date: string;
  stamp_date?: string;
  subtotal_amount: number;
  discount_amount: number;
  iva_amount: number;
  ieps_amount: number;
  /** Base del IVA trasladado (suma de las `Base` de Traslado/002). */
  iva_base?: number;
  ret_isr: number;
  ret_iva: number;
  /** Impuestos locales trasladados (implocal, p. ej. ISH). No son IVA ni base DIOT. */
  impuestos_locales_trasladados?: number;
  /** Impuestos locales retenidos (implocal). */
  impuestos_locales_retenidos?: number;
  impuestos_locales_detalle?: {
    traslados: Array<{ impuesto: string; tasa: number | null; importe: number }>;
    retenciones: Array<{ impuesto: string; tasa: number | null; importe: number }>;
  };
  total_amount: number;
  payment_method?: 'PUE' | 'PPD';
  payment_form?: string;
  currency: string;
  exchange_rate: number;
  exportacion: string;
  lugar_expedicion?: string;
  informacion_global?: {periodicidad:string;meses:string;anio:string}|null;
  sello_cfd?: string;
  sello_sat?: string;
  /** Versión del TimbreFiscalDigital (1.1). */
  tfd_version?: string;
  /** RfcProvCertif del TFD, parte de la cadena original del sello SAT. */
  rfc_prov_certif?: string;
  no_certificado_emisor?: string;
  no_certificado_sat?: string;
  /**
   * Desglose de conceptos del comprobante.
   *
   * Necesario para las validaciones fiscales: la retención de una persona física
   * aplica al SERVICIO, no a la mercancía, y en una factura mixta sólo se puede
   * saber mirando concepto por concepto. Con los totales del documento es
   * imposible calcular la retención sobre la porción correcta.
   *
   * `iva_importe` es el IVA propio del concepto (su `Traslado` de impuesto 002),
   * no el del resumen del documento.
   */
  conceptos?: Array<{
    clave_prodserv: string;
    descripcion: string;
    importe: number;
    iva_importe: number;
    /** ClaveUnidad declarada (c_ClaveUnidad); el XSD no siempre la trae. */
    clave_unidad?: string;
    /** B3 del encargo 2026-12-10: señales reales para el motor de clasificación. */
    cantidad?: number;
    valor_unitario?: number;
    /** ObjetoImp del concepto: 01 no objeto, 02 sí objeto, 03 sí objeto sin desglose. */
    objeto_imp?: string;
  }>;
  /**
   * `CfdiRelacionados` del comprobante (N:M). Se preserva el `TipoRelacion`: no es lo mismo
   * una nota de crédito (01) que una devolución (03) o una sustitución (04).
   */
  relaciones?: Array<{
    uuid: string;
    tipoRelacion: string;
  }>;
  raw_xml: string;
  xml_hash: string;
}

/**
 * REP — Representación impresa / XML del Complemento de Pago (CFDI tipo 'P').
 *
 * POR QUÉ EXISTE
 *
 * Una factura PPD no se cobra al emitirse: se cobra después, y el SAT exige emitir un
 * Complemento de Pago por cada exhibición, indicando a qué factura se aplica, en qué
 * parcialidad y cuánto queda insoluto. Sin estos datos, un pago en tres exhibiciones se
 * lee como tres pagos distintos y el saldo de la factura nunca cuadra.
 *
 * Los nombres siguen el XML del SAT (pago20 / pago10) para que la traducción a las
 * columnas de `payment_complements` y `payment_complement_documents` sea directa.
 */
/** Impuesto desglosado en un Complemento de Pago (pago20). */
export interface ImpuestoRep {
  /** Base gravable del impuesto en el documento relacionado. */
  base: number;
  /** Clave SAT: 001 = ISR, 002 = IVA, 003 = IEPS. */
  impuesto: string;
  tipo_factor?: string;
  tasa_o_cuota?: number;
  importe: number;
}

export interface DoctoRelacionadoRep {
  /** UUID del CFDI que se está pagando (`IdDocumento`). */
  id_documento: string;
  serie?: string;
  folio?: string;
  /** 'MXN', 'USD'… de la factura relacionada. */
  moneda_dr: string;
  /** Equivalencia cuando la moneda del pago y la del documento difieren. */
  equivalencia_dr?: number;
  /** Número de parcialidad (1 = primer pago). */
  num_parcialidad: number;
  imp_saldo_ant: number;
  imp_pagado: number;
  imp_saldo_insoluto: number;
  objeto_imp_dr?: string;
  /** Retenciones por documento (`ImpuestosDR/RetencionesDR/RetencionDR`). */
  retenciones?: ImpuestoRep[];
  /** Traslados por documento (`ImpuestosDR/TrasladosDR/TrasladoDR`). */
  traslados?: ImpuestoRep[];
}

export interface PagoRep {
  fecha_pago: string;
  forma_pago: string;
  monto: number;
  moneda: string;
  tipo_cambio: number;
  num_operacion?: string;
  rfc_emisor_cta_ord?: string;
  nombre_banco_ord?: string;
  cta_ordenante?: string;
  rfc_emisor_cta_ben?: string;
  nombre_banco_ben?: string;
  cta_beneficiaria?: string;
  tipo_cadena_pago?: string;
  /** Retenciones totales del pago (`ImpuestosP/RetencionesP/RetencionP`). */
  retenciones?: ImpuestoRep[];
  /** Traslados totales del pago (`ImpuestosP/TrasladosP/TrasladoP`). */
  traslados?: ImpuestoRep[];
  /**
   * true cuando el XML fue leído por una versión del parser que sí busca
   * impuestos. Permite distinguir «no hay retención» de «no se capturó».
   */
  impuestos_capturados?: boolean;
  doctos: DoctoRelacionadoRep[];
}

export interface CanonicalRep {
  /** UUID del propio complemento (TimbreFiscalDigital del CFDI 'P'). */
  uuid: string;
  version_reP: string;
  issuer_rfc: string;
  issuer_name: string;
  receiver_rfc: string;
  receiver_name: string;
  /** Un complemento puede contener VARIOS pagos; casi siempre trae uno. */
  pagos: PagoRep[];
  raw_xml: string;
  xml_hash: string;
}
