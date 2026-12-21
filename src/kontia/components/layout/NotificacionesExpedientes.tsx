import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { CalendarClock } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { estadoPlazo, listarExpedientesAbiertos } from '../../services/cfdiExpediente';

const hoy = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' });
const dinero = (n: number) => n.toLocaleString('es-MX', { style: 'currency', currency: 'MXN' });

/** Recordatorio in-app de expedientes vencidos, de hoy o próximos 7 días. */
export function NotificacionesExpedientes() {
  const { activeOrganization } = useAuth();
  const orgId = activeOrganization?.id ?? null;
  const [abierto, setAbierto] = useState(false);
  const query = useQuery({
    queryKey: ['cfdi-expedientes-recordatorios', orgId, hoy()],
    enabled: Boolean(orgId),
    retry: false,
    staleTime: 60_000,
    refetchInterval: 300_000,
    queryFn: () => listarExpedientesAbiertos(orgId!, null),
  });

  if (!orgId) return null;
  const pendientes = (query.data ?? []).filter((r) => ['vencido', 'hoy', 'proximo'].includes(estadoPlazo(r.fechaCompromiso, hoy())));
  if (query.isError || pendientes.length === 0) return null;

  return (
    <div className="relative">
      <button
        type="button"
        aria-label={`Expedientes con plazo: ${pendientes.length}`}
        aria-expanded={abierto}
        aria-haspopup="dialog"
        title="Expedientes fiscales con plazo"
        onClick={() => setAbierto((v) => !v)}
        className="relative flex h-9 w-9 items-center justify-center rounded-lg text-on-surface-variant transition-colors hover:bg-surface-container-low hover:text-on-surface"
      >
        <CalendarClock size={18} aria-hidden="true" />
        <span className="absolute -right-0.5 -top-0.5 min-w-4 rounded-full bg-amber-600 px-1 text-center font-label-xs leading-4 text-white">
          {pendientes.length > 9 ? '9+' : pendientes.length}
        </span>
      </button>
      {abierto && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setAbierto(false)} />
          <div className="absolute right-0 top-full z-50 mt-1 w-80 rounded-xl border border-outline-variant bg-surface-container-lowest p-3 shadow-lg">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-label-md font-semibold">Expedientes por vencer</h2>
              <span className="text-[11px] text-on-surface-variant">In-app</span>
            </div>
            <p className="mt-1 text-[11px] text-on-surface-variant">Fechas compromiso del despacho; no son plazos legales automáticos.</p>
            <ul className="mt-2 space-y-2">
              {pendientes.slice(0, 6).map((r) => (
                <li key={r.id} className="rounded-lg border border-outline-variant p-2 text-xs">
                  <div className="flex items-center justify-between gap-2"><strong className="truncate">{r.entidadNombre || r.receptor || 'Sin nombre'}</strong><span className={estadoPlazo(r.fechaCompromiso, hoy()) === 'vencido' ? 'text-red-700' : 'text-amber-700'}>{r.fechaCompromiso}</span></div>
                  <p className="mt-0.5 text-on-surface-variant">{r.entidadRfc} · {dinero(r.total)} · {r.prioridad}</p>
                </li>
              ))}
            </ul>
            <Link to="/reportes/cfdi-correcciones" onClick={() => setAbierto(false)} className="mt-3 block rounded-lg bg-primary px-3 py-2 text-center text-xs font-semibold text-on-primary">
              Abrir bandeja de expedientes
            </Link>
          </div>
        </>
      )}
    </div>
  );
}
