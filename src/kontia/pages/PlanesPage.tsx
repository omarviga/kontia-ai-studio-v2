import { useState } from 'react';
import { ArrowUpRight, Check } from 'lucide-react';
import { Page, PageHeader } from '../components/ui/page';
import { buttonVariants } from '../components/ui/button';
import { cn } from '../lib/utils';
import { PLANS, annualMonthly, annualTotal } from '../lib/plans';

/**
 * PlanesPage — catálogo informativo de planes (sin pasarela de pagos).
 *
 * Muestra los 3 precios oficiales y deriva la conversión a venta asistida por
 * WhatsApp. No lee ni escribe `sat_subscription_plans`.
 */

// Número de WhatsApp de contacto comercial (confirmado por el cliente).
const WHATSAPP_NUMBER = '524171308050';

function waLink(planName: string): string {
  const texto = `Hola, soy responsable de un despacho contable y quiero solicitar una demostración de KONTIA (plan ${planName}).`;
  return `https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(texto)}`;
}

export default function PlanesPage() {
  const [periodo, setPeriodo] = useState<'mensual' | 'anual'>('mensual');

  return (
    <Page>
      <PageHeader
        eyebrow="Planes y precios"
        title="Planes para despachos"
        description="Por RFC administrados, con SAT, conciliación, contabilidad y portal del dueño. Compara y solicita una demostración."
      />

      <div className="flex flex-wrap items-center gap-3">
        <div
          role="group"
          aria-label="Periodo de facturación"
          className="inline-flex rounded-lg border border-outline-variant bg-surface-container-low p-1"
        >
          {(['mensual', 'anual'] as const).map((valor) => (
            <button
              key={valor}
              type="button"
              aria-pressed={periodo === valor}
              onClick={() => setPeriodo(valor)}
              className={cn(
                'rounded-md px-4 py-1.5 font-label-sm font-semibold transition-colors',
                periodo === valor
                  ? 'bg-surface-container-lowest text-on-surface shadow-card'
                  : 'text-on-surface-variant hover:text-on-surface'
              )}
            >
              {valor === 'mensual' ? 'Mensual' : 'Anual'}
            </button>
          ))}
        </div>
        {periodo === 'anual' && (
          <span className="font-label-sm font-semibold text-secondary">2 meses de regalo</span>
        )}
      </div>

      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
        {PLANS.map((plan) => {
          const recomendado = plan.name === 'Despacho';
          const precio = periodo === 'mensual' ? plan.monthly : annualTotal(plan.monthly);
          return (
            <article
              key={plan.name}
              className={cn(
                'flex flex-col rounded-[14px] border bg-surface-container-lowest p-6 shadow-card',
                recomendado ? 'border-secondary' : 'border-outline-variant'
              )}
            >
              {recomendado && (
                <span className="mb-3 block font-label-xs font-semibold uppercase tracking-[0.08em] text-secondary">
                  Recomendado
                </span>
              )}
              <h2 className="font-headline-md text-on-surface">{plan.name}</h2>
              <p className="mt-1.5 font-body-sm text-on-surface-variant">
                {plan.rfcs} RFC · {plan.users} usuarios · historial {plan.history}
              </p>

              <div className="mt-5 flex items-baseline gap-1.5">
                <span className="font-headline-xl tabular-nums text-on-surface">
                  ${precio.toLocaleString('es-MX')}
                </span>
                <span className="font-body-sm text-on-surface-variant">
                  /{periodo === 'mensual' ? 'mes' : 'año'}
                </span>
              </div>
              {periodo === 'anual' && (
                <p className="mt-1 font-label-sm text-on-surface-variant">
                  equivale a ${annualMonthly(plan.monthly).toLocaleString('es-MX')}/mes
                </p>
              )}

              <ul className="mt-5 flex-1 space-y-2.5">
                {plan.features.map((feature) => (
                  <li
                    key={feature}
                    className="flex items-start gap-2 font-body-sm text-on-surface-variant"
                  >
                    <Check size={15} className="mt-0.5 shrink-0 text-secondary" aria-hidden="true" />
                    <span>{feature}</span>
                  </li>
                ))}
              </ul>

              <a
                href={waLink(plan.name)}
                target="_blank"
                rel="noopener noreferrer"
                className={cn(
                  buttonVariants({ variant: recomendado ? 'primary' : 'secondary' }),
                  'mt-6 w-full'
                )}
              >
                Solicitar demo
                <ArrowUpRight size={14} aria-hidden="true" />
              </a>
            </article>
          );
        })}
      </div>

      <p className="max-w-[72ch] font-body-sm leading-relaxed text-on-surface-variant">
        Precios en MXN + IVA. Todos los planes incluyen descarga SAT (CIEC), conciliación
        bancaria, cuentas por cobrar y pagar, contabilidad y portal del dueño. Prueba de 30 días
        sin tarjeta. No incluye PAC ni timbrado: KONTIA prepara la información y tu PAC timbra.
        Cancela cuando quieras.
      </p>
    </Page>
  );
}
