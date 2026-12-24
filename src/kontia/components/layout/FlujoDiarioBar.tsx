import { Building2, CheckCircle2, ChevronRight } from 'lucide-react';
import { NavLink, useLocation } from 'react-router-dom';
import type { EntidadActiva } from '@/kontia/hooks/useActiveEntity';
import { PASOS_CICLO_MENSUAL, resolverPasoActivo } from '@/kontia/lib/navegacionOperativa';

interface Props {
  entidadActiva: EntidadActiva | null;
  totalEmpresas: number;
}

const RUTAS_SIN_BARRA_FLUJO = ['/configuracion/', '/clientes/nuevo'];

export function FlujoDiarioBar({ entidadActiva, totalEmpresas }: Props) {
  const { pathname, search } = useLocation();
  const ocultarEnRuta = RUTAS_SIN_BARRA_FLUJO.some((pref) => pathname.startsWith(pref));
  if (ocultarEnRuta) return null;

  const pasoActual = resolverPasoActivo(pathname);
  const enVistaMultiempresa = (pathname === '/' || pathname === '/tablero') && search.includes('tab=empresas');

  return (
    <nav
      aria-label="Flujo mensual del despacho"
      className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-outline-variant bg-surface-container-lowest px-3 py-2 print:hidden"
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="mr-1 hidden text-[11px] font-semibold uppercase tracking-wider text-on-surface-variant sm:inline">
          Flujo del mes:
        </span>
        {PASOS_CICLO_MENSUAL.map((paso, idx) => {
          const activo = pasoActual === paso.id;
          return (
            <div key={paso.id} className="flex items-center gap-1">
              <NavLink
                to={paso.ruta}
                title={paso.subtitulo}
                className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium transition-colors ${
                  activo
                    ? 'bg-secondary-container text-primary font-semibold'
                    : 'text-on-surface-variant hover:bg-surface-container-low hover:text-on-surface'
                }`}
              >
                <span
                  className={`inline-flex h-4 w-4 items-center justify-center rounded-full text-[10px] font-bold ${
                    activo
                      ? 'bg-primary text-on-primary'
                      : 'bg-surface-container-high text-on-surface-variant'
                  }`}
                >
                  {activo ? <CheckCircle2 size={11} aria-hidden="true" /> : paso.numero}
                </span>
                <span>{paso.titulo}</span>
              </NavLink>
              {idx < PASOS_CICLO_MENSUAL.length - 1 && (
                <ChevronRight size={13} className="hidden text-outline sm:inline" aria-hidden="true" />
              )}
            </div>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {entidadActiva && (
          <span
            className="inline-flex items-center gap-1.5 rounded-md bg-surface-container-low px-2 py-1 font-mono text-[11px] text-on-surface-variant"
            title={entidadActiva.legal_name ?? entidadActiva.rfc}
          >
            <span className="max-w-[140px] truncate font-sans font-medium text-on-surface">
              {entidadActiva.legal_name ?? 'Cliente activo'}
            </span>
            <span>·</span>
            <span>{entidadActiva.rfc}</span>
          </span>
        )}
        {totalEmpresas > 1 && !enVistaMultiempresa && (
          <NavLink
            to="/?tab=empresas"
            className="inline-flex items-center gap-1 rounded-lg border border-outline-variant px-2.5 py-1 text-xs font-medium text-primary hover:bg-secondary-container/40"
          >
            <Building2 size={13} aria-hidden="true" />
            <span>Clientes ({totalEmpresas})</span>
          </NavLink>
        )}
      </div>
    </nav>
  );
}
