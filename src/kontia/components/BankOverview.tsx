// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
'use client';

import { useMemo, useState } from 'react';
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Eye, EyeOff, Landmark, Wallet } from 'lucide-react';
import { Badge } from '@/kontia/components/ui/badge';
import { cn } from '@/kontia/lib/utils';
import { money as fmtMoney } from '@/kontia/lib/format';
import { totalesBanco, resumenCuentas } from '@/kontia/services/bankOverviewService';
import type { BankAccount, BankTransaction } from '@/kontia/types/kontia';

const PERIODOS = [
  { valor: 30, etiqueta: 'Últimos 30 días' },
  { valor: 90, etiqueta: 'Últimos 90 días' },
  { valor: 3650, etiqueta: 'Todo el historial' },
] as const;

const dinero = (n: number) =>
  Number(n || 0).toLocaleString('es-MX', { style: 'currency', currency: 'MXN', maximumFractionDigits: 2 });

const fechaCorta = (fecha: string): string => {
  const [a, m, d] = fecha.split('-');
  return d && m ? `${d}/${m}/${String(a).slice(2)}` : fecha;
};

const serieGrafico = (
  cuentas: BankAccount[],
  movimientos: BankTransaction[],
  dias: number,
  cuentaId: string | 'todas'
) => {
  const cuentasFiltradas = cuentaId === 'todas' ? cuentas : cuentas.filter((c) => c.id === cuentaId);
  if (cuentasFiltradas.length === 0 || movimientos.length === 0) return [];
  const ids = new Set(cuentasFiltradas.map((c) => c.id));
  const ordenados = movimientos
    .filter((m) => ids.has(m.bank_account_id) && m.transaction_date)
    .sort((a, b) =>
      a.transaction_date === b.transaction_date
        ? String(a.created_at ?? a.id).localeCompare(String(b.created_at ?? b.id))
        : a.transaction_date.localeCompare(b.transaction_date)
    );
  if (ordenados.length === 0) return [];
  const ultima = new Date(`${ordenados.at(-1)!.transaction_date.slice(0, 10)}T00:00:00Z`).getTime();
  const desde = ultima - dias * 86_400_000;
  const saldos = new Map<string, number>();
  for (const c of cuentasFiltradas) saldos.set(c.id, Number(c.initial_balance ?? 0));
  const fechas = [...new Set(ordenados.map((m) => m.transaction_date.slice(0, 10)))];
  const puntos: Array<{ fecha: string; saldo: number }> = [];
  let i = 0;
  for (const fecha of fechas) {
    while (i < ordenados.length && ordenados[i].transaction_date.slice(0, 10) === fecha) {
      const mov = ordenados[i];
      if (Number.isFinite(Number(mov.balance_after))) {
        saldos.set(mov.bank_account_id, Number(mov.balance_after));
      }
      i += 1;
    }
    if (new Date(`${fecha}T00:00:00Z`).getTime() < desde) continue;
    puntos.push({
      fecha,
      saldo: Math.round([...saldos.values()].reduce((n, v) => n + v, 0) * 100) / 100,
    });
  }
  return puntos;
};

