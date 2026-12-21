/**
 * KONTIA — Panel visible de descarga SAT por período y progreso en vivo
 * ---------------------------------------------------------------------------
 * Muestra siempre el horizonte contratado, el período exacto a descargar,
 * una barra de progreso real sobre `sat_initial_download_requests` y el detalle
 * por dirección (Emitidas / Recibidas) con auto-refresco mientras haya trabajos activos.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { CalendarDays, CheckCircle2, CloudDownload, RefreshCw, AlertCircle } from 'lucide-react';
import { mesActual } from '@/kontia/lib/periodo';
import { loadSatSetup } from '@/kontia/services/satOnboarding';
import {
  cargarHorizonte,
  cargarUltimaDescarga,
  listarDescargasSat,
  periodoIncremental,
  prepararDescarga,
  resumirProgresoDescarga,
  ETIQUETA_ESTADO_SAT,
  type HorizonteDescarga,
  type SolicitudDescargaSat,
} from '@/kontia/services/contabilidad/descargaSatService';
import { Badge } from '@/kontia/components/ui/badge';
import { Button } from '@/kontia/components/ui/button';
import { Input, Select } from '@/kontia/components/ui/input';

function finDeMes(mes: string): string {
  const [a = 2026, m = 1] = mes.split('-').map(Number);
  return new Date(a, m, 0).toISOString().slice(0, 10);
}

interface DescargaSatPanelProps {
  organizationId: string;
  legalEntityId: string;
  /** Se llama cuando una solicitud activa termina para refrescar comprobantes en pantalla. */
  onCompleted?: () => void;
  /** Variante compacta para embeber en Onboarding o SatSetup. */
  compacto?: boolean;
}

