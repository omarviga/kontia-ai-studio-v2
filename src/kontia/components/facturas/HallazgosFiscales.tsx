import { AlertCircle, AlertTriangle } from 'lucide-react';
import type { IssuedPaymentFinding } from '@/kontia/services/issuedInvoicesView';
import { FiscalRiskPanel } from './FiscalRiskPanel';

/**
 * Hallazgos fiscales del comprobante (público en general, método/forma,
 * InformaciónGlobal). Las reglas viven en `issuedPaymentFindings`; aquí solo se
 * muestran, no se reimplementan.
 *
 * No bloquea nada: KONTIA detecta y explica, no cancela ni reemite.
 * Sin hallazgos no se renderiza nada (nada de «sin hallazgos» ocupando espacio).
 */
export function HallazgosFiscales({ hallazgos }: { hallazgos: IssuedPaymentFinding[] }) {
  if (hallazgos.length === 0) return null;

  const errores = hallazgos.filter((h) => h.severity === 'error');
  const advertencias = hallazgos.filter((h) => h.severity === 'warning');

  return (
    <div className="space-y-2">
      <section className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4" aria-label="Hallazgos fiscales">
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-headline-sm">Hallazgos fiscales</h3>
          <div className="flex gap-1.5">
            {errores.length > 0 && <BadgeLocal tono="error">{errores.length} error(es)</BadgeLocal>}
            {advertencias.length > 0 && <BadgeLocal tono="warning">{advertencias.length} advertencia(s)</BadgeLocal>}
          </div>
        </div>

        <ul className="mt-3 space-y-2">
          {errores.map((h) => (
            <li key={h.code} className="flex items-start gap-2 rounded-lg border border-error/40 bg-error-container/20 p-2.5">
              <AlertCircle size={16} className="mt-0.5 shrink-0 text-error" aria-hidden="true" />
              <div className="min-w-0">
                <p className="font-label-xs uppercase tracking-wide text-error">{h.code}</p>
                <p className="font-body-sm text-on-surface">{h.message}</p>
              </div>
            </li>
          ))}
          {advertencias.map((h) => (
            <li key={h.code} className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning-container/20 p-2.5">
              <AlertTriangle size={16} className="mt-0.5 shrink-0 text-warning" aria-hidden="true" />
              <div className="min-w-0">
                <p className="font-label-xs uppercase tracking-wide text-warning">{h.code}</p>
                <p className="font-body-sm text-on-surface">{h.message}</p>
              </div>
            </li>
          ))}
        </ul>

        <p className="mt-3 font-label-xs text-on-surface-variant">
          KONTIA detecta y explica; no cancela ni reemite. La corrección del XML es decisión del despacho.
        </p>
      </section>

      {/* Detalle legal del riesgo fiscal, si el hallazgo lo trae. */}
      <FiscalRiskPanel findings={hallazgos} />
    </div>
  );
}

function BadgeLocal({ tono, children }: { tono: 'error' | 'warning'; children: React.ReactNode }) {
  const clase = tono === 'error'
    ? 'bg-error-container text-on-error-container'
    : 'bg-warning-container text-on-warning-container';
  return <span className={`rounded-full px-2 py-0.5 font-label-xs ${clase}`}>{children}</span>;
}
