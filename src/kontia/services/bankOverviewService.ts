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

export function resumenCuentas(
  cuentas: CuentaBanco[],
  movimientos: MovimientoBanco[]
): ResumenCuenta[] {
  return cuentas.map((cuenta) => {
    const propios = movimientos.filter((m) => m.bank_account_id === cuenta.id);
    const pendientes = propios.filter((m) => String(m.status).toLowerCase() === 'pending').length;
    const ordenadosConSaldo = propios
      .filter((m) => m.balance_after !== null && m.balance_after !== undefined && Number.isFinite(Number(m.balance_after)))
      .sort((a, b) =>
        fechaDe(a.transaction_date) === fechaDe(b.transaction_date)
          ? String(a.created_at ?? a.id).localeCompare(String(b.created_at ?? b.id))
          : fechaDe(a.transaction_date).localeCompare(fechaDe(b.transaction_date))
      );
    const ultimoBalanceAfter =
      ordenadosConSaldo.length > 0
        ? r2(Number(ordenadosConSaldo.at(-1)!.balance_after))
        : null;
    const saldoInicial = Number(cuenta.initial_balance ?? 0);
    const saldoKontia = r2(saldoInicial + propios.reduce((n, m) => n + signo(m), 0));
    const reportado = r2(Number(cuenta.current_balance ?? 0));
    let saldoBanco = reportado;
    let fuenteSaldo: 'current_balance' | 'balance_after' | 'flujo_movs' = 'current_balance';
    if (reportado === 0 && propios.length > 0) {
      if (ultimoBalanceAfter !== null) {
        saldoBanco = ultimoBalanceAfter;
        fuenteSaldo = 'balance_after';
      } else {
        saldoBanco = saldoKontia;
        fuenteSaldo = 'flujo_movs';
      }
    }
    return {
      id: cuenta.id,
      banco: String(cuenta.bank_name),
      cuenta: String(cuenta.account_number),
      movimientos: propios.length,
      pendientes,
      saldoBanco,
      saldoKontia,
      diferencia: r2(saldoBanco - saldoKontia),
      fuenteSaldo,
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
