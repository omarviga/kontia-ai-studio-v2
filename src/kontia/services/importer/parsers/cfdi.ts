// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
import {parseInvoicePaperXml} from '../../invoicePaper';
/**
 * KONTIA — Parser de CFDI 3.3 y 4.0 (XML)
 * ---------------------------------------------------------------------------
 * Usa `@xmldom/xmldom` en lugar de `DOMParser` para que el mismo código funcione
 * en el navegador y en pruebas de Node. `DOMParser` no existe en Node.
 *
 * Soporta CFDI 4.0 con complemento TimbreFiscalDigital (obligatorio para que el
 * documento sea fiscalmente válido y para tener UUID).
 */
import { DOMParser } from '@xmldom/xmldom';
import type { CanonicalCfdi } from '@/kontia/types/importer';
import { calculateSha256 } from '@/kontia/services/normalization';

const NS_CFDI_4 = 'http://www.sat.gob.mx/cfd/4';
const NS_CFDI_3 = 'http://www.sat.gob.mx/cfd/3';
const NS_IMPLOCAL = 'http://www.sat.gob.mx/implocal';

/** Nodo DOM mínimo para recorrer el XML de forma portable. */
interface XmlNode {
  getAttribute(name: string): string | null;
  getElementsByTagName(name: string): ArrayLike<XmlNode>;
  getElementsByTagNameNS(namespaceURI:string,localName:string): ArrayLike<XmlNode>;
  textContent?: string | null;
  /** Se usan para distinguir el resumen del documento del detalle por concepto. */
  parentNode?: XmlNode | null;
  nodeName?: string;
}

function attr(node: XmlNode | null | undefined, name: string): string | undefined {
  const value = node?.getAttribute(name);
  return value === null || value === undefined || value === '' ? undefined : value;
}

