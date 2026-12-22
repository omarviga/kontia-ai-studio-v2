/**
 * KONTIA — Panel de exportación directa a PDF y Excel de recibos de nómina por periodo
 * -----------------------------------------------------------------------------------
 * Consume los comprobantes reales de nómina (CFDI tipo N en DFN o, como respaldo,
 * líneas de dispersiones bancarias persistidas) agrupados por periodo (`AAAA-MM`),
 * permitiendo filtrar por periodo y descargar en PDF (`pdfmake`) o Excel (`.xlsx`).
 */
import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { CalendarRange, ChevronDown, ChevronRight, FileDown, FileSpreadsheet, RefreshCw } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Button } from '@/kontia/components/ui/button';
import type { DispersionListada } from '@/kontia/services/nominaService';
import {
  agruparRecibosPorPeriodo,
  cargarRecibosNominaPorPeriodo,
  descargarNominaPeriodosPdf,
  descargarNominaPeriodosXlsx,
  type OrigenReciboNomina,
  type ReciboNominaExportable,
} from '@/kontia/services/nominaExportService';

const dinero = (n: number) =>
  n.toLocaleString('es-MX', { style: 'currency', currency: 'MXN', minimumFractionDigits: 2 });

const EMPTY_DISPERSIONES: DispersionListada[] = [];

const fechaCorta = (iso: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || '');
  return m ? `${m[3]}/${m[2]}/${m[1]}` : iso || '—';
};

export interface NominaRecibosExportPanelProps {
  organizationId: string | null;
  legalEntityId: string | null;
  empresaNombre?: string | null;
  empresaRfc?: string | null;
  dispersiones?: DispersionListada[];
  refreshKey?: number;
}

