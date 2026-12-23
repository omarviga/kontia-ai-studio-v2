/**
 * KONTIA — Componente de auditoría detallada paso a paso de retenciones ISR (Anexo 8 RMF)
 * --------------------------------------------------------------------------------------
 * Desglosa paso a paso el cálculo de ISR de cada recibo de nómina real (CFDI tipo N)
 * o de un cálculo manual frente a las tarifas vigentes del Anexo 8 de la RMF 2026:
 *   1. Base gravada del periodo
 *   2. Renglón aplicable (límite inferior – límite superior, cuota fija, tasa)
 *   3. Excedente sobre el límite inferior
 *   4. Impuesto marginal
 *   5. ISR determinado según tarifa (cuota fija + marginal) y tasa efectiva
 *   6. Conciliación contra el ISR retenido declarado (±$0.50 de tolerancia)
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Calculator,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  RefreshCw,
  Scale,
  Search,
} from 'lucide-react';
import { Button } from '@/kontia/components/ui/button';
import {
  cargarRecibosNominaPorPeriodo,
  type ReciboNominaExportable,
} from '@/kontia/services/nominaExportService';
import type { PeriodicidadNomina } from '@/kontia/services/simuladorNomina';
import {
  calcularDesgloseIsrAnexo8,
  mapearPeriodicidadNomina,
  obtenerTablaIsrAnexo8,
  type DesgloseIsrAnexo8,
} from '@/kontia/services/validadorIsrNomina';

const dinero = (n: number) =>
  n.toLocaleString('es-MX', { style: 'currency', currency: 'MXN', minimumFractionDigits: 2 });

interface ReciboAuditable {
  id: string;
  uuid: string;
  numEmpleado: string;
  nombre: string;
  rfc: string;
  fechaPago: string;
  periodicidadOriginal: string;
  periodicidad: PeriodicidadNomina;
  periodicidadExacta: boolean;
  baseGravada: number;
  isrDeclarado: number;
  desglose: DesgloseIsrAnexo8;
}

export interface DesgloseAuditoriaIsrCardProps {
  desglose: DesgloseIsrAnexo8;
  titulo?: string;
  subtitulo?: string;
  periodicidadAviso?: string | undefined;
}

/** Tarjeta reutilizable que muestra el desglose paso a paso y la tarifa activa del Anexo 8. */
export function DesgloseAuditoriaIsrCard({
  desglose,
  titulo,
  subtitulo,
  periodicidadAviso,
}: DesgloseAuditoriaIsrCardProps) {
  const [mostrarTarifa, setMostrarTarifa] = useState(false);
  const tabla = useMemo(
    () => obtenerTablaIsrAnexo8(desglose.periodicidad),
    [desglose.periodicidad],
  );

  const badgeEstado =
    desglose.estado === 'correcto'
      ? {
          label: 'Correcto (RMF)',
          cls: 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300',
          icon: <CheckCircle2 size={13} aria-hidden="true" />,
        }
      : desglose.estado === 'faltante'
        ? {
            label: 'ISR faltante',
            cls: 'bg-amber-500/15 text-amber-800 dark:text-amber-300',
            icon: <AlertTriangle size={13} aria-hidden="true" />,
          }
        : desglose.estado === 'exceso'
          ? {
              label: 'ISR en exceso',
              cls: 'bg-rose-500/15 text-rose-800 dark:text-rose-300',
              icon: <AlertTriangle size={13} aria-hidden="true" />,
            }
          : null;

  return (
    <div className="rounded-lg border border-outline-variant bg-surface-container-lowest p-4 space-y-3">
      {(titulo || badgeEstado) && (
        <div className="flex flex-wrap items-start justify-between gap-2 pb-2 border-b border-outline-variant/60">
          <div className="min-w-0">
            {titulo && <p className="font-label-md font-semibold text-on-surface truncate">{titulo}</p>}
            {subtitulo && (
              <p className="font-label-xs text-on-surface-variant font-mono truncate mt-0.5">
                {subtitulo}
              </p>
            )}
          </div>
          {badgeEstado && (
            <span
              className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-label-xs font-semibold ${badgeEstado.cls}`}
            >
              {badgeEstado.icon}
              {badgeEstado.label}
            </span>
          )}
        </div>
      )}

      {periodicidadAviso && (
        <p className="rounded-md bg-amber-500/10 border-l-2 border-amber-600 px-2.5 py-1.5 font-label-xs text-amber-800 dark:text-amber-300">
          {periodicidadAviso}
        </p>
      )}

      {/* Resumen comparativo */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
        <div className="rounded-md bg-surface-container-low p-2 border border-outline-variant/60">
          <p className="font-label-xs text-on-surface-variant">Base gravada</p>
          <p className="font-label-sm font-semibold tabular-nums mt-0.5">
            {dinero(desglose.baseGravada)}
          </p>
        </div>
        <div className="rounded-md bg-surface-container-low p-2 border border-outline-variant/60">
          <p className="font-label-xs text-on-surface-variant">ISR bruto</p>
          <p className="font-label-sm font-semibold tabular-nums mt-0.5">
            {dinero(desglose.isrEsperado)}
          </p>
          {desglose.subsidio.subsidioAplicable > 0 && (
            <p className="text-[10px] text-primary tabular-nums">
              Sub. −{dinero(desglose.subsidio.subsidioAplicable)}
            </p>
          )}
        </div>
        <div className="rounded-md bg-surface-container-low p-2 border border-outline-variant/60">
          <p className="font-label-xs text-on-surface-variant">ISR neto RMF</p>
          <p className="font-label-sm font-semibold tabular-nums mt-0.5">
            {dinero(desglose.isrNetoEsperado)}
          </p>
        </div>
        <div className="rounded-md bg-surface-container-low p-2 border border-outline-variant/60">
          <p className="font-label-xs text-on-surface-variant">ISR declarado</p>
          <p className="font-label-sm font-semibold tabular-nums mt-0.5">
            {desglose.isrDeclarado !== null ? dinero(desglose.isrDeclarado) : '—'}
          </p>
        </div>
        <div className="rounded-md bg-surface-container-low p-2 border border-outline-variant/60">
          <p className="font-label-xs text-on-surface-variant">Diferencia</p>
          <p
            className={`font-label-sm font-semibold tabular-nums mt-0.5 ${
              desglose.estado === 'correcto'
                ? 'text-emerald-700 dark:text-emerald-300'
                : desglose.estado === 'faltante'
                  ? 'text-amber-700 dark:text-amber-300'
                  : desglose.estado === 'exceso'
                    ? 'text-rose-700 dark:text-rose-300'
                    : ''
            }`}
          >
            {desglose.diferencia !== null
              ? `${desglose.diferencia > 0 ? '+' : ''}${dinero(desglose.diferencia)}`
              : '—'}
          </p>
        </div>
      </div>

      {/* Desglose paso a paso */}
      <ol className="space-y-2" aria-label="Pasos del cálculo de ISR Anexo 8 RMF">
        {desglose.pasos.map((paso) => (
          <li
            key={paso.numero}
            className="rounded-lg border border-outline-variant/70 bg-surface-container-low/60 px-3 py-2 flex items-start gap-2.5"
          >
            <span className="shrink-0 inline-flex items-center justify-center w-5 h-5 rounded-full bg-primary/15 text-primary text-[11px] font-bold tabular-nums mt-0.5">
              {paso.numero}
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <p className="font-label-xs font-semibold text-on-surface">{paso.titulo}</p>
                <span className="font-label-xs font-bold tabular-nums text-on-surface">
                  {paso.resultado}
                </span>
              </div>
              <p className="font-mono text-[11px] text-on-surface-variant mt-0.5">
                {paso.formula} · <span className="text-on-surface">{paso.valores}</span>
              </p>
              {paso.nota && (
                <p className="font-label-xs text-on-surface-variant mt-0.5">{paso.nota}</p>
              )}
            </div>
          </li>
        ))}
      </ol>

      {/* Fundamento + desplegable de tabla oficial */}
      <div className="pt-1 flex flex-wrap items-center justify-between gap-2">
        <p className="font-label-xs text-on-surface-variant">{desglose.fundamento}</p>
        <button
          type="button"
          onClick={() => setMostrarTarifa((v) => !v)}
          aria-expanded={mostrarTarifa}
          className="inline-flex items-center gap-1 font-label-xs font-semibold text-primary hover:underline"
        >
          {mostrarTarifa ? (
            <>
              Ocultar tarifa Anexo 8 <ChevronUp size={13} aria-hidden="true" />
            </>
          ) : (
            <>
              Ver tarifa completa Anexo 8 ({desglose.periodicidad}){' '}
              <ChevronDown size={13} aria-hidden="true" />
            </>
          )}
        </button>
      </div>

      {mostrarTarifa && (
        <div className="overflow-x-auto rounded-lg border border-outline-variant">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-surface-container-high border-b border-outline-variant text-[11px] font-semibold uppercase tracking-wider text-on-surface-variant">
                <th className="py-1.5 px-2.5">#</th>
                <th className="py-1.5 px-2.5 text-right">Límite inferior</th>
                <th className="py-1.5 px-2.5 text-right">Límite superior</th>
                <th className="py-1.5 px-2.5 text-right">Cuota fija</th>
                <th className="py-1.5 px-2.5 text-right">% s/excedente</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-outline-variant/60">
              {tabla.map((r) => {
                const activo = r.rango === desglose.rangoIndex;
                return (
                  <tr
                    key={r.rango}
                    aria-current={activo ? 'true' : undefined}
                    className={
                      activo
                        ? 'bg-primary/10 font-semibold text-on-surface'
                        : 'text-on-surface-variant'
                    }
                  >
                    <td className="py-1.5 px-2.5 tabular-nums whitespace-nowrap">
                      {r.rango}
                      {activo && (
                        <span className="ml-1.5 inline-block rounded px-1.5 py-0.5 text-[10px] bg-primary text-on-primary font-semibold">
                          Aplicado
                        </span>
                      )}
                    </td>
                    <td className="py-1.5 px-2.5 text-right tabular-nums">
                      {dinero(r.limiteInferior)}
                    </td>
                    <td className="py-1.5 px-2.5 text-right tabular-nums">
                      {r.limiteSuperior !== null ? dinero(r.limiteSuperior) : 'En adelante'}
                    </td>
                    <td className="py-1.5 px-2.5 text-right tabular-nums">
                      {dinero(r.cuotaFija)}
                    </td>
                    <td className="py-1.5 px-2.5 text-right tabular-nums">
                      {r.tasaMarginal.toFixed(2)}%
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export interface AuditoriaIsrPasoAPasoPanelProps {
  organizationId: string | null;
  legalEntityId: string | null;
  refreshKey?: number;
}

function convertirAReciboAuditable(r: ReciboNominaExportable): ReciboAuditable {
  const { periodicidad, exacta } = mapearPeriodicidadNomina(r.periodicidad);
  const baseGravada = r.gravado > 0 ? r.gravado : r.percepciones;
  const desglose = calcularDesgloseIsrAnexo8(
    baseGravada,
    periodicidad,
    r.isrRetenido,
    r.fechaPago,
  );
  return {
    id: r.id,
    uuid: r.uuid,
    numEmpleado: r.numEmpleado,
    nombre: r.nombre,
    rfc: r.rfc,
    fechaPago: r.fechaPago,
    periodicidadOriginal: r.periodicidad,
    periodicidad,
    periodicidadExacta: exacta,
    baseGravada,
    isrDeclarado: r.isrRetenido,
    desglose,
  };
}

export function AuditoriaIsrPasoAPasoPanel({
  organizationId,
  legalEntityId,
  refreshKey = 0,
}: AuditoriaIsrPasoAPasoPanelProps) {
  const [modo, setModo] = useState<'recibos' | 'manual'>('recibos');
  const [recibosRaw, setRecibosRaw] = useState<ReciboNominaExportable[]>([]);
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fechaDesde, setFechaDesde] = useState('');
  const [fechaHasta, setFechaHasta] = useState('');
  const [filtroEstado, setFiltroEstado] = useState<'todos' | 'correcto' | 'diferencia'>('todos');
  const [busqueda, setBusqueda] = useState('');
  const [seleccionadoId, setSeleccionadoId] = useState<string | null>(null);
  const reqIdRef = useRef(0);

  // Inputs para verificación manual paso a paso
  const [manualBase, setManualBase] = useState('8500');
  const [manualPeriodicidad, setManualPeriodicidad] = useState<PeriodicidadNomina>('quincenal');
  const [manualDeclarado, setManualDeclarado] = useState('850');
  const [manualFechaPago, setManualFechaPago] = useState('2026-06-15');

  const rangoInvalido = Boolean(fechaDesde && fechaHasta && fechaDesde > fechaHasta);

  const cargar = useCallback(async () => {
    if (!organizationId || !legalEntityId) {
      setRecibosRaw([]);
      return;
    }
    if (rangoInvalido) {
      setError('La fecha «Desde» no puede ser posterior a «Hasta».');
      return;
    }
    const reqId = ++reqIdRef.current;
    setCargando(true);
    setError(null);
    try {
      const res = await cargarRecibosNominaPorPeriodo({
        organizationId,
        legalEntityId,
        ...(fechaDesde ? { desde: fechaDesde } : {}),
        ...(fechaHasta ? { hasta: fechaHasta } : {}),
        cargarTodo: true,
      });
      if (reqId !== reqIdRef.current) return;
      // Solo recibos CFDI tipo N traen desglose fiscal real de base gravada e ISR retenido.
      setRecibosRaw(res.recibos.filter((r) => r.origen === 'cfdi_dfn'));
    } catch (e) {
      if (reqId !== reqIdRef.current) return;
      setError(e instanceof Error ? e.message : 'Error al cargar recibos para auditoría ISR.');
    } finally {
      if (reqId === reqIdRef.current) setCargando(false);
    }
  }, [organizationId, legalEntityId, fechaDesde, fechaHasta, rangoInvalido]);

  useEffect(() => {
    void cargar();
  }, [cargar, refreshKey]);

  const auditables = useMemo(() => recibosRaw.map(convertirAReciboAuditable), [recibosRaw]);

  const resumen = useMemo(() => {
    let correctos = 0;
    let conDiferencia = 0;
    let sumaDeclarado = 0;
    let sumaEsperado = 0;
    let sumaSubsidio = 0;
    for (const a of auditables) {
      if (a.desglose.estado === 'correcto') correctos++;
      else conDiferencia++;
      sumaDeclarado += a.isrDeclarado;
      sumaEsperado += a.desglose.isrNetoEsperado;
      sumaSubsidio += a.desglose.subsidio.subsidioAplicable;
    }
    return {
      total: auditables.length,
      correctos,
      conDiferencia,
      sumaDeclarado,
      sumaEsperado,
      sumaSubsidio: Math.round(sumaSubsidio * 100) / 100,
      diferenciaNeta: Math.round((sumaDeclarado - sumaEsperado) * 100) / 100,
    };
  }, [auditables]);

  const filtrados = useMemo(() => {
    const q = busqueda.trim().toLowerCase();
    return auditables.filter((a) => {
      if (filtroEstado === 'correcto' && a.desglose.estado !== 'correcto') return false;
      if (filtroEstado === 'diferencia' && a.desglose.estado === 'correcto') return false;
      if (!q) return true;
      return (
        a.nombre.toLowerCase().includes(q) ||
        a.rfc.toLowerCase().includes(q) ||
        a.uuid.toLowerCase().includes(q) ||
        a.numEmpleado.toLowerCase().includes(q)
      );
    });
  }, [auditables, filtroEstado, busqueda]);

  const activo = useMemo(
    () => filtrados.find((a) => a.id === seleccionadoId) ?? filtrados[0] ?? null,
    [filtrados, seleccionadoId],
  );

  const desgloseManual = useMemo(() => {
    const base = Number.parseFloat(manualBase);
    const declarado = manualDeclarado.trim() === '' ? null : Number.parseFloat(manualDeclarado);
    return calcularDesgloseIsrAnexo8(
      Number.isFinite(base) ? base : 0,
      manualPeriodicidad,
      declarado !== null && Number.isFinite(declarado) ? declarado : null,
      manualFechaPago || null,
    );
  }, [manualBase, manualPeriodicidad, manualDeclarado, manualFechaPago]);

  return (
    <section
      aria-label="Auditoría detallada de retenciones de ISR Anexo 8 RMF"
      className="rounded-xl border border-outline-variant bg-surface-container-low p-4 space-y-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <Scale size={18} className="text-primary mt-0.5 shrink-0" aria-hidden="true" />
          <div>
            <h2 className="font-label-md font-semibold text-on-surface">
              Auditoría paso a paso de retenciones ISR · Anexo 8 RMF
            </h2>
            <p className="font-label-xs text-on-surface-variant mt-0.5">
              Desglosa base gravada, renglón aplicable, excedente, impuesto marginal, cuota fija y
              conciliación contra el ISR retenido declarado en cada recibo.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            role="tablist"
            aria-label="Modo de auditoría ISR"
            className="inline-flex rounded-lg border border-outline-variant bg-surface-container-lowest p-0.5"
          >
            <button
              type="button"
              role="tab"
              aria-selected={modo === 'recibos'}
              onClick={() => setModo('recibos')}
              className={`px-2.5 py-1 rounded-md font-label-xs font-medium transition-colors ${
                modo === 'recibos'
                  ? 'bg-primary text-on-primary'
                  : 'text-on-surface-variant hover:text-on-surface'
              }`}
            >
              Recibos CFDI ({resumen.total})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={modo === 'manual'}
              onClick={() => setModo('manual')}
              className={`px-2.5 py-1 rounded-md font-label-xs font-medium transition-colors ${
                modo === 'manual'
                  ? 'bg-primary text-on-primary'
                  : 'text-on-surface-variant hover:text-on-surface'
              }`}
            >
              Cálculo manual
            </button>
          </div>
          {modo === 'recibos' && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={cargando || !legalEntityId}
              onClick={() => void cargar()}
              aria-label="Actualizar auditoría ISR"
            >
              <RefreshCw size={14} className={cargando ? 'animate-spin' : ''} aria-hidden="true" />
            </Button>
          )}
        </div>
      </div>

      {modo === 'manual' ? (
        <div className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 rounded-lg border border-outline-variant bg-surface-container-lowest p-3">
            <label className="flex flex-col gap-1">
              <span className="font-label-xs text-on-surface-variant">Base gravada (MXN)</span>
              <input
                type="number"
                step="0.01"
                min="0"
                aria-label="Base gravada para auditoría manual"
                value={manualBase}
                onChange={(e) => setManualBase(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg border border-outline-variant bg-surface font-label-xs tabular-nums"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="font-label-xs text-on-surface-variant">Periodicidad RMF</span>
              <select
                aria-label="Periodicidad para auditoría manual"
                value={manualPeriodicidad}
                onChange={(e) => setManualPeriodicidad(e.target.value as PeriodicidadNomina)}
                className="px-2.5 py-1.5 rounded-lg border border-outline-variant bg-surface font-label-xs"
              >
                <option value="diario">Diario (1 día)</option>
                <option value="semanal">Semanal (7 días)</option>
                <option value="decenal">Decenal (10 días)</option>
                <option value="catorcenal">Catorcenal (14 días)</option>
                <option value="quincenal">Quincenal (15 días)</option>
                <option value="mensual">Mensual</option>
              </select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="font-label-xs text-on-surface-variant">
                ISR retenido declarado (opcional)
              </span>
              <input
                type="number"
                step="0.01"
                min="0"
                aria-label="ISR declarado para auditoría manual"
                value={manualDeclarado}
                onChange={(e) => setManualDeclarado(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg border border-outline-variant bg-surface font-label-xs tabular-nums"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="font-label-xs text-on-surface-variant">
                Fecha de pago (UMA Subsidio)
              </span>
              <input
                type="date"
                aria-label="Fecha de pago para auditoría manual"
                value={manualFechaPago}
                onChange={(e) => setManualFechaPago(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg border border-outline-variant bg-surface font-label-xs tabular-nums"
              />
            </label>
          </div>

          <DesgloseAuditoriaIsrCard
            desglose={desgloseManual}
            titulo="Verificación manual · Tarifa Anexo 8 RMF 2026"
            subtitulo={`Periodicidad ${manualPeriodicidad} · Tolerancia ±$0.50`}
          />
        </div>
      ) : (
        <div className="space-y-3">
          {error && (
            <p className="rounded-lg bg-error-container/40 border-l-2 border-error px-3 py-2 font-label-xs text-on-error-container">
              {error}
            </p>
          )}

          {/* Resumen KPI */}
          <div className="grid grid-cols-2 md:grid-cols-5 gap-2">
            <div className="rounded-lg border border-outline-variant bg-surface-container-lowest p-2.5">
              <p className="font-label-xs text-on-surface-variant">Evaluados</p>
              <p className="font-label-md font-bold tabular-nums mt-0.5">{resumen.total}</p>
            </div>
            <div className="rounded-lg border border-emerald-600/35 bg-emerald-500/5 p-2.5">
              <p className="font-label-xs text-emerald-800 dark:text-emerald-300">Correctos</p>
              <p className="font-label-md font-bold tabular-nums mt-0.5 text-emerald-800 dark:text-emerald-300">
                {resumen.correctos}
              </p>
            </div>
            <div className="rounded-lg border border-amber-600/35 bg-amber-500/5 p-2.5">
              <p className="font-label-xs text-amber-800 dark:text-amber-300">Con diferencia</p>
              <p className="font-label-md font-bold tabular-nums mt-0.5 text-amber-800 dark:text-amber-300">
                {resumen.conDiferencia}
              </p>
            </div>
            <div className="rounded-lg border border-outline-variant bg-surface-container-lowest p-2.5">
              <p className="font-label-xs text-on-surface-variant">ISR neto RMF</p>
              <p className="font-label-sm font-bold tabular-nums mt-0.5">
                {dinero(resumen.sumaEsperado)}
              </p>
              {resumen.sumaSubsidio > 0 && (
                <p className="text-[10px] text-primary tabular-nums">
                  Sub. UMA −{dinero(resumen.sumaSubsidio)}
                </p>
              )}
            </div>
            <div className="rounded-lg border border-outline-variant bg-surface-container-lowest p-2.5">
              <p className="font-label-xs text-on-surface-variant">Diferencia neta</p>
              <p className="font-label-sm font-bold tabular-nums mt-0.5">
                {resumen.diferenciaNeta > 0 ? '+' : ''}
                {dinero(resumen.diferenciaNeta)}
              </p>
            </div>
          </div>

          {/* Filtros */}
          <div className="flex flex-wrap items-end justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: 'todos', label: `Todos (${resumen.total})` },
                  { id: 'correcto', label: `Correctos (${resumen.correctos})` },
                  { id: 'diferencia', label: `Con diferencia (${resumen.conDiferencia})` },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setFiltroEstado(f.id)}
                  className={`px-2.5 py-1 rounded-lg font-label-xs font-medium border transition-colors ${
                    filtroEstado === f.id
                      ? 'bg-primary text-on-primary border-primary'
                      : 'bg-surface-container-lowest text-on-surface-variant border-outline-variant hover:bg-surface-container-high'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-end gap-2">
              <label className="flex flex-col gap-0.5">
                <span className="font-label-xs text-on-surface-variant">Desde</span>
                <input
                  type="date"
                  aria-label="Auditoría ISR desde"
                  value={fechaDesde}
                  onChange={(e) => setFechaDesde(e.target.value)}
                  className="font-label-xs px-2 py-1 rounded-lg bg-surface-container-lowest border border-outline-variant"
                />
              </label>
              <label className="flex flex-col gap-0.5">
                <span className="font-label-xs text-on-surface-variant">Hasta</span>
                <input
                  type="date"
                  aria-label="Auditoría ISR hasta"
                  value={fechaHasta}
                  onChange={(e) => setFechaHasta(e.target.value)}
                  className="font-label-xs px-2 py-1 rounded-lg bg-surface-container-lowest border border-outline-variant"
                />
              </label>
              <label className="relative flex items-center">
                <Search
                  size={13}
                  className="text-on-surface-variant absolute left-2.5 pointer-events-none"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  value={busqueda}
                  onChange={(e) => setBusqueda(e.target.value)}
                  placeholder="Empleado, RFC o UUID…"
                  aria-label="Buscar recibo en auditoría ISR"
                  className="pl-7 pr-2.5 py-1 rounded-lg border border-outline-variant bg-surface-container-lowest font-label-xs w-48"
                />
              </label>
            </div>
          </div>

          {cargando ? (
            <p className="font-body-sm text-on-surface-variant py-3">
              Cargando recibos CFDI de nómina para auditoría…
            </p>
          ) : auditables.length === 0 ? (
            <div className="rounded-lg border border-dashed border-outline-variant bg-surface-container-lowest p-4 text-center space-y-2">
              <p className="font-body-sm font-medium text-on-surface">
                No hay recibos CFDI de nómina tipo N en este periodo para auditar.
              </p>
              <p className="font-label-xs text-on-surface-variant">
                Importa tus XML tipo N en el panel superior o usa el modo de cálculo manual para
                desglosar un importe contra el Anexo 8 de la RMF.
              </p>
              <Button type="button" size="sm" variant="outline" onClick={() => setModo('manual')}>
                <Calculator size={14} className="mr-1.5" aria-hidden="true" />
                Ir a cálculo manual
              </Button>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.25fr)] gap-3 items-start">
              {/* Lista de recibos */}
              <div className="max-h-[460px] overflow-y-auto rounded-lg border border-outline-variant bg-surface-container-lowest divide-y divide-outline-variant">
                {filtrados.length === 0 ? (
                  <p className="p-4 text-center font-label-xs text-on-surface-variant">
                    Sin recibos que coincidan con los filtros.
                  </p>
                ) : (
                  filtrados.map((item) => {
                    const esActivo = activo?.id === item.id;
                    const dif = item.desglose.diferencia ?? 0;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => setSeleccionadoId(item.id)}
                        className={`w-full text-left px-3 py-2.5 transition-colors ${
                          esActivo
                            ? 'bg-primary/10 border-l-2 border-primary'
                            : 'hover:bg-surface-container-high/40'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="font-label-xs font-semibold text-on-surface truncate">
                              {item.nombre}
                            </p>
                            <p className="text-[11px] font-mono text-on-surface-variant truncate">
                              {item.rfc || '—'} · {item.fechaPago} · {item.periodicidad}
                            </p>
                          </div>
                          <span
                            className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                              item.desglose.estado === 'correcto'
                                ? 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300'
                                : item.desglose.estado === 'faltante'
                                  ? 'bg-amber-500/15 text-amber-800 dark:text-amber-300'
                                  : 'bg-rose-500/15 text-rose-800 dark:text-rose-300'
                            }`}
                          >
                            {item.desglose.estado === 'correcto'
                              ? 'OK'
                              : `${dif > 0 ? '+' : ''}${dinero(dif)}`}
                          </span>
                        </div>
                        <p className="mt-1 text-[11px] text-on-surface-variant tabular-nums">
                          Base {dinero(item.baseGravada)} · Decl. {dinero(item.isrDeclarado)} ·
                          Neto RMF {dinero(item.desglose.isrNetoEsperado)}
                        </p>
                      </button>
                    );
                  })
                )}
              </div>

              {/* Desglose paso a paso del recibo seleccionado */}
              {activo && (
                <DesgloseAuditoriaIsrCard
                  desglose={activo.desglose}
                  titulo={`${activo.nombre}${activo.numEmpleado ? ` (#${activo.numEmpleado})` : ''}`}
                  subtitulo={`${activo.uuid || activo.id} · ${activo.rfc || 'Sin RFC'} · Pago ${activo.fechaPago}`}
                  periodicidadAviso={
                    !activo.periodicidadExacta
                      ? `Periodicidad «${activo.periodicidadOriginal || 'no especificada'}» mapeada a tarifa quincenal de referencia.`
                      : undefined
                  }
                />
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
