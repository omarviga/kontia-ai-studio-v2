/**
 * KONTIA — Panel de Validación Automatizada de Retenciones de ISR frente al Anexo 8 de la RMF
 * -----------------------------------------------------------------------------------------
 * Carga los recibos reales CFDI de nómina tipo N desde DFN (`cargarRecibosNominaPorPeriodo`)
 * y los valida frente a las tarifas vigentes del Anexo 8 de la RMF 2026.
 * No incluye datos de muestra hardcodeados; mantiene un formulario opcional para cotejos manuales.
 */
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import {
  cargarRecibosNominaPorPeriodo,
  type ReciboNominaExportable,
} from '@/kontia/services/nominaExportService';
import {
  calcularDesgloseIsrAnexo8,
  mapearPeriodicidadNomina,
  validarRetencionesIsrNomina,
  type ReciboParaValidacionIsr,
} from '@/kontia/services/validadorIsrNomina';
import type { PeriodicidadNomina } from '@/kontia/services/simuladorNomina';
import { DesgloseAuditoriaIsrCard } from './AuditoriaIsrPasoAPasoPanel';

const dinero = (n: number) =>
  n.toLocaleString('es-MX', { style: 'currency', currency: 'MXN' });

export interface ValidacionIsrNominaPanelProps {
  organizationId?: string | null;
  legalEntityId?: string | null;
}

function mapearCfdiAReciboValidacion(r: ReciboNominaExportable): ReciboParaValidacionIsr {
  const { periodicidad } = mapearPeriodicidadNomina(r.periodicidad);
  const baseGravada = r.gravado > 0 ? r.gravado : r.percepciones;
  return {
    id: r.id,
    uuid: r.uuid,
    numEmpleado: r.numEmpleado,
    nombre: r.nombre,
    rfc: r.rfc,
    baseGravada,
    periodicidad,
    isrDeclarado: r.isrRetenido,
  };
}

