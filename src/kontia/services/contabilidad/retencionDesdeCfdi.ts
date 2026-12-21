/**
 * KONTIA — Adaptador CFDI → entrada del motor de retenciones
 * ---------------------------------------------------------------------------
 * PURO. Convierte un `CfdiUnificado` en el `CfdiRetencionPeriodo` que espera
 * `retencionesService.evaluarRetencionesDocumento`.
 *
 * CORRECCIÓN 2026-12-13: la naturaleza que alimenta al motor viene de un
 * SUBTIPO CONFIRMADO (sat_clave_clasificacion, cfdi_conceptos o override del
 * contador). Ya NO se deriva del segmento del ClaveProdServ: una señal de
 * segmento no puede afirmar una retención fiscal.
 *
 * El método de pago se propaga para que PPD se trate como diferido al REP y no
 * como faltante en la factura.
 */
import type { CfdiUnificado } from '@/kontia/services/contabilidad/adaptadorCfdi';
import type {
  CfdiRetencionPeriodo,
  ConceptoRetencionPeriodo,
} from '@/kontia/services/retencionesService';
import type { Naturaleza } from '@/kontia/services/clasificacionFiscal';
import type { SubtipoConcepto } from './naturalezaConcepto';

const centavos = (monto: number): number => Math.round((Number(monto) || 0) * 100);

/** El motor solo entiende bien/servicio; el subtipo se traduce con cuidado. */
function naturalezaDesdeSubtipo(subtipo: SubtipoConcepto): Naturaleza {
  switch (subtipo) {
    case 'bien': return 'bien';
    // Un servicio (profesional, comercial, arrendamiento, autotransporte) sí es
    // `servicio` para el motor; el subtipo se propaga aparte para que una regla
    // `profesional` no atrape `comercial`.
    case 'profesional':
    case 'arrendamiento':
    case 'autotransporte':
    case 'comercial':
      return 'servicio';
    default:
      return 'indeterminado';
  }
}

export interface OpcionesAdaptadorRetencion {
  /** Régimen fiscal del emisor (de `cfdi_documents.issuer_tax_regime`). */
  emisorRegimen?: string | null;
  /**
   * Subtipo CONFIRMADO por número de concepto: de `sat_clave_clasificacion`,
   * de `cfdi_conceptos.naturaleza_confirmada` o del override del contador.
   * Si falta, el concepto queda `indeterminado` y NO puede generar faltante.
   */
  subtipoPorConcepto?: Record<number, SubtipoConcepto>;
  /** Fuente del subtipo, para mostrarla en la UI («origen visible»). */
  origenSubtipo?: 'catalogo' | 'confirmada' | 'override' | null;
}

export interface AdaptadorConOrigen {
  documento: CfdiRetencionPeriodo;
  origenSubtipo: 'catalogo' | 'confirmada' | 'override' | null;
  /** Conceptos sin subtipo confirmado: la UI debe pedir al contador. */
  conceptosSinConfirmar: number[];
}

/**
 * Construye la entrada del motor.
 * `estatusSat` usa 'vigente' cuando el CFDI no está cancelado.
 */
export function aCfdiRetencion(
  cfdi: CfdiUnificado,
  opciones: OpcionesAdaptadorRetencion = {},
): CfdiRetencionPeriodo {
  const conceptos: ConceptoRetencionPeriodo[] = cfdi.conceptos.map((c, i) => {
    const numero = i + 1;
    const subtipo = opciones.subtipoPorConcepto?.[numero] ?? 'indeterminado';
    return {
      numero,
      claveProdServ: String(c.claveProdServ ?? ''),
      descripcion: String(c.descripcion ?? ''),
      importeCentavos: centavos(c.importe),
      ivaCentavos: centavos(c.iva),
      naturaleza: naturalezaDesdeSubtipo(subtipo),
      // El subtipo sobrevive hasta la selección de reglas: sin él, una regla
      // `profesional` atraparía un servicio `comercial`.
      subtipo: subtipo === 'indeterminado' ? null : subtipo,
    };
  });

  return {
    id: cfdi.id,
    uuid: cfdi.uuid,
    tipo: cfdi.cfdiType,
    estatusSat: cfdi.cancelado ? 'cancelado' : 'vigente',
    fecha: cfdi.fecha ?? '',
    emisorRfc: cfdi.emisor.rfc,
    emisorNombre: cfdi.emisor.nombre ?? '',
    emisorRegimen: opciones.emisorRegimen ?? null,
    receptorRfc: cfdi.receptor.rfc,
    subtotalCentavos: centavos(cfdi.subtotal),
    ivaCentavos: centavos(cfdi.impuestos.trasladados.iva),
    retIsrCentavos: centavos(cfdi.impuestos.retenidos.isr),
    retIvaCentavos: centavos(cfdi.impuestos.retenidos.iva),
    // CORRECCIÓN: el método real del CFDI. Sin esto PPD nunca se difería.
    metodoPago: cfdi.paymentMethod ?? null,
    relacionados: [],
    conceptos,
  };
}

/** Variante que además reporta el origen del subtipo y qué conceptos faltan. */
export function aCfdiRetencionConOrigen(
  cfdi: CfdiUnificado,
  opciones: OpcionesAdaptadorRetencion = {},
): AdaptadorConOrigen {
  const sinConfirmar: number[] = [];
  cfdi.conceptos.forEach((_, i) => {
    const numero = i + 1;
    if (!opciones.subtipoPorConcepto?.[numero] || opciones.subtipoPorConcepto[numero] === 'indeterminado') {
      sinConfirmar.push(numero);
    }
  });
  return {
    documento: aCfdiRetencion(cfdi, opciones),
    origenSubtipo: opciones.origenSubtipo ?? null,
    conceptosSinConfirmar: sinConfirmar,
  };
}

/** Total neto a pagar: subtotal + IVA trasladado − retenciones. */
export function totalNetoCfdi(cfdi: CfdiUnificado): number {
  return cfdi.subtotal + cfdi.impuestos.trasladados.iva
    - cfdi.impuestos.retenidos.isr - cfdi.impuestos.retenidos.iva;
}
