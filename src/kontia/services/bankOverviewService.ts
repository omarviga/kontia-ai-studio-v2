// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Descripción general del banco (guiado por Zoho Books)
 * ---------------------------------------------------------------------------
 * Dos visiones por cuenta:
 *  · **Banco**: `current_balance` / último `balance_after` del extracto.
 *  · **KONTIA**: `initial_balance` + Σ(abonos − cargos) de los movimientos importados.
 *
 * La diferencia entre ambas es la señal de reconciliación: si el extracto está completo y
 * conciliado, deben coincidir. No se maquilla: la diferencia se muestra.
 *
 * Serie del gráfico: por día, saldo según banco (último `balance_after`) y saldo según KONTIA
 * (acumulado de movimientos). La ventana se mide desde la fecha del último movimiento, no desde hoy,
 * para que los datos históricos sigan siendo útiles.
 */

export interface CuentaBanco {
  id: string;
  bank_name: string;
  account_number: string;
  clabe: string;
  currency: string;
  current_balance: number;
  initial_balance?: number | null;
  is_active?: boolean;
}

export interface MovimientoBanco {
  id: string;
  bank_account_id: string;
  transaction_date: string;
  transaction_type: string;
  amount: number;
  balance_after: number | null;
  status: string;
  created_at?: string;
}

export interface ResumenCuenta {
  id: string;
  banco: string;
  cuenta: string;
  movimientos: number;
  pendientes: number;
  saldoBanco: number;
  saldoKontia: number;
  diferencia: number;
  fuenteSaldo?: 'current_balance' | 'balance_after' | 'flujo_movs';
}

export interface PuntoSaldo {
  fecha: string;
  banco: number;
  kontia: number;
  diferencia: number;
}

const r2 = (n: number): number => Math.round(n * 100) / 100;
const fechaDe = (v: unknown): string => (v ? String(v).slice(0, 10) : '');

const signo = (mov: MovimientoBanco): number =>
  String(mov.transaction_type).toLowerCase() === 'credit' ? Number(mov.amount) : -Number(mov.amount);

export interface SaldoUnicoCuenta {
  saldo: number;
  saldoReportado: number;
  flujoNeto: number;
  ultimoBalanceAfter: number | null;
  fechaCorte: string | null;
  fuente: 'current_balance' | 'balance_after' | 'flujo_movs';
}

/**
 * Fuente única de saldo bancario por cuenta (Dashboard, /cuentas, /conciliacion, flujo):
 *   1) `current_balance` cuando es distinto de 0.
 *   2) Último `bank_transactions.balance_after` del extracto (si existe).
 *   3) `initial_balance` (si existe) + flujo neto Σ(abonos − cargos).
 */
export function resolverSaldoUnicoCuenta(
  cuenta: Pick<CuentaBanco, 'id' | 'current_balance' | 'initial_balance'>,
  movimientos: MovimientoBanco[]
): SaldoUnicoCuenta {
  const propios = movimientos.filter((m) => m.bank_account_id === cuenta.id);
  const ordenadosConSaldo = propios
    .filter((m) => m.balance_after !== null && m.balance_after !== undefined && Number.isFinite(Number(m.balance_after)))
    .sort((a, b) =>
      fechaDe(a.transaction_date) === fechaDe(b.transaction_date)
        ? String(a.created_at ?? a.id).localeCompare(String(b.created_at ?? b.id))
        : fechaDe(a.transaction_date).localeCompare(fechaDe(b.transaction_date))
    );
  const ultimoMov = ordenadosConSaldo.length > 0 ? ordenadosConSaldo.at(-1)! : null;
  const ultimoBalanceAfter = ultimoMov ? r2(Number(ultimoMov.balance_after)) : null;
  const fechaCorte = ultimoMov ? fechaDe(ultimoMov.transaction_date) : null;
  const saldoInicial = Number(cuenta.initial_balance ?? 0);
  const flujoNeto = r2(saldoInicial + propios.reduce((n, m) => n + signo(m), 0));
  const saldoReportado = r2(Number(cuenta.current_balance ?? 0));

  if (saldoReportado !== 0) {
    return { saldo: saldoReportado, saldoReportado, flujoNeto, ultimoBalanceAfter, fechaCorte, fuente: 'current_balance' };
  }
  if (propios.length > 0 && ultimoBalanceAfter !== null) {
    return { saldo: ultimoBalanceAfter, saldoReportado, flujoNeto, ultimoBalanceAfter, fechaCorte, fuente: 'balance_after' };
  }
  if (propios.length > 0) {
    return { saldo: flujoNeto, saldoReportado, flujoNeto, ultimoBalanceAfter: null, fechaCorte: null, fuente: 'flujo_movs' };
  }
  return { saldo: 0, saldoReportado, flujoNeto: saldoInicial, ultimoBalanceAfter: null, fechaCorte: null, fuente: 'current_balance' };
}

