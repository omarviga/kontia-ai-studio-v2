import React, { useState } from 'react';
import { JournalEntry } from '../types/kontia';
import {
  generateContpaqiPolFile,
  generateContpaqiExcelCsv,
  downloadContpaqiPol,
  validateJournalEntryForContpaqi
} from '../services/contpaqiGenerator';
import { Download, Copy, Check, FileText, CheckCircle2, AlertTriangle, X } from 'lucide-react';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  entries: JournalEntry[];
}

export const ContpaqiExportModal: React.FC<Props> = ({ isOpen, onClose, entries }) => {
  const [activeTab, setActiveTab] = useState<'pol' | 'excel'>('pol');
  const [copied, setCopied] = useState(false);

  if (!isOpen) return null;

  const polContent = generateContpaqiPolFile(entries);
  const csvContent = generateContpaqiExcelCsv(entries);

  // Validaciones globales
  let totalDebits = 0;
  let totalCredits = 0;
  let allBalanced = true;
  const validationErrors: string[] = [];

  for (const entry of entries) {
    const val = validateJournalEntryForContpaqi(entry);
    totalDebits += val.totalDebits;
    totalCredits += val.totalCredits;
    if (!val.isValid) {
      allBalanced = false;
      validationErrors.push(...val.errors);
    }
  }

  const handleCopy = () => {
    const textToCopy = activeTab === 'pol' ? polContent : csvContent;
    navigator.clipboard.writeText(textToCopy);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleDownloadCsv = () => {
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `polizas_kontia_${new Date().toISOString().substring(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="fixed inset-0 z-[120] flex items-center justify-center p-4 lg:pl-[264px] bg-slate-900/60 backdrop-blur-sm">
      <div className="relative w-full max-w-4xl bg-white rounded-xl shadow-2xl border border-slate-200 overflow-hidden flex flex-col max-h-[90vh]">
        
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 bg-slate-50">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-blue-700 text-white flex items-center justify-center font-bold text-xs">
              POL
            </div>
            <div>
              <h3 className="font-semibold text-slate-900 text-sm">Exportador Nativo CONTPAQi Contabilidad</h3>
              <p className="text-xs text-slate-500">
                Estructura posicional estándar (.pol) y plantilla para carga masiva de pólizas
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg hover:bg-slate-100 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Barra de validación de partida doble */}
        <div className="px-6 py-3 bg-white border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-4 text-xs">
            <span className="text-slate-600 font-medium">
              Pólizas listas: <strong className="text-slate-900 font-mono-data">{entries.length}</strong>
            </span>
            <span className="text-slate-300">|</span>
            <span className="text-slate-600">
              Total Cargos (Debe): <strong className="text-emerald-700 font-mono-data">${totalDebits.toLocaleString('es-MX', { minimumFractionDigits: 2 })}</strong>
            </span>
            <span className="text-slate-300">|</span>
            <span className="text-slate-600">
              Total Abonos (Haber): <strong className="text-blue-700 font-mono-data">${totalCredits.toLocaleString('es-MX', { minimumFractionDigits: 2 })}</strong>
            </span>
          </div>

          <div>
            {allBalanced ? (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold text-emerald-800 bg-emerald-50 rounded-md border border-emerald-200">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                Partida Doble Validada (100% Cuadrada)
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold text-rose-800 bg-rose-50 rounded-md border border-rose-200">
                <AlertTriangle className="w-3.5 h-3.5 text-rose-600" />
                Discrepancia detectada
              </span>
            )}
          </div>
        </div>

        {/* Tabs de formato */}
        <div className="px-6 pt-3 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
          <div className="flex gap-2">
            <button
              onClick={() => setActiveTab('pol')}
              className={`px-3 py-2 text-xs font-semibold rounded-t-lg border-b-2 transition-colors ${
                activeTab === 'pol'
                  ? 'border-blue-600 text-blue-700 bg-white'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              Archivo Plano CONTPAQi (.pol)
            </button>
            <button
              onClick={() => setActiveTab('excel')}
              className={`px-3 py-2 text-xs font-semibold rounded-t-lg border-b-2 transition-colors ${
                activeTab === 'excel'
                  ? 'border-blue-600 text-blue-700 bg-white'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              Layout Excel / CSV
            </button>
          </div>

          <div className="flex items-center gap-2 pb-1.5">
            <button
              onClick={handleCopy}
              className="flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white hover:bg-slate-100 rounded-lg border border-slate-200 transition-colors"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
              {copied ? 'Copiado' : 'Copiar'}
            </button>
            {activeTab === 'pol' ? (
              <button
                onClick={() => downloadContpaqiPol(entries)}
                className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors shadow-sm"
              >
                <Download className="w-3.5 h-3.5" />
                Descargar .pol
              </button>
            ) : (
              <button
                onClick={handleDownloadCsv}
                className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-500 rounded-lg transition-colors shadow-sm"
              >
                <Download className="w-3.5 h-3.5" />
                Descargar CSV
              </button>
            )}
          </div>
        </div>

        {/* Visor de código / archivo */}
        <div className="flex-1 overflow-y-auto p-6 bg-slate-950 font-mono-data text-xs text-slate-200 leading-relaxed select-all">
          <pre className="whitespace-pre">
            {activeTab === 'pol' ? polContent : csvContent}
          </pre>
        </div>

        {/* Footer explicativo */}
        <div className="px-6 py-3 bg-slate-50 border-t border-slate-200 text-xs text-slate-500 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <FileText className="w-4 h-4 text-slate-400" />
            <span>Formato oficial: Encabezado 'P' (YYYYMMDD, Tipo 1/2/3) y movimientos 'C' con cuenta a 12 dígitos y UUID.</span>
          </div>
          <span className="font-mono-data text-[11px] text-slate-400">Codificación: Windows-1252 ANSI</span>
        </div>

      </div>
    </div>
  );
};
