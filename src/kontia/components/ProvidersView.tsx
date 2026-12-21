import React, { useState } from 'react';
import { ShieldAlert, CheckCircle2, AlertTriangle, Search, Filter, ShieldCheck, Building2 } from 'lucide-react';

export const ProvidersView: React.FC = () => {
  const [filter, setFilter] = useState<'all' | 'critical' | 'observation' | 'clean'>('all');
  const [searchTerm, setSearchTerm] = useState('');

  const providers = [
    {
      id: 'prov-01',
      name: 'ACEROS DEL NORTE SA DE CV',
      rfc: 'ADN080522HN9',
      category: 'Materia prima · Acero',
      riskScore: 98,
      status: 'critical',
      statusLabel: '69-B Definitivo (EFOS)',
      riskAmount: '$847,220.00 MXN',
      cfdiCount: 3,
      opinion32d: 'Negativa',
      csf: 'Vencida'
    },
    {
      id: 'prov-02',
      name: 'CONSTRUCTORA VERTICE SA DE CV',
      rfc: 'CVE150312HH8',
      category: 'Servicios · Construcción',
      riskScore: 92,
      status: 'critical',
      statusLabel: '32-D Negativa + CSF Vencida',
      riskAmount: '$400,670.00 MXN',
      cfdiCount: 2,
      opinion32d: 'Negativa',
      csf: 'Vencida hace 45 días'
    },
    {
      id: 'prov-03',
      name: 'PROVEEDORA INDUSTRIAL ACEROS SA DE CV',
      rfc: 'PIA090312HN2',
      category: 'Materia prima · Metales',
      riskScore: 64,
      status: 'observation',
      statusLabel: '4 REPs Pendientes de Recibir',
      riskAmount: '$892,450.00 MXN',
      cfdiCount: 4,
      opinion32d: 'Positiva',
      csf: 'Vigente'
    },
    {
      id: 'prov-04',
      name: 'SERVICIOS LOGISTICOS DEL BAJIO SA DE CV',
      rfc: 'SLB180928JK3',
      category: 'Servicios · Fletes',
      riskScore: 48,
      status: 'observation',
      statusLabel: 'CSF Vence en 12 días',
      riskAmount: '$180,300.00 MXN',
      cfdiCount: 1,
      opinion32d: 'Positiva',
      csf: 'Por Vencer (12d)'
    },
    {
      id: 'prov-05',
      name: 'TECNOLOGIA Y SOFTWARE EMPRESARIAL SA DE CV',
      rfc: 'TSE120411PD2',
      category: 'Servicios · TI / Cloud',
      riskScore: 12,
      status: 'clean',
      statusLabel: 'Expediente 100% Completo',
      riskAmount: '$0.00',
      cfdiCount: 6,
      opinion32d: 'Positiva',
      csf: 'Vigente'
    },
    {
      id: 'prov-06',
      name: 'DISTRIBUIDORA DEL NORTE SA DE CV',
      rfc: 'DNO180211K91',
      category: 'Comercializadora Industrial',
      riskScore: 8,
      status: 'clean',
      statusLabel: 'Cumplimiento Total SAT',
      riskAmount: '$0.00',
      cfdiCount: 12,
      opinion32d: 'Positiva',
      csf: 'Vigente'
    }
  ];

  const filtered = providers.filter(p => {
    if (filter === 'critical' && p.status !== 'critical') return false;
    if (filter === 'observation' && p.status !== 'observation') return false;
    if (filter === 'clean' && p.status !== 'clean') return false;

    if (searchTerm.trim().length > 0) {
      const q = searchTerm.toLowerCase();
      return (p.name + ' ' + p.rfc + ' ' + p.category).toLowerCase().includes(q);
    }
    return true;
  });

  return (
    <div className="space-y-6">
      
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold font-display text-slate-900 tracking-tight">
            CRM Fiscal de Proveedores (KONTIA Shield™)
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Monitoreo en vivo de listas negras Art. 69-B, opiniones de cumplimiento 32-D, CSF y complementos REP
          </p>
        </div>

        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold px-2.5 py-1 bg-rose-50 text-rose-800 rounded-lg border border-rose-200">
            2 Críticos EFOS · 2 en Observación
          </span>
        </div>
      </div>

      {/* Filtros */}
      <div className="flex flex-col sm:flex-row items-center justify-between gap-3 bg-white p-3 rounded-xl border border-slate-200 shadow-xs">
        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg text-xs">
          <button
            onClick={() => setFilter('all')}
            className={`px-3 py-1.5 rounded-md font-medium transition-colors ${
              filter === 'all' ? 'bg-white text-slate-900 shadow-xs font-semibold' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Todos ({providers.length})
          </button>
          <button
            onClick={() => setFilter('critical')}
            className={`px-3 py-1.5 rounded-md font-medium transition-colors ${
              filter === 'critical' ? 'bg-white text-rose-800 shadow-xs font-semibold' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Críticos (2)
          </button>
          <button
            onClick={() => setFilter('observation')}
            className={`px-3 py-1.5 rounded-md font-medium transition-colors ${
              filter === 'observation' ? 'bg-white text-amber-800 shadow-xs font-semibold' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            En Observación (2)
          </button>
          <button
            onClick={() => setFilter('clean')}
            className={`px-3 py-1.5 rounded-md font-medium transition-colors ${
              filter === 'clean' ? 'bg-white text-emerald-800 shadow-xs font-semibold' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Cumplimiento 100% (2)
          </button>
        </div>

        <div className="relative w-full sm:w-72">
          <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Buscar por RFC o razón social..."
            className="w-full pl-9 pr-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs placeholder:text-slate-400 focus:outline-none focus:bg-white focus:ring-1 focus:ring-blue-600"
          />
        </div>
      </div>

      {/* Lista de Proveedores */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
        <table className="w-full text-xs">
          <thead className="bg-slate-50 text-slate-500 text-[11px] font-semibold uppercase tracking-wider border-b border-slate-200">
            <tr>
              <th className="px-4 py-3 text-left">Proveedor / Razón Social</th>
              <th className="px-4 py-3 text-left">Estatus SAT & Riesgo</th>
              <th className="px-4 py-3 text-right">Monto en Riesgo</th>
              <th className="px-4 py-3 text-center">Opinión 32-D</th>
              <th className="px-4 py-3 text-center">Constancia CSF</th>
              <th className="px-4 py-3 text-right">Score</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {filtered.map(p => (
              <tr key={p.id} className="hover:bg-slate-50/80 transition-colors">
                <td className="px-4 py-3.5">
                  <div className="flex items-center gap-2.5">
                    <div className="w-8 h-8 rounded-lg bg-slate-100 flex items-center justify-center font-bold text-slate-700 font-display">
                      {p.name.charAt(0)}
                    </div>
                    <div>
                      <span className="font-semibold text-slate-900 block leading-tight">{p.name}</span>
                      <span className="text-[11px] font-mono-data text-slate-500">{p.rfc} · {p.category}</span>
                    </div>
                  </div>
                </td>
                <td className="px-4 py-3.5">
                  <span className={`text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded ${
                    p.status === 'critical'
                      ? 'bg-rose-100 text-rose-800 border border-rose-200'
                      : p.status === 'observation'
                      ? 'bg-amber-100 text-amber-800 border border-amber-200'
                      : 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                  }`}>
                    {p.statusLabel}
                  </span>
                </td>
                <td className="px-4 py-3.5 text-right font-mono-data font-semibold text-slate-900">
                  {p.riskAmount}
                </td>
                <td className="px-4 py-3.5 text-center">
                  <span className={`text-[11px] font-medium ${
                    p.opinion32d === 'Positiva' ? 'text-emerald-700' : 'text-rose-700 font-bold'
                  }`}>
                    {p.opinion32d}
                  </span>
                </td>
                <td className="px-4 py-3.5 text-center font-mono-data text-[11px] text-slate-600">
                  {p.csf}
                </td>
                <td className="px-4 py-3.5 text-right font-mono-data font-bold text-sm">
                  <span className={p.riskScore >= 80 ? 'text-rose-700' : p.riskScore >= 40 ? 'text-amber-700' : 'text-emerald-700'}>
                    {p.riskScore}/100
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

    </div>
  );
};
