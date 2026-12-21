import { NavLink } from 'react-router-dom';

/**
 * Pestañas de la sección única de comprobantes: Bandeja, Emitidas y Recibidas
 * comparten encabezado y navegación; cada vista conserva su ruta.
 */
const PESTANAS = [
  { to: '/facturas', label: 'Facturas' },
  { to: '/reportes/cfdi-emitidos', label: 'Emitidas' },
  { to: '/reportes/cfdi-recibidos', label: 'Recibidas' },
] as const;

export function ComprobantesTabs() {
  return (
    <nav aria-label="Comprobantes" className="flex flex-wrap gap-2">
      {PESTANAS.map((p) => (
        <NavLink
          key={p.to}
          to={p.to}
          className={({ isActive }) =>
            `rounded-lg border px-3 py-1.5 font-label-sm font-semibold ${isActive ? 'border-primary bg-primary text-on-primary' : 'border-outline-variant text-on-surface'}`
          }
        >
          {p.label}
        </NavLink>
      ))}
    </nav>
  );
}
