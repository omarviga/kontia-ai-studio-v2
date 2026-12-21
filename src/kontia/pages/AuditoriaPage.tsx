// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Auditoría (solo lectura)
 * ---------------------------------------------------------------------------
 * Cierra el ciclo: decisión → persistencia → auditoría → CONSULTA.
 *
 * El sistema ya registraba 21 eventos en `audit_events` con cadena de hashes, pero no
 * había forma de verlos desde la aplicación: `/configuracion/auditoria` era un
 * placeholder. Registrar sin poder consultar es medio sistema de auditoría.
 *
 * ESTA PANTALLA NO ESCRIBE NADA. No corrige, no repara, no borra: la cadena es
 * inmutable por diseño y la única operación válida sobre ella es leerla y verificarla.
 *
 * DOS VERIFICACIONES, NO UNA
 *
 *   · ENLACE: cada evento declara como `previous_hash` el `current_hash` del anterior.
 *     Detecta borrados e inserciones.
 *   · CONTENIDO: se recalcula el hash del payload guardado. Detecta alteraciones.
 *
 * El contenido sólo es verificable en eventos que guardan `_hashed_at` (los escritos
 * después de la corrección). Los anteriores se informan como «solo enlace», sin fingir
 * que están verificados.
 */
import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@/kontia/contexts/AuthContext';
import {
  describirVerificacion,
  listarEventos,
  verificarCadena,
  type EventoAuditoria,
  type ResultadoVerificacion,
} from '@/kontia/services/auditQuery';

const COLOR_ESTADO: Record<string, string> = {
  integra: 'bg-emerald-500/15 text-emerald-800 border-emerald-700',
  parcial: 'bg-amber-500/15 text-amber-800 border-amber-700',
  rota: 'bg-red-500/15 text-red-300 border-red-700',
  vacia: 'bg-surface-container-high text-on-surface-variant border-outline-variant',
};

const COLOR_EVENTO: Record<string, string> = {
  match_approved: 'bg-emerald-500/15 text-emerald-800',
  journal_reversed: 'bg-amber-500/15 text-amber-800',
  match_rejected: 'bg-red-500/15 text-red-300',
  concept_reviewed: 'bg-sky-500/15 text-sky-800',
  correction_evaluated: 'bg-violet-500/15 text-violet-800',
};

const fecha = (iso: string) => {
  try {
    return new Date(iso).toLocaleString('es-MX');
  } catch {
    return iso;
  }
};

