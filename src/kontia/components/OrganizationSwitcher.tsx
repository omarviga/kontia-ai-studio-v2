import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Building2, Check, ChevronsUpDown } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';

export function OrganizationSwitcher() {
  const { memberships, activeOrganization, switchOrganization } = useAuth();
  const [open, setOpen] = useState(false);

  if (!activeOrganization) {
    return (
      <div className="w-full p-space-sm bg-surface-container-low rounded-xl">
        <p className="font-label-sm text-on-surface-variant">
          Sin organización asignada
        </p>
      </div>
    );
  }

  const initial = activeOrganization.name.charAt(0).toUpperCase();

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="w-full p-space-sm bg-surface-container-low rounded-xl flex items-center justify-between cursor-pointer hover:bg-surface-container transition-colors"
      >
        <div className="flex items-center gap-space-sm min-w-0">
          <div className="w-8 h-8 rounded-lg bg-primary-container text-on-primary flex items-center justify-center font-headline-sm font-bold flex-shrink-0">
            {initial}
          </div>
          <div className="min-w-0 flex-1 text-left">
            <p className="font-label-md truncate leading-tight">
              {activeOrganization.name}
            </p>
            <p className="font-data-mono-sm text-on-surface-variant truncate">
              {activeOrganization.plan_tier}
            </p>
          </div>
        </div>
        <ChevronsUpDown size={18} className="text-on-surface-variant" aria-hidden="true" />
      </button>

      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
          <div className="absolute top-full left-0 right-0 mt-1 bg-surface-container-lowest rounded-xl shadow-lg border border-outline-variant z-50 py-space-xs">
            {memberships.map((m) => (
              <button
                type="button"
                key={m.id}
                onClick={() => {
                  switchOrganization(m.organization_id);
                  setOpen(false);
                }}
                className={`w-full px-space-sm py-space-xs flex items-center gap-space-sm hover:bg-surface-container-low transition-colors text-left ${
                  m.organization_id === activeOrganization.id ? 'bg-surface-container-low' : ''
                }`}
              >
                <div className="w-6 h-6 rounded-md bg-primary-container text-on-primary flex items-center justify-center font-label-sm font-bold flex-shrink-0">
                  {m.organization.name.charAt(0)}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="font-label-md truncate">{m.organization.name}</p>
                  <p className="font-label-xs text-on-surface-variant">{m.role}</p>
                </div>
                {m.organization_id === activeOrganization.id && (
                  <Check size={16} className="text-secondary" aria-hidden="true" />
                )}
              </button>
            ))}
            <div className="my-1 border-t border-outline-variant" />
            <Link
              to="/configuracion/empresas"
              onClick={() => setOpen(false)}
              className="w-full px-space-sm py-space-xs flex items-center gap-space-sm hover:bg-surface-container-low transition-colors text-left"
            >
              <div className="w-6 h-6 rounded-md bg-surface-container-high text-on-surface-variant flex items-center justify-center flex-shrink-0">
                <Building2 size={14} />
              </div>
              <div className="min-w-0 flex-1">
                <p className="font-label-md truncate">Empresas y RFC</p>
                <p className="font-label-xs text-on-surface-variant">Alta y configuración</p>
              </div>
            </Link>
          </div>
        </>
      )}
    </div>
  );
}
