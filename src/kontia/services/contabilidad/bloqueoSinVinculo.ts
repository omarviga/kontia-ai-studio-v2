/**
 * KONTIA — Bloqueo sin vínculo bancario-contable (prevención)
 * ---------------------------------------------------------------------------
 * Un match nunca debe llegar a «confirmado» sin una póliza en borrador
 * asociada. La causa raíz de los casos ene 2026 (comercializadora) y nov 2026
 * (Hielo Polar) fue que `buildProposedJournalEntry` lanzaba «Sin
 * correspondencia bancaria-contable...» y el match quedaba, aun así,
 * confirmable: conciliado pero nunca contabilizado.
 *
 * Este módulo es puro (sin base de datos): decide el bloqueo a partir de los
 * vínculos `bank_account_links` y la fecha del movimiento, y construye el
 * mensaje accionable que la UI y los servicios deben mostrar.
 */
import {
  resolverCorrespondenciaBancaria,
  type VinculoFlujo,
  type VinculoResuelto,
} from './resolverCorrespondencia';

/** Etiqueta legible de una cuenta bancaria: «BBVA ···· 4850». */
export function etiquetaCuentaBancaria(
  bankName?: string | null,
  accountNumber?: string | null
): string {
  const nombre = String(bankName ?? '').trim() || 'Cuenta bancaria';
  const numero = String(accountNumber ?? '').trim();
  if (!numero) return nombre;
  const ultimos = numero.replace(/\s/g, '').slice(-4);
  return `${nombre} ···· ${ultimos}`;
}

/** Mensaje de bloqueo con la acción para resolverlo (enlaza a /cuentas). */
export function mensajeBloqueoSinVinculo(etiqueta: string): string {
  return (
    `La cuenta ${etiqueta} no está vinculada a una cuenta contable. ` +
    'Vincúlala en /cuentas antes de conciliar.'
  );
}

/** ¿El error/mensaje corresponde a falta de correspondencia bancaria-contable? */
export function esErrorSinCorrespondencia(error: unknown): boolean {
  const mensaje = error instanceof Error ? error.message : String(error ?? '');
  return mensaje.includes('Sin correspondencia bancaria-contable');
}

export interface VerificacionVinculo {
  bloqueado: boolean;
  estado: VinculoResuelto['estado'];
  accountId: string | null;
  mensaje: string | null;
}

/**
 * Verifica que exista un vínculo vigente (o histórico) que cubra la fecha
 * del movimiento. Sin vínculo, la operación queda bloqueada.
 */
export function verificarVinculoParaFecha(
  links: VinculoFlujo[],
  bankAccountId: string,
  fecha: string,
  etiqueta: string
): VerificacionVinculo {
  const resuelto = resolverCorrespondenciaBancaria(links, bankAccountId, fecha);
  if (resuelto.estado === 'vigente' || resuelto.estado === 'historica') {
    return { bloqueado: false, estado: resuelto.estado, accountId: resuelto.accountId, mensaje: null };
  }
  return {
    bloqueado: true,
    estado: resuelto.estado,
    accountId: null,
    mensaje: mensajeBloqueoSinVinculo(etiqueta),
  };
}

export interface EvaluacionBloqueoCuenta {
  /** true si NINGUNA fecha del rango tiene vínculo que la cubra. */
  bloqueadaTotal: boolean;
  /** true si al menos una fecha no tiene vínculo. */
  hayBloqueo: boolean;
  fechasSinVinculo: string[];
  mensaje: string | null;
}

/**
 * Evalúa el bloqueo de una cuenta para un conjunto de fechas de movimiento.
 * `bloqueadaTotal` bloquea correr el motor; un bloqueo parcial bloquea solo
 * los movimientos cuyas fechas no cubre ningún vínculo.
 */
export function evaluarBloqueoPorFechas(
  links: VinculoFlujo[],
  bankAccountId: string,
  fechas: string[],
  etiqueta: string
): EvaluacionBloqueoCuenta {
  const unicas = [...new Set(fechas.map((f) => String(f).slice(0, 10)).filter(Boolean))];
  const fechasSinVinculo = unicas.filter(
    (fecha) => verificarVinculoParaFecha(links, bankAccountId, fecha, etiqueta).bloqueado
  );
  const hayBloqueo = fechasSinVinculo.length > 0;
  return {
    bloqueadaTotal: hayBloqueo && fechasSinVinculo.length === unicas.length && unicas.length > 0,
    hayBloqueo,
    fechasSinVinculo,
    mensaje: hayBloqueo ? mensajeBloqueoSinVinculo(etiqueta) : null,
  };
}