export function BankOverview({
  accounts,
  transactions,
  selectedAccountId,
  onSelectAccount,
  onStartReconciliation,
}: {
  accounts: BankAccount[];
  transactions: BankTransaction[];
  selectedAccountId: string;
  onSelectAccount: (cuenta: BankAccount) => void;
  onStartReconciliation: (cuenta: BankAccount) => void;
}) {
  const [dias, setDias] = useState<number>(30);
  const [filtroCuenta, setFiltroCuenta] = useState<string>('todas');
  const [mostrarGrafico, setMostrarGrafico] = useState(true);

  const resumen = useMemo(() => resumenCuentas(accounts, transactions), [accounts, transactions]);
  const totales = useMemo(() => totalesBanco(resumen), [resumen]);
  const serie = useMemo(
    () => serieGrafico(accounts, transactions, dias, filtroCuenta),
    [accounts, transactions, dias, filtroCuenta]
  );
  const cuentasGrafico = filtroCuenta === 'todas' ? accounts : accounts.filter((c) => c.id === filtroCuenta);
  const bancoSeleccionado = cuentasGrafico[0];

  return (
    <div className="space-y-6">
      {/* Resumen todas las cuentas */}
      <section className="rounded-2xl border border-outline-variant bg-surface-container-lowest p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-headline-sm font-semibold">Todas las cuentas</h2>
          <div className="flex flex-wrap items-center gap-2">
            <select
              className="rounded-lg border border-outline-variant bg-surface-container-lowest px-2 py-1.5 font-label-sm text-on-surface"
              value={filtroCuenta}
              onChange={(e) => setFiltroCuenta(e.target.value)}
              aria-label="Filtrar cuenta"
            >
              <option value="todas">Todas las cuentas</option>
              {accounts.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.bank_name} · {c.account_number}
                </option>
              ))}
            </select>
            <select
              className="rounded-lg border border-outline-variant bg-surface-container-lowest px-2 py-1.5 font-label-sm text-on-surface"
              value={dias}
              onChange={(e) => setDias(Number(e.target.value))}
              aria-label="Filtrar período"
            >
              {PERIODOS.map((p) => (
                <option key={p.valor} value={p.valor}>{p.etiqueta}</option>
              ))}
            </select>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-start justify-between gap-4">
          <div className="flex flex-wrap gap-6">
            <div className="flex items-center gap-3">
              <span className="flex size-9 items-center justify-center rounded-full bg-success-container text-on-success-container">
                <Landmark size={18} aria-hidden="true" />
              </span>
              <div>
                <p className="font-label-xs text-on-surface-variant">Saldo en bancos</p>
                <p className="font-headline-sm font-bold tabular-nums">
                  {dinero(totales.saldoBanco)}
                </p>
                {resumen.some((r) => r.fuenteSaldo === 'balance_after') ? (
                  <p className="font-label-xs text-amber-800 tabular-nums">
                    Según último estado de cuenta (flujo neto movs.: {dinero(totales.saldoKontia)})
                  </p>
                ) : resumen.some((r) => r.fuenteSaldo === 'flujo_movs') ? (
                  <p className="font-label-xs text-amber-800 tabular-nums">
                    Flujo neto de movimientos (sin saldo inicial en banco)
                  </p>
                ) : totales.movimientos > 0 && Math.abs(totales.diferencia) > 0.01 ? (
                  <p className="font-label-xs text-on-surface-variant tabular-nums">
                    Flujo neto movs.: {dinero(totales.saldoKontia)}
                  </p>
                ) : null}
              </div>
            </div>
            <div className="flex items-center gap-3">
              <span className="flex size-9 items-center justify-center rounded-full bg-info-container text-on-info-container">
                <Wallet size={18} aria-hidden="true" />
              </span>
              <div>
                <p className="font-label-xs text-on-surface-variant">Cuentas activas</p>
                <p className="font-headline-sm font-bold tabular-nums">{totales.cuentas}</p>
              </div>
            </div>
          </div>

          {totales.pendientes > 0 && (
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-error/30 bg-error-container px-3 py-2">
              <span className="rounded-md bg-error px-1.5 py-0.5 font-label-xs font-bold text-on-error tabular-nums">
                {totales.pendientes}
              </span>
              <span className="font-label-sm text-on-error-container">movimientos sin conciliar</span>
              <button
                type="button"
                onClick={() => bancoSeleccionado && onStartReconciliation(bancoSeleccionado)}
                className="rounded-lg border border-error/30 bg-surface-container-lowest px-2 py-1 font-label-xs font-semibold text-on-error-container"
              >
                Conciliar ahora
              </button>
            </div>
          )}
        </div>

        <div className="mt-4">
          <button
            type="button"
            onClick={() => setMostrarGrafico((v) => !v)}
            className="flex items-center gap-1 font-label-xs text-primary underline"
          >
            {mostrarGrafico ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}
            {mostrarGrafico ? 'Ocultar gráfico' : 'Mostrar gráfico'}
          </button>
          {mostrarGrafico && (
            <div className="mt-3">
              {serie.length === 0 ? (
                <div className="flex h-64 items-center justify-center rounded-xl border border-dashed border-outline-variant">
                  <p className="font-body-sm text-on-surface-variant">
                    Sin movimientos en el período. Importa un estado de cuenta para ver la evolución.
                  </p>
                </div>
              ) : (
                <div className="h-64 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={serie} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                      <CartesianGrid vertical={false} strokeDasharray="4 4" className="stroke-outline-variant" />
                      <XAxis
                        dataKey="fecha"
                        tickFormatter={fechaCorta}
                        tickLine={false}
                        axisLine={false}
                        tick={{ fontSize: 11 }}
                        className="fill-on-surface-variant"
                      />
                      <YAxis
                        tickFormatter={(v: number) =>
                          Math.abs(v) >= 1_000_000 ? `$${(v / 1_000_000).toFixed(1)}M` : `$${(v / 1_000).toFixed(0)}k`
                        }
                        width={56}
                        tickLine={false}
                        axisLine={false}
                        tick={{ fontSize: 11 }}
                        className="fill-on-surface-variant"
                      />
                      <Tooltip
                        formatter={(v) => [dinero(Number(v)), 'Saldo en bancos']}
                        labelFormatter={(l) => `Fecha ${fechaCorta(String(l))}`}
                        contentStyle={{
                          borderRadius: 12,
                          border: '1px solid var(--color-outline-variant, #dde6ef)',
                          fontSize: 12,
                        }}
                      />
                      <Line
                        type="monotone"
                        dataKey="saldo"
                        name="Saldo en bancos"
                        stroke="#173b52"
                        strokeWidth={2.5}
                        dot={false}
                        activeDot={{ r: 5 }}
                      />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>
          )}
        </div>
      </section>

      {/* Cuentas activas */}
      <section className="rounded-2xl border border-outline-variant bg-surface-container-lowest">
        <div className="flex items-center justify-between border-b border-outline-variant px-5 py-3">
          <h2 className="font-headline-sm font-semibold">Cuentas activas</h2>
          <Badge variant="neutral" size="sm">{accounts.length} cuenta(s)</Badge>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left">
            <thead>
              <tr className="border-b border-outline-variant bg-surface-container-high/60 font-label-xs uppercase tracking-wider text-on-surface-variant">
                <th className="px-5 py-2 font-semibold">Detalles de la cuenta</th>
                <th className="px-3 py-2 text-right font-semibold">Movimientos</th>
                <th className="px-3 py-2 text-right font-semibold">Sin conciliar</th>
                <th className="px-3 py-2 text-right font-semibold">Saldo en banco</th>
                <th className="px-5 py-2 text-right font-semibold">Acciones</th>
              </tr>
            </thead>
            <tbody>
              {resumen.map((cuenta) => {
                const original = accounts.find((a) => a.id === cuenta.id);
                const activa = original?.id === selectedAccountId;
                return (
                  <tr
                    key={cuenta.id}
                    className={cn(
                      'border-b border-outline-variant/60 last:border-0',
                      activa && 'bg-primary/5'
                    )}
                  >
                    <td className="px-5 py-3">
                      <div className="flex items-center gap-3">
                        <span className="flex size-9 items-center justify-center rounded-lg bg-surface-container-high text-on-surface">
                          <Landmark size={18} aria-hidden="true" />
                        </span>
                        <div>
                          <p className="font-label-sm font-semibold text-on-surface">{cuenta.banco}</p>
                          <p className="font-mono text-[11px] text-on-surface-variant">
                            {cuenta.cuenta ? `•••• ${cuenta.cuenta.slice(-4)}` : 'Sin número'}
                            {original?.clabe ? ` · CLABE ${String(original.clabe).slice(-4)}` : ''}
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className="px-3 py-3 text-right font-label-sm tabular-nums">{cuenta.movimientos}</td>
                    <td className="px-3 py-3 text-right">
                      {cuenta.pendientes > 0 ? (
                        <span className="font-label-sm font-semibold tabular-nums text-error">{cuenta.pendientes}</span>
                      ) : (
                        <span className="font-label-sm tabular-nums text-on-surface-variant">0</span>
                      )}
                    </td>
                    <td className="px-3 py-3 text-right font-label-sm font-semibold tabular-nums">
                      {fmtMoney(cuenta.saldoBanco)} {original?.currency ?? 'MXN'}
                    </td>
                    <td className="px-5 py-3 text-right">
                      <div className="flex items-center justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => original && onSelectAccount(original)}
                          className="rounded-lg border border-outline-variant px-2 py-1 font-label-xs text-primary"
                        >
                          Ver
                        </button>
                        <button
                          type="button"
                          onClick={() => original && onStartReconciliation(original)}
                          className="rounded-lg bg-primary px-2 py-1 font-label-xs font-semibold text-on-primary"
                        >
                          Conciliar
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
              {resumen.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-5 py-8 text-center font-body-sm text-on-surface-variant">
                    No hay cuentas bancarias registradas.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
