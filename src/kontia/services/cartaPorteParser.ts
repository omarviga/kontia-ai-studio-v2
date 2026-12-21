/**
 * KONTIA — Carta Porte 3.1: parseo puro del XML del CFDI
 * ---------------------------------------------------------------------------
 * Sólo rastreo y validación de CFDI ya importados: NO timbra, NO presenta
 * nada al SAT y NO genera complementos (ADR-001).
 *
 * El complemento se busca POR NAMESPACE URI
 * (`http://www.sat.gob.mx/CartaPorte31`), nunca por prefijo: el prefijo
 * habitual es `cartaporte31`, pero un emisor puede usar otro y el XML sigue
 * siendo el mismo complemento. Ruta:
 * `cfdi:Comprobante / cfdi:Complemento / cartaporte31:CartaPorte`.
 *
 * Patrón tomado de `src/services/importer/parsers/cfdi.ts` (DOMParser de
 * `@xmldom/xmldom`, portable navegador/Node) y de `invoicePaper.ts`
 * (rechaza XML > 8 MB y DTD/ENTITY; quita el BOM).
 *
 * El parseo NO valida: sólo extrae. La validación V1–V30 vive en
 * `cartaPorteValidacion.ts` y es testeable sin base de datos.
 */
import { DOMParser } from '@xmldom/xmldom';

export const NS_CFDI = 'http://www.sat.gob.mx/cfd/4';
export const NS_CARTA_PORTE = 'http://www.sat.gob.mx/CartaPorte31';

const MAX_XML_BYTES = 8 * 1024 * 1024;

/** Atributo opcional: '' o ausente → undefined. */
function attr(node: any, nombre: string): string | undefined {
  const v = node?.getAttribute?.(nombre);
  return typeof v === 'string' && v !== '' ? v : undefined;
}

