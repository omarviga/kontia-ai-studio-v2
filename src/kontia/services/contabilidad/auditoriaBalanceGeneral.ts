// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Auditoría del Balance General (reutiliza el contrato genérico)
 * ---------------------------------------------------------------------------
 * Adapta el balance al contrato `AuditoriaReporte` sin reimplementar la auditoría:
 *   - `polizasDeBalance`  : pólizas posted hasta la fecha (el BG incluye apertura y cierre).
 *   - `verificarEcuacionContable`: consistencia activo = pasivo + capital, con tolerancia
 *     monetaria explícita (no `descuadre === 0`; las diferencias reales no se ocultan).
 *   - `construirAuditoriaBalanceGeneral`: orquesta el contrato genérico.
 */
import type { DatosContables, PolizaContable } from './tipos';
import { dentroDeRango, polizasContabilizadas } from './tipos';
import { type ResultadoBalanceGeneral } from './calcularBalanceGeneral';
import {
  construirAuditoriaReporte,
  type AuditoriaReporte,
  type EstadoPeriodoOficial,
  type VerificadorConsistencia,
} from './auditoriaReporte';

const TOLERANCIA_MONETARIA = 0.01; // 1 centavo

/** Pólizas que el balance incluye: posted hasta la fecha (incluye apertura y cierre). */
export function polizasDeBalance(datos: DatosContables, fecha?: string): PolizaContable[] {
  return polizasContabilizadas(datos.polizas).filter((p) =>
    dentroDeRango(p.date, undefined, fecha)
  );
}

/**
 * Verificador de consistencia del BG: ecuación contable `activo = pasivo + capital`,
 * sin forzar el cuadre. El detalle expone la relación resultado↔capital.
 */
export function verificarEcuacionContable(
  balance: ResultadoBalanceGeneral
): VerificadorConsistencia {
  return () => {
    const diferencia = balance.descuadre;
    const consistente = Math.abs(diferencia) <= TOLERANCIA_MONETARIA;
    return {
      metodo: 'ecuacion_contable',
      consistente,
      diferencia,
      tolerancia: TOLERANCIA_MONETARIA,
      detalle: consistente
        ? `Activo = pasivo + capital. Capital total = capital contable (${balance.capitalContable.toFixed(2)}) + resultado del ejercicio (${balance.resultadoEjercicio.toFixed(2)}).`
        : `Descuadre de ${diferencia.toFixed(2)}: activo ${balance.activo.toFixed(2)} vs pasivo + capital ${(balance.pasivo + balance.capitalTotal).toFixed(2)}.`,
    };
  };
}

/** Auditoría del BG: adapta el balance al contrato genérico. */
export async function construirAuditoriaBalanceGeneral(opts: {
  datos: DatosContables;
  balance: ResultadoBalanceGeneral;
  identidad: { empresa: string; rfc: string; organizationId: string; legalEntityId: string };
  estadoPeriodo: EstadoPeriodoOficial;
}): Promise<AuditoriaReporte> {
  const fecha = opts.balance.fecha ?? undefined;
  return construirAuditoriaReporte({
    datos: opts.datos,
    periodo: { hasta: fecha },
    polizas: polizasDeBalance(opts.datos, fecha),
    resumen: {
      polizasIncluidas: opts.balance.polizasIncluidas,
      advertencias: opts.balance.advertencias,
    },
    identidad: opts.identidad,
    estadoPeriodo: opts.estadoPeriodo,
    verificarConsistencia: verificarEcuacionContable(opts.balance),
  });
}
