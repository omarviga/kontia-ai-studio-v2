// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Pagos PPD y REP unificados
 * ---------------------------------------------------------------------------
 * Consolida en una sola vista con pestañas las tres pantallas de PPD / REP
 * que antes estaban separadas:
 *  - Registrar cobro PPD (/cobranza/ppd)
 *  - Facturas sin REP / Monitor automático (/rep → ?tab=monitor)
 *  - Complementos REP 2.0 (/rep/cobros → ?tab=complementos)
 *
 * Comparte la empresa activa del selector superior sin duplicar controles.
 */
import { lazy, Suspense } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { CobranzaTabs } from '../components/cobranza/CobranzaTabs';
import { useAuth } from '../contexts/AuthContext';
import { useActiveEntity } from '../hooks/useActiveEntity';

const CobrosPpdPage = lazy(() => import('./CobrosPpdPage'));
const RepPage = lazy(() => import('./RepPage'));
const RepFollowupPage = lazy(() => import('./RepFollowupPage'));

const TABS = [
  {
    id: 'cobros',
    label: 'Registrar cobro PPD',
    descripcion: 'Aplica una transferencia a una o varias facturas PPD y genera la propuesta contable.',
  },
  {
    id: 'monitor',
    label: 'Facturas sin REP',
    descripcion: 'Revisa qué CFDI PPD pagados tienen complemento vinculado y cuáles requieren seguimiento.',
  },
  {
    id: 'complementos',
    label: 'Complementos REP 2.0',
    descripcion: 'Valida evidencia fiscal (XML / SelloSAT) y referencias provisionales sin volver a descontar saldos.',
  },
] as const;

type TabId = (typeof TABS)[number]['id'];

function normalizarTab(raw: string | null): TabId {
  if (raw === 'monitor' || raw === 'complementos' || raw === 'cobros') return raw;
  return 'cobros';
}

export default function PagosPpdHubPage() {
  const [params, setParams] = useSearchParams();
  const { activeOrganization, activeLegalEntityId, configError } = useAuth();
  const { entities, entityId } = useActiveEntity(activeOrganization?.id ?? null);
  const tab = normalizarTab(params.get('tab'));
  const activaId = activeLegalEntityId ?? entityId;
  const empresaActiva = entities.find((e) => e.id === activaId) ?? null;
  const tabActual = TABS.find((t) => t.id === tab) ?? TABS[0];

  const cambiarTab = (next: TabId) => {
    const nextParams = new URLSearchParams();
    if (next !== 'cobros') nextParams.set('tab', next);
    setParams(nextParams, { replace: true });
  };

  return (
    <div className="mx-auto max-w-[1440px] space-y-4 p-space-md">
      <header className="flex flex-col gap-space-sm border-b border-outline-variant pb-space-md md:flex-row md:items-end md:justify-between">
        <div className="max-w-2xl">
          <p className="font-label-xs uppercase tracking-[0.14em] text-on-surface-variant">
            Cuentas por cobrar
          </p>
          <h1 className="mt-1 font-headline-sm font-semibold text-on-surface">
            Pagos PPD y REP
          </h1>
          <p className="mt-1 font-body-sm text-on-surface-variant">
            {tabActual.descripcion}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {empresaActiva && (
            <p className="font-label-xs text-on-surface-variant">
              Empresa activa:{' '}
              <span className="font-semibold text-on-surface">
                {empresaActiva.legal_name || empresaActiva.rfc}
              </span>
              {empresaActiva.legal_name ? ` · ${empresaActiva.rfc}` : ''}
            </p>
          )}
          <Link
            to="/conciliacion"
            className="inline-flex h-8 items-center rounded-lg border border-outline-variant bg-surface-container-lowest px-3 font-label-xs font-semibold text-on-surface hover:bg-surface-container-low"
          >
            Ir a Conciliación
          </Link>
          <Link
            to="/contabilidad/bandeja-inteligente"
            className="inline-flex h-8 items-center rounded-lg border border-outline-variant bg-surface-container-lowest px-3 font-label-xs font-semibold text-on-surface hover:bg-surface-container-low"
          >
            Buzón Inteligente
          </Link>
        </div>
      </header>

      {configError && (
        <div role="alert" className="rounded-xl border border-error/30 bg-error-container px-4 py-3 font-body-sm text-on-error-container">
          {configError}. Conecta tus credenciales de Supabase para registrar cobros PPD y validar complementos REP.
        </div>
      )}

      {!configError && !empresaActiva && (
        <div role="status" className="rounded-xl border border-outline-variant bg-surface-container-low px-4 py-3 font-body-sm text-on-surface-variant">
          Selecciona una empresa activa en el encabezado para consultar sus facturas PPD y complementos REP.
        </div>
      )}

      <CobranzaTabs />

      <nav
        role="tablist"
        aria-label="Secciones de pagos PPD y REP"
        className="flex flex-wrap gap-1 border-b border-outline-variant"
      >
        {TABS.map((t) => {
          const activa = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={activa}
              onClick={() => cambiarTab(t.id)}
              className={
                'rounded-t-lg px-4 py-2 font-label-sm transition-colors ' +
                (activa
                  ? 'border-b-2 border-primary font-semibold text-primary'
                  : 'text-on-surface-variant hover:text-on-surface')
              }
            >
              {t.label}
            </button>
          );
        })}
      </nav>

      <div role="tabpanel" aria-label={tabActual.label}>
        <Suspense
          fallback={
            <p className="py-6 font-body-sm text-on-surface-variant" role="status">
              Cargando {tabActual.label.toLowerCase()}…
            </p>
          }
        >
          {tab === 'cobros' && <CobrosPpdPage embedded />}
          {tab === 'monitor' && <RepPage embedded />}
          {tab === 'complementos' && <RepFollowupPage embedded />}
        </Suspense>
      </div>
    </div>
  );
}