export function NominaRecibosExportPanel({
  organizationId,
  legalEntityId,
  empresaNombre,
  empresaRfc,
  dispersiones = EMPTY_DISPERSIONES,
  refreshKey = 0,
}: NominaRecibosExportPanelProps) {
  const [recibos, setRecibos] = useState<ReciboNominaExportable[]>([]);
  const [origen, setOrigen] = useState<OrigenReciboNomina | 'vacio'>('vacio');
  const [cargando, setCargando] = useState(false);
  const [exportando, setExportando] = useState<'pdf' | 'xlsx' | null>(null);
  const [advertencia, setAdvertencia] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mensaje, setMensaje] = useState<string | null>(null);
  const [periodoSeleccionado, setPeriodoSeleccionado] = useState<string>('todos');
  const [periodoAbierto, setPeriodoAbierto] = useState<string | null>(null);

  const dispersionesKey = useMemo(
    () => dispersiones.map((d) => `${d.id}:${d.period_date}:${d.total}:${d.lineas}`).join('|'),
    [dispersiones],
  );

  const cargar = useCallback(async () => {
    if (!organizationId || !legalEntityId) {
      setRecibos([]);
      setOrigen('vacio');
      setAdvertencia(null);
      return;
    }
    setCargando(true);
    setError(null);
    setMensaje(null);
    try {
      const res = await cargarRecibosNominaPorPeriodo({
        organizationId,
        legalEntityId,
        dispersiones,
      });
      setRecibos(res.recibos);
      setOrigen(res.origenPrincipal);
      setAdvertencia(res.advertencia ?? null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error al cargar recibos de nómina.');
    } finally {
      setCargando(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [organizationId, legalEntityId, dispersionesKey, refreshKey]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  const todosLosGrupos = useMemo(() => agruparRecibosPorPeriodo(recibos), [recibos]);

  // Si el periodo filtrado dejó de existir tras recargar, volvemos a «todos».
  useEffect(() => {
    if (
      periodoSeleccionado !== 'todos' &&
      !todosLosGrupos.some((g) => g.periodo === periodoSeleccionado)
    ) {
      setPeriodoSeleccionado('todos');
    }
  }, [periodoSeleccionado, todosLosGrupos]);

  const gruposFiltrados = useMemo(
    () =>
      periodoSeleccionado === 'todos'
        ? todosLosGrupos
        : todosLosGrupos.filter((g) => g.periodo === periodoSeleccionado),
    [todosLosGrupos, periodoSeleccionado],
  );

  const totalRecibosFiltrados = useMemo(
    () => gruposFiltrados.reduce((acc, g) => acc + g.totales.recibos, 0),
    [gruposFiltrados],
  );
  const totalNetoFiltrado = useMemo(
    () => gruposFiltrados.reduce((acc, g) => acc + g.totales.neto, 0),
    [gruposFiltrados],
  );

  const meta = useMemo(
    () => ({
      empresaNombre: empresaNombre ?? null,
      empresaRfc: empresaRfc ?? null,
      periodoFiltro: periodoSeleccionado === 'todos' ? null : periodoSeleccionado,
    }),
    [empresaNombre, empresaRfc, periodoSeleccionado],
  );

  const exportarPdf = async () => {
    if (gruposFiltrados.length === 0) return;
    setExportando('pdf');
    setError(null);
    setMensaje(null);
    try {
      const archivo = await descargarNominaPeriodosPdf(gruposFiltrados, meta);
      setMensaje(`PDF generado: ${archivo} (${totalRecibosFiltrados} recibo(s) en ${gruposFiltrados.length} periodo(s)).`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo generar el PDF de nómina.');
    } finally {
      setExportando(null);
    }
  };

  const exportarExcel = async () => {
    if (gruposFiltrados.length === 0) return;
    setExportando('xlsx');
    setError(null);
    setMensaje(null);
    try {
      const archivo = await descargarNominaPeriodosXlsx(gruposFiltrados, meta);
      setMensaje(`Excel generado: ${archivo} (${totalRecibosFiltrados} recibo(s) en ${gruposFiltrados.length} periodo(s)).`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo generar el archivo Excel.');
    } finally {
      setExportando(null);
    }
  };

  return (
    <section
      aria-label="Exportación de recibos de nómina por periodo"
      className="rounded-xl border border-outline-variant bg-surface-container-low p-4 space-y-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <CalendarRange size={18} className="text-primary mt-0.5 shrink-0" aria-hidden="true" />
          <div>
            <h2 className="font-label-md font-semibold text-on-surface">
              Recibos de nómina por periodo · Exportar PDF y Excel
            </h2>
            <p className="font-label-xs text-on-surface-variant mt-0.5">
              Descarga el reporte agrupado por periodo con totales de percepciones, ISR retenido, IMSS obrero, deducciones y neto a pagar.
              {origen === 'cfdi_dfn' && ' Fuente: CFDI de Nómina 1.2 (DFN).'}
              {origen === 'dispersion' && ' Fuente: líneas de dispersiones bancarias.'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label className="sr-only" htmlFor="nomina-periodo-export">
            Filtrar periodo
          </label>
          <select
            id="nomina-periodo-export"
            value={periodoSeleccionado}
            onChange={(e) => setPeriodoSeleccionado(e.target.value)}
            disabled={todosLosGrupos.length === 0 || cargando}
            className="font-label-xs px-2.5 py-1.5 rounded-lg bg-surface-container-lowest border border-outline-variant text-on-surface disabled:opacity-50"
          >
            <option value="todos">Todos los periodos ({todosLosGrupos.length})</option>
            {todosLosGrupos.map((g) => (
              <option key={g.periodo} value={g.periodo}>
                {g.etiqueta} ({g.periodo}) · {g.totales.recibos} recibo(s)
              </option>
            ))}
          </select>

          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={cargando || !legalEntityId}
            onClick={() => void cargar()}
            aria-label="Actualizar recibos"
          >
            <RefreshCw size={14} className={cargando ? 'animate-spin' : ''} aria-hidden="true" />
          </Button>

          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={gruposFiltrados.length === 0 || exportando !== null || cargando}
            onClick={() => void exportarExcel()}
          >
            <FileSpreadsheet size={14} className="mr-1.5" aria-hidden="true" />
            {exportando === 'xlsx' ? 'Generando Excel…' : 'Exportar Excel'}
          </Button>

          <Button
            type="button"
            size="sm"
            variant="primary"
            disabled={gruposFiltrados.length === 0 || exportando !== null || cargando}
            onClick={() => void exportarPdf()}
          >
            <FileDown size={14} className="mr-1.5" aria-hidden="true" />
            {exportando === 'pdf' ? 'Generando PDF…' : 'Exportar PDF'}
          </Button>
        </div>
      </div>

      {advertencia && (
        <p className="rounded-lg bg-amber-500/10 border-l-2 border-amber-600 px-3 py-2 font-label-xs text-amber-800">
          {advertencia}
        </p>
      )}
      {error && (
        <p className="rounded-lg bg-error-container/40 border-l-2 border-error px-3 py-2 font-label-xs text-on-error-container">
          {error}
        </p>
      )}
      {mensaje && (
        <p className="rounded-lg bg-emerald-500/10 border-l-2 border-emerald-600 px-3 py-2 font-label-xs text-emerald-800 font-medium">
          {mensaje}
        </p>
      )}

      {cargando ? (
        <p className="font-body-sm text-on-surface-variant py-3">Cargando recibos por periodo…</p>
      ) : gruposFiltrados.length === 0 ? (
        <div className="rounded-lg border border-dashed border-outline-variant bg-surface-container-lowest p-4 text-center space-y-1.5">
          <p className="font-body-sm font-medium text-on-surface">
            Sin recibos de nómina para exportar en esta empresa.
          </p>
          <p className="font-label-xs text-on-surface-variant">
            Importa un paquete ZIP o archivos XML de nómina tipo N arriba en esta misma pantalla,
            cárgalos desde la{' '}
            <Link to="/facturas" className="underline text-primary font-medium">
              Bandeja de Facturas
            </Link>{' '}
            o sube una dispersión / export de 20 campos.
          </p>
        </div>
      ) : (
        <div className="space-y-2">
          <div className="overflow-x-auto rounded-lg border border-outline-variant bg-surface-container-lowest">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-outline-variant bg-surface-container-high text-[11px] font-semibold uppercase tracking-wider text-on-surface-variant">
                  <th className="py-2 px-3">Periodo</th>
                  <th className="py-2 px-3 text-right">Recibos</th>
                  <th className="py-2 px-3 text-right">Percepciones</th>
                  <th className="py-2 px-3 text-right">ISR ret.</th>
                  <th className="py-2 px-3 text-right">IMSS obr.</th>
                  <th className="py-2 px-3 text-right">Deducciones</th>
                  <th className="py-2 px-3 text-right">Otros pagos</th>
                  <th className="py-2 px-3 text-right">Neto a pagar</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-outline-variant text-xs">
                {gruposFiltrados.map((g) => {
                  const abierto = periodoAbierto === g.periodo;
                  return (
                    <Fragment key={g.periodo}>
                      <tr
                        className="hover:bg-surface-container-high/40 transition-colors"
                      >
                        <td className="py-2 px-3">
                          <button
                            type="button"
                            onClick={() => setPeriodoAbierto(abierto ? null : g.periodo)}
                            className="flex items-center gap-1.5 font-semibold text-on-surface hover:text-primary transition-colors"
                            aria-expanded={abierto}
                          >
                            {abierto ? (
                              <ChevronDown size={14} aria-hidden="true" />
                            ) : (
                              <ChevronRight size={14} aria-hidden="true" />
                            )}
                            <span>{g.etiqueta}</span>
                            <span className="font-mono font-normal text-on-surface-variant">
                              ({g.periodo})
                            </span>
                          </button>
                        </td>
                        <td className="py-2 px-3 text-right tabular-nums">{g.totales.recibos}</td>
                        <td className="py-2 px-3 text-right tabular-nums">{dinero(g.totales.percepciones)}</td>
                        <td className="py-2 px-3 text-right tabular-nums">{dinero(g.totales.isrRetenido)}</td>
                        <td className="py-2 px-3 text-right tabular-nums">{dinero(g.totales.imssObrero)}</td>
                        <td className="py-2 px-3 text-right tabular-nums">{dinero(g.totales.deducciones)}</td>
                        <td className="py-2 px-3 text-right tabular-nums">{dinero(g.totales.otrosPagos)}</td>
                        <td className="py-2 px-3 text-right tabular-nums font-semibold text-on-surface">
                          {dinero(g.totales.neto)}
                        </td>
                      </tr>
                      {abierto && (
                        <tr key={`${g.periodo}-detalle`} className="bg-surface-container-low/60">
                          <td colSpan={8} className="p-2">
                            <div className="max-h-60 overflow-y-auto rounded border border-outline-variant bg-surface-container-lowest">
                              <table className="w-full text-left border-collapse text-[11px]">
                                <thead>
                                  <tr className="border-b border-outline-variant bg-surface-container-high/70 text-on-surface-variant uppercase tracking-wider">
                                    <th className="py-1.5 px-2">Fecha pago</th>
                                    <th className="py-1.5 px-2">Trabajador</th>
                                    <th className="py-1.5 px-2">RFC</th>
                                    <th className="py-1.5 px-2">Periodicidad</th>
                                    <th className="py-1.5 px-2 text-right">Percepciones</th>
                                    <th className="py-1.5 px-2 text-right">ISR ret.</th>
                                    <th className="py-1.5 px-2 text-right">Neto</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-outline-variant/60">
                                  {g.recibos.map((r) => (
                                    <tr key={r.id}>
                                      <td className="py-1.5 px-2 tabular-nums whitespace-nowrap">
                                        {fechaCorta(r.fechaPago)}
                                      </td>
                                      <td className="py-1.5 px-2 font-medium text-on-surface">
                                        {r.nombre}
                                        {r.uuid && (
                                          <span className="block font-mono text-[10px] font-normal text-on-surface-variant">
                                            {r.uuid}
                                          </span>
                                        )}
                                      </td>
                                      <td className="py-1.5 px-2 font-mono text-on-surface-variant">
                                        {r.rfc || '—'}
                                      </td>
                                      <td className="py-1.5 px-2 text-on-surface-variant">
                                        {r.periodicidad}
                                      </td>
                                      <td className="py-1.5 px-2 text-right tabular-nums">
                                        {dinero(r.percepciones)}
                                      </td>
                                      <td className="py-1.5 px-2 text-right tabular-nums">
                                        {dinero(r.isrRetenido)}
                                      </td>
                                      <td className="py-1.5 px-2 text-right tabular-nums font-semibold">
                                        {dinero(r.neto)}
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="font-label-xs text-on-surface-variant">
            Selección actual: <strong>{gruposFiltrados.length}</strong> periodo(s) ·{' '}
            <strong>{totalRecibosFiltrados}</strong> recibo(s) · Neto total{' '}
            <strong className="tabular-nums">{dinero(totalNetoFiltrado)}</strong>. El Excel incluye
            las hojas «Resumen por periodo», «Detalle general» y una hoja individual por cada periodo.
          </p>
        </div>
      )}
    </section>
  );
}
