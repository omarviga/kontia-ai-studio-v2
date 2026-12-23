/**
 * KONTIA — Panel de Validación Automatizada de Retenciones de ISR frente al Anexo 8 de la RMF
 * -----------------------------------------------------------------------------------------
 * Carga recibos reales CFDI de nómina tipo N desde DFN (`cargarRecibosNominaPorPeriodo`),
 * preserva sus deducciones asociadas (`c_TipoDeduccion`) y otros pagos (`Subsidio al empleo`),
 * concilia los totales contra las tarifas del Anexo 8 RMF 2026 y alerta sobre cancelaciones,
 * periodicidades no estándar, bases inferidas, respaldos de ISR y descuadres de deducciones.
 */
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Download,
  FileDown,
  Info,
  RefreshCw,
  Search,
  ShieldAlert,
} from 'lucide-react';
import { descargarAuditoriaIsrPdf } from '@/kontia/services/auditoriaIsrPdfService';
import {
  cargarRecibosNominaPorPeriodo,
  esReciboNominaCancelado,
  etiquetaTipoDeduccionSat,
  type ReciboNominaExportable,
} from '@/kontia/services/nominaExportService';
import {
  TOLERANCIA_ISR_PESOS,
  calcularDesgloseIsrAnexo8,
  mapearPeriodicidadNomina,
  validarRetencionesIsrNomina,
  type ReciboParaValidacionIsr,
  type ResultadoValidacionIsrItem,
} from '@/kontia/services/validadorIsrNomina';
import type { PeriodicidadNomina } from '@/kontia/services/simuladorNomina';
import { DesgloseAuditoriaIsrCard } from './AuditoriaIsrPasoAPasoPanel';

const dinero = (n: number) =>
  n.toLocaleString('es-MX', { style: 'currency', currency: 'MXN', minimumFractionDigits: 2 });

export interface ValidacionIsrNominaPanelProps {
  organizationId?: string | null;
  legalEntityId?: string | null;
  empresaNombre?: string | null;
  empresaRfc?: string | null;
}

const ETIQUETA_CATEGORIA_DEDUCCION: Record<'ISR' | 'IMSS' | 'INFONAVIT' | 'OTRO', string> = {
  ISR: 'ISR',
  IMSS: 'IMSS',
  INFONAVIT: 'INFONAVIT',
  OTRO: 'Otra',
};

function mapearCfdiAReciboValidacion(r: ReciboNominaExportable): ReciboParaValidacionIsr {
  const periodicidadFuente = r.periodicidadClave || r.periodicidad;
  const { periodicidad, exacta } = mapearPeriodicidadNomina(periodicidadFuente);
  const baseGravada = r.gravado > 0 ? r.gravado : r.percepciones;
  const deduccionesDetalle = r.deduccionesDetalle ?? [];
  const otrasDeducciones =
    r.otrasDeducciones !== undefined
      ? r.otrasDeducciones
      : Math.max(0, r.deducciones - r.isrRetenido - r.imssObrero - r.infonavit);

  const fuenteGravado =
    r.fuenteGravado ??
    (r.gravado > 0
      ? 'cfdi_total_gravado'
      : r.percepciones > 0
        ? 'fallback_percepciones'
        : 'cero');

  const fuenteIsr =
    r.fuenteIsr ?? (r.isrRetenido > 0 ? 'deduccion_002' : 'ninguno');

  return {
    id: r.id,
    uuid: r.uuid,
    numEmpleado: r.numEmpleado,
    nombre: r.nombre,
    rfc: r.rfc,
    fechaPago: r.fechaPago,
    baseGravada,
    exento: r.exento,
    periodicidad,
    periodicidadOriginal: r.periodicidad,
    periodicidadExacta: exacta,
    estatusSat: r.estatusSat,
    isrDeclarado: r.isrRetenido,
    imssObrero: r.imssObrero,
    infonavit: r.infonavit,
    otrasDeducciones,
    totalDeduccionesCfdi: r.deducciones,
    sumaDeduccionesDetalle:
      r.sumaDeduccionesDetalle !== undefined
        ? r.sumaDeduccionesDetalle
        : deduccionesDetalle.reduce((acc, d) => acc + d.amount, 0),
    subsidioEmpleo: r.subsidioEmpleo ?? 0,
    fuenteIsr,
    fuenteGravado,
    deduccionesDetalle,
    otrosPagosDetalle: r.otrosPagosDetalle ?? [],
    esManual: false,
  };
}

function escaparCeldaCsv(valor: string | number): string {
  if (typeof valor === 'number') {
    return Number.isFinite(valor) ? valor.toFixed(2) : '0.00';
  }
  const texto = String(valor ?? '');
  const seguro = /^[=+\-@\t\r]/.test(texto) ? `'${texto}` : texto;
  return `"${seguro.replace(/"/g, '""')}"`;
}

