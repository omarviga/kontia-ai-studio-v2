/**
 * KONTIA — Candado de expediente fiscal de la comisión (CA-012)
 * ---------------------------------------------------------------------------
 * Antes de cerrar una comisión no se permite dejar documentación incompleta.
 * El expediente debe contener: colaborador identificado (id, no sólo nombre),
 * fechas de la comisión, CFDI asociados, póliza contable y movimiento bancario
 * del reembolso/devolución.
 *
 * Función PURA: no consulta base; el caller le entrega los hechos ya cargados.
 */

export interface ExpedienteViatico {
  colaboradorId?: string | null;
  colaboradorNombre?: string | null;
  fechaInicioComision?: string | null;
  fechaFinComision?: string | null;
  cfdis: string[];
  polizaId?: string | null;
  movimientoBancarioId?: string | null;
}

export interface ResultadoExpediente {
  /** `true` sólo si no falta nada y no hay errores de coherencia. */
  valido: boolean;
  /** Documentos que faltan (bloquean el cierre). */
  faltantes: string[];
  /** Documentos presentes pero incoherentes (también bloquean el cierre). */
  errores: string[];
}

const FECHA = /^\d{4}-\d{2}-\d{2}$/;

export function validarExpedienteViatico(e: ExpedienteViatico): ResultadoExpediente {
  const faltantes: string[] = [];
  const errores: string[] = [];

  if (!String(e.colaboradorId ?? '').trim()) {
    faltantes.push('Colaborador identificado (id, no sólo nombre)');
  }
  const inicio = String(e.fechaInicioComision ?? '').trim();
  const fin = String(e.fechaFinComision ?? '').trim();
  if (!inicio || !fin) {
    faltantes.push('Fecha de comisión (inicio y fin)');
  } else if (!FECHA.test(inicio) || !FECHA.test(fin)) {
    errores.push('Formato de fecha de comisión inválido (AAAA-MM-DD)');
  } else if (inicio > fin) {
    errores.push('La fecha de inicio de la comisión es posterior a la de fin');
  }
  if (e.cfdis.length === 0) faltantes.push('CFDI asociados');
  else if (e.cfdis.some((u) => !String(u ?? '').trim())) errores.push('CFDI con UUID vacío');
  if (!String(e.polizaId ?? '').trim()) faltantes.push('Póliza contable');
  if (!String(e.movimientoBancarioId ?? '').trim()) faltantes.push('Movimiento bancario del reembolso/devolución');

  return { valido: faltantes.length === 0 && errores.length === 0, faltantes, errores };
}

/** Mensaje único para bloquear el cierre con motivo explícito. */
export function mensajeBloqueoExpediente(r: ResultadoExpediente): string | null {
  if (r.valido) return null;
  return `No se puede cerrar la comisión: ${[...r.faltantes, ...r.errores].join(' · ')}.`;
}
