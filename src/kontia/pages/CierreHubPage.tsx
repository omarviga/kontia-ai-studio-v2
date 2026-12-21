/**
 * KONTIA — Cierre unificado (fase 5 de la simplificación de navegación)
 * ---------------------------------------------------------------------------
 * Un solo flujo con pestañas para el cierre del mes, en su orden natural:
 * Diagnóstico → Periodos y cierres → Cierre guiado → Revisión fiscal →
 * Paquete mensual SAT. Cada pestaña reutiliza la página existente; las rutas
 * antiguas redirigen aquí con el `tab` correspondiente.
 *
 * No cambia motores ni consultas: sólo compone páginas que ya existían.
 */
import { useSearchParams } from 'react-router-dom';
import { MonthlyClosePage } from './MonthlyClosePage';
import { CierrePage } from './CierrePage';
import CierreMensualPage from './CierreMensualPage';
import { RevisionConceptosPage } from './RevisionConceptosPage';
import PaqueteMensualPage from './PaqueteMensualPage';

const TABS = [
  { id: 'diagnostico', label: 'Diagnóstico' },
  { id: 'periodos', label: 'Periodos y cierres' },
  { id: 'guiado', label: 'Cierre guiado' },
  { id: 'revision', label: 'Revisión fiscal' },
  { id: 'paquete', label: 'Paquete mensual SAT' },
] as const;

type TabId = (typeof TABS)[number]['id'];

export default function CierreHubPage() {
  const [params, setParams] = useSearchParams();
  const tab = (params.get('tab') as TabId) ?? 'diagnostico';
  return (
    <div className="space-y-4">
      <nav
        role="tablist"
        aria-label="Cierre"
        className="flex flex-wrap gap-1 border-b border-outline-variant"
      >
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => setParams({ tab: t.id })}
            className={
              'rounded-t-lg px-4 py-2 font-label-sm transition-colors ' +
              (tab === t.id
                ? 'border-b-2 border-primary font-semibold text-primary'
                : 'text-on-surface-variant hover:text-on-surface')
            }
          >
            {t.label}
          </button>
        ))}
      </nav>
      <div role="tabpanel" aria-label={TABS.find((t) => t.id === tab)?.label}>
        {tab === 'diagnostico' && <MonthlyClosePage />}
        {tab === 'periodos' && <CierrePage />}
        {tab === 'guiado' && <CierreMensualPage />}
        {tab === 'revision' && <RevisionConceptosPage />}
        {tab === 'paquete' && <PaqueteMensualPage />}
      </div>
    </div>
  );
}
