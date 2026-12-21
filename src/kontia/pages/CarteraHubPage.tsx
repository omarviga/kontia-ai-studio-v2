/**
 * KONTIA — Cartera unificada (fase 4 de la simplificación de navegación)
 * ---------------------------------------------------------------------------
 * Una sola vista con pestañas para las cuatro pantallas de cartera que antes
 * vivían repartidas: Clientes y cartera (CxC), Cuentas por cobrar, Cobranza por
 * lote y Antigüedad. Cada pestaña reutiliza la página existente; las rutas
 * antiguas redirigen aquí con el `tab` correspondiente.
 *
 * No cambia motores ni consultas: sólo compone páginas que ya existían.
 */
import { useSearchParams } from 'react-router-dom';
import CarteraPage from './CarteraPage';
import { CobranzaPage } from './CobranzaPage';
import { CollectionRunPage } from './CollectionRunPage';
import { AntiguedadPage } from './AntiguedadPage';

const TABS = [
  { id: 'clientes', label: 'Clientes y cartera' },
  { id: 'cxc', label: 'Cuentas por cobrar' },
  { id: 'lote', label: 'Cobranza por lote' },
  { id: 'antiguedad', label: 'Antigüedad' },
] as const;

type TabId = (typeof TABS)[number]['id'];

export default function CarteraHubPage() {
  const [params, setParams] = useSearchParams();
  const tab = (params.get('tab') as TabId) ?? 'clientes';
  return (
    <div className="space-y-4">
      <nav
        role="tablist"
        aria-label="Cartera"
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
        {tab === 'clientes' && <CarteraPage direction="issued" />}
        {tab === 'cxc' && <CobranzaPage />}
        {tab === 'lote' && <CollectionRunPage />}
        {tab === 'antiguedad' && <AntiguedadPage />}
      </div>
    </div>
  );
}
