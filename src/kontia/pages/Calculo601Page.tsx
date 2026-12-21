/**
 * KONTIA — Cálculo 601 (Hito 4)
 * Ejecuta el motor, muestra bloqueos y totales. No presenta declaraciones.
 */
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useAuth } from '@/kontia/contexts/AuthContext';
import { getSupabase } from '@/kontia/lib/supabase';
import { Badge } from '@/kontia/components/ui/badge';
import { StatsCard } from '@/kontia/components/ui/stats-card';
import { ejecutarMotor601, type ResultadoEjecucion601 } from '@/kontia/services/fiscal/motor601Service';
import { cargarEmpresasYActiva } from '@/kontia/hooks/useActiveEntity';

const pesos = (centavos: number) =>
  (Number(centavos || 0) / 100).toLocaleString('es-MX', { style: 'currency', currency: 'MXN' });

export default function Calculo601Page() {
  const { activeOrganization } = useAuth();
  const orgId = activeOrganization?.id ?? null;
  const [searchParams] = useSearchParams();
  const entidadParam = searchParams.get('entidad');
  const [entityId, setEntityId] = useState<string | null>(null);
  const [year, setYear] = useState(new Date().getFullYear());
  const [month, setMonth] = useState(new Date().getMonth() + 1);
  const [coeficiente, setCoeficiente] = useState('');
  const [resultado, setResultado] = useState<ResultadoEjecucion601 | null>(null);
  const [corriendo, setCorriendo] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!orgId) return;
    void cargarEmpresasYActiva(orgId).then(({ entities, activa }) => {
      const lista = entities.map((e) => e.id);
      setEntityId(entidadParam && lista.includes(entidadParam) ? entidadParam : activa);
    });
  }, [orgId, entidadParam]);

  const ejecutar = async () => {
    if (!orgId || !entityId) return;
    setCorriendo(true);
    setError(null);
    try {
      const coef = coeficiente.trim() ? Number(coeficiente) : null;
      if (coef !== null && (!Number.isFinite(coef) || coef < 0 || coef > 1)) {
        throw new Error('El coeficiente debe estar entre 0 y 1.');
      }
      setResultado(await ejecutarMotor601({ organizationId: orgId, legalEntityId: entityId, year, month, coeficienteAnual: coef }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCorriendo(false);
    }
  };

  const r = resultado?.resultado;

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="font-headline-lg font-bold tracking-tight">Cálculo 601</h1>
          <p className="font-body-sm text-on-surface-variant">
            ISR/IVA determinista · snapshot inmutable · no presenta declaraciones
          </p>
        </div>
      </header>

      <section className="mt-4 grid gap-3 rounded-2xl border border-outline-variant p-space-md md:grid-cols-5">
        <label className="font-label-xs text-on-surface-variant">
          Año
          <input type="number" className="mt-1 w-full rounded-lg border border-outline-variant px-2 py-1.5" value={year} onChange={(e) => setYear(Number(e.target.value))} />
        </label>
        <label className="font-label-xs text-on-surface-variant">
          Mes
          <input type="number" min={1} max={12} className="mt-1 w-full rounded-lg border border-outline-variant px-2 py-1.5" value={month} onChange={(e) => setMonth(Number(e.target.value))} />
        </label>
        <label className="font-label-xs text-on-surface-variant">
          Coeficiente anterior (0–1)
          <input className="mt-1 w-full rounded-lg border border-outline-variant px-2 py-1.5" placeholder="Ej. 0.1234" value={coeficiente} onChange={(e) => setCoeficiente(e.target.value)} />
        </label>
        <div className="flex items-end">
          <button type="button" disabled={corriendo || !entityId} onClick={() => void ejecutar()} className="rounded-lg bg-primary px-3 py-1.5 font-label-sm font-semibold text-on-primary disabled:opacity-50">
            {corriendo ? 'Calculando…' : 'Ejecutar cálculo 601'}
          </button>
        </div>
      </section>

      {error && <p className="mt-3 rounded-lg border border-rose-300 bg-rose-50 p-2 font-body-sm text-rose-900">{error}</p>}

      {r && (
        <>
          <section className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <StatsCard titulo="Estado" valor={r.status} detalle={r.listoParaDeclarar ? 'Listo para revisión/exportación' : 'No listo para declarar'} tono={r.listoParaDeclarar ? 'positive' : 'warning'} icono="fact_check" />
            <StatsCard titulo="Base ISR" valor={pesos(r.consolidado.baseIsrCentavos)} detalle={`ISR anual ${pesos(r.consolidado.isrAnualCentavos)}`} tono="neutral" icono="account_balance" />
            <StatsCard titulo="IVA a cargo" valor={pesos(r.iva.aCargoCentavos)} detalle={`A favor ${pesos(r.iva.aFavorCentavos)}`} tono={r.iva.aCargoCentavos ? 'negative' : 'neutral'} icono="receipt_long" />
            <StatsCard titulo="Cobertura" valor={`${r.coverage.porcentaje.toFixed(0)}%`} detalle={`${r.coverage.asignadas}/${r.coverage.partidasResultado} partidas`} tono={r.coverage.estado === 'completa' ? 'positive' : 'negative'} icono="account_tree" />
          </section>

          {r.blockedReasons.length > 0 && (
            <section className="mt-4 rounded-2xl border border-amber-300 bg-amber-50 p-3">
              <p className="font-label-sm font-semibold text-amber-900">Bloqueos ({r.blockedReasons.length})</p>
              <ul className="mt-1 list-disc pl-5 font-body-sm text-amber-900">
                {r.blockedReasons.map((m) => <li key={m}>{m}</li>)}
              </ul>
            </section>
          )}

          <section className="mt-4 grid gap-3 md:grid-cols-2">
            <div className="rounded-2xl border border-outline-variant p-space-md">
              <p className="font-label-sm font-semibold">ISR</p>
              <dl className="mt-2 space-y-1 font-body-sm">
                <div className="flex justify-between"><dt>Ingresos</dt><dd>{pesos(r.consolidado.ingresosCentavos)}</dd></div>
                <div className="flex justify-between"><dt>Gastos</dt><dd>{pesos(r.consolidado.gastosCentavos)}</dd></div>
                <div className="flex justify-between"><dt>Deducciones autorizadas</dt><dd>{pesos(r.consolidado.deduccionesCentavos)}</dd></div>
                <div className="flex justify-between"><dt>Base</dt><dd>{pesos(r.consolidado.baseIsrCentavos)}</dd></div>
                <div className="flex justify-between"><dt>ISR anual 30 %</dt><dd>{pesos(r.consolidado.isrAnualCentavos)}</dd></div>
                <div className="flex justify-between"><dt>ISR provisional</dt><dd>{r.isr.isrProvisionalCentavos === null ? 'no calculado (falta coeficiente)' : pesos(r.isr.isrProvisionalCentavos)}</dd></div>
              </dl>
            </div>
            <div className="rounded-2xl border border-outline-variant p-space-md">
              <p className="font-label-sm font-semibold">IVA</p>
              <dl className="mt-2 space-y-1 font-body-sm">
                <div className="flex justify-between"><dt>Trasladado</dt><dd>{pesos(r.iva.trasladadoCentavos)}</dd></div>
                <div className="flex justify-between"><dt>Acreditable</dt><dd>{pesos(r.iva.acreditableCentavos)}</dd></div>
                <div className="flex justify-between"><dt>Retenido</dt><dd>{pesos(r.iva.retenidoCentavos)}</dd></div>
                <div className="flex justify-between"><dt>Saldo a favor anterior</dt><dd>{pesos(r.iva.saldoFavorAnteriorCentavos)}</dd></div>
                <div className="flex justify-between font-semibold"><dt>A cargo</dt><dd>{pesos(r.iva.aCargoCentavos)}</dd></div>
              </dl>
            </div>
          </section>

          <section className="mt-4 rounded-2xl border border-outline-variant p-space-md">
            <p className="font-label-sm font-semibold">Corridas y snapshot</p>
            <p className="mt-1 font-body-sm text-on-surface-variant">
              {resultado?.runs.length ?? 0} corrida(s) guardada(s) · hash {r.inputHash} · motor {r.version}
            </p>
            {r.warnings.length > 0 && <ul className="mt-2 list-disc pl-5 font-body-sm text-on-surface-variant">{r.warnings.map((w) => <li key={w}>{w}</li>)}</ul>}
          </section>

          <p className="mt-3 font-label-xs text-on-surface-variant">
            KONTIA no presenta declaraciones. Un cálculo “listo para declarar” significa que el contador
            puede revisarlo/exportarlo; la presentación sigue siendo humana.
          </p>
        </>
      )}
    </div>
  );
}
