/**
 * KONTIA — Tablero único (fase 3 de la simplificación de navegación)
 * ---------------------------------------------------------------------------
 * Una sola página de inicio con pestañas para los tres tableros que antes
 * vivían separados: Resumen (pulso de la empresa activa), Por empresa (volante
 * multiempresa del despacho) e Inteligencia (tablero ejecutivo financiero).
 * Cada pestaña reutiliza la página existente; las rutas antiguas redirigen
 * aquí con el `tab` correspondiente.
 *
 * No cambia motores ni consultas: sólo compone páginas que ya existían.
 */
import { useSearchParams } from 'react-router-dom';
import { useAuth } from '@/kontia/contexts/AuthContext';
import { useActiveEntity } from '@/kontia/hooks/useActiveEntity';
import { DashboardPage } from './DashboardPage';
import CentroOperacionesPage from './CentroOperacionesPage';
import InteligenciaPage from './InteligenciaPage';

const TABS = [
  { id: 'resumen', label: 'Resumen' },
  { id: 'empresas', label: 'Por empresa' },
  { id: 'inteligencia', label: 'Inteligencia' },
] as const;

type TabId = (typeof TABS)[number]['id'];

export default function TableroHubPage() {
  const { activeOrganization } = useAuth();
  const { entities } = useActiveEntity(activeOrganization?.id ?? null);
  const [params, setParams] = useSearchParams();
  const tabUrl = params.get('tab') as TabId | null;
  const tab: TabId = tabUrl && TABS.some((t) => t.id === tabUrl)
    ? tabUrl
    : entities.length > 1
      ? 'empresas'
      : 'resumen';

  return (
    <div className="space-y-4">
      <nav
        role="tablist"
        aria-label="Tablero"
        className="flex flex-wrap gap-1 border-b border-outline-variant"
      >
        {TABS.map((t) => {
          const etiqueta = t.id === 'empresas' && entities.length > 1
            ? `${t.label} (${entities.length})`
            : t.label;
          return (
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
              {etiqueta}
            </button>
          );
        })}
      </nav>
      <div role="tabpanel" aria-label={TABS.find((t) => t.id === tab)?.label}>
        {tab === 'resumen' && <DashboardPage />}
        {tab === 'empresas' && <CentroOperacionesPage />}
        {tab === 'inteligencia' && <InteligenciaPage />}
      </div>
    </div>
  );
}
