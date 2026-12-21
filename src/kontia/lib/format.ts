// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Formato de importes y saldos
 * ---------------------------------------------------------------------------
 * POR QUÉ EXISTE
 *
 * El 2026-10-20 la pantalla de conciliación se quedó en blanco porque el workbench hacía
 * `transaction.balance_after.toLocaleString()` y esa columna es NULLABLE en la base. El
 * mismo patrón estaba en otros dos componentes (`MatchDetailDrawer` y
 * `ReconciliationActModal`).
 *
 * Arreglar una ocurrencia no previene la clase de bug. Por eso:
 *
 *   1. `money()` es el ÚNICO formateador de importes de la UI y tolera null/NaN.
 *   2. `saldoDeCuenta()` centraliza la regla de «si el saldo de la cuenta está en cero,
 *      usa el del último movimiento».
 *   3. El candado `test:format` falla si aparece `.toLocaleString()` sobre una columna
 *      nullable (`balance_after`, `current_balance`, `total_amount`).
 *
 * EL SALDO EN CERO NO ES UN DATO, ES UN VACÍO
 *
 * `bank_accounts.current_balance` se quedó en 0 aunque el banco tenía $826,078.34. Una
 * pantalla que muestra «$0.00» y una ecuación que dice «Diferencia: $0.00 (Cuadra Exacto)»
 * es técnicamente correcta y fiscalmente inútil: alguien podría firmarla sin verificar.
 * Cuando no hay saldo confiable se muestra «—», nunca un cero que parezca cuadre.
 */

/** Formatea un importe; devuelve «—» ante null/undefined/NaN. */
export function money(n: number | null | undefined): string {
  if (typeof n !== 'number' || !Number.isFinite(n)) return '—';
  return n.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** Como `money` pero sin decimales (para KPIs donde el centavo no aporta). */
export function money0(n: number | null | undefined): string {
  if (typeof n !== 'number' || !Number.isFinite(n)) return '—';
  return n.toLocaleString('es-MX', { maximumFractionDigits: 0 });
}

/** Importe con signo explícito (+/−), útil en listados de movimientos. */
export function moneySigno(n: number | null | undefined): string {
  if (typeof n !== 'number' || !Number.isFinite(n)) return '—';
  return `${n < 0 ? '-' : ''}${money(Math.abs(n))}`;
}

export interface MovimientoConSaldo {
  transaction_date: string;
  balance_after?: number | null;
}

/**
 * Saldo que se muestra para una cuenta bancaria.
 *
 * Regla: si el saldo registrado es 0 o no existe, se usa el `balance_after` del movimiento
 * más reciente. Se prefiere un dato del extracto a un cero que aparenta cuadre.
 *
 * Devuelve `null` cuando no hay ningún dato: quien dibuje decide (normalmente «—»).
 */
export function saldoDeCuenta(
  currentBalance: number | null | undefined,
  movimientos: MovimientoConSaldo[]
): number | null {
  if (typeof currentBalance === 'number' && Number.isFinite(currentBalance) && currentBalance !== 0) {
    return currentBalance;
  }
  const conSaldo = movimientos.filter(
    (m) => typeof m.balance_after === 'number' && Number.isFinite(m.balance_after)
  );
  if (conSaldo.length === 0) {
    return typeof currentBalance === 'number' && Number.isFinite(currentBalance)
      ? currentBalance
      : null;
  }
  const ultimo = [...conSaldo].sort((a, b) =>
    String(b.transaction_date).localeCompare(String(a.transaction_date))
  )[0];
  return ultimo.balance_after ?? null;
}
