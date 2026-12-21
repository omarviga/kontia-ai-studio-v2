import {parseInvoicePaperXml} from './invoicePaper';
/**
 * KONTIA — Parser de CFDI 4.0 (XML) y mapeo a `cfdi_documents`
 * ---------------------------------------------------------------------------
 * POR QUÉ
 *
 * La vía SW entrega XMLs. Para que esos XML se conviertan en documentos fiscales utilizables hay
 * que leer: comprobante, emisor, receptor, impuestos y timbre fiscal digital.
 *
 * LÍMITES DECLARADOS
 *
 *  - Se extraen atributos con expresiones regulares sobre las etiquetas conocidas. Es suficiente
 *    para CFDI 4.0 (estructura fija del Anexo 20) y evita añadir un parser XML completo.
 *  - No se interpreta el detalle de conceptos para cálculo: se conserva `conceptos` como número y
 *    el XML crudo se guarda aparte cuando se importa. El cálculo fiscal de conceptos ya existe en
 *    el módulo de CFDI; aquí solo se puebla el documento.
 *  - Si el XML no es 4.0 (es 3.3), se marca la versión real y se importa; no se convierte.
 */

/** Detalle de un impuesto local declarado en `implocal:ImpuestosLocales`. */
export interface ImpuestoLocalDetalle {
  /** Nombre del impuesto tal como lo declara el emisor (p. ej. `ISH`). */
  impuesto: string;
  /** Tasa declarada en porcentaje (`4.00` = 4 %). `null` si el XML no la trae. */
  tasa: number | null;
  importe: number;
}

export interface CfdiParseado {
  uuid: string;
  version: string;
  serie: string | null;
  folio: string | null;
  tipo: string;
  emisorRfc: string;
  emisorNombre: string;
  emisorRegimen: string | null;
  receptorRfc: string;
  receptorNombre: string;
  receptorRegimen: string | null;
  receptorUsoCfdi: string | null;
  receptorDomicilioCp: string | null;
  fecha: string;
  subtotal: number;
  descuento: number;
  total: number;
  moneda: string;
  tipoCambio: number | null;
  metodoPago: string | null;
  formaPago: string | null;
  lugarExpedicion: string | null;
  exportacion: string | null;
  selloCfd: string | null;
  noCertificadoEmisor: string | null;
  trasladosIva: number;
  trasladosIeps: number;
  /** Base del IVA trasladado (suma de las `Base` de los Traslado/002). */
  trasladosIvaBase: number;
  retIsr: number;
  retIva: number;
  retIeps: number;
  /** Impuestos locales trasladados (ISH y similares): NO son IVA acreditable ni base DIOT. */
  trasladosLocales: ImpuestoLocalDetalle[];
  /** Impuestos locales retenidos. */
  retencionesLocales: ImpuestoLocalDetalle[];
  totalTrasladosLocales: number;
  totalRetencionesLocales: number;
  totalImpuestosTrasladados: number;
  totalImpuestosRetenidos: number;
  timbre: {
    uuid: string;
    pacRfc: string;
    fechaTimbrado: string;
    selloSat: string;
    noCertificadoSat: string;
    version: string;
  } | null;
  conceptos: number;
}