export function ValidacionIsrNominaPanel({
  organizationId = null,
  legalEntityId = null,
}: ValidacionIsrNominaPanelProps) {
  const [recibosCfdi, setRecibosCfdi] = useState<ReciboParaValidacionIsr[]>([]);
  const [manuales, setManuales] = useState<ReciboParaValidacionIsr[]>([]);
  const [descartadosIds, setDescartadosIds] = useState<Set<string>>(() => new Set());
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [truncado, setTruncado] = useState(false);
  const [desde, setDesde] = useState('');
  const [hasta, setHasta] = useState('');
  const [filtroEstado, setFiltroEstado] = useState<'todos' | 'correcto' | 'diferencia'>('todos');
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
      const soloCfdiN = res.recibos
        .filter((r) => r.origen === 'cfdi_dfn')
        .map(mapearCfdiAReciboValidacion);
      setRecibosCfdi(soloCfdiN);
      setTruncado(Boolean(res.truncado));
      setDescartadosIds(new Set());
      setAuditandoId((prev) =>
        prev && soloCfdiN.some((r) => r.id === prev) ? prev : null,
      );
    } catch (e) {
      if (reqId !== reqIdRef.current) return;
      setRecibosCfdi([]);
      setTruncado(false);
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

  const recibosActivos = useMemo(
    () => [
      ...recibosCfdi.filter((r) => !descartadosIds.has(r.id)),
      ...manuales,
    ],
    [recibosCfdi, manuales, descartadosIds],
  );

  const reporte = useMemo(
    () => validarRetencionesIsrNomina(recibosActivos),
    [recibosActivos],
  );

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
      isrDeclarado: isr,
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

  const detallesFiltrados = reporte.detalles.filter((d) => {
    if (filtroEstado === 'correcto') return d.estado === 'correcto';
    if (filtroEstado === 'diferencia') return d.estado !== 'correcto';
    return true;
  });

  const sinContexto = !organizationId || !legalEntityId;

  return (
    <div className="space-y-6">
      <div className="bg-surface-container-low p-6 rounded-2xl border border-outline-variant/60 shadow-sm">
        <div className="flex flex-col lg:flex-row justify-between items-start lg:items-center gap-4">
          <div>
            <h2 className="text-xl font-semibold text-on-surface">
              Validación de Retenciones de ISR frente al Anexo 8 de la RMF
            </h2>
            <p className="text-sm text-on-surface-variant mt-1">
              Evalúa automáticamente los recibos CFDI de nómina tipo N cargados en la empresa frente a las tarifas oficiales vigentes para pagos semanales, quincenales y mensuales.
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
          </div>
        </div>

        {error && (
          <p
            role="alert"
            className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800"
          >
            {error}
          </p>
        )}

        {truncado && (
          <p className="mt-4 rounded-xl border border-amber-300 bg-amber-500/10 px-3.5 py-2 text-xs text-amber-900">
            Se alcanzó el límite de descarga del servidor. Acota el rango de fechas para revisar todos los recibos tipo N.
          </p>
        )}

        {/* Tarjetas de Resumen */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mt-6">
          <div className="bg-surface p-4 rounded-xl border border-outline-variant/50">
            <p className="text-xs text-on-surface-variant font-medium uppercase tracking-wider">Recibos Evaluados</p>
            <p className="text-2xl font-bold text-on-surface mt-1">{reporte.totalEvaluados}</p>
          </div>
          <div className="bg-emerald-500/10 p-4 rounded-xl border border-emerald-500/20">
            <p className="text-xs text-emerald-800 font-medium uppercase tracking-wider">Correctos (Tarifa RMF)</p>
            <p className="text-2xl font-bold text-emerald-900 mt-1">{reporte.totalCorrectos}</p>
          </div>
          <div className="bg-amber-500/10 p-4 rounded-xl border border-amber-500/20">
            <p className="text-xs text-amber-800 font-medium uppercase tracking-wider">Con Diferencia</p>
            <p className="text-2xl font-bold text-amber-900 mt-1">{reporte.totalConDiferencia}</p>
          </div>
          <div className="bg-primary/10 p-4 rounded-xl border border-primary/20">
            <p className="text-xs text-primary font-medium uppercase tracking-wider">Diferencia Neta ISR</p>
            <p className={`text-2xl font-bold mt-1 ${reporte.diferenciaNeta === 0 ? 'text-emerald-700' : 'text-primary'}`}>
              {dinero(reporte.diferenciaNeta)}
            </p>
          </div>
        </div>
      </div>

      {/* Formulario opcional para cotejo manual */}
      <div className="bg-surface-container-low p-5 rounded-2xl border border-outline-variant/60">
        <h3 className="text-sm font-semibold text-on-surface mb-1">
          Agregar recibo manual para cotejar
        </h3>
        <p className="text-xs text-on-surface-variant mb-3">
          Herramienta opcional para verificar un cálculo individual frente al Anexo 8 sin modificar tus CFDIs reales.
        </p>
        <form onSubmit={agregarRecibo} className="grid grid-cols-1 md:grid-cols-5 gap-3">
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
            <option value="semanal">Semanal</option>
            <option value="quincenal">Quincenal</option>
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
      </div>

      {/* Filtros y Tabla de Resultados */}
      <div className="bg-surface-container-low p-6 rounded-2xl border border-outline-variant/60">
        <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-3 mb-4">
          <h3 className="text-base font-semibold text-on-surface">Detalle de Auditoría de ISR Anexo 8</h3>
          <div className="flex gap-2 bg-surface p-1 rounded-xl border border-outline-variant">
            <button
              type="button"
              onClick={() => setFiltroEstado('todos')}
              className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors ${
                filtroEstado === 'todos' ? 'bg-primary text-on-primary' : 'text-on-surface-variant hover:bg-surface-container'
              }`}
            >
              Todos ({reporte.totalEvaluados})
            </button>
            <button
              type="button"
              onClick={() => setFiltroEstado('correcto')}
              className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors ${
                filtroEstado === 'correcto' ? 'bg-emerald-600 text-white' : 'text-on-surface-variant hover:bg-surface-container'
              }`}
            >
              Correctos ({reporte.totalCorrectos})
            </button>
            <button
              type="button"
              onClick={() => setFiltroEstado('diferencia')}
              className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors ${
                filtroEstado === 'diferencia' ? 'bg-amber-600 text-white' : 'text-on-surface-variant hover:bg-surface-container'
              }`}
            >
              Con Diferencias ({reporte.totalConDiferencia})
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-outline-variant text-xs font-semibold text-on-surface-variant uppercase tracking-wider">
                <th className="py-3 px-4">Trabajador</th>
                <th className="py-3 px-4">Periodicidad</th>
                <th className="py-3 px-4 text-right">Base Gravada</th>
                <th className="py-3 px-4 text-right">ISR Declarado</th>
                <th className="py-3 px-4 text-right">ISR Esperado (RMF)</th>
                <th className="py-3 px-4 text-right">Diferencia</th>
                <th className="py-3 px-4 text-center">Estado RMF</th>
                <th className="py-3 px-4 text-center">Acciones</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-outline-variant/40 text-sm">
              {cargando && recibosActivos.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-10 text-center text-on-surface-variant">
                    Consultando recibos CFDI de nómina tipo N…
                  </td>
                </tr>
              ) : recibosActivos.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-10 text-center text-on-surface-variant">
                    {sinContexto
                      ? 'Selecciona una organización y empresa activa para validar sus recibos CFDI de nómina tipo N.'
                      : desde || hasta
                        ? 'No hay recibos CFDI de nómina tipo N en el rango de fechas seleccionado. Ajusta el periodo o agrega un recibo manual para cotejar.'
                        : 'Aún no hay recibos CFDI de nómina tipo N registrados para esta empresa. Importa XML de nómina o agrega un recibo manual para cotejar.'}
                  </td>
                </tr>
              ) : detallesFiltrados.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-8 text-center text-on-surface-variant">
                    No hay recibos que coincidan con el filtro seleccionado.
                  </td>
                </tr>
              ) : (
                detallesFiltrados.map((item) => {
                  const abierto = auditandoId === item.id;
                  const esManual = manualIds.has(item.id);
                  return (
                    <Fragment key={item.id}>
                      <tr className="hover:bg-surface-container/50 transition-colors">
                        <td className="py-3 px-4">
                          <div className="flex items-center gap-2">
                            <p className="font-medium text-on-surface">{item.nombre}</p>
                            {esManual && (
                              <span className="rounded bg-surface-container-high px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-on-surface-variant">
                                Manual
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-on-surface-variant">
                            {item.uuid
                              ? `UUID: ${item.uuid.slice(0, 18)}...`
                              : item.numEmpleado
                                ? `Empleado #${item.numEmpleado}`
                                : item.id}
                          </p>
                        </td>
                        <td className="py-3 px-4 capitalize text-on-surface-variant">
                          {item.periodicidad}
                        </td>
                        <td className="py-3 px-4 text-right font-mono text-on-surface">
                          {dinero(item.baseGravada)}
                        </td>
                        <td className="py-3 px-4 text-right font-mono text-on-surface">
                          {dinero(item.isrDeclarado)}
                        </td>
                        <td className="py-3 px-4 text-right font-mono font-semibold text-on-surface">
                          {dinero(item.isrEsperado)}
                        </td>
                        <td
                          className={`py-3 px-4 text-right font-mono font-medium ${item.diferencia === 0 ? 'text-emerald-700' : 'text-amber-800'}`}
                        >
                          {item.diferencia > 0
                            ? `+${dinero(item.diferencia)}`
                            : dinero(item.diferencia)}
                        </td>
                        <td className="py-3 px-4 text-center">
                          <span
                            className={`inline-flex px-2.5 py-1 text-xs font-semibold rounded-md ${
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
                        <td className="py-3 px-4 text-center whitespace-nowrap">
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
                          <td colSpan={8} className="p-4">
                            <DesgloseAuditoriaIsrCard
                              desglose={calcularDesgloseIsrAnexo8(
                                item.baseGravada,
                                item.periodicidad,
                                item.isrDeclarado,
                              )}
                              titulo={`Auditoría paso a paso · ${item.nombre}`}
                              subtitulo={`${item.uuid ? `UUID: ${item.uuid}` : item.id} · Periodicidad ${item.periodicidad}`}
                            />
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
        <p className="text-xs text-on-surface-variant mt-4">
          * Nota: Cálculo basado en las tarifas del Anexo 8 de la RMF vigentes para el ejercicio 2026 (límites inferiores, cuotas fijas y porcentajes sobre el excedente).
        </p>
      </div>
    </div>
  );
}
