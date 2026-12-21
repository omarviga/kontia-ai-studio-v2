/**
 * KONTIA — Auditoría y trazabilidad genérica de reportes financieros
 * ---------------------------------------------------------------------------
 * Contrato `AuditoriaReporte` reutilizable por ER, BG y Flujo. La capa es agnóstica del
 * reporte: recibe un resumen desacoplado, el desglose de pólizas y un verificador de
 * consistencia inyectado. Así no hay N implementaciones de auditoría: hay una sola.
 *
 * Qué se inyecta (específico por reporte):
 *   - `polizas`        : pólizas que entran al reporte (ER excluye apertura/cierre; BG las incluye).
 *   - `resumen`        : { polizasIncluidas, advertencias } desacoplado del tipo de resultado.
 *   - `verificarConsistencia`: método de validación (ER → balanza; BG → ecuación contable).
 *
 * `fingerprint` es DETERMINISTA (canonicalJson + SHA-256) e incluye org, entidad, período,
 * estado oficial y el método de consistencia. No incluye timestamps ni datos volátiles.
 */
import type { DatosContables, PolizaContable } from './tipos';
import {
  dentroDeRango,
  esPolizaDeApertura,
  esPolizaDeCierre,
  polizasContabilizadas,
} from './tipos';
import { calcularBalanza } from './calcularBalanza';
import {
  verificarConsistenciaConBalanza,
  type ResultadoEstadoResultados,
} from './calcularEstadoResultados';
import { canonicalJson } from '@/kontia/services/fiscal/snapshotHash';

/** Estado oficial del período contable. `sin_registro` = sin fila; `desconocido` = valor fuera del CHECK. */
export type EstadoPeriodoOficial =
  | 'open'
  | 'review'
  | 'closed'
  | 'reopened'
  | 'sin_registro'
  | 'desconocido';

/** El período está cerrado sólo cuando el estado oficial es 'closed'. */
export function esPeriodoCerrado(estado: EstadoPeriodoOficial): boolean {
  return estado === 'closed';
}

/** Etiqueta legible para PDF/XLSX/UI. */
export function etiquetaEstadoPeriodo(estado: EstadoPeriodoOficial): string {
  switch (estado) {
    case 'open': return 'Abierto';
    case 'review': return 'En revisión';
    case 'closed': return 'Cerrado';
    case 'reopened': return 'Reabierto';
    case 'sin_registro': return 'Sin registro';
    case 'desconocido': return 'Desconocido';
  }
}

/** Resumen de un reporte, desacoplado de su tipo concreto de resultado. */
export interface ResumenReporte {
  polizasIncluidas: number;
  advertencias: string[];
}

/**
 * Resultado de la validación de consistencia. No es un booleano: identifica método,
 * diferencia, tolerancia aplicada y detalle.
 */
export interface ResultadoConsistencia {
  /** Identificador del método de validación (p. ej. 'balanza_er', 'ecuacion_contable'). */
  metodo: string;
  consistente: boolean;
  diferencia: number;
  tolerancia: number;
  detalle: string;
}

/** Verificador de consistencia específico del reporte, inyectado. */
export type VerificadorConsistencia = (
  datos: DatosContables,
  periodo: { desde?: string; hasta?: string }
) => ResultadoConsistencia;

export interface TrazabilidadReporte {
  generadoEn: string;
  organizationId: string;
  legalEntityId: string;
  rfc: string;
  nombreEntidad: string;
  desde: string | null;
  hasta: string | null;
  moneda: 'MXN';
  estadoPeriodo: EstadoPeriodoOficial;
  periodoCerrado: boolean;
  polizasIncluidas: number;
  advertencias: string[];
  consistencia: ResultadoConsistencia;
  /** SHA-256 del payload fuente (reproducible). */
  fingerprint: string;
}

export interface AuditoriaReporte {
  trazabilidad: TrazabilidadReporte;
  polizas: PolizaContable[];
}

/** Pólizas que el ER incluye (posted, sin apertura ni cierre). Regla específica del ER. */
export function polizasDeResultados(
  datos: DatosContables,
  periodo: { desde?: string; hasta?: string }
): PolizaContable[] {
  return polizasContabilizadas(datos.polizas).filter(
    (p) =>
      !esPolizaDeCierre(p) &&
      !esPolizaDeApertura(p) &&
      dentroDeRango(p.date, periodo.desde, periodo.hasta)
  );
}

