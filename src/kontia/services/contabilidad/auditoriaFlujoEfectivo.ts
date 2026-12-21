/**
 * KONTIA — Auditoría del Flujo de Efectivo (reutiliza AuditoriaReporte)
 * ---------------------------------------------------------------------------
 * Adapta el flujo al contrato genérico sin reimplementar la auditoría:
 *   - `polizasDeFlujo`: pólizas posted del período que tocan efectivo (sin apertura/cierre).
 *   - `verificarFlujoEfectivo`: la ecuación del flujo (inicial + neto = final) como
 *     `ResultadoConsistencia`.
 *   - `construirAuditoriaFlujoEfectivo`: orquesta el contrato genérico.
 */
import type { DatosContables, PolizaContable } from './tipos';
import {
  dentroDeRango,
  esPolizaDeApertura,
  esPolizaDeCierre,
  polizasContabilizadas,
} from './tipos';
import {
  construirAuditoriaReporte,
  type AuditoriaReporte,
  type EstadoPeriodoOficial,
  type VerificadorConsistencia,
} from './auditoriaReporte';
import type { ConfigClasificacionFlujo } from './clasificadorFlujoEfectivo';
import type { ResultadoFlujoEfectivoV2 } from './calcularFlujoEfectivoV2';

/** Pólizas posted del período que tocan al menos una cuenta de efectivo (sin apertura/cierre). */
export function polizasDeFlujo(
  datos: DatosContables,
  periodo: { desde?: string; hasta?: string },
  config: ConfigClasificacionFlujo
): PolizaContable[] {
  return polizasContabilizadas(datos.polizas).filter(
    (p) =>
      !esPolizaDeApertura(p) &&
      !esPolizaDeCierre(p) &&
      dentroDeRango(p.date, periodo.desde, periodo.hasta) &&
      p.lines.some((l) => config.efectivo.has(l.accountId))
  );
}

/** Verificador de consistencia del flujo: la ecuación inicial + neto = final. */
export function verificarFlujoEfectivo(resultado: ResultadoFlujoEfectivoV2): VerificadorConsistencia {
  return () =>
    resultado.validaciones.find((v) => v.metodo === 'ecuacion_flujo') ?? {
      metodo: 'ecuacion_flujo',
      consistente: false,
      diferencia: 0,
      tolerancia: 0.01,
      detalle: 'Sin validación de ecuación del flujo.',
    };
}

/** Auditoría del flujo: adapta el resultado al contrato genérico. */
export async function construirAuditoriaFlujoEfectivo(opts: {
  datos: DatosContables;
  periodo: { desde?: string; hasta?: string };
  config: ConfigClasificacionFlujo;
  resultado: ResultadoFlujoEfectivoV2;
  identidad: { empresa: string; rfc: string; organizationId: string; legalEntityId: string };
  estadoPeriodo: EstadoPeriodoOficial;
}): Promise<AuditoriaReporte> {
  const polizas = polizasDeFlujo(opts.datos, opts.periodo, opts.config);
  return construirAuditoriaReporte({
    datos: opts.datos,
    periodo: opts.periodo,
    polizas,
    resumen: { polizasIncluidas: polizas.length, advertencias: opts.resultado.advertencias },
    identidad: opts.identidad,
    estadoPeriodo: opts.estadoPeriodo,
    verificarConsistencia: verificarFlujoEfectivo(opts.resultado),
  });
}