export function DescargaSatPanel({
  organizationId,
  legalEntityId,
  onCompleted,
  compacto = false,
}: DescargaSatPanelProps) {
  const [horizonte, setHorizonte] = useState<HorizonteDescarga | null>(null);
  const [ultimaDescarga, setUltimaDescarga] = useState<string | null>(null);
  const [solicitudes, setSolicitudes] = useState<SolicitudDescargaSat[]>([]);
  const [modoDescarga, setModoDescarga] = useState<'nuevo' | 'mes' | 'rango'>('nuevo');
  const [mesDescarga, setMesDescarga] = useState(mesActual());
  const [desdeRango, setDesdeRango] = useState('');
  const [hastaRango, setHastaRango] = useState('');
  const [descargando, setDescargando] = useState(false);
  const [cargandoEstado, setCargandoEstado] = useState(false);
  const [mensaje, setMensaje] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const activasPreviasRef = useRef<number>(0);

  const cargarEstado = useCallback(async () => {
    if (!organizationId || !legalEntityId) return;
    setCargandoEstado(true);
    try {
      const [hRes, uRes, sRes] = await Promise.allSettled([
        cargarHorizonte(organizationId),
        cargarUltimaDescarga(organizationId, legalEntityId),
        listarDescargasSat(organizationId, legalEntityId, compacto ? 4 : 8),
      ]);
      if (hRes.status === 'fulfilled') {
        setHorizonte(hRes.value);
        setMesDescarga((prev) => prev || hRes.value.hasta.slice(0, 7));
      } else {
        setHorizonte(null);
      }
      if (uRes.status === 'fulfilled') setUltimaDescarga(uRes.value);
      if (sRes.status === 'fulfilled') {
        const prevActivas = activasPreviasRef.current;
        const resumenNuevo = resumirProgresoDescarga(sRes.value);
        activasPreviasRef.current = resumenNuevo.activas;
        setSolicitudes(sRes.value);
        if (prevActivas > 0 && resumenNuevo.activas === 0 && resumenNuevo.completadas > 0) {
          onCompleted?.();
        }
      }
    } finally {
      setCargandoEstado(false);
    }
  }, [organizationId, legalEntityId, compacto, onCompleted]);

  useEffect(() => {
    activasPreviasRef.current = 0;
    void cargarEstado();
  }, [cargarEstado]);

  const progreso = useMemo(() => resumirProgresoDescarga(solicitudes), [solicitudes]);

  // Auto-refresco cada 8 s mientras existan solicitudes pendientes o descargando
  useEffect(() => {
    if (progreso.activas === 0) return;
    const timer = window.setInterval(() => {
      void cargarEstado();
    }, 8000);
    return () => window.clearInterval(timer);
  }, [progreso.activas, cargarEstado]);

  const periodo = useMemo(() => {
    if (!horizonte) return null;
    if (modoDescarga === 'nuevo') return periodoIncremental(horizonte, ultimaDescarga);
    if (modoDescarga === 'mes') {
      if (!/^\d{4}-\d{2}$/.test(mesDescarga)) return null;
      const desde = `${mesDescarga}-01`;
      const hasta = finDeMes(mesDescarga);
      return {
        desde: desde < horizonte.desde ? horizonte.desde : desde,
        hasta: hasta > horizonte.hasta ? horizonte.hasta : hasta,
      };
    }
    if (!desdeRango || !hastaRango || desdeRango > hastaRango) return null;
    return { desde: desdeRango, hasta: hastaRango };
  }, [horizonte, modoDescarga, ultimaDescarga, mesDescarga, desdeRango, hastaRango]);

  const rangoFueraHorizonte = Boolean(
    horizonte &&
      periodo &&
      (periodo.desde < horizonte.desde || periodo.hasta > horizonte.hasta || periodo.desde > periodo.hasta),
  );

  const solicitarDescarga = async () => {
    if (!organizationId || !legalEntityId || !periodo || rangoFueraHorizonte) return;
    setDescargando(true);
    setMensaje(null);
    setError(null);
    try {
      const setup = await loadSatSetup(organizationId);
      if (setup.demo_mode) {
        setError('La organización está en modo demostración; no se solicitan descargas al SAT.');
        return;
      }
      const entidad = setup.entities.find((e) => e.id === legalEntityId);
      const credencialFiel = entidad?.credentials.find((c) => c.stored && c.type === 'fiel');
      const credencialCiec = entidad?.credentials.find((c) => c.stored && c.type === 'ciec');
      const credencial = credencialFiel ?? credencialCiec;
      if (!credencial) {
        setError('Falta credencial SAT para esta empresa. Configúrala en Configuración SAT.');
        return;
      }
      if (!credencialFiel) {
        setError('Solo hay CIEC guardada; la descarga automática por período requiere e.firma (FIEL) o iniciar sesión interactiva con captcha.');
        return;
      }
      const r = await prepararDescarga({
        organizationId,
        legalEntityId,
        credentialId: credencial.id,
        desde: periodo.desde,
        hasta: periodo.hasta,
      });
      setMensaje(`Descarga programada para el período ${r.desde} → ${r.hasta} (${r.requests.length} solicitud(es)).`);
      await cargarEstado();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo solicitar la descarga SAT.');
    } finally {
      setDescargando(false);
    }
  };

  return (
    <section
      aria-label="Descarga SAT por período y progreso"
      className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4 space-y-3"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex items-start gap-2.5">
          <CloudDownload size={20} className="mt-0.5 shrink-0 text-primary" aria-hidden="true" />
          <div>
            <h2 className="font-label-md font-semibold text-on-surface">Descarga SAT por período</h2>
            <p className="font-label-xs text-on-surface-variant">
              {horizonte
                ? `Plan ${horizonte.planNombre}: cubre del ${horizonte.desde} al ${horizonte.hasta}`
                : 'Sin plan de descarga SAT configurado aún.'}
              {ultimaDescarga ? ` · Última descarga completada: ${ultimaDescarga}` : ' · Aún sin descargas completadas'}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={cargandoEstado}
            onClick={() => void cargarEstado()}
          >
            <RefreshCw size={13} className={cargandoEstado ? 'animate-spin' : ''} />
            {cargandoEstado ? 'Actualizando…' : 'Actualizar estado'}
          </Button>
          <Link
            to="/inicio/configuracion-sat"
            className="font-label-xs font-semibold text-primary hover:underline"
          >
            Credenciales SAT
          </Link>
        </div>
      </div>

      {/* Selector explícito de período */}
      <div className="flex flex-wrap items-end gap-2 rounded-lg bg-surface-container-low p-3">
        <label className="flex flex-col gap-1 font-label-xs text-on-surface-variant">
          Qué descargar
          <Select
            aria-label="Tipo de período a descargar del SAT"
            value={modoDescarga}
            onChange={(e) => setModoDescarga(e.target.value as 'nuevo' | 'mes' | 'rango')}
          >
            <option value="nuevo">Lo nuevo (incremental)</option>
            <option value="mes">Un mes específico</option>
            <option value="rango">Un rango personalizado</option>
          </Select>
        </label>

        {modoDescarga === 'mes' && (
          <label className="flex flex-col gap-1 font-label-xs text-on-surface-variant">
            Mes
            <Input type="month" value={mesDescarga} onChange={(e) => setMesDescarga(e.target.value)} />
          </label>
        )}

        {modoDescarga === 'rango' && (
          <>
            <label className="flex flex-col gap-1 font-label-xs text-on-surface-variant">
              Desde
              <Input
                type="date"
                min={horizonte?.desde}
                max={horizonte?.hasta}
                value={desdeRango}
                onChange={(e) => setDesdeRango(e.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1 font-label-xs text-on-surface-variant">
              Hasta
              <Input
                type="date"
                min={horizonte?.desde}
                max={horizonte?.hasta}
                value={hastaRango}
                onChange={(e) => setHastaRango(e.target.value)}
              />
            </label>
          </>
        )}

        <div className="flex items-center gap-2 rounded-md border border-outline-variant bg-surface px-2.5 py-1.5 font-label-xs text-on-surface">
          <CalendarDays size={14} className="text-secondary" aria-hidden="true" />
          <span>
            Período efectivo:{' '}
            <strong>{periodo ? `${periodo.desde} → ${periodo.hasta}` : 'Selecciona fechas válidas'}</strong>
          </span>
        </div>

        <Button
          type="button"
          size="sm"
          variant="primary"
          className="ml-auto"
          disabled={descargando || !periodo || rangoFueraHorizonte}
          onClick={() => void solicitarDescarga()}
        >
          {descargando ? 'Programando…' : 'Descargar período'}
        </Button>
      </div>

      {rangoFueraHorizonte && horizonte && (
        <p role="alert" className="font-label-xs text-rose-700">
          El rango debe estar dentro del horizonte del plan ({horizonte.desde} → {horizonte.hasta}).
        </p>
      )}
      {error && (
        <p role="alert" className="flex items-center gap-1.5 rounded-lg bg-rose-50 p-2 font-body-sm text-rose-800">
          <AlertCircle size={15} className="shrink-0" />
          <span>{error}</span>
        </p>
      )}
      {mensaje && (
        <p role="status" className="flex items-center gap-1.5 rounded-lg bg-emerald-50 p-2 font-body-sm text-emerald-800">
          <CheckCircle2 size={15} className="shrink-0" />
          <span>{mensaje}</span>
        </p>
      )}

      {/* Progreso visible de la cola de descargas SAT */}
      {solicitudes.length > 0 && (
        <div className="space-y-2 border-t border-outline-variant pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-label-xs font-semibold text-on-surface">
              Progreso de descarga SAT · {progreso.mensajeResumen}
            </p>
            <span className="font-mono text-xs font-semibold text-primary">{progreso.porcentaje}%</span>
          </div>
          <div
            className="h-2 w-full overflow-hidden rounded-full bg-surface-container-high"
            role="progressbar"
            aria-valuenow={progreso.porcentaje}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="Progreso de descargas del SAT"
          >
            <div
              className={`h-full transition-all duration-300 ${
                progreso.estadoGeneral === 'con_errores'
                  ? 'bg-rose-500'
                  : progreso.estadoGeneral === 'completada'
                    ? 'bg-emerald-600'
                    : 'bg-primary'
              }`}
              style={{ width: `${Math.max(progreso.porcentaje, progreso.activas > 0 ? 10 : 0)}%` }}
            />
          </div>

          <ul className="divide-y divide-outline-variant/60 rounded-lg border border-outline-variant/80">
            {solicitudes.slice(0, compacto ? 4 : 6).map((s) => {
              const info = ETIQUETA_ESTADO_SAT[s.status] ?? { etiqueta: s.status, tono: 'neutral' as const };
              return (
                <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-on-surface">
                      {s.direction === 'issued' ? 'Emitidas' : 'Recibidas'}
                    </span>
                    <span className="font-mono text-on-surface-variant">
                      {s.dateFrom} → {s.dateTo}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge variant={info.tono} size="sm">{info.etiqueta}</Badge>
                    <span className="font-mono text-[11px] text-on-surface-variant">
                      {s.createdAt.slice(0, 10)}
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </section>
  );
}
