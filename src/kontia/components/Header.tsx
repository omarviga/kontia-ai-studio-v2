import React from 'react';
import { LegalEntity, BankAccount, FiscalPeriod } from '../types/kontia';
import { Shield, KeyRound, Building2 } from 'lucide-react';

interface Props {
  legalEntity: LegalEntity;
  bankAccount: BankAccount;
  allAccounts: BankAccount[];
  fiscalPeriod: FiscalPeriod;
  onSelectAccount: (acc: BankAccount) => void;
  activeNav: string;
  onNavigate: (section: string) => void;
  onOpenAuditModal: () => void;
}

export const Header: React.FC<Props> = ({
  legalEntity,
  bankAccount,
  allAccounts,
  fiscalPeriod,
  onSelectAccount,
  activeNav,
  onNavigate,
  onOpenAuditModal
}) => {
  return (
    <header className="sticky top-0 z-30 bg-slate-900 border-b border-slate-800 text-white">
      <div className="max-w-[1600px] mx-auto px-6 h-16 flex items-center justify-between gap-8">
        
        {/* Zone 1: Brand Wordmark */}
        <div className="flex items-center gap-3 shrink-0">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-lg bg-blue-600 text-white font-bold flex items-center justify-center font-display text-sm tracking-wider shadow-sm">
              K
            </div>
            <div className="flex flex-col">
              <span className="font-bold font-display text-base tracking-tight text-white leading-none">
                KONTIA
              </span>
              <span className="text-[10px] text-slate-400 font-medium tracking-wider uppercase mt-0.5">
                Conciliación Bancaria
              </span>
            </div>
          </div>

          <div className="hidden lg:flex items-center gap-2 pl-4 border-l border-slate-800">
            <Building2 className="w-3.5 h-3.5 text-slate-400" />
            <span className="text-xs font-semibold text-slate-200">
              {legalEntity.legal_name}
            </span>
            <span className="text-[11px] font-mono-data text-slate-400">
              ({legalEntity.rfc})
            </span>
          </div>
        </div>

        {/* Zone 2: Navigation Links (Single-Line 4-5 links) */}
        <nav className="hidden md:flex items-center gap-6 text-xs font-medium text-slate-400">
          <button
            onClick={() => onNavigate('conciliacion')}
            className={`transition-colors whitespace-nowrap shrink-0 hover:text-white py-1 ${
              activeNav === 'conciliacion'
                ? 'text-white font-semibold border-b-2 border-blue-500'
                : 'text-slate-400'
            }`}
          >
            Conciliación Inteligente
          </button>
          <button
            onClick={() => onNavigate('cuentas')}
            className={`transition-colors whitespace-nowrap shrink-0 hover:text-white py-1 ${
              activeNav === 'cuentas'
                ? 'text-white font-semibold border-b-2 border-blue-500'
                : 'text-slate-400'
            }`}
          >
            Cuentas Bancarias
          </button>
          <button
            onClick={() => onNavigate('polizas')}
            className={`transition-colors whitespace-nowrap shrink-0 hover:text-white py-1 ${
              activeNav === 'polizas'
                ? 'text-white font-semibold border-b-2 border-blue-500'
                : 'text-slate-400'
            }`}
          >
            Pólizas Contables
          </button>
          <button
            onClick={() => onNavigate('proveedores')}
            className={`transition-colors whitespace-nowrap shrink-0 hover:text-white py-1 ${
              activeNav === 'proveedores'
                ? 'text-white font-semibold border-b-2 border-blue-500'
                : 'text-slate-400'
            }`}
          >
            Proveedores CRM
          </button>
          <button
            onClick={onOpenAuditModal}
            className="flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 hover:text-emerald-400 text-slate-400 py-1"
          >
            <KeyRound className="w-3.5 h-3.5 text-emerald-400" />
            <span>Auditoría Hash Chain</span>
          </button>
        </nav>

        {/* Zone 3: Single Primary Action & Account Selector */}
        <div className="flex items-center gap-3 shrink-0">
          {/* Selector de cuenta bancaria */}
          <div className="hidden sm:flex items-center gap-2 bg-slate-800/80 px-2.5 py-1.5 rounded-lg border border-slate-700/80">
            <span className="text-[11px] text-slate-400">Cuenta:</span>
            <select
              value={bankAccount.id}
              onChange={(e) => {
                const found = allAccounts.find(a => a.id === e.target.value);
                if (found) onSelectAccount(found);
              }}
              className="bg-transparent text-xs font-semibold text-slate-100 focus:outline-none cursor-pointer"
            >
              {allAccounts.map(acc => (
                <option key={acc.id} value={acc.id} className="bg-slate-900 text-white">
                  {acc.bank_name} - {acc.account_number} ({acc.currency})
                </option>
              ))}
            </select>
          </div>

          {/* Periodo Fiscal Badge */}
          <div className="hidden xl:flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-emerald-950/60 border border-emerald-800/60 text-emerald-300 text-xs font-mono-data">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse"></span>
            <span>Octubre 2026</span>
            <span className="text-[10px] text-emerald-400/80 uppercase">Abierto</span>
          </div>

          <div className="flex items-center gap-2">
            <span className="text-right hidden xl:block">
              <span className="block text-xs font-semibold text-slate-200">C.P. Mariana Garza</span>
              <span className="block text-[10px] text-slate-400">Contador Titular</span>
            </span>
            <div className="w-8 h-8 rounded-full bg-blue-600/30 text-blue-300 border border-blue-500/40 flex items-center justify-center font-bold text-xs">
              MG
            </div>
          </div>
        </div>

      </div>
    </header>
  );
};
