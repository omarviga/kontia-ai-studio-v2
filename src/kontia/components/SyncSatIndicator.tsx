/**
 * KONTIA — Indicador global de sincronización SAT (C.2)
 * ---------------------------------------------------------------------------
 * Muestra en el encabezado cuántas solicitudes de descarga SAT están en proceso
 * o esperando captcha/worker, y enlaza directo a la Bandeja CFDI para ver
 * período y progreso detallado.
 */
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { RefreshCw } from 'lucide-react';
import { useAuth } from '@/kontia/contexts/AuthContext';
import { getSupabase } from '@/kontia/lib/supabase';

const PENDIENTES = ['running', 'awaiting_captcha', 'awaiting_worker'];

export function SyncSatIndicator() {
  const { activeOrganization } = useAuth();
  const orgId = activeOrganization?.id ?? null;

  const q = useQuery({
    queryKey: ['sat-descargas-en-curso', orgId],
    enabled: !!orgId,
    refetchInterval: 10000,
    queryFn: async () => {
      const sb = getSupabase();
      const { data, error } = await sb
        .from('sat_initial_download_requests')
        .select('id,status,date_from,date_to')
        .eq('organization_id', orgId!)
        .in('status', PENDIENTES);
      if (error) throw error;
      const rows = data ?? [];
      const enEjecucion = rows.filter((r) => r.status === 'running' || r.status === 'awaiting_captcha').length;
      const enCola = rows.filter((r) => r.status === 'awaiting_worker').length;
      return { total: rows.length, enEjecucion, enCola };
    },
  });

  const info = q.data;
  if (!info || info.total === 0) return null;

  const etiqueta =
    info.enEjecucion > 0
      ? `SAT: ${info.enEjecucion} descargando`
      : `SAT: ${info.enCola} en cola`;

  return (
    <Link
      to="/contabilidad/bandeja-cfdi"
      className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-800 hover:bg-amber-100"
      title="Ver período y progreso de descarga SAT en la bandeja"
      role="status"
    >
      <RefreshCw size={13} aria-hidden="true" className={info.enEjecucion > 0 ? 'animate-spin' : ''} />
      {etiqueta}
    </Link>
  );
}