export function resumenCuentas(
  cuentas: CuentaBanco[],
  movimientos: MovimientoBanco[]
): ResumenCuenta[] {
  return cuentas.map((cuenta) => {
    const propios = movimientos.filter((m) => m.bank_account_id === cuenta.id);
    const pendientes = propios.filter((m) => String(m.status).toLowerCase() === 'pending').length;
    const unico = resolverSaldoUnicoCuenta(cuenta, propios);
    return {
      id: cuenta.id,
      banco: String(cuenta.bank_name),
      cuenta: String(cuenta.account_number),
      movimientos: propios.length,
      pendientes,
      saldoBanco: unico.saldo,
      saldoKontia: unico.flujoNeto,
      diferencia: r2(unico.saldo - unico.flujoNeto),
      fuenteSaldo: unico.fuente,
    };
  });
}

/**
 * Serie diaria banco vs KONTIA.
 * · Por cada fecha, el saldo banco es el último `balance_after` conocido de cada cuenta.
 * · El saldo KONTIA se acumula con el signo de cada movimiento.
 * · `dias`: ventana hacia atrás desde la fecha del último movimiento.
 */
export function serieSaldos(
  cuentas: CuentaBanco[],
  movimientos: MovimientoBanco[],
  opciones: { dias?: number; cuentaId?: string } = {}
): PuntoSaldo[] {
  const dias = opciones.dias ?? 30;
  const filtradas = opciones.cuentaId
    ? cuentas.filter((c) => c.id === opciones.cuentaId)
    : cuentas;
  if (filtradas.length === 0 || movimientos.length === 0) return [];
  const ids = new Set(filtradas.map((c) => c.id));
  const ordenados = movimientos
    .filter((m) => ids.has(m.bank_account_id) && fechaDe(m.transaction_date))
    .sort((a, b) =>
      fechaDe(a.transaction_date) === fechaDe(b.transaction_date)
        ? String(a.created_at ?? a.id).localeCompare(String(b.created_at ?? b.id))
        : fechaDe(a.transaction_date).localeCompare(fechaDe(b.transaction_date))
    );
  if (ordenados.length === 0) return [];

  const ultimaFecha = new Date(`${fechaDe(ordenados.at(-1)!.transaction_date)}T00:00:00Z`).getTime();
  const desde = ultimaFecha - dias * 86_400_000;

  const bancoPorCuenta = new Map<string, number>();
  const kontiaPorCuenta = new Map<string, number>();
  for (const cuenta of filtradas) {
    bancoPorCuenta.set(cuenta.id, Number(cuenta.initial_balance ?? 0));
    kontiaPorCuenta.set(cuenta.id, Number(cuenta.initial_balance ?? 0));
  }

  const fechas = [...new Set(ordenados.map((m) => fechaDe(m.transaction_date)))];
  const puntos: PuntoSaldo[] = [];
  let indice = 0;
  for (const fecha of fechas) {
    while (indice < ordenados.length && fechaDe(ordenados[indice].transaction_date) === fecha) {
      const mov = ordenados[indice];
      const balance = Number(mov.balance_after);
      if (Number.isFinite(balance)) bancoPorCuenta.set(mov.bank_account_id, balance);
      kontiaPorCuenta.set(
        mov.bank_account_id,
        Number(kontiaPorCuenta.get(mov.bank_account_id) ?? 0) + signo(mov)
      );
      indice += 1;
    }
    if (new Date(`${fecha}T00:00:00Z`).getTime() < desde) continue;
    const banco = r2([...bancoPorCuenta.values()].reduce((n, v) => n + v, 0));
    const kontia = r2([...kontiaPorCuenta.values()].reduce((n, v) => n + v, 0));
    puntos.push({ fecha, banco, kontia, diferencia: r2(banco - kontia) });
  }
  return puntos;
}

/** Totales para las tarjetas del encabezado. */
export function totalesBanco(resumen: ResumenCuenta[]): {
  cuentas: number;
  movimientos: number;
  pendientes: number;
  saldoBanco: number;
  saldoKontia: number;
  diferencia: number;
} {
  return resumen.reduce(
    (acc, c) => ({
      cuentas: acc.cuentas + 1,
      movimientos: acc.movimientos + c.movimientos,
      pendientes: acc.pendientes + c.pendientes,
      saldoBanco: r2(acc.saldoBanco + c.saldoBanco),
      saldoKontia: r2(acc.saldoKontia + c.saldoKontia),
      diferencia: r2(acc.diferencia + c.diferencia),
    }),
    { cuentas: 0, movimientos: 0, pendientes: 0, saldoBanco: 0, saldoKontia: 0, diferencia: 0 }
  );
}
