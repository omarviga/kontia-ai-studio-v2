// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
import React, { useState,useEffect,useRef } from 'react';
import {createPortal} from 'react-dom';
import { JournalEntry, JournalLine, ChartOfAccount, FiscalPeriod, AccountingDimension } from '../types/kontia';
import { X, CheckCircle2, AlertTriangle, Plus, Trash2, BookOpen } from 'lucide-react';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  entry: JournalEntry | null;
  accounts: ChartOfAccount[];
  dimensions: AccountingDimension[];
  fiscalPeriod: FiscalPeriod;
  onSave: (updatedEntry: JournalEntry) => void;
}

export const JournalEntryModal: React.FC<Props> = (props) => {
  if(!props.isOpen||!props.entry||typeof document==='undefined')return null;
  return createPortal(<JournalEntryEditor key={props.entry.id} {...props} entry={props.entry}/>,document.body);
};
function JournalEntryEditor({onClose,entry,accounts,dimensions,fiscalPeriod,onSave}:Omit<Props,'entry'>&{entry:JournalEntry}){
  const panel=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    const previous=document.activeElement as HTMLElement|null,overflow=document.body.style.overflow;
    document.body.style.overflow='hidden';panel.current?.focus();
    return()=>{document.body.style.overflow=overflow;previous?.focus();};
  },[]);
  const [currentEntry, setCurrentEntry] = useState<JournalEntry>({ ...entry });
  const isPeriodClosed = fiscalPeriod.status === 'closed';

  const totalDebits = currentEntry.lines.reduce((acc, l) => acc + Number(l.debit || 0), 0);
  const totalCredits = currentEntry.lines.reduce((acc, l) => acc + Number(l.credit || 0), 0);
  const difference = Math.abs(Math.round((totalDebits - totalCredits) * 100) / 100);
  const isBalanced = difference <= 0.009;

  const handleLineChange = (index: number, field: string, value: unknown) => {
    const updatedLines = [...currentEntry.lines];
    const line = { ...updatedLines[index] };

    if (field === 'account_id') {
      const selectedAcc = accounts.find(a => a.id === value);
      line.account_id = String(value);
      line.account = selectedAcc;
    } else if (field === 'debit') {
      line.debit = Number(value) || 0;
      if (line.debit > 0) line.credit = 0;
    } else if (field === 'credit') {
      line.credit = Number(value) || 0;
      if (line.credit > 0) line.debit = 0;
    } else if (field === 'concept') {
      line.concept = String(value);
    } else if (field === 'dimension_id') {
      line.dimension_id = String(value) || undefined;
      line.dimension = dimensions.find(d => d.id === value);
    }

    updatedLines[index] = line;
    setCurrentEntry({ ...currentEntry, lines: updatedLines });
  };

  const handleAddLine = () => {
    const defaultAcc = accounts[0];
    const newLine: JournalLine = {
      id: `line-new-${Date.now()}`,
      organization_id: currentEntry.organization_id,
      legal_entity_id: currentEntry.legal_entity_id,
      journal_entry_id: currentEntry.id,
      account_id: defaultAcc.id,
      account: defaultAcc,
      concept: currentEntry.concept,
      debit: 0,
      credit: 0,
      line_number: currentEntry.lines.length + 1
    };
    setCurrentEntry({
      ...currentEntry,
      lines: [...currentEntry.lines, newLine]
    });
  };

  const handleRemoveLine = (index: number) => {
    if (currentEntry.lines.length <= 2) return;
    const updated = currentEntry.lines.filter((_, i) => i !== index);
    setCurrentEntry({ ...currentEntry, lines: updated });
  };

  const handleSave = () => {
    if (!isBalanced) return;
    onSave(currentEntry);
    onClose();
  };

  return (
    <div className="journal-entry-overlay">
      <div ref={panel} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="journal-entry-title" className="journal-entry-dialog relative bg-white rounded-xl shadow-2xl border border-slate-200 overflow-hidden flex flex-col" onKeyDown={e=>{
        if(e.key==='Escape'){e.preventDefault();e.stopPropagation();onClose();}
        if(e.key==='Tab'){const nodes=panel.current?.querySelectorAll<HTMLElement>('button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),a[href]');if(!nodes?.length)return;const first=nodes[0],last=nodes[nodes.length-1];if(e.shiftKey&&(document.activeElement===first||document.activeElement===panel.current)){e.preventDefault();last.focus();}else if(!e.shiftKey&&(document.activeElement===last||document.activeElement===panel.current)){e.preventDefault();first.focus();}}
      }}>
        
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 bg-slate-50">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-slate-900 text-white flex items-center justify-center">
              <BookOpen className="w-4 h-4 text-blue-400" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 id="journal-entry-title" className="font-semibold text-slate-900 text-sm">
                  Póliza Contable de {currentEntry.entry_type.toUpperCase()} No. {currentEntry.entry_number}
                </h3>
                <span className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider ${
                  currentEntry.status === 'posted' ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'
                }`}>
                  {currentEntry.status === 'posted' ? 'Contabilizada' : 'Borrador'}
                </span>
              </div>
              <p className="text-xs text-slate-500 font-mono-data">
                Fecha: {currentEntry.entry_date} · Ejercicio {currentEntry.entry_date.slice(0,4)}
              </p>
            </div>
          </div>
          <button aria-label="Cerrar póliza" onClick={onClose} className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg hover:bg-slate-100">
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Alerta de periodo fiscal (P0-3) */}
        {isPeriodClosed && (
          <div className="px-6 py-2.5 bg-rose-50 border-b border-rose-200 text-xs text-rose-800 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-rose-600 flex-shrink-0" />
            <span>
              <strong>Periodo Fiscal Clausurado:</strong> Este periodo se encuentra cerrado. No se permiten modificaciones ni contabilizaciones en periodos con declaración definitiva presentada.
            </span>
          </div>
        )}

        {/* Datos generales de la póliza */}
        <div className="p-6 border-b border-slate-200 grid grid-cols-1 sm:grid-cols-3 gap-4 bg-white text-xs">
          <div>
            <label className="block text-slate-500 font-medium mb-1">Concepto General</label>
            <input
              type="text"
              value={currentEntry.concept}
              disabled={isPeriodClosed}
              onChange={(e) => setCurrentEntry({ ...currentEntry, concept: e.target.value })}
              className="w-full px-3 py-1.5 rounded-lg border border-slate-300 focus:outline-none focus:ring-1 focus:ring-blue-600 font-medium"
            />
          </div>
          <div>
            <label className="block text-slate-500 font-medium mb-1">Tipo de Póliza</label>
            <select
              value={currentEntry.entry_type}
              disabled={isPeriodClosed}
              onChange={(e) => setCurrentEntry({ ...currentEntry, entry_type: e.target.value as any })}
              className="w-full px-3 py-1.5 rounded-lg border border-slate-300 focus:outline-none focus:ring-1 focus:ring-blue-600"
            >
              <option value="ingreso">1 - Ingresos (Cobranza / Depósitos)</option>
              <option value="egreso">2 - Egresos (Pagos / Transferencias)</option>
              <option value="diario">3 - Diario (Ajustes / Provisiones)</option>
            </select>
          </div>
          <div>
            <label className="block text-slate-500 font-medium mb-1">Fecha de Aplicación</label>
            <input
              type="date"
              value={currentEntry.entry_date}
              disabled={isPeriodClosed}
              onChange={(e) => setCurrentEntry({ ...currentEntry, entry_date: e.target.value })}
              className="w-full px-3 py-1.5 rounded-lg border border-slate-300 focus:outline-none focus:ring-1 focus:ring-blue-600 font-mono-data"
            />
          </div>
        </div>

        {/* Tabla de Asientos de Partida Doble */}
        <div className="flex-1 min-h-0 overflow-auto p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-bold text-slate-900 uppercase tracking-wider">
              Movimientos Contables (Partida Doble)
            </h4>
            {!isPeriodClosed && (
              <button
                type="button"
                onClick={handleAddLine}
                className="flex items-center gap-1 text-xs font-semibold text-blue-600 hover:text-blue-800 transition-colors"
              >
                <Plus className="w-3.5 h-3.5" />
                Agregar Partida
              </button>
            )}
          </div>

          <div className="border border-slate-200 rounded-lg overflow-auto">
            <table className="w-full text-xs" style={{minWidth:850}}>
              <thead className="bg-slate-50 text-slate-600 border-b border-slate-200 font-medium">
                <tr>
                  <th className="px-3 py-2 text-left w-1/3">Cuenta Contable</th>
                  <th className="px-3 py-2 text-left">Centro de Costos</th>
                  <th className="px-3 py-2 text-left">Concepto</th>
                  <th className="px-3 py-2 text-right w-24">Debe (Cargo)</th>
                  <th className="px-3 py-2 text-right w-24">Haber (Abono)</th>
                  {!isPeriodClosed && <th className="px-2 py-2 text-center w-8"></th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {currentEntry.lines.map((line, index) => (
                  <tr key={line.id} className="hover:bg-slate-50/50">
                    <td className="px-3 py-2">
                      <select
                        value={line.account_id}
                        disabled={isPeriodClosed}
                        onChange={(e) => handleLineChange(index, 'account_id', e.target.value)}
                        className="w-full px-2 py-1 rounded border border-slate-300 font-medium text-slate-900 bg-white"
                      >
                        {accounts.map(acc => (
                          <option key={acc.id} value={acc.id}>
                            {acc.display_code} - {acc.account_name}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="px-3 py-2">
                      <select
                        value={line.dimension_id || ''}
                        disabled={isPeriodClosed}
                        onChange={(e) => handleLineChange(index, 'dimension_id', e.target.value)}
                        className="w-full px-2 py-1 rounded border border-slate-200 text-slate-600 bg-white"
                      >
                        <option value="">Sin Centro</option>
                        {dimensions.map(dim => (
                          <option key={dim.id} value={dim.id}>
                            {dim.code} - {dim.name}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="px-3 py-2">
                      <input
                        type="text"
                        value={line.concept}
                        disabled={isPeriodClosed}
                        onChange={(e) => handleLineChange(index, 'concept', e.target.value)}
                        className="w-full px-2 py-1 rounded border border-slate-200 text-slate-700"
                      />
                    </td>
                    <td className="px-3 py-2">
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        value={line.debit || ''}
                        disabled={isPeriodClosed}
                        placeholder="0.00"
                        onChange={(e) => handleLineChange(index, 'debit', e.target.value)}
                        className="w-full px-2 py-1 rounded border border-slate-300 text-right font-mono-data font-semibold text-emerald-700 bg-white"
                      />
                    </td>
                    <td className="px-3 py-2">
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        value={line.credit || ''}
                        disabled={isPeriodClosed}
                        placeholder="0.00"
                        onChange={(e) => handleLineChange(index, 'credit', e.target.value)}
                        className="w-full px-2 py-1 rounded border border-slate-300 text-right font-mono-data font-semibold text-blue-700 bg-white"
                      />
                    </td>
                    {!isPeriodClosed && (
                      <td className="px-2 py-2 text-center">
                        <button
                          type="button"
                          onClick={() => handleRemoveLine(index)}
                          className="text-slate-400 hover:text-rose-600 transition-colors"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
              <tfoot className="bg-slate-50 font-bold border-t border-slate-200">
                <tr>
                  <td colSpan={3} className="px-4 py-2.5 text-right text-slate-700">Sumas Iguales:</td>
                  <td className="px-3 py-2.5 text-right font-mono-data text-emerald-700 text-sm">
                    ${totalDebits.toLocaleString('es-MX', { minimumFractionDigits: 2 })}
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono-data text-blue-700 text-sm">
                    ${totalCredits.toLocaleString('es-MX', { minimumFractionDigits: 2 })}
                  </td>
                  {!isPeriodClosed && <td></td>}
                </tr>
              </tfoot>
            </table>
          </div>
        </div>

        {/* Footer con validación de balance */}
        <div className="px-6 py-4 border-t border-slate-200 bg-slate-50 flex flex-wrap gap-3 items-center justify-between shrink-0">
          <div>
            {isBalanced ? (
              <span className="flex items-center gap-1.5 text-xs font-semibold text-emerald-700">
                <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                Póliza perfectamente balanceada (Diferencia: $0.00 MXN)
              </span>
            ) : (
              <span className="flex items-center gap-1.5 text-xs font-semibold text-rose-700">
                <AlertTriangle className="w-4 h-4 text-rose-600" />
                Descuadre contable detectado: ${difference.toFixed(2)} MXN
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-200 rounded-lg transition-colors"
            >
              Cancelar
            </button>
            <button
              type="button"
              disabled={!isBalanced || isPeriodClosed}
              onClick={handleSave}
              className="px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-50 disabled:cursor-not-allowed rounded-lg transition-colors shadow-sm"
            >
              Guardar y Contabilizar
            </button>
          </div>
        </div>

      </div>
    </div>
  );
};
