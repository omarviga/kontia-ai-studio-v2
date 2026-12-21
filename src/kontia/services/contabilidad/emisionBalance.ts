/**
 * KONTIA — ¿Se puede emitir el balance general?
 * ---------------------------------------------------------------------------
 * DOS REGLAS, DISTINTAS A PROPÓSITO
 *
 *  1. **Sin póliza de apertura → BLOQUEAR.** Un balance sin saldos iniciales no es un balance:
 *     es un listado de movimientos del período. Emitirlo es entregar una posición falsa con
 *     apariencia de documento contable. Mismo criterio que `verificarContabilidad()`: el sistema
 *     se niega a producir un número que no puede sostener.
 *
 *  2. **Activo negativo → ADVERTIR, no bloquear.** Un activo negativo puede ser real (insolvencia,
 *     pasivos mayores que activos) y el contador necesita verlo, no que el sistema le oculte el
 *     balance. El aviso debe ser prominente y con el importe, para que nadie lo confunda con un
 *     dato normal.
 *
 * La diferencia es la misma que entre un error de captura y una situación financiera: la primera
 * se corrige, la segunda se informa.
 */
import type { DatosContables } from './tipos';
import { calcularBalanceGeneral } from './calcularBalanceGeneral';

export interface CapacidadEmisionBalance {
  puedeEmitir: boolean;
  /** Motivos que impiden emitir el balance. Cada uno es accionable. */
  bloqueos: string[];
  /** Situaciones reales que no impiden emitir pero deben verse. */
  advertencias: string[];
  tieneApertura: boolean;
  polizasContabilizadas: number;
  activoNegativo: boolean;
  balance: ReturnType<typeof calcularBalanceGeneral>;
}

const dinero = (n: number) => n.toLocaleString('es-MX', { style: 'currency', currency: 'MXN' });

/**
 * Evalúa si el balance general es emitible a la fecha indicada.
 *
 * @param fecha último día del período (AAAA-MM-DD). Si se omite, acumula todo el histórico.
 */
export function verificarEmisionBalance(
  datos: DatosContables,
  opciones: { fecha?: string } = {}
): CapacidadEmisionBalance {
  const balance = calcularBalanceGeneral(datos, opciones);
  const bloqueos: string[] = [];
  const advertencias: string[] = [];

  const contabilizadas = datos.polizas.filter((p) => String(p.status) === 'posted');
  const tieneApertura = contabilizadas.some(
    (p) => String(p.satPolizaType ?? '').toUpperCase() === 'A'
  );

  if (contabilizadas.length === 0) {
    bloqueos.push(
      'No hay pólizas contabilizadas. Sin movimientos no hay balance que emitir: contabiliza ' +
        'al menos la póliza de apertura.'
    );
  } else if (!tieneApertura) {
    bloqueos.push(
      'No existe póliza de apertura (tipo A). Sin saldos iniciales el balance no es una ' +
        'posición: sería un listado de movimientos. Regístrala en «Saldos iniciales» antes de ' +
        'emitir el balance.'
    );
  }

  const activoNegativo = balance.activo < 0;
  if (activoNegativo) {
    advertencias.push(
      `El activo es negativo (${dinero(balance.activo)}). Esto puede ser real —insolvencia— o ` +
        'indicar un problema de captura. Revísalo antes de presentar el balance.'
    );
  }
  if (Math.abs(balance.descuadre) > 0.01) {
    advertencias.push(
      `El balance no cuadra: activo ${dinero(balance.activo)} vs pasivo + capital ` +
        `${dinero(balance.pasivo + balance.capitalTotal)} (diferencia ${dinero(balance.descuadre)}).`
    );
  }

  return {
    puedeEmitir: bloqueos.length === 0,
    bloqueos,
    advertencias,
    tieneApertura,
    polizasContabilizadas: contabilizadas.length,
    activoNegativo,
    balance,
  };
}