async function sha256Hex(texto: string): Promise<string> {
  const bytes = new TextEncoder().encode(texto);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Construye la auditoría genérica: trazabilidad + desglose de pólizas. */
export async function construirAuditoriaReporte(opts: {
  datos: DatosContables;
  periodo: { desde?: string; hasta?: string };
  polizas: PolizaContable[];
  resumen: ResumenReporte;
  identidad: { empresa: string; rfc: string; organizationId: string; legalEntityId: string };
  estadoPeriodo: EstadoPeriodoOficial;
  verificarConsistencia: VerificadorConsistencia;
}): Promise<AuditoriaReporte> {
  const consistencia = opts.verificarConsistencia(opts.datos, opts.periodo);

  const fingerprint = await sha256Hex(
    canonicalJson({
      version: 'auditoria.reporte.1',
      organizationId: opts.identidad.organizationId,
      legalEntityId: opts.identidad.legalEntityId,
      periodo: { desde: opts.periodo.desde ?? null, hasta: opts.periodo.hasta ?? null },
      estadoPeriodo: opts.estadoPeriodo,
      metodoConsistencia: consistencia.metodo,
      cuentas: opts.datos.cuentas.map((c) => [c.id, c.code, c.accountType]),
      polizas: opts.polizas.map((p) => [
        p.id,
        p.date,
        p.satPolizaType ?? null,
        p.lines.map((l) => [l.accountId, l.debit, l.credit]),
      ]),
    })
  );

  return {
    trazabilidad: {
      generadoEn: new Date().toISOString(),
      organizationId: opts.identidad.organizationId,
      legalEntityId: opts.identidad.legalEntityId,
      rfc: opts.identidad.rfc,
      nombreEntidad: opts.identidad.empresa,
      desde: opts.periodo.desde ?? null,
      hasta: opts.periodo.hasta ?? null,
      moneda: 'MXN',
      estadoPeriodo: opts.estadoPeriodo,
      periodoCerrado: esPeriodoCerrado(opts.estadoPeriodo),
      polizasIncluidas: opts.resumen.polizasIncluidas,
      advertencias: opts.resumen.advertencias,
      consistencia,
      fingerprint,
    },
    polizas: opts.polizas,
  };
}

// ---------------------------------------------------------------------------
// Adaptador del Estado de Resultados (mantiene verificarConsistenciaConBalanza)
// ---------------------------------------------------------------------------

const TOLERANCIA_MONETARIA = 0.01; // 1 centavo

/** Verificador de consistencia del ER: compara la utilidad operativa contra la balanza. */
export function verificarConsistenciaER(estado: ResultadoEstadoResultados): VerificadorConsistencia {
  return (datos, periodo) => {
    const balanza = calcularBalanza(datos, periodo);
    const r = verificarConsistenciaConBalanza(estado, balanza);
    return {
      metodo: 'balanza_er',
      consistente: r.consistente,
      diferencia: r.diferencia,
      tolerancia: TOLERANCIA_MONETARIA,
      detalle: r.explicacion,
    };
  };
}

/** Auditoría del ER: adapta el estado del ER al contrato genérico. */
export async function construirAuditoriaEstadoResultados(opts: {
  datos: DatosContables;
  periodo: { desde?: string; hasta?: string };
  estado: ResultadoEstadoResultados;
  identidad: { empresa: string; rfc: string; organizationId: string; legalEntityId: string };
  estadoPeriodo: EstadoPeriodoOficial;
}): Promise<AuditoriaReporte> {
  return construirAuditoriaReporte({
    datos: opts.datos,
    periodo: opts.periodo,
    polizas: polizasDeResultados(opts.datos, opts.periodo),
    resumen: { polizasIncluidas: opts.estado.polizasIncluidas, advertencias: opts.estado.advertencias },
    identidad: opts.identidad,
    estadoPeriodo: opts.estadoPeriodo,
    verificarConsistencia: verificarConsistenciaER(opts.estado),
  });
}
