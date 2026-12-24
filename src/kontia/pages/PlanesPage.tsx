import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowUpRight, Check } from 'lucide-react';
import { Page, PageHeader } from '../components/ui/page';
import { buttonVariants } from '../components/ui/button';
import { cn } from '../lib/utils';
import { PILOT_TERMS, PLANS, annualMonthly, annualTotal } from '../lib/plans';

/**
 * PlanesPage — catálogo informativo de planes y condiciones del piloto beta.
 *
 * Muestra los precios oficiales (lista y tarifa fundador) y deriva la
 * contratación formal a Orden de Servicio y transferencia SPEI vía WhatsApp.
 */

const WHATSAPP_NUMBER = '524171308050';

function waLink(planName: string): string {
  const texto = `Hola, soy responsable de un despacho contable y quiero solicitar el piloto de 30 días o cotización de KONTIA Cloud (plan ${planName}).`;
  return `https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(texto)}`;
}

export default function PlanesPage() {
  const [periodo, setPeriodo] = useState<'mensual' | 'anual'>('mensual');

  return (
    <Page>
      <PageHeader
        eyebrow="Planes y precios"
        title="Planes para despachos"
        description="Por RFC administrados, con SAT, conciliación asistida, pólizas sujetas a aprobación, obligaciones y portal del dueño."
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
          const precioLista = periodo === 'mensual' ? plan.monthly : annualTotal(plan.monthly);
          const precioFundador =
            plan.founderMonthly != null
              ? periodo === 'mensual'
                ? plan.founderMonthly
                : annualTotal(plan.founderMonthly)
              : null;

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
                  Recomendado · Plan del piloto
                </span>
              )}
              {plan.customQuote && (
                <span className="mb-3 block font-label-xs font-semibold uppercase tracking-[0.08em] text-on-surface-variant">
                  16–30+ RFC · Cotización a medida
                </span>
              )}
              <h2 className="font-headline-md text-on-surface">{plan.name}</h2>
              <p className="mt-1.5 font-body-sm text-on-surface-variant">
                {plan.rfcs} RFC · {plan.users} usuarios ·{' '}
                {plan.banksPerRfc != null ? `${plan.banksPerRfc} banco(s)/RFC` : 'bancos a medida'} ·
                historial {plan.history}
              </p>

              <div className="mt-5 flex flex-wrap items-baseline gap-2">
                {precioFundador != null ? (
                  <>
                    <span className="font-headline-xl tabular-nums text-on-surface">
                      ${precioFundador.toLocaleString('es-MX')}
                    </span>
                    <span className="font-body-sm text-on-surface-variant">
                      /{periodo === 'mensual' ? 'mes' : 'año'} fundador
                    </span>
                    <span className="font-label-xs text-on-surface-variant line-through">
                      ${precioLista.toLocaleString('es-MX')} lista
                    </span>
                  </>
                ) : (
                  <>
                    <span className="font-headline-xl tabular-nums text-on-surface">
                      ${precioLista.toLocaleString('es-MX')}
                    </span>
                    <span className="font-body-sm text-on-surface-variant">
                      /{periodo === 'mensual' ? 'mes' : 'año'}
                    </span>
                  </>
                )}
              </div>
              {periodo === 'anual' && (
                <p className="mt-1 font-label-sm text-on-surface-variant">
                  equivale a $
                  {annualMonthly(plan.founderMonthly ?? plan.monthly).toLocaleString('es-MX')}/mes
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
                {plan.customQuote ? 'Solicitar cotización' : 'Solicitar piloto / Orden'}
                <ArrowUpRight size={14} aria-hidden="true" />
              </a>
            </article>
          );
        })}
      </div>

      <section className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4 text-sm">
        <h3 className="font-semibold text-on-surface">
          Estructura del piloto beta ({PILOT_TERMS.durationDays} días) y cobro por SPEI
        </h3>
        <p className="mt-1.5 font-body-sm leading-relaxed text-on-surface-variant">
          Precios en MXN + IVA del 16% pagaderos por transferencia SPEI con emisión de CFDI a
          nombre del despacho. El piloto dura {PILOT_TERMS.durationDays} días naturales sin
          renovación automática (cupo de {PILOT_TERMS.maxActivePilots} pilotos activos simultáneos);{' '}
          {PILOT_TERMS.creditCondition}, congelando la tarifa fundador durante{' '}
          {PILOT_TERMS.protectedMonths} meses. Validado actualmente para{' '}
          <strong className="text-on-surface">{PILOT_TERMS.validatedRegime}</strong>;{' '}
          {PILOT_TERMS.roadmapRegimes}. No incluye timbrado de CFDI ni presentación de declaraciones
          ante el SAT. Consulta nuestros{' '}
          <Link to="/terminos" className="font-medium text-primary underline">
            Términos y condiciones
          </Link>{' '}
          y{' '}
          <Link to="/privacidad" className="font-medium text-primary underline">
            Aviso de privacidad
          </Link>
          .
        </p>
      </section>
    </Page>
  );
}