export function AuditoriaPage() {
  const { activeOrganization } = useAuth();
  const orgId = activeOrganization?.id ?? null;
  const [eventos, setEventos] = useState<EventoAuditoria[]>([]);
  const [verificacion, setVerificacion] = useState<ResultadoVerificacion | null>(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filtroActor, setFiltroActor] = useState('');
  const [filtroTipo, setFiltroTipo] = useState('');
  const [filtroEntidad, setFiltroEntidad] = useState('');
  const [filtroDesde, setFiltroDesde] = useState('');
  const [filtroHasta, setFiltroHasta] = useState('');

  const cargar = useCallback(async () => {
    // Sin empresa activa no se consulta NADA: la auditoría se lee por organización. Antes se
    // llamaba sin filtro y un usuario con dos empresas veía los eventos de la otra.
    if (!orgId) {
      setEventos([]);
      setVerificacion(null);
      setCargando(false);
      return;
    }
    setCargando(true);
    setError(null);
    try {
      const [evs, ver] = await Promise.all([
        listarEventos({ organizationId: orgId, limite: 200 }),
        verificarCadena(orgId),
      ]);
      setEventos(evs);
      setVerificacion(ver);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCargando(false);
    }
  }, [orgId]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  const descripcion = verificacion ? describirVerificacion(verificacion) : null;
  const tiposEvento = [...new Set(eventos.map((e) => e.event_type))].sort();
  const tiposEntidad = [...new Set(eventos.map((e) => e.entity_type ?? '').filter(Boolean))].sort();
  const filtrados = eventos.filter((e) => {
    const fechaEvento = String(e.created_at).slice(0, 10);
    if (filtroActor && !String(e.actor_id ?? '').toLowerCase().includes(filtroActor.toLowerCase())) return false;
    if (filtroTipo && e.event_type !== filtroTipo) return false;
    if (filtroEntidad && (e.entity_type ?? '') !== filtroEntidad) return false;
    if (filtroDesde && fechaEvento < filtroDesde) return false;
    if (filtroHasta && fechaEvento > filtroHasta) return false;
    return true;
  });

  return (
    <div className="max-w-6xl">
      <h1 className="font-headline-lg font-bold tracking-tight">Auditoría & Ajustes</h1>
      <p className="font-body-sm text-on-surface-variant mt-1">
        Cadena de custodia fiscal. Sólo lectura: los eventos son inmutables y no se
        pueden editar ni borrar.
      </p>

      {error && (
        <div className="mt-4 p-space-sm rounded-lg bg-error-container/40 border-l-2 border-error">
          <p className="font-label-xs text-on-error-container">{error}</p>
        </div>
      )}

      {/* Badge de integridad */}
      {descripcion && (
        <div
          className={`mt-4 p-space-sm rounded-xl border ${COLOR_ESTADO[descripcion.estado]}`}
        >
          <p className="font-label-xs uppercase tracking-wider opacity-80">
            Verificación de la cadena
          </p>
          <p className="font-body-sm font-semibold mt-0.5">{descripcion.titulo}</p>
          <p className="font-label-xs mt-1 opacity-90">{descripcion.detalle}</p>
        </div>
      )}

      {/* Contadores */}
      {verificacion && (
        <div className="mt-4 grid grid-cols-2 md:grid-cols-4 gap-space-sm">
          {[
            { etiqueta: 'Eventos', valor: verificacion.total },
            { etiqueta: 'Cadenas', valor: verificacion.cadenas },
            { etiqueta: 'Enlaces correctos', valor: `${verificacion.enlaces_ok}/${verificacion.total}` },
            {
              etiqueta: 'Contenido verificado',
              valor: `${verificacion.contenido_ok}/${verificacion.contenido_verificable}`,
            },
          ].map((c) => (
            <div
              key={c.etiqueta}
              className="p-space-sm rounded-xl bg-surface-container-lowest border border-outline-variant"
            >
              <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
                {c.etiqueta}
              </p>
              <p className="font-headline-lg font-bold tabular-nums mt-0.5">{c.valor}</p>
            </div>
          ))}
        </div>
      )}

      {verificacion && verificacion.primer_roto && (
        <div className="mt-4 p-space-sm rounded-lg bg-red-950/40 border border-red-800">
          <p className="font-label-xs text-red-200">
            Primer eslabón roto: <strong>{verificacion.primer_roto.event_type}</strong> ·{' '}
            {fecha(verificacion.primer_roto.created_at)}
          </p>
          <p className="font-label-xs text-red-200/80 mt-1">
            {verificacion.primer_roto.motivo}
          </p>
        </div>
      )}

      {/* Filtros de actividad */}
      <div className="mt-5 flex flex-wrap items-end gap-2 rounded-xl border border-outline-variant p-space-sm">
        <label className="font-label-xs text-on-surface-variant">
          Actor
          <input
            className="mt-1 block rounded-lg border border-outline-variant bg-surface-container-lowest px-2 py-1 font-body-sm"
            placeholder="actor_id"
            value={filtroActor}
            onChange={(e) => setFiltroActor(e.target.value)}
          />
        </label>
        <label className="font-label-xs text-on-surface-variant">
          Tipo de evento
          <select
            className="mt-1 block rounded-lg border border-outline-variant bg-surface-container-lowest px-2 py-1 font-body-sm"
            value={filtroTipo}
            onChange={(e) => setFiltroTipo(e.target.value)}
          >
            <option value="">Todos</option>
            {tiposEvento.map((t) => (
              <option key={t} value={t}>{t}</option>
            ))}
          </select>
        </label>
        <label className="font-label-xs text-on-surface-variant">
          Entidad
          <select
            className="mt-1 block rounded-lg border border-outline-variant bg-surface-container-lowest px-2 py-1 font-body-sm"
            value={filtroEntidad}
            onChange={(e) => setFiltroEntidad(e.target.value)}
          >
            <option value="">Todas</option>
            {tiposEntidad.map((t) => (
              <option key={t} value={t}>{t}</option>
            ))}
          </select>
        </label>
        <label className="font-label-xs text-on-surface-variant">
          Desde
          <input
            type="date"
            className="mt-1 block rounded-lg border border-outline-variant bg-surface-container-lowest px-2 py-1 font-body-sm"
            value={filtroDesde}
            onChange={(e) => setFiltroDesde(e.target.value)}
          />
        </label>
        <label className="font-label-xs text-on-surface-variant">
          Hasta
          <input
            type="date"
            className="mt-1 block rounded-lg border border-outline-variant bg-surface-container-lowest px-2 py-1 font-body-sm"
            value={filtroHasta}
            onChange={(e) => setFiltroHasta(e.target.value)}
          />
        </label>
        <button
          className="rounded-lg border border-outline-variant px-2 py-1 font-label-sm text-primary"
          onClick={() => {
            setFiltroActor('');
            setFiltroTipo('');
            setFiltroEntidad('');
            setFiltroDesde('');
            setFiltroHasta('');
          }}
        >
          Limpiar filtros
        </button>
      </div>

      {/* Tabla */}
      <div className="mt-6 rounded-xl border border-outline-variant overflow-hidden">
        <div className="px-space-sm py-2 bg-surface-container-high font-label-xs uppercase tracking-wider text-on-surface-variant flex items-center justify-between">
          <span>Eventos · más reciente primero</span>
          <span>{filtrados.length} de {eventos.length} registro(s)</span>
        </div>

        {cargando && (
          <p className="p-space-sm font-body-sm text-on-surface-variant">Verificando cadena…</p>
        )}
        {!cargando && eventos.length === 0 && (
          <p className="p-space-sm font-body-sm text-on-surface-variant">
            Sin eventos de auditoría.
          </p>
        )}

        <div className="divide-y divide-outline-variant max-h-[36rem] overflow-y-auto">
          {eventos.map((e) => {
            const contenidoVerificable =
              typeof e.payload._hashed_at === 'string' && Boolean(e.payload._hashed_at);
            return (
              <details key={e.id} className="group">
                <summary className="px-space-sm py-2 cursor-pointer hover:bg-surface-container-high/40">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`font-label-xs px-2 py-0.5 rounded-full ${
                        COLOR_EVENTO[e.event_type] ??
                        'bg-surface-container-high text-on-surface-variant'
                      }`}
                    >
                      {e.event_type}
                    </span>
                    <span className="font-label-xs text-on-surface-variant">
                      {fecha(e.created_at)}
                    </span>
                    <span className="font-mono font-label-xs">{e.referencia}</span>
                    <span className="ml-auto font-label-xs text-on-surface-variant">
                      {contenidoVerificable ? 'enlace + contenido' : 'solo enlace'}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 mt-1 font-mono font-label-xs text-on-surface-variant/80">
                    <span className="truncate">prev {e.previous_hash.slice(0, 16)}…</span>
                    <span>→</span>
                    <span className="truncate">curr {e.current_hash.slice(0, 16)}…</span>
                  </div>
                </summary>

                <div className="px-space-sm pb-space-sm space-y-2">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2 font-label-xs">
                    <p>
                      <span className="text-on-surface-variant">Actor: </span>
                      <span className="font-mono">{e.actor_id}</span>
                    </p>
                    <p>
                      <span className="text-on-surface-variant">Entidad: </span>
                      <span className="font-mono">
                        {e.entity_type ?? '—'}
                        {e.entity_id ? ` · ${e.entity_id.slice(0, 8)}…` : ''}
                      </span>
                    </p>
                    <p className="md:col-span-2 font-mono break-all">
                      <span className="text-on-surface-variant">previous_hash: </span>
                      {e.previous_hash}
                    </p>
                    <p className="md:col-span-2 font-mono break-all">
                      <span className="text-on-surface-variant">current_hash: </span>
                      {e.current_hash}
                    </p>
                  </div>
                  <div>
                    <p className="font-label-xs uppercase tracking-wider text-on-surface-variant mb-1">
                      Payload
                    </p>
                    <pre className="p-space-sm rounded-lg bg-surface-container-lowest border border-outline-variant font-mono font-label-xs overflow-x-auto whitespace-pre-wrap">
{JSON.stringify(e.payload, null, 2)}
                    </pre>
                  </div>
                  {!contenidoVerificable && (
                    <p className="font-label-xs text-amber-800">
                      Evento anterior a `_hashed_at`: el enlace es verificable, el
                      contenido no (el hash se calculó con una hora que no quedó
                      almacenada).
                    </p>
                  )}
                </div>
              </details>
            );
          })}
        </div>
      </div>

      <p className="mt-4 font-label-xs text-on-surface-variant">
        La cadena es append-only: un evento no se puede editar ni borrar sin invalidar
        todos los posteriores. Esta pantalla no ofrece acciones de escritura a propósito.
      </p>
    </div>
  );
}
