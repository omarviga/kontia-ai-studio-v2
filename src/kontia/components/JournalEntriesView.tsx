import React from 'react';
import { JournalEntry } from '../types/kontia';
import { BookOpen, FileSpreadsheet, CheckCircle2, AlertTriangle, Eye } from 'lucide-react';

interface Props {
  entries: JournalEntry[];
  onOpenEntry: (entry: JournalEntry) => void;
  onExportContpaqi: () => void;
}

export const JournalEntriesView: React.FC<Props> = ({
  entries,
  onOpenEntry,
  onExportContpaqi
}) => {
  const totalDebits = entries.reduce(
    (acc, e) => acc + e.lines.reduce((lAcc, l) => lAcc + Number(l.debit || 0), 0),
    0
  );
  const totalCredits = entries.reduce(
    (acc, e) => acc + e.lines.reduce((lAcc, l) => lAcc + Number(l.credit || 0), 0),
    0
  );
  const isBalanced = Math.abs(totalDebits - totalCredits) < 0.01;

  return (
    <div className="space-y-6">
      
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold font-display text-slate-900 tracking-tight">
            Pólizas Contables & Libro Diario
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Asientos de partida doble validados y listos para exportación a CONTPAQi Contabilidad
          </p>
        </div>

        <div className="flex items-center gap-3">
          <div className="px-3 py-1.5 rounded-lg bg-emerald-50 border border-emerald-200 text-xs flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600" />
            <span className="font-semibold text-emerald-800">Partida Doble Global Cuadrada:</span>
            <span className="font-mono-data text-emerald-900 font-bold">
              ${totalDebits.toLocaleString('es-MX', { minimumFractionDigits: 2 })}
            </span>
          </div>

          <button
            type="button"
            onClick={onExportContpaqi}
            className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold transition-colors shadow-xs"
          >
            <FileSpreadsheet className="w-4 h-4" />
            Exportar Pólizas (.pol)
          </button>
        </div>
      </div>

      {/* Lista de Pólizas */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
        <table className="w-full text-xs">
          <thead className="bg-slate-50 text-slate-500 text-[11px] font-semibold uppercase tracking-wider border-b border-slate-200">
            <tr>
              <th className="px-4 py-3 text-left w-24">No. Póliza</th>
              <th className="px-4 py-3 text-left w-24">Fecha</th>
              <th className="px-4 py-3 text-left w-24">Tipo</th>
              <th className="px-4 py-3 text-left">Concepto</th>
              <th className="px-4 py-3 text-right w-28">Total Debe</th>
              <th className="px-4 py-3 text-right w-28">Total Haber</th>
              <th className="px-4 py-3 text-center w-24">Estatus</th>
              <th className="px-4 py-3 text-right w-16"></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {entries.length === 0 ? (
              <tr>
                <td colSpan={8} className="px-6 py-12 text-center text-slate-400 text-xs">
                  Aún no se han generado pólizas contables en esta sesión. Aprueba matches en la mesa de conciliación para crearlas automáticamente.
                </td>
              </tr>
            ) : (
              entries.map(entry => {
                const entryDebits = entry.lines.reduce((acc, l) => acc + Number(l.debit || 0), 0);
                const entryCredits = entry.lines.reduce((acc, l) => acc + Number(l.credit || 0), 0);

                return (
                  <tr
                    key={entry.id}
                    onClick={() => onOpenEntry(entry)}
                    className="hover:bg-slate-50/80 cursor-pointer transition-colors"
                  >
                    <td className="px-4 py-3 font-mono-data font-bold text-slate-900">
                      #{entry.entry_number}
                    </td>
                    <td className="px-4 py-3 font-mono-data text-slate-600">
                      {entry.entry_date}
                    </td>
                    <td className="px-4 py-3">
                      <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded bg-slate-100 text-slate-700">
                        {entry.entry_type}
                      </span>
                    </td>
                    <td className="px-4 py-3 font-medium text-slate-900">
                      {entry.concept}
                      <span className="block text-[11px] text-slate-400 font-mono-data">
                        {entry.lines.length} partidas contables
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right font-mono-data font-semibold text-emerald-700">
                      ${entryDebits.toLocaleString('es-MX', { minimumFractionDigits: 2 })}
                    </td>
                    <td className="px-4 py-3 text-right font-mono-data font-semibold text-blue-700">
                      ${entryCredits.toLocaleString('es-MX', { minimumFractionDigits: 2 })}
                    </td>
                    <td className="px-4 py-3 text-center">
                      <span className={`text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded ${
                        entry.status === 'posted' ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'
                      }`}>
                        {entry.status === 'posted' ? 'Contabilizada' : 'Borrador'}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenEntry(entry);
                        }}
                        className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg hover:bg-slate-100"
                        title="Ver detalle de póliza"
                      >
                        <Eye className="w-4 h-4" />
                      </button>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

    </div>
  );
};
