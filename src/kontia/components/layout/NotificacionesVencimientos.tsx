/**
 * KONTIA — Campana de vencimientos fiscales
 * ---------------------------------------------------------------------------
 * Carga las obligaciones abiertas de la entidad activa y muestra las que ya vencieron o vencen
 * dentro de la ventana de aviso. El estado de "vistas" vive en el navegador (localStorage) porque
 * es preferencia de lectura, no un hecho fiscal: no se escribe en la base.
 *
 * La lógica pura está en `src/services/notificacionesVencimientos.ts` y se prueba en
 * `test:notificaciones-vencimientos`. Este componente sólo consulta y pinta.
 */
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Bell } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { getSupabase } from '../../lib/supabase';
import {
  DIAS_AVISO_POR_OMISION,
  notificacionesNoVistas,
  resumirVencimientos,
  type NotificacionVencimiento,
} from '../../services/notificacionesVencimientos';

import { cargarVencimientos, fechaVencimientos } from '../../services/cargarVencimientos';

const VISTAS_PREFIX = 'kontia:vencimientos-vistos:';

function leerVistas(clave: string): string[] {
  try {
    const crudo = window.localStorage.getItem(clave);
    const valor = crudo ? JSON.parse(crudo) : [];
    return Array.isArray(valor) ? valor.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

function guardarVistas(clave: string, ids: string[]): void {
  try {
    window.localStorage.setItem(clave, JSON.stringify(ids));
  } catch {
    /* sin almacenamiento: la campana sigue funcionando, sólo no recuerda lo visto */
  }
}

const COLOR_SEVERIDAD: Record<NotificacionVencimiento['severidad'], string> = {
  vencida: 'bg-rose-600',
  vence_hoy: 'bg-amber-500',
  proxima: 'bg-sky-500',
};

export function NotificacionesVencimientos() {
  const { activeOrganization, activeLegalEntityId } = useAuth();
  const orgId = activeOrganization?.id ?? null;
  const [abierto, setAbierto] = useState(false);
  const hoy = fechaVencimientos();
  const claveVistas = `${VISTAS_PREFIX}${orgId ?? 'sin-organizacion'}:${activeLegalEntityId ?? 'sin-entidad'}`;
  const [vistas, setVistas] = useState<string[]>(() => leerVistas(claveVistas));

  useEffect(() => {
    setVistas(leerVistas(claveVistas));
    setAbierto(false);
  }, [claveVistas]);

  useEffect(() => {
    if (!abierto) return;
    const alPresionar = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setAbierto(false);
    };
    document.addEventListener('keydown', alPresionar);
    return () => document.removeEventListener('keydown', alPresionar);
  }, [abierto]);

  const { data, isError } = useQuery({
    queryKey: ['notificaciones-vencimientos', orgId, activeLegalEntityId, hoy],
    enabled: !!orgId,
    staleTime: 60_000,
    retry: false,
    queryFn: async (): Promise<NotificacionVencimiento[]> => {
      if (!orgId || !activeLegalEntityId) return [];
      return cargarVencimientos(orgId, activeLegalEntityId, hoy);
    },
  });

  const notificaciones = data ?? [];
  const pendientes = notificacionesNoVistas(notificaciones, vistas);
  const resumen = resumirVencimientos(notificaciones);

  if (!orgId || isError) return null;

  const alternar = () => {
    const siguiente = !abierto;
    setAbierto(siguiente);
    if (siguiente && pendientes.length > 0) {
      const ids = Array.from(new Set([...vistas, ...notificaciones.map((n) => n.id)]));
      guardarVistas(claveVistas, ids);
      setVistas(ids);
    }
  };

  return (
    <div className="relative">
      <button
        type="button"
        aria-label={
          pendientes.length > 0
            ? `Notificaciones de vencimientos: ${pendientes.length} sin revisar`
            : 'Notificaciones de vencimientos'
        }
        aria-expanded={abierto}
        aria-haspopup="dialog"
        title="Vencimientos fiscales"
        onClick={alternar}
        className="relative flex h-9 w-9 items-center justify-center rounded-lg text-on-surface-variant transition-colors hover:bg-surface-container-low hover:text-on-surface"
      >
        <Bell size={18} aria-hidden="true" />
        {pendientes.length > 0 && (
          <span className="absolute -right-0.5 -top-0.5 min-w-4 rounded-full bg-rose-600 px-1 text-center font-label-xs leading-4 text-white">
            {pendientes.length > 9 ? '9+' : pendientes.length}
          </span>
        )}
      </button>

      {abierto && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setAbierto(false)} aria-hidden="true" />
          <div
            role="dialog"
            aria-label="Notificaciones de vencimientos"
            className="absolute right-0 top-full z-50 mt-2 w-[min(22rem,calc(100vw-2rem))] rounded-xl border border-outline-variant bg-surface-container-lowest shadow-lg"
          >
            <div className="border-b border-outline-variant px-space-sm py-space-xs">
              <p className="font-label-md font-semibold">Vencimientos fiscales</p>
              <p className="font-label-xs text-on-surface-variant">
                {resumen.total === 0
                  ? 'Sin obligaciones abiertas en la ventana de aviso.'
                  : `${resumen.vencidas} vencida(s) · ${resumen.venceHoy} vence(n) hoy · ${resumen.proximas} próxima(s)`}
              </p>
            </div>
            {notificaciones.length > 0 ? (
              <ul className="max-h-80 divide-y divide-outline-variant overflow-y-auto">
                {notificaciones.map((n) => (
                  <li key={n.id} className="flex gap-space-xs px-space-sm py-space-xs">
                    <span
                      aria-hidden="true"
                      className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${COLOR_SEVERIDAD[n.severidad]}`}
                    />
                    <p className="font-body-sm text-on-surface">{n.mensaje}</p>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="px-space-sm py-space-md font-body-sm text-on-surface-variant">
                Nada urgente. Las obligaciones abiertas aparecerán aquí cuando falten{' '}
                {DIAS_AVISO_POR_OMISION} días o menos para su vencimiento.
              </p>
            )}
            <div className="border-t border-outline-variant px-space-sm py-space-xs">
              <Link
                to="/obligaciones"
                onClick={() => setAbierto(false)}
                className="font-label-sm font-semibold text-primary hover:underline"
              >
                Ver obligaciones
              </Link>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
