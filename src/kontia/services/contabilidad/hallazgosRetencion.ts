/**
 * KONTIA — Hallazgos de retención para la superficie de Facturas
 * ---------------------------------------------------------------------------
 * Encargo 2026-12-13. PURO: convierte un `ResultadoRetencionDocumento` (que ya
 * calculó `retencionesService.evaluarRetencionesDocumento` con las reglas
 * aprobadas de `sat_reglas_retencion`) en hallazgos con códigos estables para
 * el drawer, la lista y la cola de excepciones.
 *
 * NO calcula tasas ni decide retenciones: eso ya lo hizo el motor. Aquí solo
 * se traduce el resultado a mensajes accionables. Si el motor no encontró
 * regla aprobada, se reporta `indeterminado`, nunca se afirma una retención.
 */
import type {
  ResultadoRetencionDocumento,
  EstadoConciliacionRetencion,
} from '@/kontia/services/retencionesService';
import type { ReglaRetencion } from '@/kontia/services/clasificacionFiscal';

export type CodigoHallazgoRetencion =
  | 'RET_ISR_FALTANTE'
  | 'RET_IVA_FALTANTE'
  | 'RET_ISR_EXCESO'
  | 'RET_IVA_EXCESO'
  | 'RETENCION_INDETERMINADA';

export interface HallazgoRetencion {
  codigo: CodigoHallazgoRetencion;
  severity: 'error' | 'warning';
  impuesto: 'ISR' | 'IVA' | null;
  /** Esperado en centavos (0 si no aplica o indeterminado). */
  esperado: number;
  /** Declarado en el XML, en centavos. */
  declarado: number;
  /** declarado - esperado. Positivo = exceso; negativo = faltante. */
  diferencia: number;
  mensaje: string;
  accion: string;
  fundamento: string[];
}

const mxn = (centavos: number) =>
  new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(centavos / 100);

/** Reglas aplicadas por el motor, con su fundamento legal (no solo el código). */
function fundamentoDe(resultado: ResultadoRetencionDocumento, reglas: ReadonlyArray<ReglaRetencion>): string[] {
  const porCodigo = new Map(reglas.map((r) => [r.codigo, r.fundamento]));
  return [...new Set(resultado.reglas)]
    .map((codigo) => porCodigo.get(codigo) ?? codigo)
    .filter((f) => f.trim().length > 0);
}

function hallazgoImpuesto(
  impuesto: 'ISR' | 'IVA',
  estado: EstadoConciliacionRetencion,
  esperado: number,
  declarado: number,
  diferencia: number,
  fundamento: string[],
): HallazgoRetencion[] {
  // PPD diferido: el motor lo marca con estado no_aplica/indeterminado y
  // `retencionDiferida`; no se reporta faltante (la retención nace en el REP).
  if (estado === 'consistente' || estado === 'no_aplica') return [];

  if (estado === 'indeterminado') {
    return [{
      codigo: 'RETENCION_INDETERMINADA',
      severity: 'warning',
      impuesto,
      esperado,
      declarado,
      diferencia,
      mensaje:
        `No se puede determinar la retención de ${impuesto}: el CFDI no da evidencia suficiente ` +
        `(naturaleza del concepto, régimen del emisor o regla aprobada).`,
      accion:
        'Revisa la naturaleza del servicio y el régimen del emisor. Si corresponde retención, ' +
        'solicita corrección del XML; si no, documenta el criterio.',
      fundamento,
    }];
  }

  if (estado === 'faltante') {
    return [{
      codigo: impuesto === 'ISR' ? 'RET_ISR_FALTANTE' : 'RET_IVA_FALTANTE',
      severity: 'error',
      impuesto,
      esperado,
      declarado,
      diferencia,
      mensaje:
        `Retención de ${impuesto} faltante: se esperaba ${mxn(esperado)} y el XML declara ` +
        `${mxn(declarado)} (faltan ${mxn(Math.abs(diferencia))}).`,
      accion:
        'Solicita cancelación y refacturación con el nodo de retenciones correcto. ' +
        'Mientras tanto, el CFDI no puede usarse para acreditar el IVA ni deducir el ISR en su totalidad.',
      fundamento,
    }];
  }

  if (estado === 'exceso') {
    return [{
      codigo: impuesto === 'ISR' ? 'RET_ISR_EXCESO' : 'RET_IVA_EXCESO',
      severity: 'warning',
      impuesto,
      esperado,
      declarado,
      diferencia,
      mensaje:
        `Retención de ${impuesto} en exceso: se esperaba ${mxn(esperado)} y el XML declara ` +
        `${mxn(declarado)} (sobran ${mxn(Math.abs(diferencia))}).`,
      accion:
        'Verifica que la base o la tasa no estén mal aplicadas. Un exceso también obliga a ' +
        'corregir el XML para que el proveedor entere la retención correcta.',
      fundamento,
    }];
  }

  return [];
}

/**
 * Traduce el resultado del motor a hallazgos de superficie.
 * Devuelve vacío cuando la retención está consistente o no aplica.
 */
export function hallazgosDeRetencion(
  resultado: ResultadoRetencionDocumento,
  reglas: ReadonlyArray<ReglaRetencion> = [],
): HallazgoRetencion[] {
  // PPD: la retención se difiere al REP. Nunca se reporta faltante en la factura.
  if (resultado.retencionDiferida) return [];

  const fundamento = fundamentoDe(resultado, reglas);
  return [
    ...hallazgoImpuesto(
      'ISR', resultado.estadoIsr,
      resultado.esperadoIsrCentavos, resultado.retIsrCentavos,
      resultado.diferenciaIsrCentavos, fundamento,
    ),
    ...hallazgoImpuesto(
      'IVA', resultado.estadoIva,
      resultado.esperadoIvaCentavos, resultado.retIvaCentavos,
      resultado.diferenciaIvaCentavos, fundamento,
    ),
  ];
}

/** Total neto a pagar tras retenciones (subtotal + IVA - ISR ret - IVA ret). */
export function totalNetoCentavos(resultado: ResultadoRetencionDocumento): number {
  return resultado.subtotalCentavos + resultado.ivaCentavos
    - resultado.retIsrCentavos - resultado.retIvaCentavos;
}

/** ¿Hay al menos un hallazgo de severidad error? Para el badge de la lista. */
export function tieneErrorRetencion(hallazgos: HallazgoRetencion[]): boolean {
  return hallazgos.some((h) => h.severity === 'error');
}

/** Motivo corto si el CFDI quedó fuera del análisis de retenciones. */
export function exclusionRetencion(resultado: ResultadoRetencionDocumento): string | null {
  return resultado.incluido ? null : resultado.motivoExclusion;
}