function num(node: XmlNode | null | undefined, name: string): number {
  const raw = attr(node, name);
  if (raw === undefined) return 0;
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * ¿Este Traslado/Retencion viene del RESUMEN del documento y no del detalle de un
 * concepto?
 *
 * En CFDI 4.0 los impuestos aparecen DOS veces:
 *
 *   Comprobante/Conceptos/Concepto/Impuestos/Traslados/Traslado   (detalle)
 *   Comprobante/Impuestos/Traslados/Traslado                      (resumen)
 *
 * La ruta del resumen es: Traslado -> Traslados -> Impuestos -> Comprobante.
 * Se comprueba subiendo por los padres, sin depender de prefijos de namespace.
 */
function esDelResumenDocumento(node: XmlNode): boolean {
  const traslados = node.parentNode; // cfdi:Traslados / cfdi:Retenciones
  const impuestos = traslados?.parentNode; // cfdi:Impuestos
  const comprobante = impuestos?.parentNode; // cfdi:Comprobante
  if (!traslados || !impuestos || !comprobante) return false;
  const nombre = (n: XmlNode | null | undefined) => (n?.nodeName ?? '').replace(/^.*:/, '');
  return (
    (nombre(traslados) === 'Traslados' || nombre(traslados) === 'Retenciones') &&
    nombre(impuestos) === 'Impuestos' &&
    nombre(comprobante) === 'Comprobante'
  );
}

/**
 * Suma el `Importe` de los nodos del impuesto indicado.
 *
 * DEFECTO QUE CORRIGE
 *
 * Antes devolvía el PRIMER nodo que coincidiera con el código de impuesto:
 *
 *   for (...) if (node.getAttribute('Impuesto') === taxCode) return num(node,'Importe');
 *
 * Como `getElementsByTagName` recorre los `Traslado` de cada CONCEPTO antes que el
 * resumen del documento, en facturas de varios conceptos se guardaba sólo el IVA
 * del primer concepto. Medido con un CFDI real de 3 conceptos:
 *
 *   concepto 0: IVA 560.00
 *   concepto 1: IVA 400.00
 *   concepto 2: IVA 320.00
 *   resumen   : IVA 1 280.00   <- lo correcto
 *   guardado  :       560.00   <- sólo el primero
 *
 * Afectaba a `iva_amount`, `ieps_amount`, `ret_isr` y `ret_iva`. En el lote del
 * cliente, 17 de 184 CFDI (9 %) tenían el IVA mal.
 *
 * Ahora se suman los nodos del RESUMEN del documento. Si un CFDI no trae resumen
 * (algunos emisores sólo detallan por concepto), se suman los del detalle, que en
 * ese caso es la única fuente y equivale al total.
 */
function taxAmount(
  nodes: ArrayLike<XmlNode>,
  taxCode: string
): number {
  const delImpuesto: XmlNode[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (node.getAttribute('Impuesto') === taxCode) delImpuesto.push(node);
  }
  if (delImpuesto.length === 0) return 0;

  const resumen = delImpuesto.filter(esDelResumenDocumento);
  const fuente = resumen.length > 0 ? resumen : delImpuesto;
  return fuente.reduce((total, nodo) => total + num(nodo, 'Importe'), 0);
}

/** Igual que `taxAmount`, pero suma la Base del traslado (la base del IVA, no el importe). */
function taxBaseAmount(
  nodes: ArrayLike<XmlNode>,
  taxCode: string
): number {
  const delImpuesto: XmlNode[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (node.getAttribute('Impuesto') === taxCode) delImpuesto.push(node);
  }
  if (delImpuesto.length === 0) return 0;

  const resumen = delImpuesto.filter(esDelResumenDocumento);
  const fuente = resumen.length > 0 ? resumen : delImpuesto;
  return fuente.reduce((total, nodo) => total + num(nodo, 'Base'), 0);
}

/**
 * Impuestos locales del complemento `implocal` (ISH de hospedaje y similares).
 * El total declarado en `ImpuestosLocales` manda; si falta, se suma el detalle.
 * Estos importes NO son IVA: no entran a `iva_amount` ni a la base DIOT.
 */
function impuestosLocales(doc: XmlNode): NonNullable<CanonicalCfdi['impuestos_locales_detalle']> & {
  totalTraslados: number;
  totalRetenciones: number;
} {
  const redondear = (n: number) => Math.round(n * 100) / 100;
  const detalle = (
    nodo: 'TrasladosLocales' | 'RetencionesLocales',
    atributoImpuesto: 'ImpLocTrasladado' | 'ImpLocRetenido',
    atributoTasa: 'TasadeTraslado' | 'TasadeRetencion'
  ) => {
    const nodos = doc.getElementsByTagNameNS(NS_IMPLOCAL, nodo);
    const filas: Array<{ impuesto: string; tasa: number | null; importe: number }> = [];
    for (let i = 0; i < nodos.length; i++) {
      const tasaTexto = attr(nodos[i], atributoTasa);
      filas.push({
        impuesto: (attr(nodos[i], atributoImpuesto) ?? '').trim().toUpperCase(),
        tasa: tasaTexto === undefined || tasaTexto === '' ? null : Number(tasaTexto),
        importe: redondear(num(nodos[i], 'Importe')),
      });
    }
    return filas;
  };
  const traslados = detalle('TrasladosLocales', 'ImpLocTrasladado', 'TasadeTraslado');
  const retenciones = detalle('RetencionesLocales', 'ImpLocRetenido', 'TasadeRetencion');
  const raiz = doc.getElementsByTagNameNS(NS_IMPLOCAL, 'ImpuestosLocales')[0];
  const declaradoTraslados = raiz ? attr(raiz, 'TotaldeTraslados') : undefined;
  const declaradoRetenciones = raiz ? attr(raiz, 'TotaldeRetenciones') : undefined;
  return {
    traslados,
    retenciones,
    totalTraslados:
      declaradoTraslados === undefined
        ? redondear(traslados.reduce((a, d) => a + d.importe, 0))
        : redondear(Number(declaradoTraslados) || 0),
    totalRetenciones:
      declaradoRetenciones === undefined
        ? redondear(retenciones.reduce((a, d) => a + d.importe, 0))
        : redondear(Number(declaradoRetenciones) || 0),
  };
}

/** Tipos de relación válidos del CFDI 4.0 (`TipoRelacion`). */
const TIPOS_RELACION = new Set(['01', '02', '03', '04', '05', '06', '07']);

/**
 * Extrae `CfdiRelacionados` del XML (N:M).
 *
 * POR QUÉ SE CAPTURA
 *
 * Sin esta relación una nota de crédito es un documento huérfano: la DIOT no puede netearla,
 * la conciliación no puede aplicar la devolución y el expediente fiscal queda incompleto.
 *
 * Se aceptan nodos con y sin prefijo de namespace y se deduplica por (tipo, UUID). Un
 * `TipoRelacion` fuera del catálogo 01–07 se ignora: la base tiene un CHECK que rechazaría el
 * lote completo por un dato inválido.
 */
function extraerRelaciones(doc: XmlNode, nsCfd: string): Array<{ uuid: string; tipoRelacion: string }> {
  const nodos = Array.from(doc.getElementsByTagNameNS(nsCfd,'CfdiRelacionados')).filter(n=>n.parentNode===doc);
  const relaciones: Array<{ uuid: string; tipoRelacion: string }> = [];
  const vistos = new Set<string>();

  for (let i = 0; i < nodos.length; i++) {
    const tipoRelacion = attr(nodos[i], 'TipoRelacion');
    if (!tipoRelacion || !TIPOS_RELACION.has(tipoRelacion)) continue;

    const hijos = Array.from(nodos[i].getElementsByTagNameNS(nsCfd,'CfdiRelacionado')).filter(n=>n.parentNode===nodos[i]);

    for (let j = 0; j < hijos.length; j++) {
      const uuidRelacionado = attr(hijos[j], 'UUID');
      if (!uuidRelacionado) continue;
      const uuid = uuidRelacionado.trim().toUpperCase();
      const clave = `${tipoRelacion}:${uuid}`;
      if (vistos.has(clave)) continue;
      vistos.add(clave);
      relaciones.push({ uuid, tipoRelacion });
    }
  }
  return relaciones;
}

export async function parseCFDI(xmlContent: string): Promise<CanonicalCfdi> {
  if (!xmlContent || !xmlContent.trim()) {
    throw new Error('El archivo XML está vacío.');
  }

  // QUITAR EL BOM (U+FEFF).
  //
  // Los XML descargados del SAT —y los exportados desde herramientas que los
  // reguardan— suelen empezar con BOM UTF-8 (`EF BB BF`). El parser XML rechaza
  // entonces el archivo con:
  //
  //   «processing instruction at position 1 is an xml declaration which is only
  //    at the start of the document»
  //
  // porque ve `<?xml` en la posición 1 y no en la 0. Medido con el lote real del
  // cliente: 181 de 184 archivos tenían BOM y 181 fallaban; los 3 sin BOM se
  // importaron. Correlación exacta.
  //
  // Se limpia aquí, en el único punto por el que pasan todos los XML (los que
  // vienen de un ZIP y los sueltos), en lugar de en cada llamador.
  const contenido = xmlContent.charCodeAt(0) === 0xfeff ? xmlContent.slice(1) : xmlContent;

  const errors: string[] = [];
  const parser = new DOMParser({
    onError: (_level: string, message: string) => {
      errors.push(message);
    },
  });

  const doc = parser.parseFromString(contenido, 'text/xml') as unknown as XmlNode;

  const comprobante4 = doc.getElementsByTagNameNS(NS_CFDI_4, 'Comprobante')[0];
  const comprobante3 = doc.getElementsByTagNameNS(NS_CFDI_3, 'Comprobante')[0];
  const comprobante = comprobante4 ?? comprobante3;

  if (!comprobante) {
    throw new Error('XML malformado: no se encontró el nodo Comprobante CFDI 3.3 ni 4.0.');
  }

  const version = attr(comprobante, 'Version') ?? (comprobante3 && !comprobante4 ? '3.3' : '4.0');
  if (version !== '4.0' && version !== '3.3') {
    throw new Error(
      `Sólo se soportan CFDI 3.3 y 4.0. Este archivo declara la versión ${version}.`
    );
  }
  const nsCfd = version === '3.3' ? NS_CFDI_3 : NS_CFDI_4;

  const emisor = doc.getElementsByTagNameNS(nsCfd, 'Emisor')[0];
  const receptor = doc.getElementsByTagNameNS(nsCfd, 'Receptor')[0];
  const timbre = doc.getElementsByTagNameNS('http://www.sat.gob.mx/TimbreFiscalDigital','TimbreFiscalDigital')[0];

  if (!emisor) throw new Error('El CFDI no tiene nodo Emisor.');
  if (!receptor) throw new Error('El CFDI no tiene nodo Receptor.');
  if (!timbre) {
    throw new Error(
      'El CFDI no tiene TimbreFiscalDigital: es un comprobante sin timbrar o el XML está incompleto.'
    );
  }

  const uuid = attr(timbre, 'UUID');
  if (!uuid) {
    throw new Error('El TimbreFiscalDigital no tiene UUID.');
  }

  const issueDate = attr(comprobante, 'Fecha');
  if (!issueDate) {
    throw new Error('El Comprobante no tiene atributo Fecha.');
  }

  // Impuestos: se acota la búsqueda a los nodos Traslado/Retencion del CFDI.
  const traslados = doc.getElementsByTagNameNS(nsCfd,'Traslado');
  const retenciones = doc.getElementsByTagNameNS(nsCfd,'Retencion');

  const cfdiType = (attr(comprobante, 'TipoDeComprobante') ?? 'I') as CanonicalCfdi['cfdi_type'];
  const metodoPago = attr(comprobante, 'MetodoPago');
  const xmlHash = await calculateSha256(xmlContent);

  // ---------------------------------------------------------------------
  // CONCEPTOS
  //
  // Se extraen porque las VALIDACIONES FISCALES necesitan distinguir SERVICIO de
  // MERCANCÍA dentro de la misma factura. Ejemplo real del cliente: una factura de
  // persona física con 3 conceptos, donde sólo uno es «SERVICIO» y los otros son
  // refacciones. La retención aplica sólo a la parte de servicio, y con los totales
  // agregados del documento es imposible saberlo.
  //
  // Cada concepto lleva su propio IVA (el de su `Traslado` de impuesto 002), que es
  // lo que permite calcular la retención sobre la porción correcta.
  // ---------------------------------------------------------------------
  const conceptos: CanonicalCfdi['conceptos'] = [];
  const nodosConcepto = doc.getElementsByTagNameNS(nsCfd,'Concepto');
  for (let i = 0; i < nodosConcepto.length; i++) {
    const nodo = nodosConcepto[i];
    const clave = attr(nodo, 'ClaveProdServ') ?? '';
    if (!clave) continue;
    // IVA del concepto: sus propios Traslado/002 (no el resumen del documento).
    let ivaConcepto = 0;
    const trasladosConcepto = nodo.getElementsByTagNameNS(nsCfd,'Traslado');
    for (let j = 0; j < trasladosConcepto.length; j++) {
      const tr = trasladosConcepto[j];
      if (tr.getAttribute('Impuesto') === '002') ivaConcepto += num(tr, 'Importe');
    }
    conceptos.push({
      clave_prodserv: clave,
      descripcion: attr(nodo, 'Descripcion') ?? '',
      importe: num(nodo, 'Importe'),
      iva_importe: ivaConcepto,
      clave_unidad: attr(nodo, 'ClaveUnidad') ?? undefined,
      // B3: señales reales para clasificar (gasto vs activo fijo).
      cantidad: (() => { const v = attr(nodo, 'Cantidad'); return v === null ? undefined : num(nodo, 'Cantidad'); })(),
      valor_unitario: (() => { const v = attr(nodo, 'ValorUnitario'); return v === null ? undefined : num(nodo, 'ValorUnitario'); })(),
      objeto_imp: attr(nodo, 'ObjetoImp') ?? undefined,
    });
  }

  const locales = impuestosLocales(doc);

  return {
    uuid: uuid.toUpperCase(),
    cfdi_type: cfdiType,
    version,
    series: attr(comprobante, 'Serie'),
    folio: attr(comprobante, 'Folio'),
    issuer_rfc: attr(emisor, 'Rfc') ?? '',
    issuer_name: attr(emisor, 'Nombre') ?? '',
    issuer_tax_regime: attr(emisor, 'RegimenFiscal'),
    receiver_rfc: attr(receptor, 'Rfc') ?? '',
    receiver_name: attr(receptor, 'Nombre') ?? '',
    receiver_tax_regime: attr(receptor, 'RegimenFiscalReceptor'),
    receiver_uso_cfdi: attr(receptor, 'UsoCFDI'),
    // CP del domicilio fiscal del receptor: obligatorio en CFDI 4.0. Es sólo el
    // código postal; la dirección completa no viaja en el CFDI.
    receiver_domicilio_cp: attr(receptor, 'DomicilioFiscalReceptor'),
    issue_date: issueDate,
    stamp_date: attr(timbre, 'FechaTimbrado'),
    subtotal_amount: num(comprobante, 'SubTotal'),
    discount_amount: num(comprobante, 'Descuento'),
    iva_amount: taxAmount(traslados, '002'),
    ieps_amount: taxAmount(traslados, '003'),
    iva_base: taxBaseAmount(traslados, '002'),
    ret_isr: taxAmount(retenciones, '001'),
    ret_iva: taxAmount(retenciones, '002'),
    impuestos_locales_trasladados: locales.totalTraslados,
    impuestos_locales_retenidos: locales.totalRetenciones,
    impuestos_locales_detalle: { traslados: locales.traslados, retenciones: locales.retenciones },
    total_amount: num(comprobante, 'Total'),
    // MetodoPago sólo aplica a comprobantes I/E; en 'P' (pago) no existe.
    payment_method: metodoPago === 'PUE' || metodoPago === 'PPD' ? metodoPago : undefined,
    payment_form: attr(comprobante, 'FormaPago'),
    informacion_global: (()=>{const nodes=doc.getElementsByTagNameNS(nsCfd,'InformacionGlobal');const node=Array.from(nodes).find(n=>n.parentNode===comprobante);return node?{periodicidad:node.getAttribute('Periodicidad')??'',meses:node.getAttribute('Meses')??'',anio:node.getAttribute('Año')??''}:null;})(),
    currency: attr(comprobante, 'Moneda') ?? 'MXN',
    exchange_rate: num(comprobante, 'TipoCambio') || 1,
    exportacion: attr(comprobante, 'Exportacion') ?? '01',
    lugar_expedicion: attr(comprobante, 'LugarExpedicion'),
    sello_cfd: attr(comprobante, 'Sello'),
    sello_sat: attr(timbre, 'SelloSAT'),
    tfd_version: attr(timbre, 'Version'),
    rfc_prov_certif: attr(timbre, 'RfcProvCertif'),
    no_certificado_emisor: attr(comprobante, 'NoCertificado'),
    no_certificado_sat: attr(timbre, 'NoCertificadoSAT'),
    conceptos,
    relaciones: extraerRelaciones(comprobante, nsCfd),
    invoice_presentation_v1: (()=>{try{return parseInvoicePaperXml(xmlContent);}catch{return undefined;}})(),
    raw_xml: xmlContent,
    xml_hash: xmlHash,
  };
}
