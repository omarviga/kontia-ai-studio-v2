import { money as fmtMoney } from '@/kontia/lib/format';
import React from 'react';
import { BankAccount } from '../types/kontia';
import { Landmark, ArrowUpRight, ArrowDownRight, CheckCircle2, RefreshCw } from 'lucide-react';

interface Props {
  accounts: BankAccount[];
  selectedAccountId: string;
  onSelectAccount: (acc: BankAccount) => void;
  onStartReconciliation: (acc: BankAccount) => void;
}

export const AccountsView: React.FC<Props> = ({
  accounts,
  selectedAccountId,
  onSelectAccount,
  onStartReconciliation
}) => {
  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold font-display text-slate-900 tracking-tight">
            Cuentas Bancarias & Tesorería
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Gestión multicuenta y sincronización de extractos con normalización canónica
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {accounts.map(acc => {
          const isSelected = acc.id === selectedAccountId;
          return (
            <div
              key={acc.id}
              className={`p-5 rounded-xl border transition-all ${
                isSelected
                  ? 'bg-white border-blue-600 shadow-md ring-1 ring-blue-600'
                  : 'bg-white border-slate-200 hover:border-slate-300 shadow-xs'
              }`}
            >
              <div className="flex items-start justify-between">
                <div className="w-10 h-10 rounded-lg bg-slate-100 flex items-center justify-center text-slate-800">
                  <Landmark className="w-5 h-5 text-blue-600" />
                </div>
                <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200">
                  Activa
                </span>
              </div>

              <div className="mt-4 space-y-1">
                <h3 className="font-bold text-slate-900 text-sm">{acc.bank_name}</h3>
                <p className="text-xs font-mono-data text-slate-500">
                  Cta: {acc.account_number} · CLABE: {acc.clabe}
                </p>
              </div>

              <div className="mt-4 pt-3 border-t border-slate-100 flex items-baseline justify-between">
                <span className="text-xs text-slate-500">Saldo Disponible</span>
                <span className="font-mono-data font-bold text-base text-slate-900">
                  ${fmtMoney(acc.current_balance)} {acc.currency}
                </span>
              </div>

              <div className="mt-4 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => onStartReconciliation(acc)}
                  className="w-full py-2 px-3 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold transition-colors shadow-xs"
                >
                  Conciliar Cuenta
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
