import { Building2 } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';

/**
 * Selector de entidad legal activa. Es la única fuente de verdad para todos
 * los módulos: evita que cada pantalla elija "la primera" con su propio orden.
 */
export function EntitySwitcher() {
  const { legalEntities, activeLegalEntity, setActiveLegalEntity } = useAuth();

  if (legalEntities.length === 0) return null;

  return (
    <div className="w-full px-space-sm py-space-xs">
      <label className="flex items-center gap-space-xs text-[11px] font-label-sm text-on-surface-variant">
        <Building2 size={12} aria-hidden="true" />
        RFC activo
      </label>
      <select
        className="mt-1 w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-2 py-1 text-xs font-data-mono-sm text-on-surface"
        value={activeLegalEntity?.id ?? ''}
        onChange={(e) => setActiveLegalEntity(e.target.value)}
        aria-label="Entidad legal activa"
      >
        {legalEntities.map((e) => (
          <option key={e.id} value={e.id}>
            {e.rfc ?? 'Sin RFC'} — {e.legal_name || 'Sin nombre'}
          </option>
        ))}
      </select>
    </div>
  );
}
