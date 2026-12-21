/**
 * KONTIA — Proveedores unificado (fase 4 de la simplificación de navegación)
 * ---------------------------------------------------------------------------
 * Una sola vista con pestañas para las tres pantallas de proveedores que antes
 * vivían repartidas: Proveedores y expediente, Cuentas por pagar (CxP) y
 * Cuentas bancarias de proveedores. Cada pestaña reutiliza la página existente;
 * las rutas antiguas redirigen aquí con el `tab` correspondiente.
 *
 * No cambia motores ni consultas: sólo compone páginas que ya existían.
 */
import { useSearchParams } from 'react-router-dom';
import { ProveedoresPage } from './ProveedoresPage';
import CarteraPage from './CarteraPage';
import { ProveedorCuentasPage } from './ProveedorCuentasPage';

const TABS = [
  { id: 'directorio', label: 'Proveedores y expediente' },
  { id: 'cxp', label: 'Cuentas por pagar' },
  { id: 'cuentas', label: 'Cuentas bancarias' },
] as const;

type TabId = (typeof TABS)[number]['id'];

export default function ProveedoresHubPage() {
  const [params, setParams] = useSearchParams();
  const tab = (params.get('tab') as TabId) ?? 'directorio';
  return (
    <div className="space-y-4">
      <nav
        role="tablist"
        aria-label="Proveedores"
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
        {tab === 'directorio' && <ProveedoresPage />}
        {tab === 'cxp' && <CarteraPage direction="received" />}
        {tab === 'cuentas' && <ProveedorCuentasPage />}
      </div>
    </div>
  );
}