/** Número opcional: ausente o no numérico → null (nunca NaN). */
function numAttr(node: any, nombre: string): number | null {
  const v = attr(node, nombre);
  if (v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Hijos elemento con ese namespace y nombre local (sin depender del prefijo). */
function hijos(node: any, ns: string, local: string): any[] {
  if (!node?.childNodes) return [];
  return Array.from(node.childNodes).filter(
    (n: any) => n?.nodeType === 1 && n.localName === local && n.namespaceURI === ns,
  );
}

function primero(node: any, ns: string, local: string): any | null {
  return hijos(node, ns, local)[0] ?? null;
}

export interface ComprobanteResumen {
  version: string | undefined;
  tipoDeComprobante: string | undefined;
  fecha: string | undefined;
  subtotal: number | null;
  total: number | null;
  moneda: string | undefined;
  formaPago: string | undefined;
  metodoPago: string | undefined;
  emisorRfc: string | undefined;
  receptorRfc: string | undefined;
  receptorUsoCfdi: string | undefined;
  tieneImpuestos: boolean;
  /** ClaveProdServ de cada concepto (para V27, tipo I). */
  clavesProdServConceptos: string[];
}

export interface UbicacionParseada {
  tipoUbicacion: string | undefined;
  idUbicacion: string | undefined;
  rfcRemitenteDestinatario: string | undefined;
  fechaHoraSalidaLlegada: string | undefined;
  distanciaRecorrida: number | null;
  domicilio: { estado: string | undefined; pais: string | undefined; codigoPostal: string | undefined } | null;
}

export interface CantidadTransportaParseada {
  cantidad: number | null;
  idOrigen: string | undefined;
  idDestino: string | undefined;
}

export interface MercanciaParseada {
  bienesTransp: string | undefined;
  descripcion: string | undefined;
  cantidad: number | null;
  claveUnidad: string | undefined;
  pesoEnKg: number | null;
  materialPeligroso: string | undefined;
  cveMaterialPeligroso: string | undefined;
  embalaje: string | undefined;
  valorMercancia: number | null;
  moneda: string | undefined;
  cantidadesTransporta: CantidadTransportaParseada[];
}

export interface RemolqueParseado {
  subTipoRem: string | undefined;
  placa: string | undefined;
}

export interface AutotransporteParseado {
  permSCT: string | undefined;
  numPermisoSCT: string | undefined;
  configVehicular: string | undefined;
  pesoBrutoVehicular: number | null;
  placaVM: string | undefined;
  anioModeloVM: string | undefined;
  aseguraRespCivil: string | undefined;
  polizaRespCivil: string | undefined;
  aseguraMedAmbiente: string | undefined;
  polizaMedAmbiente: string | undefined;
  remolques: RemolqueParseado[];
}

export interface TransporteMaritimoParseado {
  permSCT: string | undefined;
  numPermisoSCT: string | undefined;
  tipoEmbarcacion: string | undefined;
  matricula: string | undefined;
  numeroOMI: string | undefined;
  nacionalidadEmbarc: string | undefined;
  unidadesDeArqBruto: string | undefined;
  tipoCarga: string | undefined;
  nombreAgenteNaviero: string | undefined;
  numAutorizacionNaviero: string | undefined;
}

export interface TransporteAereoParseado {
  permSCT: string | undefined;
  numPermisoSCT: string | undefined;
  numeroGuia: string | undefined;
  codigoTransportista: string | undefined;
}

export interface TransporteFerroviarioParseado {
  tipoDeServicio: string | undefined;
  tipoDeTrafico: string | undefined;
  tieneDerechosDePaso: boolean;
  numCarros: number;
}

export type MedioParseado =
  | { tipo: 'Autotransporte'; datos: AutotransporteParseado }
  | { tipo: 'Maritimo'; datos: TransporteMaritimoParseado }
  | { tipo: 'Aereo'; datos: TransporteAereoParseado }
  | { tipo: 'Ferroviario'; datos: TransporteFerroviarioParseado };

export interface FiguraParseada {
  tipoFigura: string | undefined;
  rfcFigura: string | undefined;
  numLicencia: string | undefined;
  nombreFigura: string | undefined;
  partesTransporte: string[];
}

export interface CartaPorteParseada {
  version: string | undefined;
  idccp: string | undefined;
  transpInternac: string | undefined;
  entradaSalidaMerc: string | undefined;
  paisOrigenDestino: string | undefined;
  viaEntradaSalida: string | undefined;
  regimenesAduaneros: string[];
  totalDistRec: number | null;
  ubicaciones: UbicacionParseada[];
  pesoBrutoTotal: number | null;
  unidadPeso: string | undefined;
  numTotalMercancias: number | null;
  mercancias: MercanciaParseada[];
  medios: MedioParseado[];
  figuras: FiguraParseada[];
}

export interface ParseoCartaPorte {
  comprobante: ComprobanteResumen;
  /** null cuando el CFDI no trae el complemento (estado sin_complemento). */
  cartaPorte: CartaPorteParseada | null;
  /** Nº de nodos CartaPorte en el documento (V1: debe ser ≤ 1). */
  nodosCartaPorte: number;
}

function parsearUbicacion(nodo: any): UbicacionParseada {
  const dom = primero(nodo, NS_CARTA_PORTE, 'Domicilio');
  return {
    tipoUbicacion: attr(nodo, 'TipoUbicacion'),
    idUbicacion: attr(nodo, 'IDUbicacion'),
    rfcRemitenteDestinatario: attr(nodo, 'RFCRemitenteDestinatario'),
    fechaHoraSalidaLlegada: attr(nodo, 'FechaHoraSalidaLlegada'),
    distanciaRecorrida: numAttr(nodo, 'DistanciaRecorrida'),
    domicilio: dom
      ? {
          estado: attr(dom, 'Estado'),
          pais: attr(dom, 'Pais'),
          codigoPostal: attr(dom, 'CodigoPostal'),
        }
      : null,
  };
}

function parsearMercancia(nodo: any): MercanciaParseada {
  return {
    bienesTransp: attr(nodo, 'BienesTransp'),
    descripcion: attr(nodo, 'Descripcion'),
    cantidad: numAttr(nodo, 'Cantidad'),
    claveUnidad: attr(nodo, 'ClaveUnidad'),
    pesoEnKg: numAttr(nodo, 'PesoEnKg'),
    materialPeligroso: attr(nodo, 'MaterialPeligroso'),
    cveMaterialPeligroso: attr(nodo, 'CveMaterialPeligroso'),
    embalaje: attr(nodo, 'Embalaje'),
    valorMercancia: numAttr(nodo, 'ValorMercancia'),
    moneda: attr(nodo, 'Moneda'),
    cantidadesTransporta: hijos(nodo, NS_CARTA_PORTE, 'CantidadTransporta').map((c) => ({
      cantidad: numAttr(c, 'Cantidad'),
      idOrigen: attr(c, 'IDOrigen'),
      idDestino: attr(c, 'IDDestino'),
    })),
  };
}

function parsearAutotransporte(nodo: any): AutotransporteParseado {
  const ident = primero(nodo, NS_CARTA_PORTE, 'IdentificacionVehicular');
  const seguros = primero(nodo, NS_CARTA_PORTE, 'Seguros');
  const remolques = primero(nodo, NS_CARTA_PORTE, 'Remolques');
  return {
    permSCT: attr(nodo, 'PermSCT'),
    numPermisoSCT: attr(nodo, 'NumPermisoSCT'),
    configVehicular: ident ? attr(ident, 'ConfigVehicular') : undefined,
    pesoBrutoVehicular: ident ? numAttr(ident, 'PesoBrutoVehicular') : null,
    placaVM: ident ? attr(ident, 'PlacaVM') : undefined,
    anioModeloVM: ident ? attr(ident, 'AnioModeloVM') : undefined,
    aseguraRespCivil: seguros ? attr(seguros, 'AseguraRespCivil') : undefined,
    polizaRespCivil: seguros ? attr(seguros, 'PolizaRespCivil') : undefined,
    aseguraMedAmbiente: seguros ? attr(seguros, 'AseguraMedAmbiente') : undefined,
    polizaMedAmbiente: seguros ? attr(seguros, 'PolizaMedAmbiente') : undefined,
    remolques: remolques
      ? hijos(remolques, NS_CARTA_PORTE, 'Remolque').map((r) => ({
          subTipoRem: attr(r, 'SubTipoRem'),
          placa: attr(r, 'Placa'),
        }))
      : [],
  };
}

function parsearCartaPorte(nodo: any): CartaPorteParseada {
  const ubicacionesNodo = primero(nodo, NS_CARTA_PORTE, 'Ubicaciones');
  const mercanciasNodo = primero(nodo, NS_CARTA_PORTE, 'Mercancias');
  const figuraNodo = primero(nodo, NS_CARTA_PORTE, 'FiguraTransporte');

  const medios: MedioParseado[] = [];
  if (mercanciasNodo) {
    const auto = primero(mercanciasNodo, NS_CARTA_PORTE, 'Autotransporte');
    if (auto) medios.push({ tipo: 'Autotransporte', datos: parsearAutotransporte(auto) });
    const mar = primero(mercanciasNodo, NS_CARTA_PORTE, 'TransporteMaritimo');
    if (mar) {
      medios.push({
        tipo: 'Maritimo',
        datos: {
          permSCT: attr(mar, 'PermSCT'),
          numPermisoSCT: attr(mar, 'NumPermisoSCT'),
          tipoEmbarcacion: attr(mar, 'TipoEmbarcacion'),
          matricula: attr(mar, 'Matricula'),
          numeroOMI: attr(mar, 'NumeroOMI'),
          nacionalidadEmbarc: attr(mar, 'NacionalidadEmbarc'),
          unidadesDeArqBruto: attr(mar, 'UnidadesDeArqBruto'),
          tipoCarga: attr(mar, 'TipoCarga'),
          nombreAgenteNaviero: attr(mar, 'NombreAgenteNaviero'),
          numAutorizacionNaviero: attr(mar, 'NumAutorizacionNaviero'),
        },
      });
    }
    const aer = primero(mercanciasNodo, NS_CARTA_PORTE, 'TransporteAereo');
    if (aer) {
      medios.push({
        tipo: 'Aereo',
        datos: {
          permSCT: attr(aer, 'PermSCT'),
          numPermisoSCT: attr(aer, 'NumPermisoSCT'),
          numeroGuia: attr(aer, 'NumeroGuia'),
          codigoTransportista: attr(aer, 'CodigoTransportista'),
        },
      });
    }
    const fer = primero(mercanciasNodo, NS_CARTA_PORTE, 'TransporteFerroviario');
    if (fer) {
      medios.push({
        tipo: 'Ferroviario',
        datos: {
          tipoDeServicio: attr(fer, 'TipoDeServicio'),
          tipoDeTrafico: attr(fer, 'TipoDeTrafico'),
          tieneDerechosDePaso: primero(fer, NS_CARTA_PORTE, 'DerechosDePaso') !== null,
          numCarros: hijos(fer, NS_CARTA_PORTE, 'Carro').length,
        },
      });
    }
  }

  const regimenes = primero(nodo, NS_CARTA_PORTE, 'RegimenesAduaneros');

  return {
    version: attr(nodo, 'Version'),
    idccp: attr(nodo, 'IdCCP'),
    transpInternac: attr(nodo, 'TranspInternac'),
    entradaSalidaMerc: attr(nodo, 'EntradaSalidaMerc'),
    paisOrigenDestino: attr(nodo, 'PaisOrigenDestino'),
    viaEntradaSalida: attr(nodo, 'ViaEntradaSalida'),
    regimenesAduaneros: regimenes
      ? hijos(regimenes, NS_CARTA_PORTE, 'RegimenAduaneroCCP').map((r) => attr(r, 'Regimen') ?? '')
      : [],
    totalDistRec: numAttr(nodo, 'TotalDistRec'),
    ubicaciones: ubicacionesNodo
      ? hijos(ubicacionesNodo, NS_CARTA_PORTE, 'Ubicacion').map(parsearUbicacion)
      : [],
    pesoBrutoTotal: mercanciasNodo ? numAttr(mercanciasNodo, 'PesoBrutoTotal') : null,
    unidadPeso: mercanciasNodo ? attr(mercanciasNodo, 'UnidadPeso') : undefined,
    numTotalMercancias: mercanciasNodo ? numAttr(mercanciasNodo, 'NumTotalMercancias') : null,
    mercancias: mercanciasNodo
      ? hijos(mercanciasNodo, NS_CARTA_PORTE, 'Mercancia').map(parsearMercancia)
      : [],
    medios,
    figuras: figuraNodo
      ? hijos(figuraNodo, NS_CARTA_PORTE, 'TiposFigura').map((f) => {
          const partes = primero(f, NS_CARTA_PORTE, 'PartesTransporte');
          return {
            tipoFigura: attr(f, 'TipoFigura'),
            rfcFigura: attr(f, 'RFCFigura'),
            numLicencia: attr(f, 'NumLicencia'),
            nombreFigura: attr(f, 'NombreFigura'),
            partesTransporte: partes
              ? hijos(partes, NS_CARTA_PORTE, 'ParteTransporte').map((p) => attr(p, 'ParteTransporte') ?? '')
              : [],
          };
        })
      : [],
  };
}

/**
 * Parsea un XML de CFDI y extrae el resumen del comprobante y, si existe, el
 * complemento Carta Porte 3.1. Lanza si el XML no es un CFDI 4.0 bien formado.
 */
export function parseCartaPorteXml(xml: string): ParseoCartaPorte {
  if (typeof xml !== 'string' || !xml.trim()) throw new Error('El archivo XML está vacío.');
  if (xml.length > MAX_XML_BYTES || /<!DOCTYPE|<!ENTITY/i.test(xml)) {
    throw new Error('XML demasiado grande o con DTD/entidades no admitidas');
  }
  const errores: string[] = [];
  const dom = new DOMParser({
    onError: (_level: string, message: string) => {
      errores.push(message);
    },
  }).parseFromString(xml.replace(/^\uFEFF/, ''), 'text/xml') as any;
  const root = dom.documentElement;
  if (errores.length || !root || root.localName !== 'Comprobante' || root.namespaceURI !== NS_CFDI) {
    throw new Error('Se requiere XML CFDI 4.0 bien formado');
  }

  const emisor = primero(root, NS_CFDI, 'Emisor');
  const receptor = primero(root, NS_CFDI, 'Receptor');
  const impuestos = primero(root, NS_CFDI, 'Impuestos');
  const tieneImpuestos =
    impuestos !== null &&
    (hijos(impuestos, NS_CFDI, 'Traslados').length > 0 || hijos(impuestos, NS_CFDI, 'Retenciones').length > 0);

  const comprobante: ComprobanteResumen = {
    version: attr(root, 'Version'),
    tipoDeComprobante: attr(root, 'TipoDeComprobante'),
    fecha: attr(root, 'Fecha'),
    subtotal: numAttr(root, 'SubTotal'),
    total: numAttr(root, 'Total'),
    moneda: attr(root, 'Moneda'),
    formaPago: attr(root, 'FormaPago'),
    metodoPago: attr(root, 'MetodoPago'),
    emisorRfc: emisor ? attr(emisor, 'Rfc') : undefined,
    receptorRfc: receptor ? attr(receptor, 'Rfc') : undefined,
    receptorUsoCfdi: receptor ? attr(receptor, 'UsoCFDI') : undefined,
    tieneImpuestos,
    clavesProdServConceptos: hijos(primero(root, NS_CFDI, 'Conceptos'), NS_CFDI, 'Concepto')
      .map((c) => attr(c, 'ClaveProdServ') ?? '')
      .filter((c) => c !== ''),
  };

  // Búsqueda por namespace URI en todo el documento: el prefijo puede variar.
  const nodos = Array.from(
    (dom.getElementsByTagNameNS as unknown as (ns: string, local: string) => ArrayLike<any>)(
      NS_CARTA_PORTE,
      'CartaPorte',
    ),
  );
  return {
    comprobante,
    cartaPorte: nodos.length > 0 ? parsearCartaPorte(nodos[0]) : null,
    nodosCartaPorte: nodos.length,
  };
}