function exportarAuditoriaCsv(detalles: ResultadoValidacionIsrItem[]): void {
  const encabezados = [
    'Trabajador',
    'RFC',
    'NumEmpleado',
    'UUID',
    'FechaPago',
    'EstatusSAT',
    'PeriodicidadCFDI',
    'PeriodicidadTarifa',
    'BaseGravada',
    'Exento',
    'ISRDeclarado',
    'ISRBrutoAnexo8',
    'SubsidioUMA2026',
    'ISRNetoEsperado',
    'DiferenciaISR',
    'SubsidioEmpleoCFDI',
    'ISRNetoTrasSubsidioCFDI',
    'IMSSObrero',
    'INFONAVIT',
    'OtrasDeducciones',
    'TotalDeduccionesCFDI',
    'DiferenciaDeducciones',
    'EstadoRMF',
    'Alertas',
  ];

  const filas = detalles.map((item) => [
    item.nombre,
    item.rfc ?? '',
    item.numEmpleado ?? '',
    item.uuid ?? '',
    item.fechaPago ?? '',
    item.estatusSat,
    item.periodicidadOriginal ?? item.periodicidad,
    item.periodicidad,
    item.baseGravada,
    item.exento,
    item.isrDeclarado,
    item.isrEsperado,
    item.subsidioEsperado,
    item.isrNetoEsperado,
    item.diferencia,
    item.subsidioEmpleo,
    item.isrNetoTrasSubsidio,
    item.imssObrero,
    item.infonavit,
    item.otrasDeducciones,
    item.totalDeduccionesCfdi,
    item.diferenciaDeducciones,
    item.estado,
    item.alertas.map((a) => a.mensaje).join(' | '),
  ]);

  const contenido =
    '\uFEFF' +
    [encabezados.map(escaparCeldaCsv).join(','), ...filas.map((f) => f.map(escaparCeldaCsv).join(','))].join(
      '\r\n',
    );

  const blob = new Blob([contenido], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const enlace = document.createElement('a');
  enlace.href = url;
  enlace.download = `auditoria-isr-nomina-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(enlace);
  enlace.click();
  document.body.removeChild(enlace);
  URL.revokeObjectURL(url);
}

export function ValidacionIsrNominaPanel({
  organizationId = null,
  legalEntityId = null,
  empresaNombre = null,
  empresaRfc = null,
}: ValidacionIsrNominaPanelProps) {
  const [recibosCfdi, setRecibosCfdi] = useState<ReciboParaValidacionIsr[]>([]);
  const [manuales, setManuales] = useState<ReciboParaValidacionIsr[]>([]);
  const [descartadosIds, setDescartadosIds] = useState<Set<string>>(() => new Set());
  const [cargando, setCargando] = useState(false);
  const [exportandoPdf, setExportandoPdf] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [truncado, setTruncado] = useState(false);
  const [totalServidor, setTotalServidor] = useState<number | null>(null);
  const [canceladosServidor, setCanceladosServidor] = useState(0);
  const [desde, setDesde] = useState('');
  const [hasta, setHasta] = useState('');
  const [busqueda, setBusqueda] = useState('');
  const [filtroEstado, setFiltroEstado] = useState<'todos' | 'correcto' | 'diferencia' | 'alertas'>(
    'todos',
  );
  const [filtroPeriodicidad, setFiltroPeriodicidad] = useState<
    'todas' | PeriodicidadNomina | 'no_estandar'
  >('todas');
  const [incluirCancelados, setIncluirCancelados] = useState(false);
  const [mostrarManual, setMostrarManual] = useState(false);
  const [nuevoNombre, setNuevoNombre] = useState('');
  const [nuevaBase, setNuevaBase] = useState('5000');
  const [nuevaPeriodicidad, setNuevaPeriodicidad] = useState<PeriodicidadNomina>('quincenal');
  const [nuevoIsr, setNuevoIsr] = useState('450');
  const [auditandoId, setAuditandoId] = useState<string | null>(null);
  const reqIdRef = useRef(0);

  const cargarRecibos = useCallback(async () => {
    if (!organizationId || !legalEntityId) {
      setRecibosCfdi([]);
      setTruncado(false);
      setTotalServidor(null);
      setCanceladosServidor(0);
      setError(null);
      setCargando(false);
      return;
    }

    const reqId = ++reqIdRef.current;
    setCargando(true);
    setError(null);
    try {
      const res = await cargarRecibosNominaPorPeriodo({
        organizationId,
        legalEntityId,
        cargarTodo: true,
        ...(desde ? { desde } : {}),
        ...(hasta ? { hasta } : {}),
      });
      if (reqId !== reqIdRef.current) return;
      const cfdiN = res.recibos.filter((r) => r.origen === 'cfdi_dfn');
      const mapeados = cfdiN.map(mapearCfdiAReciboValidacion);
      setRecibosCfdi(mapeados);
      setTotalServidor(res.totalServidor ?? mapeados.length);
      setCanceladosServidor(
        res.conteos?.cancelados ?? cfdiN.filter(esReciboNominaCancelado).length,
      );
      setTruncado(Boolean(res.truncado));
      setDescartadosIds(new Set());
      setAuditandoId((prev) =>
        prev && mapeados.some((r) => r.id === prev) ? prev : null,
      );
    } catch (e) {
      if (reqId !== reqIdRef.current) return;
      setRecibosCfdi([]);
      setTruncado(false);
      setTotalServidor(null);
      setCanceladosServidor(0);
      setError(
        e instanceof Error
          ? e.message
          : 'No se pudieron cargar los recibos CFDI de nómina tipo N.',
      );
    } finally {
      if (reqId === reqIdRef.current) setCargando(false);
    }
  }, [organizationId, legalEntityId, desde, hasta]);

  useEffect(() => {
    void cargarRecibos();
  }, [cargarRecibos]);

  const manualIds = useMemo(() => new Set(manuales.map((m) => m.id)), [manuales]);

  const recibosBase = useMemo(
    () => [
      ...recibosCfdi.filter((r) => !descartadosIds.has(r.id)),
      ...manuales,
    ],
    [recibosCfdi, manuales, descartadosIds],
  );

  const canceladosEnLista = useMemo(
    () => recibosBase.filter((r) => (r.estatusSat ?? '').toUpperCase().includes('CANCEL')).length,
    [recibosBase],
  );

  const recibosEvaluables = useMemo(
    () =>
      incluirCancelados
        ? recibosBase
        : recibosBase.filter((r) => !(r.estatusSat ?? '').toUpperCase().includes('CANCEL')),
    [recibosBase, incluirCancelados],
  );

  const reporte = useMemo(
    () => validarRetencionesIsrNomina(recibosEvaluables),
    [recibosEvaluables],
  );

  const detallesFiltrados = useMemo(() => {
    const q = busqueda.trim().toLowerCase();
    return reporte.detalles.filter((d) => {
      if (filtroEstado === 'correcto' && d.estado !== 'correcto') return false;
      if (filtroEstado === 'diferencia' && d.estado === 'correcto') return false;
      if (filtroEstado === 'alertas' && d.alertas.length === 0) return false;

      if (filtroPeriodicidad === 'no_estandar' && d.periodicidadExacta) return false;
      if (
        filtroPeriodicidad !== 'todas' &&
        filtroPeriodicidad !== 'no_estandar' &&
        d.periodicidad !== filtroPeriodicidad
      ) {
        return false;
      }

      if (q) {
        const campos = [d.nombre, d.rfc ?? '', d.uuid ?? '', d.numEmpleado ?? '', d.id];
        if (!campos.some((c) => c.toLowerCase().includes(q))) return false;
      }
      return true;
    });
  }, [reporte.detalles, filtroEstado, filtroPeriodicidad, busqueda]);

  const exportarPdf = async () => {
    if (detallesFiltrados.length === 0) return;
    setExportandoPdf(true);
    setError(null);
    try {
      const idsFiltrados = new Set(detallesFiltrados.map((d) => d.id));
      const reporteFiltrado = validarRetencionesIsrNomina(
        recibosEvaluables.filter((r) => idsFiltrados.has(r.id)),
      );
      const periodoFiltro =
        desde && hasta
          ? `${desde} a ${hasta}`
          : desde
            ? `Desde ${desde}`
            : hasta
              ? `Hasta ${hasta}`
              : null;
      await descargarAuditoriaIsrPdf(reporteFiltrado, {
        empresaNombre,
        empresaRfc,
        periodoFiltro,
      });
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : 'No se pudo generar el reporte PDF de auditoría ISR.',
      );
    } finally {
      setExportandoPdf(false);
    }
  };

  const agregarRecibo = (e: React.FormEvent) => {
    e.preventDefault();
    if (!nuevoNombre.trim()) return;
    const base = Number.parseFloat(nuevaBase) || 0;
    const isr = Number.parseFloat(nuevoIsr) || 0;
    const item: ReciboParaValidacionIsr = {
      id: `MAN-${Date.now().toString().slice(-6)}`,
      nombre: nuevoNombre.trim().toUpperCase(),
      baseGravada: base,
      periodicidad: nuevaPeriodicidad,
      periodicidadOriginal: nuevaPeriodicidad,
      periodicidadExacta: true,
      isrDeclarado: isr,
      estatusSat: 'MANUAL',
      fuenteIsr: 'deduccion_002',
      fuenteGravado: base > 0 ? 'cfdi_total_gravado' : 'cero',
      esManual: true,
    };
    setManuales((prev) => [...prev, item]);
    setNuevoNombre('');
  };

  const eliminar = (id: string) => {
    if (manualIds.has(id)) {
      setManuales((prev) => prev.filter((r) => r.id !== id));
    } else {
      setDescartadosIds((prev) => {
        const next = new Set(prev);
        next.add(id);
        return next;
      });
    }
    setAuditandoId((prev) => (prev === id ? null : prev));
  };

  const sinContexto = !organizationId || !legalEntityId;
  const totalCanceladosMostrar = Math.max(canceladosEnLista, canceladosServidor);

  return (
    <div className="space-y-6">
      {/* Encabezado y controles de consulta */}
      <div className="bg-surface-container-low p-6 rounded-2xl border border-outline-variant/60 shadow-sm space-y-5">
        <div className="flex flex-col xl:flex-row justify-between items-start xl:items-center gap-4">
          <div>
            <h2 className="text-xl font-semibold text-on-surface">
              Validación de Retenciones de ISR frente al Anexo 8 de la RMF
            </h2>
            <p className="text-sm text-on-surface-variant mt-1">
              Audita recibos CFDI de nómina tipo N reales con sus deducciones asociadas (ISR 002,
              IMSS 001, INFONAVIT y otras) y subsidio para el empleo.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1.5 text-xs text-on-surface-variant">
              Desde
              <input
                type="date"
                aria-label="Fecha inicial de nómina"
                value={desde}
                onChange={(e) => setDesde(e.target.value)}
                className="px-2.5 py-1.5 text-xs bg-surface text-on-surface rounded-lg border border-outline-variant"
              />
            </label>
            <label className="flex items-center gap-1.5 text-xs text-on-surface-variant">
              Hasta
              <input
                type="date"
                aria-label="Fecha final de nómina"
                value={hasta}
                onChange={(e) => setHasta(e.target.value)}
                className="px-2.5 py-1.5 text-xs bg-surface text-on-surface rounded-lg border border-outline-variant"
              />
            </label>
            <button
              type="button"
              onClick={() => void cargarRecibos()}
              disabled={cargando || sinContexto}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs bg-surface-container-high hover:bg-surface-container-highest text-on-surface font-medium rounded-xl transition-colors disabled:opacity-50"
            >
              <RefreshCw
                size={13}
                className={cargando ? 'animate-spin' : ''}
                aria-hidden="true"
              />
              {cargando ? 'Consultando…' : 'Actualizar CFDIs'}
            </button>
            <button
              type="button"
              onClick={() => void exportarPdf()}
              disabled={detallesFiltrados.length === 0 || exportandoPdf}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs bg-primary text-on-primary font-medium rounded-xl hover:opacity-90 transition-opacity disabled:opacity-50"
            >
              <FileDown size={13} aria-hidden="true" />
              {exportandoPdf ? 'Generando PDF…' : 'Exportar PDF'}
            </button>
            <button
              type="button"
              onClick={() => exportarAuditoriaCsv(detallesFiltrados)}
              disabled={detallesFiltrados.length === 0}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs border border-outline-variant bg-surface hover:bg-surface-container text-on-surface font-medium rounded-xl transition-colors disabled:opacity-50"
            >
              <Download size={13} aria-hidden="true" />
              Exportar CSV
            </button>
          </div>
        </div>

        {error && (
          <p
            role="alert"
            className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800"
          >
            {error}
          </p>
        )}

        {truncado && (
          <p className="rounded-xl border border-amber-300 bg-amber-500/10 px-3.5 py-2 text-xs text-amber-900">
            Se cargó un subconjunto de los {totalServidor ?? ''} recibos del servidor. Acota el rango
            de fechas para auditar el resto de los CFDI tipo N.
          </p>
        )}

        {/* Fila 1: Conciliación ISR Anexo 8 */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="bg-surface p-4 rounded-xl border border-outline-variant/50">
            <p className="text-[11px] text-on-surface-variant font-semibold uppercase tracking-wider">
              Recibos evaluados
            </p>
            <p className="text-2xl font-bold text-on-surface mt-1 tabular-nums">
              {reporte.totalEvaluados}
            </p>
            <p className="text-[11px] text-on-surface-variant mt-0.5">
              {reporte.totalConAlertas > 0
                ? `${reporte.totalConAlertas} con alerta de integridad`
                : incluirCancelados
                  ? 'Incluye cancelados'
                  : 'Solo vigentes'}
            </p>
          </div>
          <div className="bg-emerald-500/10 p-4 rounded-xl border border-emerald-500/20">
            <p className="text-[11px] text-emerald-800 font-semibold uppercase tracking-wider">
              Correctos (Tarifa RMF)
            </p>
            <p className="text-2xl font-bold text-emerald-900 mt-1 tabular-nums">
              {reporte.totalCorrectos}
            </p>
            <p className="text-[11px] text-emerald-800/80 mt-0.5">
              Tolerancia ±{dinero(TOLERANCIA_ISR_PESOS)}
            </p>
          </div>
          <div className="bg-amber-500/10 p-4 rounded-xl border border-amber-500/20">
            <p className="text-[11px] text-amber-800 font-semibold uppercase tracking-wider">
              Con diferencia
            </p>
            <p className="text-2xl font-bold text-amber-900 mt-1 tabular-nums">
              {reporte.totalConDiferencia}
            </p>
            <p className="text-[11px] text-amber-800/80 mt-0.5 tabular-nums">
              Neto esp.: {dinero(reporte.sumaIsrNetoEsperado)}
            </p>
          </div>
          <div className="bg-primary/10 p-4 rounded-xl border border-primary/20">
            <p className="text-[11px] text-primary font-semibold uppercase tracking-wider">
              Diferencia neta ISR
            </p>
            <p
              className={`text-2xl font-bold mt-1 tabular-nums ${
                reporte.diferenciaNeta === 0 ? 'text-emerald-700' : 'text-primary'
              }`}
            >
              {reporte.diferenciaNeta > 0 ? `+${dinero(reporte.diferenciaNeta)}` : dinero(reporte.diferenciaNeta)}
            </p>
            <p className="text-[11px] text-on-surface-variant mt-0.5 tabular-nums">
              Declarado: {dinero(reporte.sumaIsrDeclarado)}
            </p>
          </div>
        </div>

        {/* Fila 2: Resumen de deducciones asociadas y subsidio al empleo */}
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-2.5">
          <div className="rounded-lg bg-surface p-3 border border-outline-variant/60">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-on-surface-variant">
              ISR retenido (002)
            </p>
            <p className="text-sm font-bold text-on-surface tabular-nums mt-0.5">
              {dinero(reporte.sumaIsrDeclarado)}
            </p>
          </div>
          <div className="rounded-lg bg-surface p-3 border border-outline-variant/60">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-on-surface-variant">
              Subsidio empleo
            </p>
            <p className="text-sm font-bold text-on-surface tabular-nums mt-0.5">
              {dinero(reporte.sumaSubsidioEmpleo)}
            </p>
            <p className="text-[10px] text-primary tabular-nums mt-0.5">
              UMA 2026: {dinero(reporte.sumaSubsidioEsperado)}
            </p>
          </div>
          <div className="rounded-lg bg-surface p-3 border border-outline-variant/60">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-on-surface-variant">
              IMSS obrero (001)
            </p>
            <p className="text-sm font-bold text-on-surface tabular-nums mt-0.5">
              {dinero(reporte.sumaImssObrero)}
            </p>
          </div>
          <div className="rounded-lg bg-surface p-3 border border-outline-variant/60">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-on-surface-variant">
              INFONAVIT
            </p>
            <p className="text-sm font-bold text-on-surface tabular-nums mt-0.5">
              {dinero(reporte.sumaInfonavit)}
            </p>
          </div>
          <div className="rounded-lg bg-surface p-3 border border-outline-variant/60">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-on-surface-variant">
              Otras deducciones
            </p>
            <p className="text-sm font-bold text-on-surface tabular-nums mt-0.5">
              {dinero(reporte.sumaOtrasDeducciones)}
            </p>
          </div>
          <div
            className={`rounded-lg p-3 border ${
              reporte.totalDescuadresDeducciones > 0
                ? 'bg-amber-500/10 border-amber-500/30'
                : 'bg-surface border-outline-variant/60'
            }`}
          >
            <p className="text-[10px] font-semibold uppercase tracking-wider text-on-surface-variant">
              Total deducciones
            </p>
            <p className="text-sm font-bold text-on-surface tabular-nums mt-0.5">
              {dinero(reporte.sumaDeduccionesCfdi)}
            </p>
            {reporte.totalDescuadresDeducciones > 0 && (
              <p className="text-[10px] font-medium text-amber-800 mt-0.5">
                {reporte.totalDescuadresDeducciones} con descuadre
              </p>
            )}
          </div>
        </div>
      </div>

      {/* Tabla principal de auditoría */}
      <div className="bg-surface-container-low p-6 rounded-2xl border border-outline-variant/60 space-y-4">
        <div className="flex flex-col lg:flex-row justify-between items-start lg:items-center gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-base font-semibold text-on-surface">
              Detalle de Auditoría de ISR Anexo 8
            </h3>
            {totalCanceladosMostrar > 0 && (
              <label className="inline-flex items-center gap-1.5 text-xs text-on-surface-variant bg-surface px-2.5 py-1 rounded-lg border border-outline-variant cursor-pointer">
                <input
                  type="checkbox"
                  checked={incluirCancelados}
                  onChange={(e) => setIncluirCancelados(e.target.checked)}
                />
                Incluir cancelados ({totalCanceladosMostrar})
              </label>
            )}
          </div>

          <div className="flex flex-wrap gap-1.5 bg-surface p-1 rounded-xl border border-outline-variant">
            <button
              type="button"
              onClick={() => setFiltroEstado('todos')}
              className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors ${
                filtroEstado === 'todos'
                  ? 'bg-primary text-on-primary'
                  : 'text-on-surface-variant hover:bg-surface-container'
              }`}
            >
              Todos ({reporte.totalEvaluados})
            </button>
            <button
              type="button"
              onClick={() => setFiltroEstado('correcto')}
              className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors ${
                filtroEstado === 'correcto'
                  ? 'bg-emerald-600 text-white'
                  : 'text-on-surface-variant hover:bg-surface-container'
              }`}
            >
              Correctos ({reporte.totalCorrectos})
            </button>
            <button
              type="button"
              onClick={() => setFiltroEstado('diferencia')}
              className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors ${
                filtroEstado === 'diferencia'
                  ? 'bg-amber-600 text-white'
                  : 'text-on-surface-variant hover:bg-surface-container'
              }`}
            >
              Con diferencias ({reporte.totalConDiferencia})
            </button>
            <button
              type="button"
              onClick={() => setFiltroEstado('alertas')}
              className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors ${
                filtroEstado === 'alertas'
                  ? 'bg-slate-700 text-white'
                  : 'text-on-surface-variant hover:bg-surface-container'
              }`}
            >
              Con alertas ({reporte.totalConAlertas})
            </button>
          </div>
        </div>

        {/* Barra de búsqueda y filtro de periodicidad */}
        <div className="flex flex-col sm:flex-row gap-2.5">
          <div className="relative flex-1">
            <Search
              size={14}
              className="absolute left-3 top-1/2 -translate-y-1/2 text-on-surface-variant"
              aria-hidden="true"
            />
            <input
              type="search"
              aria-label="Buscar recibo de nómina"
              placeholder="Buscar por trabajador, RFC, UUID o número de empleado…"
              value={busqueda}
              onChange={(e) => setBusqueda(e.target.value)}
              className="w-full pl-9 pr-3 py-2 text-xs bg-surface rounded-xl border border-outline-variant focus:outline-none focus:ring-2 focus:ring-primary"
            />
          </div>
          <select
            aria-label="Filtrar por periodicidad"
            value={filtroPeriodicidad}
            onChange={(e) =>
              setFiltroPeriodicidad(
                e.target.value as 'todas' | PeriodicidadNomina | 'no_estandar',
              )
            }
            className="px-3 py-2 text-xs bg-surface rounded-xl border border-outline-variant text-on-surface"
          >
            <option value="todas">Todas las periodicidades</option>
            <option value="diario">Diario (1 día)</option>
            <option value="semanal">Semanal (7 días)</option>
            <option value="decenal">Decenal (10 días)</option>
            <option value="catorcenal">Catorcenal (14 días)</option>
            <option value="quincenal">Quincenal (15 días)</option>
            <option value="mensual">Mensual</option>
            <option value="no_estandar">No estándar (aproximada)</option>
          </select>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-outline-variant text-[11px] font-semibold text-on-surface-variant uppercase tracking-wider">
                <th className="py-3 px-3">Trabajador / CFDI</th>
                <th className="py-3 px-3">Periodicidad</th>
                <th className="py-3 px-3 text-right">Base Gravada</th>
                <th className="py-3 px-3 text-right">ISR Declarado</th>
                <th className="py-3 px-3 text-right">ISR Neto RMF</th>
                <th className="py-3 px-3 text-right">Diferencia</th>
                <th className="py-3 px-3 text-right">Deducciones</th>
                <th className="py-3 px-3 text-center">Estado RMF</th>
                <th className="py-3 px-3 text-center">Acciones</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-outline-variant/40 text-sm">
              {cargando && recibosBase.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-10 text-center text-on-surface-variant">
                    Consultando recibos CFDI de nómina tipo N…
                  </td>
                </tr>
              ) : recibosEvaluables.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-10 text-center text-on-surface-variant">
                    {sinContexto
                      ? 'Selecciona una organización y empresa activa para validar sus recibos CFDI de nómina tipo N.'
                      : totalCanceladosMostrar > 0 && !incluirCancelados && recibosBase.length > 0
                        ? 'Todos los recibos encontrados están cancelados ante el SAT. Activa «Incluir cancelados» para inspeccionarlos.'
                        : desde || hasta
                          ? 'No hay recibos CFDI de nómina tipo N en el rango de fechas seleccionado. Ajusta el periodo o usa el cotejo manual.'
                          : 'Aún no hay recibos CFDI de nómina tipo N registrados para esta empresa. Importa XML de nómina o agrega un recibo manual para cotejar.'}
                  </td>
                </tr>
              ) : detallesFiltrados.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-8 text-center text-on-surface-variant">
                    No hay recibos que coincidan con los filtros seleccionados.
                  </td>
                </tr>
              ) : (
                detallesFiltrados.map((item) => {
                  const abierto = auditandoId === item.id;
                  const hayAdvertencia = item.alertas.some(
                    (a) => a.severidad === 'warning' || a.severidad === 'error',
                  );
                  return (
                    <Fragment key={item.id}>
                      <tr
                        className={`hover:bg-surface-container/50 transition-colors ${
                          item.cancelado ? 'opacity-70' : ''
                        }`}
                      >
                        <td className="py-3 px-3">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <p className="font-medium text-on-surface">{item.nombre}</p>
                            {item.esManual && (
                              <span className="rounded bg-surface-container-high px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-on-surface-variant">
                                Manual
                              </span>
                            )}
                            {item.cancelado && (
                              <span className="rounded bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-rose-800">
                                Cancelado
                              </span>
                            )}
                            {hayAdvertencia && !item.cancelado && (
                              <span
                                title={item.alertas.map((a) => a.mensaje).join('\n')}
                                className="inline-flex items-center gap-0.5 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900"
                              >
                                <AlertTriangle size={10} aria-hidden="true" />
                                {item.alertas.length}
                              </span>
                            )}
                          </div>
                          <p className="text-[11px] text-on-surface-variant font-mono">
                            {item.rfc ? `${item.rfc} · ` : ''}
                            {item.uuid
                              ? `UUID: ${item.uuid.slice(0, 14)}…`
                              : item.numEmpleado
                                ? `Emp. #${item.numEmpleado}`
                                : item.id}
                          </p>
                        </td>
                        <td className="py-3 px-3 text-xs text-on-surface-variant">
                          <span className="capitalize">{item.periodicidad}</span>
                          {!item.periodicidadExacta && (
                            <p className="text-[10px] text-amber-800">
                              CFDI: {item.periodicidadOriginal ?? 'No estándar'}
                            </p>
                          )}
                        </td>
                        <td className="py-3 px-3 text-right font-mono text-xs text-on-surface tabular-nums">
                          <div>{dinero(item.baseGravada)}</div>
                          {item.exento > 0 && (
                            <p className="text-[10px] text-on-surface-variant">
                              Exento: {dinero(item.exento)}
                            </p>
                          )}
                        </td>
                        <td className="py-3 px-3 text-right font-mono text-xs text-on-surface tabular-nums">
                          <div>{dinero(item.isrDeclarado)}</div>
                          {item.subsidioEmpleo > 0 && (
                            <p className="text-[10px] text-primary">
                              Sub.: {dinero(item.subsidioEmpleo)}
                            </p>
                          )}
                          {item.fuenteIsr === 'respaldo_taxes_withheld' && (
                            <p className="text-[10px] text-amber-800">Respaldo CFDI</p>
                          )}
                        </td>
                        <td className="py-3 px-3 text-right font-mono text-xs font-semibold text-on-surface tabular-nums">
                          <div>{dinero(item.isrNetoEsperado)}</div>
                          {item.subsidioEsperado > 0 && (
                            <p className="text-[10px] font-normal text-primary">
                              Bruto {dinero(item.isrEsperado)} − Sub. {dinero(item.subsidioEsperado)}
                            </p>
                          )}
                        </td>
                        <td
                          className={`py-3 px-3 text-right font-mono text-xs font-medium tabular-nums ${
                            item.diferencia === 0 ? 'text-emerald-700' : 'text-amber-800'
                          }`}
                        >
                          {item.diferencia > 0
                            ? `+${dinero(item.diferencia)}`
                            : dinero(item.diferencia)}
                        </td>
                        <td className="py-3 px-3 text-right font-mono text-xs text-on-surface tabular-nums">
                          <div>{dinero(item.totalDeduccionesCfdi)}</div>
                          <p className="text-[10px] text-on-surface-variant font-sans">
                            {item.deduccionesDetalle.length > 0
                              ? `${item.deduccionesDetalle.length} partida(s)`
                              : 'Sin desglose'}
                          </p>
                        </td>
                        <td className="py-3 px-3 text-center">
                          <span
                            className={`inline-flex px-2 py-1 text-[11px] font-semibold rounded-md ${
                              item.estado === 'correcto'
                                ? 'bg-emerald-500/15 text-emerald-800'
                                : item.estado === 'faltante'
                                  ? 'bg-amber-500/15 text-amber-800'
                                  : 'bg-rose-500/15 text-rose-800'
                            }`}
                          >
                            {item.estado === 'correcto'
                              ? 'Correcto'
                              : item.estado === 'faltante'
                                ? 'ISR Faltante'
                                : 'ISR Exceso'}
                          </span>
                        </td>
                        <td className="py-3 px-3 text-center whitespace-nowrap">
                          <button
                            type="button"
                            aria-expanded={abierto}
                            onClick={() => setAuditandoId(abierto ? null : item.id)}
                            className="text-xs text-primary hover:opacity-80 font-medium px-2 py-1 rounded hover:bg-primary/10 transition-colors mr-1"
                          >
                            {abierto ? 'Ocultar' : 'Auditar'}
                          </button>
                          <button
                            type="button"
                            onClick={() => eliminar(item.id)}
                            className="text-xs text-rose-600 hover:text-rose-800 font-medium px-2 py-1 rounded hover:bg-rose-500/10 transition-colors"
                          >
                            Quitar
                          </button>
                        </td>
                      </tr>

                      {abierto && (
                        <tr className="bg-surface-container/30">
                          <td colSpan={9} className="p-4 space-y-4">
                            {item.alertas.length > 0 && (
                              <ul
                                aria-label="Alertas de integridad del recibo"
                                className="space-y-1.5"
                              >
                                {item.alertas.map((alerta) => (
                                  <li
                                    key={alerta.codigo}
                                    className={`flex items-start gap-2 rounded-lg border-l-2 px-3 py-2 text-xs ${
                                      alerta.severidad === 'error'
                                        ? 'border-rose-600 bg-rose-500/10 text-rose-900'
                                        : alerta.severidad === 'warning'
                                          ? 'border-amber-600 bg-amber-500/10 text-amber-900'
                                          : 'border-primary bg-primary/10 text-on-surface'
                                    }`}
                                  >
                                    {alerta.severidad === 'error' ? (
                                      <ShieldAlert
                                        size={14}
                                        className="shrink-0 mt-0.5"
                                        aria-hidden="true"
                                      />
                                    ) : alerta.severidad === 'warning' ? (
                                      <AlertTriangle
                                        size={14}
                                        className="shrink-0 mt-0.5"
                                        aria-hidden="true"
                                      />
                                    ) : (
                                      <Info
                                        size={14}
                                        className="shrink-0 mt-0.5 text-primary"
                                        aria-hidden="true"
                                      />
                                    )}
                                    <span>{alerta.mensaje}</span>
                                  </li>
                                ))}
                              </ul>
                            )}

                            <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
                              <DesgloseAuditoriaIsrCard
                                desglose={calcularDesgloseIsrAnexo8(
                                  item.baseGravada,
                                  item.periodicidad,
                                  item.isrDeclarado,
                                  item.fechaPago,
                                )}
                                titulo={`Auditoría paso a paso · ${item.nombre}`}
                                subtitulo={`${item.uuid ? `UUID: ${item.uuid}` : item.id} · Periodicidad ${item.periodicidad}`}
                                periodicidadAviso={
                                  !item.periodicidadExacta
                                    ? `El CFDI reporta periodicidad «${item.periodicidadOriginal ?? 'no estándar'}», por lo que se evaluó con tarifa ${item.periodicidad} como referencia.`
                                    : undefined
                                }
                              />

                              {/* Panel de deducciones asociadas y otros pagos del CFDI tipo N */}
                              <div className="rounded-lg border border-outline-variant bg-surface-container-lowest p-4 space-y-3">
                                <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-outline-variant/60">
                                  <div>
                                    <p className="font-label-md font-semibold text-on-surface">
                                      Deducciones asociadas del CFDI tipo N
                                    </p>
                                    <p className="text-[11px] text-on-surface-variant">
                                      Desglose real por clave SAT c_TipoDeduccion
                                    </p>
                                  </div>
                                  {item.deduccionesDetalle.length > 0 && (
                                    <span
                                      className={`rounded-md px-2 py-0.5 text-[11px] font-semibold ${
                                        Math.abs(item.diferenciaDeducciones) <= TOLERANCIA_ISR_PESOS
                                          ? 'bg-emerald-500/15 text-emerald-800'
                                          : 'bg-amber-500/15 text-amber-900'
                                      }`}
                                    >
                                      {Math.abs(item.diferenciaDeducciones) <= TOLERANCIA_ISR_PESOS
                                        ? 'Suma cuadrada'
                                        : `Descuadre ${item.diferenciaDeducciones > 0 ? '+' : ''}${dinero(item.diferenciaDeducciones)}`}
                                    </span>
                                  )}
                                </div>

                                {item.deduccionesDetalle.length === 0 ? (
                                  <p className="text-xs text-on-surface-variant rounded-md border border-dashed border-outline-variant p-3">
                                    Este registro no incluye partidas detalladas en el complemento
                                    de deducciones.
                                  </p>
                                ) : (
                                  <div className="overflow-x-auto">
                                    <table className="w-full text-left border-collapse text-xs">
                                      <thead>
                                        <tr className="border-b border-outline-variant text-[10px] font-semibold uppercase tracking-wider text-on-surface-variant">
                                          <th className="py-1.5 pr-2">Clave SAT</th>
                                          <th className="py-1.5 pr-2">Concepto</th>
                                          <th className="py-1.5 pr-2">Grupo</th>
                                          <th className="py-1.5 text-right">Importe</th>
                                        </tr>
                                      </thead>
                                      <tbody className="divide-y divide-outline-variant/50">
                                        {item.deduccionesDetalle.map((d, idx) => (
                                          <tr key={`${d.code}-${idx}`}>
                                            <td className="py-1.5 pr-2 font-mono text-on-surface whitespace-nowrap">
                                              {d.code}
                                            </td>
                                            <td className="py-1.5 pr-2 text-on-surface">
                                              <div>{d.description}</div>
                                              <div className="text-[10px] text-on-surface-variant">
                                                {etiquetaTipoDeduccionSat(d.code)}
                                              </div>
                                            </td>
                                            <td className="py-1.5 pr-2">
                                              <span className="rounded bg-surface-container-high px-1.5 py-0.5 text-[10px] font-semibold text-on-surface-variant">
                                                {ETIQUETA_CATEGORIA_DEDUCCION[d.category]}
                                              </span>
                                            </td>
                                            <td className="py-1.5 text-right font-mono tabular-nums text-on-surface">
                                              {dinero(d.amount)}
                                            </td>
                                          </tr>
                                        ))}
                                      </tbody>
                                      <tfoot>
                                        <tr className="border-t border-outline-variant font-semibold text-on-surface">
                                          <td colSpan={3} className="pt-2 text-xs">
                                            Suma de partidas (CFDI reporta{' '}
                                            {dinero(item.totalDeduccionesCfdi)})
                                          </td>
                                          <td className="pt-2 text-right font-mono tabular-nums">
                                            {dinero(item.sumaDeduccionesDetalle)}
                                          </td>
                                        </tr>
                                      </tfoot>
                                    </table>
                                  </div>
                                )}

                                {item.otrosPagosDetalle.length > 0 && (
                                  <div className="pt-2 border-t border-outline-variant/60 space-y-1.5">
                                    <p className="text-[11px] font-semibold uppercase tracking-wider text-on-surface-variant">
                                      Otros pagos / Subsidio para el empleo
                                    </p>
                                    <ul className="space-y-1 text-xs">
                                      {item.otrosPagosDetalle.map((o, idx) => (
                                        <li
                                          key={`${o.code}-${idx}`}
                                          className="flex items-center justify-between gap-2 rounded bg-surface-container-low px-2.5 py-1.5"
                                        >
                                          <span className="text-on-surface">
                                            <span className="font-mono text-on-surface-variant mr-1.5">
                                              {o.code}
                                            </span>
                                            {o.description}
                                          </span>
                                          <span className="font-mono font-semibold tabular-nums text-on-surface">
                                            {dinero(o.amount)}
                                          </span>
                                        </li>
                                      ))}
                                    </ul>
                                    {item.subsidioEmpleo > 0 && (
                                      <p className="text-[11px] text-on-surface-variant">
                                        ISR neto efectivo (ISR 002 − Subsidio):{' '}
                                        <strong className="font-mono text-on-surface">
                                          {dinero(item.isrNetoTrasSubsidio)}
                                        </strong>
                                      </p>
                                    )}
                                  </div>
                                )}
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-on-surface-variant">
          * Cálculo basado en las tarifas del Anexo 8 RMF 2026 y el Decreto de Subsidio para el
          Empleo 2026 (DOF 31/12/2025: 15.59% UMA en enero, 15.02% UMA de febrero a diciembre, tope
          mensual de $11,492.66 MXN). Los CFDIs cancelados se excluyen de los totales por defecto.
        </p>
      </div>

      {/* Formulario colapsable opcional para cotejo manual */}
      <div className="bg-surface-container-low p-5 rounded-2xl border border-outline-variant/60">
        <button
          type="button"
          onClick={() => setMostrarManual((v) => !v)}
          aria-expanded={mostrarManual}
          className="w-full flex items-center justify-between text-left"
        >
          <div>
            <h3 className="text-sm font-semibold text-on-surface">
              Agregar recibo manual para cotejar
            </h3>
            <p className="text-xs text-on-surface-variant mt-0.5">
              Herramienta opcional para verificar un cálculo individual frente al Anexo 8 sin
              modificar tus CFDIs reales.
            </p>
          </div>
          {mostrarManual ? (
            <ChevronUp size={16} className="text-on-surface-variant" aria-hidden="true" />
          ) : (
            <ChevronDown size={16} className="text-on-surface-variant" aria-hidden="true" />
          )}
        </button>

        {mostrarManual && (
          <form onSubmit={agregarRecibo} className="grid grid-cols-1 md:grid-cols-5 gap-3 mt-4">
            <input
              type="text"
              placeholder="Nombre del trabajador"
              value={nuevoNombre}
              onChange={(e) => setNuevoNombre(e.target.value)}
              className="px-3 py-2 text-sm bg-surface rounded-xl border border-outline-variant focus:outline-none focus:ring-2 focus:ring-primary"
              required
            />
            <input
              type="number"
              step="0.01"
              placeholder="Base Gravada ($)"
              value={nuevaBase}
              onChange={(e) => setNuevaBase(e.target.value)}
              className="px-3 py-2 text-sm bg-surface rounded-xl border border-outline-variant focus:outline-none focus:ring-2 focus:ring-primary"
              required
            />
            <select
              value={nuevaPeriodicidad}
              onChange={(e) => setNuevaPeriodicidad(e.target.value as PeriodicidadNomina)}
              className="px-3 py-2 text-sm bg-surface rounded-xl border border-outline-variant focus:outline-none focus:ring-2 focus:ring-primary"
            >
              <option value="diario">Diario (1 día)</option>
              <option value="semanal">Semanal (7 días)</option>
              <option value="decenal">Decenal (10 días)</option>
              <option value="catorcenal">Catorcenal (14 días)</option>
              <option value="quincenal">Quincenal (15 días)</option>
              <option value="mensual">Mensual</option>
            </select>
            <input
              type="number"
              step="0.01"
              placeholder="ISR Declarado ($)"
              value={nuevoIsr}
              onChange={(e) => setNuevoIsr(e.target.value)}
              className="px-3 py-2 text-sm bg-surface rounded-xl border border-outline-variant focus:outline-none focus:ring-2 focus:ring-primary"
              required
            />
            <button
              type="submit"
              className="px-4 py-2 bg-primary text-on-primary text-sm font-medium rounded-xl hover:opacity-90 transition-opacity"
            >
              Validar Recibo
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
