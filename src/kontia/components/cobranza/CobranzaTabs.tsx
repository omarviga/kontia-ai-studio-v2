// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Pestañas del flujo de cobranza (patrón B.1)
 * ---------------------------------------------------------------------------
 * Consolida los 5 destinos de cobranza en una sola vista maestra con pestañas:
 * cuentas por cobrar, registrar pago, PUE, PPD y complementos de pago.
 */
import { NavLink } from 'react-router-dom';

const PESTANAS = [
  { to: '/cartera?tab=cxc', label: 'Cuentas por cobrar', end: false },
  { to: '/cobranza/registro', label: 'Registrar pago', end: true },
  { to: '/cobranza/pue', label: 'Pagos PUE', end: true },
  { to: '/cobranza/ppd', label: 'Pagos PPD y REP', end: false },
];

export function CobranzaTabs() {
  return (
    <nav aria-label="Cobranza" className="flex flex-wrap gap-1 border-b border-outline-variant pb-2">
      {PESTANAS.map((t) => (
        <NavLink
          key={t.to}
          to={t.to}
          end={t.end}
          className={({ isActive }) =>
            `rounded-full px-3 py-1.5 text-sm font-medium transition-colors ${
              isActive ? 'bg-primary text-on-primary' : 'text-on-surface-variant hover:bg-surface-container-high'
            }`
          }
        >
          {t.label}
        </NavLink>
      ))}
    </nav>
  );
}
