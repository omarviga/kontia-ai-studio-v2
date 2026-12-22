// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Pestañas del flujo de nómina (patrón B.1)
 * ---------------------------------------------------------------------------
 * Consolida los 5 destinos de nómina en una sola vista maestra con pestañas:
 * nómina y dispersión, chekador, IMSS e INFONAVIT, calculadora y SUA e IDSE.
 */
import { NavLink } from 'react-router-dom';

const PESTANAS = [
  { to: '/nomina', label: 'Nómina y dispersión', end: true },
  { to: '/nomina/chekador', label: 'Chekador' },
  { to: '/nomina/imss', label: 'IMSS e INFONAVIT' },
  { to: '/nomina/calculadora', label: 'Calculadora' },
  { to: '/nomina/sua', label: 'SUA e IDSE' },
  { to: '/nomina/isr', label: 'Validación ISR Anexo 8' },
];

export function NominaTabs() {
  return (
    <nav aria-label="Nómina" className="flex flex-wrap gap-1 border-b border-outline-variant pb-2">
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
