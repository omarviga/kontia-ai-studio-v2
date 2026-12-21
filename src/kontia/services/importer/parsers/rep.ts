// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Parser de Complemento de Pago (REP, CFDI tipo 'P')
 * ---------------------------------------------------------------------------
 * POR QUÉ EXISTE UN PARSER APARTE
 *
 * `parseCFDI` lee el comprobante: emisor, receptor, totales, conceptos. Un Complemento
 * de Pago tiene todo eso vacío o en cero y su sustancia vive en
 * `Comprobante/Complemento/Pagos/Pago/DoctoRelacionado`. Reutilizar `parseCFDI` para
 * extraerlo obligaría a llenar `CanonicalCfdi` con campos que no aplican.
 *
 * Así que el XML pasa por los DOS parsers: `parseCFDI` guarda el comprobante 'P' en
 * `cfdi_documents` (es un CFDI válido) y este parser extrae la aplicación de pagos.
 *
 * MODELO DE PARCIALIDADES
 *
 * Cada `DoctoRelacionado` dice a qué factura se aplica el pago y cómo queda el saldo:
 *
 *   ImpSaldoAnt      lo que se debía antes de este pago
 *   ImpPagado        lo que se paga ahora
 *   ImpSaldoInsoluto lo que queda debiendo
 *
 * `NumParcialidad` es el número de exhibición (1 = primer pago). Sin esto, tres pagos
 * de una factura PPD se leen como tres cobros independientes.
 *
 * COMPATIBILIDAD
 *
 * Se aceptan los namespaces `pago20` (REP 2.0, el vigente) y `pago10` (1.0). Se navega
 * por nombre local sin depender del prefijo, igual que el parser de CFDI.
 */
import { DOMParser } from '@xmldom/xmldom';
import type {
  CanonicalRep,
  DoctoRelacionadoRep,
  ImpuestoRep,
  PagoRep,
} from '@/kontia/types/importer';
import { calculateSha256 } from '@/kontia/services/normalization';