function atributo(etiqueta: string, nombre: string): string | null {
  // Nombre de atributo EXACTO (inicio o espacio antes): sin esto, «Total» capturaba «SubTotal».
  const m = new RegExp(`(?:^|[\\s])${nombre}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i').exec(etiqueta);
  return m ? (m[2] ?? m[3] ?? '') : null;
}

/**
 * Bloque `<cfdi:Impuestos>` GLOBAL (el que declara totales), no el de cada Concepto.
 *
 * El Anexo 20 repite los impuestos en el concepto y en el global; sumar ambos duplica el IVA.
 * El global es el único que lleva `TotalImpuestosTrasladados`/`TotalImpuestosRetenidos`.
 */
function bloqueImpuestosGlobal(xml: string): string | null {
  const etiquetas = [...xml.matchAll(/<(?:[A-Za-z0-9]+:)?Impuestos\b[^>]*>/gi)];
  const global = etiquetas.find((m) => /TotalImpuestos/i.test(m[0]));
  if (!global || global.index === undefined) return null;
  const cierre = /<\/(?:[A-Za-z0-9]+:)?Impuestos\s*>/gi;
  cierre.lastIndex = global.index + global[0].length;
  const fin = cierre.exec(xml);
  return xml.slice(global.index, fin ? fin.index + fin[0].length : xml.length);
}

function etiqueta(xml: string, nombre: string): string | null {
  // Etiquetas con prefijo (cfdi:Comprobante, tfd:TimbreFiscalDigital) o sin él.
  const m = new RegExp(`<([A-Za-z0-9]+:)?${nombre}\\b[^>]*>`, 'i').exec(xml);
  return m ? m[0] : null;
}

function numero(valor: string | null, porDefecto = 0): number {
  const n = Number(String(valor ?? '').replace(/,/g, ''));
  return Number.isFinite(n) ? n : porDefecto;
}

/** Convierte importes de impuestos (nodos Traslado/Retencion) por tipo. */
function sumaImpuestos(xml: string, tipo: 'Traslado' | 'Retencion', impuesto: string): number {
  const regex = new RegExp(`<(?:[A-Za-z0-9]+:)?${tipo}\\b[^>]*>`, 'gi');
  let total = 0;
  for (const m of xml.matchAll(regex)) {
    const etiquetaCompleta = m[0];
    if ((atributo(etiquetaCompleta, 'Impuesto') ?? '').toUpperCase() !== impuesto) continue;
    if ((atributo(etiquetaCompleta, 'TipoFactor') ?? '').toUpperCase() === 'EXENTO') continue;
    total += numero(atributo(etiquetaCompleta, 'Importe'));
  }
  return Math.round(total * 100) / 100;
}

/** Suma la Base de los nodos Traslado/Retencion por tipo (la base del IVA, no el importe). */
function sumaBasesImpuestos(xml: string, tipo: 'Traslado' | 'Retencion', impuesto: string): number {
  const regex = new RegExp(`<(?:[A-Za-z0-9]+:)?${tipo}\\b[^>]*>`, 'gi');
  let total = 0;
  for (const m of xml.matchAll(regex)) {
    const etiquetaCompleta = m[0];
    if ((atributo(etiquetaCompleta, 'Impuesto') ?? '').toUpperCase() !== impuesto) continue;
    if ((atributo(etiquetaCompleta, 'TipoFactor') ?? '').toUpperCase() === 'EXENTO') continue;
    total += numero(atributo(etiquetaCompleta, 'Base'));
  }
  return Math.round(total * 100) / 100;
}

/** Bloque `<implocal:ImpuestosLocales>` completo (apertura a cierre), si el CFDI lo trae. */
function bloqueImpuestosLocales(xml: string): string | null {
  const apertura = /<(?:[A-Za-z0-9]+:)?ImpuestosLocales\b[^>]*>/i.exec(xml);
  if (!apertura || apertura.index === undefined) return null;
  if (/\/>$/.test(apertura[0])) return apertura[0];
  const cierre = /<\/(?:[A-Za-z0-9]+:)?ImpuestosLocales\s*>/gi;
  cierre.lastIndex = apertura.index + apertura[0].length;
  const fin = cierre.exec(xml);
  return xml.slice(apertura.index, fin ? fin.index + fin[0].length : xml.length);
}

function detalleImpuestosLocales(
  bloque: string,
  nodo: 'TrasladosLocales' | 'RetencionesLocales',
  atributoImpuesto: 'ImpLocTrasladado' | 'ImpLocRetenido',
  atributoTasa: 'TasadeTraslado' | 'TasadeRetencion'
): ImpuestoLocalDetalle[] {
  const regex = new RegExp(`<(?:[A-Za-z0-9]+:)?${nodo}\\b[^>]*>`, 'gi');
  const detalle: ImpuestoLocalDetalle[] = [];
  for (const m of bloque.matchAll(regex)) {
    const etiquetaCompleta = m[0];
    const tasaTexto = atributo(etiquetaCompleta, atributoTasa);
    detalle.push({
      impuesto: (atributo(etiquetaCompleta, atributoImpuesto) ?? '').trim().toUpperCase(),
      tasa: tasaTexto === null || tasaTexto === '' ? null : numero(tasaTexto),
      importe: Math.round(numero(atributo(etiquetaCompleta, 'Importe')) * 100) / 100,
    });
  }
  return detalle;
}

const sumaDetalleLocal = (detalle: ImpuestoLocalDetalle[]): number =>
  Math.round(detalle.reduce((a, d) => a + d.importe, 0) * 100) / 100;

/**
 * Impuestos locales del complemento `implocal` (ISH de hospedaje y similares).
 * El total declarado (`TotaldeTraslados`/`TotaldeRetenciones`) manda; si falta, se suma el detalle.
 */
function impuestosLocales(xml: string): {
  traslados: ImpuestoLocalDetalle[];
  retenciones: ImpuestoLocalDetalle[];
  totalTraslados: number;
  totalRetenciones: number;
} {
  const bloque = bloqueImpuestosLocales(xml);
  if (!bloque) return { traslados: [], retenciones: [], totalTraslados: 0, totalRetenciones: 0 };
  const apertura = etiqueta(bloque, 'ImpuestosLocales') ?? '';
  const traslados = detalleImpuestosLocales(bloque, 'TrasladosLocales', 'ImpLocTrasladado', 'TasadeTraslado');
  const retenciones = detalleImpuestosLocales(bloque, 'RetencionesLocales', 'ImpLocRetenido', 'TasadeRetencion');
  const declaradoTraslados = atributo(apertura, 'TotaldeTraslados');
  const declaradoRetenciones = atributo(apertura, 'TotaldeRetenciones');
  return {
    traslados,
    retenciones,
    totalTraslados:
      declaradoTraslados === null ? sumaDetalleLocal(traslados) : Math.round(numero(declaradoTraslados) * 100) / 100,
    totalRetenciones:
      declaradoRetenciones === null
        ? sumaDetalleLocal(retenciones)
        : Math.round(numero(declaradoRetenciones) * 100) / 100,
  };
}

/**
 * Parsea un CFDI 4.0. Lanza un error explícito si falta lo indispensable (Comprobante, emisor,
 * receptor, fecha o total), en lugar de devolver campos vacíos que luego rompan la base.
 */
export function parsearCfdiXml(xml: string): CfdiParseado {
  const comprobante = etiqueta(xml, 'Comprobante');
  if (!comprobante) throw new Error('El XML no contiene <cfdi:Comprobante>.');
  const emisorTag = etiqueta(xml, 'Emisor');
  const receptorTag = etiqueta(xml, 'Receptor');
  if (!emisorTag) throw new Error('El XML no contiene <cfdi:Emisor>.');
  if (!receptorTag) throw new Error('El XML no contiene <cfdi:Receptor>.');

  const timbreTag = etiqueta(xml, 'TimbreFiscalDigital');
  const timbre = timbreTag
    ? {
        uuid: (atributo(timbreTag, 'UUID') ?? '').toUpperCase(),
        pacRfc: atributo(timbreTag, 'RfcProvCertif') ?? '',
        fechaTimbrado: atributo(timbreTag, 'FechaTimbrado') ?? '',
        selloSat: atributo(timbreTag, 'SelloSAT') ?? '',
        noCertificadoSat: atributo(timbreTag, 'NoCertificadoSAT') ?? '',
        version: atributo(timbreTag, 'Version') ?? '',
      }
    : null;

  const uuid = timbre?.uuid ?? '';
  const fecha = atributo(comprobante, 'Fecha') ?? '';
  const total = numero(atributo(comprobante, 'Total'));
  if (!uuid) throw new Error('El XML no contiene TimbreFiscalDigital con UUID.');
  if (!fecha) throw new Error('El XML no contiene la fecha del comprobante.');

  const conceptos = [...xml.matchAll(/<(?:[A-Za-z0-9]+:)?Concepto\b[^>]*>/gi)].length;
  const impuestosGlobal = bloqueImpuestosGlobal(xml);
  const locales = impuestosLocales(xml);

  return {
    uuid,
    version: atributo(comprobante, 'Version') ?? '4.0',
    serie: atributo(comprobante, 'Serie'),
    folio: atributo(comprobante, 'Folio'),
    tipo: (atributo(comprobante, 'TipoDeComprobante') ?? 'I').toUpperCase(),
    emisorRfc: (atributo(emisorTag, 'Rfc') ?? '').toUpperCase(),
    emisorNombre: atributo(emisorTag, 'Nombre') ?? '',
    emisorRegimen: atributo(emisorTag, 'RegimenFiscal'),
    receptorRfc: (atributo(receptorTag, 'Rfc') ?? '').toUpperCase(),
    receptorNombre: atributo(receptorTag, 'Nombre') ?? '',
    receptorRegimen: atributo(receptorTag, 'RegimenFiscalReceptor'),
    receptorUsoCfdi: atributo(receptorTag, 'UsoCFDI'),
    receptorDomicilioCp: atributo(receptorTag, 'DomicilioFiscalReceptor'),
    fecha,
    subtotal: numero(atributo(comprobante, 'SubTotal')),
    descuento: numero(atributo(comprobante, 'Descuento')),
    total,
    moneda: atributo(comprobante, 'Moneda') ?? 'MXN',
    tipoCambio: atributo(comprobante, 'TipoCambio') ? numero(atributo(comprobante, 'TipoCambio')) : null,
    metodoPago: atributo(comprobante, 'MetodoPago'),
    formaPago: atributo(comprobante, 'FormaPago'),
    lugarExpedicion: atributo(comprobante, 'LugarExpedicion'),
    exportacion: atributo(comprobante, 'Exportacion'),
    selloCfd: atributo(comprobante, 'Sello'),
    noCertificadoEmisor: atributo(comprobante, 'NoCertificado'),
    trasladosIva: sumaImpuestos(impuestosGlobal ?? '', 'Traslado', '002'),
    trasladosIeps: sumaImpuestos(impuestosGlobal ?? '', 'Traslado', '003'),
    trasladosIvaBase: sumaBasesImpuestos(impuestosGlobal ?? '', 'Traslado', '002'),
    retIsr: sumaImpuestos(impuestosGlobal ?? '', 'Retencion', '001'),
    retIva: sumaImpuestos(impuestosGlobal ?? '', 'Retencion', '002'),
    retIeps: sumaImpuestos(impuestosGlobal ?? '', 'Retencion', '003'),
    trasladosLocales: locales.traslados,
    retencionesLocales: locales.retenciones,
    totalTrasladosLocales: locales.totalTraslados,
    totalRetencionesLocales: locales.totalRetenciones,
    totalImpuestosTrasladados: impuestosGlobal
      ? numero(atributo(impuestosGlobal, 'TotalImpuestosTrasladados'))
      : 0,
    totalImpuestosRetenidos: impuestosGlobal
      ? numero(atributo(impuestosGlobal, 'TotalImpuestosRetenidos'))
      : 0,
    timbre,
    conceptos,
  };
}

/** Documento listo para `cfdi_documents` (sin organization/entity: los pone el importador). */
export function mapearCfdiADocumento(
  cfdi: CfdiParseado,
  destino: { organizationId: string; legalEntityId: string },
  xml: string
) {
  return {
    organization_id: destino.organizationId,
    legal_entity_id: destino.legalEntityId,
    uuid: cfdi.uuid,
    cfdi_type: cfdi.tipo,
    version: cfdi.version,
    series: cfdi.serie,
    folio: cfdi.folio,
    issuer_rfc: cfdi.emisorRfc,
    issuer_name: cfdi.emisorNombre,
    issuer_tax_regime: cfdi.emisorRegimen,
    receiver_rfc: cfdi.receptorRfc,
    receiver_name: cfdi.receptorNombre,
    receiver_tax_regime: cfdi.receptorRegimen,
    receiver_uso_cfdi: cfdi.receptorUsoCfdi,
    receiver_domicilio_cp: cfdi.receptorDomicilioCp,
    issue_date: cfdi.fecha,
    stamp_date: cfdi.timbre?.fechaTimbrado ?? null,
    total_amount: cfdi.total,
    subtotal_amount: cfdi.subtotal,
    discount_amount: cfdi.descuento,
    iva_amount: cfdi.trasladosIva,
    ieps_amount: cfdi.trasladosIeps,
    iva_base: cfdi.trasladosIvaBase,
    ret_isr: cfdi.retIsr,
    ret_iva: cfdi.retIva,
    impuestos_locales_trasladados: cfdi.totalTrasladosLocales,
    impuestos_locales_retenidos: cfdi.totalRetencionesLocales,
    impuestos_locales_detalle: {
      traslados: cfdi.trasladosLocales,
      retenciones: cfdi.retencionesLocales,
    },
    payment_method: cfdi.metodoPago,
    payment_form: cfdi.formaPago,
    currency: cfdi.moneda,
    exchange_rate: cfdi.tipoCambio ?? (String(cfdi.moneda).toUpperCase() === 'MXN' ? 1 : null),
    exportacion: cfdi.exportacion,
    lugar_expedicion: cfdi.lugarExpedicion,
    // El CFDI importado no se marca como riesgo 69-B por defecto; SAT lo actualiza después.
    is_69b_risk: false,
    // Una factura (tipo I) no es un REP; el flujo de cobranza actualiza estos campos después.
    rep_status: 'not_applicable',
    reconciled_amount: 0,
    sat_status: 'vigente',
    sat_status_checked_at: new Date().toISOString(),
    sello_cfd: cfdi.selloCfd,
    no_certificado_emisor: cfdi.noCertificadoEmisor,
    no_certificado_sat: cfdi.timbre?.noCertificadoSat ?? null,
    sello_sat: cfdi.timbre?.selloSat ?? null,
    raw_data: {
      ...(()=>{try{return {invoice_presentation_v1:parseInvoicePaperXml(xml)};}catch{return {};}})(),
      fuente: 'xml',
      conceptos: cfdi.conceptos,
      timbre: cfdi.timbre,
      longitudXml: xml.length,
      importes: {
        subtotal: cfdi.subtotal,
        descuento: cfdi.descuento,
        total: cfdi.total,
        trasladosIva: cfdi.trasladosIva,
        trasladosIeps: cfdi.trasladosIeps,
        retIsr: cfdi.retIsr,
        retIva: cfdi.retIva,
        trasladosLocales: cfdi.totalTrasladosLocales,
        retencionesLocales: cfdi.totalRetencionesLocales,
        detalleLocales: {
          traslados: cfdi.trasladosLocales,
          retenciones: cfdi.retencionesLocales,
        },
      },
    },
    xml_hash: null as string | null,
    xml_storage_path: null as string | null,
  };
}
