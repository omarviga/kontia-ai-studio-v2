import { AlertTriangle, Scale } from 'lucide-react';
import type { IssuedPaymentFinding } from '@/kontia/services/issuedInvoicesView';

/**
 * Explica el riesgo fiscal de un comprobante con observaciones.
 *
 * El panel separa tres cosas que suelen mezclarse:
 *   1. El efecto fiscal (deducción/acreditamiento).
 *   2. La sanción potencial y su fundamento.
 *   3. La acción recomendada.
 *
 * No afirma que la autoridad ya haya sancionado ni que exista un delito.
 */
export function FiscalRiskPanel({ findings }: { findings: IssuedPaymentFinding[] }) {
  const conRiesgo = findings.filter((f) => f.risk);
  if (conRiesgo.length === 0) return null;

  const unicos = [...new Map(conRiesgo.map((f) => [f.risk!.impacto, f.risk!])).values()];
  const hayError = findings.some((f) => f.severity === 'error');

  return (
    <section
      className={`mt-3 rounded-xl border p-3 ${hayError ? 'border-amber-300 bg-amber-50/70' : 'border-sky-200 bg-sky-50/70'}`}
      aria-label="Riesgo fiscal del comprobante"
    >
      <div className="flex items-start gap-2">
        {hayError ? <AlertTriangle size={18} className="mt-0.5 shrink-0 text-amber-700" aria-hidden="true" /> : <Scale size={18} className="mt-0.5 shrink-0 text-sky-700" aria-hidden="true" />}
        <div className="min-w-0">
          <h3 className="font-semibold text-slate-900">Riesgo fiscal</h3>
          <p className="mt-1 text-xs text-slate-700">
            {hayError
              ? 'Este comprobante tiene una inconsistencia que puede afectar su deducción o acreditamiento y, según el caso, generar una multa.'
              : 'Este comprobante requiere revisión antes de usarlo fiscalmente.'}
          </p>
        </div>
      </div>

      <div className="mt-3 space-y-3">
        {unicos.map((riesgo) => (
          <div key={riesgo.impacto} className="rounded-lg border border-slate-200 bg-white/80 p-3 text-xs text-slate-700">
            <p><strong>Impacto:</strong> {riesgo.impacto}</p>
            {riesgo.multaExpedicion && <p className="mt-1"><strong>Multa potencial:</strong> {riesgo.multaExpedicion}</p>}
            {riesgo.multaCancelacion && <p className="mt-1"><strong>Si no se cancela a tiempo:</strong> {riesgo.multaCancelacion}</p>}
            <p className="mt-1"><strong>Consecuencia legal:</strong> {riesgo.consecuenciaLegal}</p>
            <p className="mt-1"><strong>Acción sugerida:</strong> {riesgo.accion}</p>
            <details className="mt-2">
              <summary className="cursor-pointer font-medium text-slate-600">Fundamento legal</summary>
              <ul className="mt-1 list-disc space-y-1 pl-5">
                {riesgo.fundamento.map((f) => <li key={f}>{f}</li>)}
              </ul>
            </details>
          </div>
        ))}
      </div>

      <p className="mt-3 text-[11px] leading-relaxed text-slate-500">
        Estimación orientativa con las multas del CFF vigentes a 2026. La autoridad determina la sanción según sus facultades, reincidencia y corrección; esto no sustituye asesoría fiscal ni jurídica.
      </p>
    </section>
  );
}
