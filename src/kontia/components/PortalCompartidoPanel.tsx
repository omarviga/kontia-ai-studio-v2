/**
 * KONTIA — Panel de gestión de enlaces compartidos del portal del dueño
 * ---------------------------------------------------------------------------
 * Permite al contador elegir la vigencia (1–30 días), generar el enlace mágico,
 * compartirlo por copia, WhatsApp o correo, y consultar/revocar enlaces activos
 * persistidos en `shared_dashboards` (vía `listarEnlacesPortal`).
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  Globe,
  Mail,
  MessageCircle,
  RefreshCw,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import { Badge } from '@/kontia/components/ui/badge';
import { Button } from '@/kontia/components/ui/button';
import {
  OPCIONES_VIGENCIA_PORTAL,
  crearEnlacePortal,
  enlaceVigente,
  esOrigenDesarrollo,
  guardarOrigenPublicoPortal,
  leerOrigenPublicoPortal,
  listarEnlacesPortal,
  revocarEnlacePortal,
  tiempoRestanteEtiqueta,
  urlMailtoPortal,
  urlWhatsAppPortal,
  type EnlaceListado,
} from '@/kontia/services/portalCompartido';

export interface PortalCompartidoPanelProps {
  organizationId: string;
  legalEntityId: string | null;
  empresaNombre?: string;
  onCerrar?: () => void;
}

const fechaHoraCorta = (iso: string | null) => {
  if (!iso) return 'Sin visitas aún';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('es-MX', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
};

export function PortalCompartidoPanel({
  organizationId,
  legalEntityId,
  empresaNombre,
  onCerrar,
}: PortalCompartidoPanelProps) {
  const [diasVigencia, setDiasVigencia] = useState<number>(7);
  const [enlaces, setEnlaces] = useState<EnlaceListado[]>([]);
  const [cargandoLista, setCargandoLista] = useState(false);
  const [creando, setCreando] = useState(false);
  const [revocandoId, setRevocandoId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [enlaceNuevo, setEnlaceNuevo] = useState<{
    id: string;
    url: string;
    expiresAt: string;
    dias: number;
  } | null>(null);
  const [copiado, setCopiado] = useState(false);
  const [mostrarHistorial, setMostrarHistorial] = useState(false);
  const [origenPersonalizado, setOrigenPersonalizado] = useState<string | null>(() =>
    leerOrigenPublicoPortal(organizationId),
  );
  const [editandoOrigen, setEditandoOrigen] = useState(false);
  const [borradorOrigen, setBorradorOrigen] = useState(() =>
    leerOrigenPublicoPortal(organizationId) ?? '',
  );
  const [errorOrigen, setErrorOrigen] = useState<string | null>(null);

  useEffect(() => {
    const guardado = leerOrigenPublicoPortal(organizationId);
    setOrigenPersonalizado(guardado);
    setBorradorOrigen(guardado ?? '');
    setErrorOrigen(null);
  }, [organizationId]);

  const origenActual =
    typeof window !== 'undefined' ? window.location.origin : 'https://kontia.mx';
  const origenEfectivo = origenPersonalizado ?? origenActual;

  const cargarEnlaces = useCallback(async () => {
    setCargandoLista(true);
    setError(null);
    try {
      const lista = await listarEnlacesPortal(organizationId);
      setEnlaces(lista);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudieron consultar los enlaces activos.');
    } finally {
      setCargandoLista(false);
    }
  }, [organizationId]);

  useEffect(() => {
    void cargarEnlaces();
  }, [cargarEnlaces]);

  const ahoraIso = new Date().toISOString();

  const { activos, historial } = useMemo(() => {
    const vig: EnlaceListado[] = [];
    const hist: EnlaceListado[] = [];
    for (const item of enlaces) {
      if (enlaceVigente(item, ahoraIso)) vig.push(item);
      else hist.push(item);
    }
    return { activos: vig, historial: hist };
  }, [enlaces, ahoraIso]);

  const generar = async () => {
    if (!legalEntityId) return;
    setCreando(true);
    setError(null);
    try {
      const creado = await crearEnlacePortal({
        organizationId,
        legalEntityId,
        dias: diasVigencia,
        origen: origenEfectivo,
      });
      setEnlaceNuevo({
        id: creado.id,
        url: creado.url,
        expiresAt: creado.expiresAt,
        dias: creado.dias,
      });
      await cargarEnlaces();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo generar el enlace.');
    } finally {
      setCreando(false);
    }
  };

  const guardarDominioPublico = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorOrigen(null);
    try {
      const guardado = guardarOrigenPublicoPortal(organizationId, borradorOrigen);
      setOrigenPersonalizado(guardado);
      setBorradorOrigen(guardado ?? '');
      setEditandoOrigen(false);
    } catch (err) {
      setErrorOrigen(err instanceof Error ? err.message : 'URL inválida.');
    }
  };

  const restablecerDominioPublico = () => {
    guardarOrigenPublicoPortal(organizationId, '');
    setOrigenPersonalizado(null);
    setBorradorOrigen('');
    setErrorOrigen(null);
    setEditandoOrigen(false);
  };

  const revocar = async (id: string) => {
    setRevocandoId(id);
    setError(null);
    try {
      await revocarEnlacePortal(id);
      setEnlaceNuevo((prev) => (prev?.id === id ? null : prev));
      await cargarEnlaces();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo revocar el enlace.');
    } finally {
      setRevocandoId(null);
    }
  };

  const copiar = async () => {
    if (!enlaceNuevo) return;
    try {
      await navigator.clipboard.writeText(enlaceNuevo.url);
      setCopiado(true);
      setTimeout(() => setCopiado(false), 2000);
    } catch {
      /* el usuario puede copiar directamente del campo */
    }
  };

  const esDev = enlaceNuevo ? esOrigenDesarrollo(enlaceNuevo.url) : false;

  return (
    <section
      aria-label="Gestión de enlaces para el dueño"
      className="rounded-xl border border-primary/40 bg-surface-container-lowest p-space-md space-y-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="font-label-md font-semibold text-on-surface">
            Enlace ejecutivo para el dueño
          </p>
          <p className="font-body-sm text-on-surface-variant mt-0.5">
            Solo lectura y únicamente agregados: sin facturas, pólizas, RFC de terceros ni
            configuración.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-1.5 font-label-xs text-on-surface-variant">
            Vigencia
            <select
              aria-label="Vigencia del enlace"
              value={diasVigencia}
              onChange={(e) => setDiasVigencia(Number(e.target.value))}
              className="h-8 rounded-lg border border-outline-variant bg-surface px-2 font-label-xs text-on-surface"
            >
              {OPCIONES_VIGENCIA_PORTAL.map((opt) => (
                <option key={opt.dias} value={opt.dias}>
                  {opt.etiqueta}
                </option>
              ))}
            </select>
          </label>
          <Button
            size="sm"
            onClick={() => void generar()}
            disabled={creando || !legalEntityId}
          >
            {creando ? 'Generando…' : 'Generar enlace'}
          </Button>
          {onCerrar && (
            <Button size="sm" variant="outline" onClick={onCerrar}>
              Cerrar
            </Button>
          )}
        </div>
      </div>

      {/* Configuración del dominio público para los enlaces compartidos */}
      <div className="rounded-lg border border-outline-variant/80 bg-surface-container-low/50 px-3 py-2 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <Globe size={14} className="text-on-surface-variant shrink-0" aria-hidden="true" />
            <span className="font-label-xs text-on-surface-variant">Dominio público:</span>
            <span className="font-mono text-xs text-on-surface truncate">{origenEfectivo}</span>
            {origenPersonalizado ? (
              <Badge variant="success" size="sm">
                Personalizado
              </Badge>
            ) : esOrigenDesarrollo(origenEfectivo) ? (
              <Badge variant="warning" size="sm">
                Vista previa
              </Badge>
            ) : null}
          </div>
          <button
            type="button"
            onClick={() => {
              setEditandoOrigen((v) => !v);
              setErrorOrigen(null);
              setBorradorOrigen(origenPersonalizado ?? '');
            }}
            aria-expanded={editandoOrigen}
            className="font-label-xs font-medium text-primary hover:underline"
          >
            {editandoOrigen ? 'Cancelar' : 'Configurar dominio'}
          </button>
        </div>

        {editandoOrigen && (
          <form onSubmit={guardarDominioPublico} className="space-y-2 pt-1">
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                inputMode="url"
                aria-label="Dominio público para enlaces del portal"
                placeholder="https://app.kontia.mx"
                value={borradorOrigen}
                onChange={(e) => setBorradorOrigen(e.target.value)}
                className="min-w-0 flex-1 rounded-lg border border-outline-variant bg-surface px-2.5 py-1.5 font-mono text-xs text-on-surface focus:outline-none focus:ring-2 focus:ring-primary"
              />
              <Button type="submit" size="sm">
                Guardar dominio
              </Button>
              {origenPersonalizado && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={restablecerDominioPublico}
                >
                  Usar actual
                </Button>
              )}
            </div>
            <p className="font-label-xs text-on-surface-variant">
              Solo se aceptan direcciones <code>https://</code> o <code>http://</code>. Se guarda
              en este navegador para esta organización y se usa en los enlaces nuevos.
            </p>
            {errorOrigen && (
              <p role="alert" className="font-label-xs text-rose-700">
                {errorOrigen}
              </p>
            )}
          </form>
        )}
      </div>

      {error && (
        <p
          className="rounded-lg border border-rose-200 bg-rose-50 p-2.5 font-label-xs text-rose-800"
          role="alert"
        >
          {error}
        </p>
      )}

      {enlaceNuevo && (
        <div className="rounded-xl border border-emerald-600/30 bg-emerald-500/5 p-3 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Badge variant="success" size="sm">
                Nuevo enlace activo
              </Badge>
              <span className="font-label-xs text-on-surface-variant">
                {tiempoRestanteEtiqueta(enlaceNuevo.expiresAt, ahoraIso)} · guárdalo ahora, por
                seguridad no se vuelve a mostrar completo.
              </span>
            </div>
          </div>

          {esDev && (
            <p className="flex items-start gap-1.5 rounded-lg bg-amber-500/10 border-l-2 border-amber-600 px-2.5 py-1.5 font-label-xs text-amber-900">
              <ShieldAlert size={14} className="shrink-0 mt-0.5" aria-hidden="true" />
              Este enlace apunta a un entorno de vista previa. Para compartirlo con un cliente real,
              genéralo desde tu dominio publicado.
            </p>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <input
              readOnly
              value={enlaceNuevo.url}
              aria-label="Enlace del portal del dueño"
              className="min-w-0 flex-1 rounded-lg border border-outline-variant bg-surface px-2.5 py-1.5 font-data-mono-sm text-on-surface"
            />
            <Button size="sm" onClick={() => void copiar()}>
              {copiado ? (
                <>
                  <Check size={14} className="mr-1" aria-hidden="true" /> Copiado
                </>
              ) : (
                <>
                  <Copy size={14} className="mr-1" aria-hidden="true" /> Copiar
                </>
              )}
            </Button>
            <a
              href={urlWhatsAppPortal({
                ...(empresaNombre ? { empresa: empresaNombre } : {}),
                url: enlaceNuevo.url,
                expiresAt: enlaceNuevo.expiresAt,
              })}
              target="_blank"
              rel="noopener noreferrer"
              referrerPolicy="no-referrer"
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-outline-variant bg-surface px-2.5 font-label-xs font-medium text-on-surface hover:bg-surface-container"
            >
              <MessageCircle size={13} aria-hidden="true" />
              WhatsApp
            </a>
            <a
              href={urlMailtoPortal({
                ...(empresaNombre ? { empresa: empresaNombre } : {}),
                url: enlaceNuevo.url,
                expiresAt: enlaceNuevo.expiresAt,
              })}
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-outline-variant bg-surface px-2.5 font-label-xs font-medium text-on-surface hover:bg-surface-container"
            >
              <Mail size={13} aria-hidden="true" />
              Correo
            </a>
            <a
              href={enlaceNuevo.url}
              target="_blank"
              rel="noopener noreferrer"
              referrerPolicy="no-referrer"
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-outline-variant bg-surface px-2.5 font-label-xs font-medium text-on-surface hover:bg-surface-container"
            >
              <ExternalLink size={13} aria-hidden="true" />
              Abrir
            </a>
            <Button
              size="sm"
              variant="outline"
              disabled={revocandoId === enlaceNuevo.id}
              onClick={() => void revocar(enlaceNuevo.id)}
            >
              Revocar
            </Button>
          </div>
        </div>
      )}

      {/* Lista de enlaces activos persistidos */}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <p className="font-label-xs font-semibold uppercase tracking-wider text-on-surface-variant">
            Enlaces activos ({activos.length})
          </p>
          <button
            type="button"
            onClick={() => void cargarEnlaces()}
            disabled={cargandoLista}
            className="inline-flex items-center gap-1 font-label-xs text-primary hover:underline disabled:opacity-50"
          >
            <RefreshCw size={12} className={cargandoLista ? 'animate-spin' : ''} aria-hidden="true" />
            Actualizar
          </button>
        </div>

        {cargandoLista && enlaces.length === 0 ? (
          <p className="font-label-xs text-on-surface-variant">Consultando enlaces…</p>
        ) : activos.length === 0 ? (
          <p className="rounded-lg border border-dashed border-outline-variant p-3 font-label-xs text-on-surface-variant">
            No hay enlaces activos en este momento.
          </p>
        ) : (
          <ul className="divide-y divide-outline-variant rounded-lg border border-outline-variant">
            {activos.map((item) => (
              <li
                key={item.id}
                className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
              >
                <div className="min-w-0">
                  <p className="font-medium text-on-surface">
                    {tiempoRestanteEtiqueta(item.expires_at, ahoraIso)} ·{' '}
                    <span className="font-mono text-on-surface-variant">{item.id.slice(0, 8)}</span>
                  </p>
                  <p className="text-[11px] text-on-surface-variant">
                    Creado {fechaHoraCorta(item.created_at)} · Última vista:{' '}
                    {fechaHoraCorta(item.last_viewed_at)}
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={revocandoId === item.id}
                  onClick={() => void revocar(item.id)}
                >
                  <Trash2 size={13} className="mr-1" aria-hidden="true" />
                  {revocandoId === item.id ? 'Revocando…' : 'Revocar'}
                </Button>
              </li>
            ))}
          </ul>
        )}

        {historial.length > 0 && (
          <div className="pt-1">
            <button
              type="button"
              onClick={() => setMostrarHistorial((v) => !v)}
              aria-expanded={mostrarHistorial}
              className="inline-flex items-center gap-1 font-label-xs text-on-surface-variant hover:text-on-surface"
            >
              {mostrarHistorial ? (
                <>
                  Ocultar historial ({historial.length}) <ChevronUp size={13} aria-hidden="true" />
                </>
              ) : (
                <>
                  Ver enlaces expirados o revocados ({historial.length}){' '}
                  <ChevronDown size={13} aria-hidden="true" />
                </>
              )}
            </button>
            {mostrarHistorial && (
              <ul className="mt-2 divide-y divide-outline-variant/60 rounded-lg border border-outline-variant/60 bg-surface-container-low/40">
                {historial.map((item) => (
                  <li
                    key={item.id}
                    className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 text-[11px] text-on-surface-variant"
                  >
                    <span>
                      <span className="font-mono">{item.id.slice(0, 8)}</span> · creado{' '}
                      {fechaHoraCorta(item.created_at)} · última vista:{' '}
                      {fechaHoraCorta(item.last_viewed_at)}
                    </span>
                    <span className="rounded px-1.5 py-0.5 bg-surface-container-high font-medium">
                      {item.revoked_at ? 'Revocado' : 'Expirado'}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