interface XmlNode {
  getAttribute(name: string): string | null;
  getElementsByTagName(name: string): ArrayLike<XmlNode>;
  textContent?: string | null;
  parentNode?: XmlNode | null;
  nodeName?: string;
  /** `@xmldom` lo expone; se declara opcional porque el tipo mínimo no lo trae. */
  childNodes?: ArrayLike<XmlNode>;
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

/** Nombre local del nodo, sin prefijo de namespace. */
function local(node: XmlNode): string {
  return (node.nodeName ?? '').replace(/^.*:/, '');
}

/** Busca descendientes por nombre local, sin importar el prefijo. */
function descendientes(raiz: XmlNode, nombre: string): XmlNode[] {
  const encontrados: XmlNode[] = [];
  const pila: XmlNode[] = [raiz];
  while (pila.length > 0) {
    const actual = pila.pop()!;
    const lista = actual.childNodes ?? [];
    for (let i = 0; i < lista.length; i++) {
      const hijo = lista[i];
      if (!hijo || typeof hijo.nodeName !== 'string') continue;
      if (local(hijo) === nombre) encontrados.push(hijo);
      pila.push(hijo);
    }
  }
  return encontrados;
}

/**
 * Extrae los impuestos de un nodo (`RetencionesDR`, `TrasladosDR`, `RetencionesP`
 * o `TrasladosP`). Se buscan por nombre local para aceptar pago10 y pago20.
 */
function impuestosDe(raiz: XmlNode, nombresNodo: string[]): ImpuestoRep[] {
  const encontrados: ImpuestoRep[] = [];
  for (const nombre of nombresNodo) {
    for (const nodo of descendientes(raiz, nombre)) {
      encontrados.push({
        base: num(nodo, 'Base'),
        impuesto: (attr(nodo, 'Impuesto') ?? '').trim(),
        tipo_factor: attr(nodo, 'TipoFactor'),
        tasa_o_cuota: attr(nodo, 'TasaOCuota') ? num(nodo, 'TasaOCuota') : undefined,
        importe: num(nodo, 'Importe'),
      });
    }
  }
  return encontrados;
}

/**
 * ¿El XML es un Complemento de Pago?
 *
 * Se comprueba tanto `TipoDeComprobante="P"` como la presencia del nodo `Pagos`, porque
 * hay emisores que timbran el complemento con el tipo en minúscula o con espacios.
 */
export function esComplementoDePago(xmlContent: string): boolean {
  const contenido = xmlContent.charCodeAt(0) === 0xfeff ? xmlContent.slice(1) : xmlContent;
  const parser = new DOMParser();
  const doc = parser.parseFromString(contenido, 'text/xml') as unknown as XmlNode;
  const comprobante =
    doc.getElementsByTagName('cfdi:Comprobante')[0] ?? doc.getElementsByTagName('Comprobante')[0];
  if (!comprobante) return false;
  const tipo = (attr(comprobante, 'TipoDeComprobante') ?? '').trim().toUpperCase();
  if (tipo === 'P') return true;
  return descendientes(comprobante, 'Pagos').length > 0;
}

/** Extrae la aplicación de pagos de un XML de Complemento de Pago. */
export async function parseREP(xmlContent: string): Promise<CanonicalRep> {
  if (!xmlContent || !xmlContent.trim()) {
    throw new Error('El archivo XML está vacío.');
  }
  const contenido = xmlContent.charCodeAt(0) === 0xfeff ? xmlContent.slice(1) : xmlContent;

  const errors: string[] = [];
  const parser = new DOMParser({
    onError: (_level: string, message: string) => {
      errors.push(message);
    },
  });
  const doc = parser.parseFromString(contenido, 'text/xml') as unknown as XmlNode;

  const comprobante =
    doc.getElementsByTagName('cfdi:Comprobante')[0] ?? doc.getElementsByTagName('Comprobante')[0];
  if (!comprobante) {
    throw new Error('XML malformado: no se encontró el nodo Comprobante.');
  }

  const tipo = (attr(comprobante, 'TipoDeComprobante') ?? '').trim().toUpperCase();
  const pagos0 = descendientes(comprobante, 'Pagos');
  if (tipo !== 'P' && pagos0.length === 0) {
    throw new Error(
      `El XML no es un Complemento de Pago: TipoDeComprobante="${tipo || '(vacío)'}" y no tiene nodo Pagos.`
    );
  }

  const timbre =
    doc.getElementsByTagName('tfd:TimbreFiscalDigital')[0] ??
    doc.getElementsByTagName('TimbreFiscalDigital')[0];
  if (!timbre) {
    throw new Error(
      'El Complemento de Pago no tiene TimbreFiscalDigital: es un comprobante sin timbrar o el XML está incompleto.'
    );
  }
  const uuid = attr(timbre, 'UUID');
  if (!uuid) throw new Error('El TimbreFiscalDigital no tiene UUID.');

  const emisor =
    doc.getElementsByTagName('cfdi:Emisor')[0] ?? doc.getElementsByTagName('Emisor')[0];
  const receptor =
    doc.getElementsByTagName('cfdi:Receptor')[0] ?? doc.getElementsByTagName('Receptor')[0];
  if (!emisor) throw new Error('El Complemento de Pago no tiene nodo Emisor.');
  if (!receptor) throw new Error('El Complemento de Pago no tiene nodo Receptor.');

  const nodoPagos = pagos0[0];
  // Versión del complemento: el atributo del nodo Pagos, o el namespace.
  const versionRep =
    attr(nodoPagos, 'Version') ?? (nodoPagos.nodeName?.startsWith('pago10') ? '1.0' : '2.0');

  const nodosPago = descendientes(nodoPagos, 'Pago');
  if (nodosPago.length === 0) {
    throw new Error('El Complemento de Pago no contiene ningún nodo Pago.');
  }

  const pagos: PagoRep[] = nodosPago.map((nodoPago) => {
    const doctos: DoctoRelacionadoRep[] = descendientes(nodoPago, 'DoctoRelacionado').map((d) => ({
      id_documento: (attr(d, 'IdDocumento') ?? '').toUpperCase(),
      serie: attr(d, 'Serie'),
      folio: attr(d, 'Folio'),
      moneda_dr: attr(d, 'MonedaDR') ?? 'MXN',
      equivalencia_dr: attr(d, 'EquivalenciaDR') ? num(d, 'EquivalenciaDR') : undefined,
      num_parcialidad: num(d, 'NumParcialidad'),
      imp_saldo_ant: num(d, 'ImpSaldoAnt'),
      imp_pagado: num(d, 'ImpPagado'),
      imp_saldo_insoluto: num(d, 'ImpSaldoInsoluto'),
      objeto_imp_dr: attr(d, 'ObjetoImpDR'),
      retenciones: impuestosDe(d, ['RetencionDR']),
      traslados: impuestosDe(d, ['TrasladoDR']),
    }));

    return {
      fecha_pago: attr(nodoPago, 'FechaPago') ?? '',
      forma_pago: attr(nodoPago, 'FormaDePagoP') ?? '',
      monto: num(nodoPago, 'Monto'),
      moneda: attr(nodoPago, 'MonedaP') ?? 'MXN',
      tipo_cambio: num(nodoPago, 'TipoCambioP') || 1,
      num_operacion: attr(nodoPago, 'NumOperacion'),
      rfc_emisor_cta_ord: attr(nodoPago, 'RfcEmisorCtaOrd'),
      nombre_banco_ord: attr(nodoPago, 'NomBancoOrdExt'),
      cta_ordenante: attr(nodoPago, 'CtaOrdenante'),
      rfc_emisor_cta_ben: attr(nodoPago, 'RfcEmisorCtaBen'),
      nombre_banco_ben: attr(nodoPago, 'NomBancoBen') ?? undefined,
      cta_beneficiaria: attr(nodoPago, 'CtaBeneficiaria'),
      tipo_cadena_pago: attr(nodoPago, 'TipoCadenaPago'),
      retenciones: impuestosDe(nodoPago, ['RetencionP']),
      traslados: impuestosDe(nodoPago, ['TrasladoP']),
      impuestos_capturados: true,
      doctos,
    };
  });

  if (pagos.every((p) => p.doctos.length === 0)) {
    throw new Error('El Complemento de Pago no relaciona ningún DoctoRelacionado.');
  }

  return {
    uuid: uuid.toUpperCase(),
    version_reP: versionRep,
    issuer_rfc: (attr(emisor, 'Rfc') ?? '').toUpperCase(),
    issuer_name: attr(emisor, 'Nombre') ?? '',
    receiver_rfc: (attr(receptor, 'Rfc') ?? '').toUpperCase(),
    receiver_name: attr(receptor, 'Nombre') ?? '',
    pagos,
    raw_xml: xmlContent,
    xml_hash: await calculateSha256(xmlContent),
  };
}
