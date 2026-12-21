import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  Clock,
  Download,
  FileText,
  Globe,
  Loader2,
  Play,
  ShieldAlert,
  X,
} from "lucide-react";
import { Panel, PanelHeader } from "@/kontia/components/ui/panel";
import { Button } from "@/kontia/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/kontia/components/ui/table";
import type { RenglonPpd } from "@/kontia/services/repMonitorService";
import {
  configurarMonitorRep,
  ejecutarMonitorRepAhora,
  etiquetaEstadoRepEvaluado,
  etiquetaOrigenMonitorRep,
  obtenerEstadoMonitorRep,
  ppdMonitorInputDesdeRenglones,
  type CfdiPpdRepEvaluado,
  type EstadoMonitorRep,
  type IntervaloMonitorRepHoras,
} from "@/kontia/services/satRepMonitorService";
import { descargarCsvMonitorRep, descargarPdfMonitorRep } from "@/kontia/services/repMonitorExport";
import { etiquetaFuenteSat } from "@/kontia/services/satVerificacionService";

type FiltroTabRep = "pendientes" | "recibidos" | "emitidos" | "todos";

const dineroMxn = (monto: number): string =>
  monto.toLocaleString("es-MX", {
    style: "currency",
    currency: "MXN",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

function BadgeEstadoRepSat({ item }: { item: CfdiPpdRepEvaluado }) {
  if (item.estadoEvaluado === "pagado_sin_rep_vencido") {
    return (
      <span className="inline-flex items-center gap-1 font-label-xs font-semibold text-error">
        <ShieldAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        Vencido · Día 5 ({item.fechaLimiteRep ?? "RMF"})
      </span>
    );
  }
  if (item.estadoEvaluado === "pagado_sin_rep_en_plazo") {
    return (
      <span className="inline-flex items-center gap-1 font-label-xs font-semibold text-warning">
        <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        En plazo · Límite {item.fechaLimiteRep ?? "día 5"}
      </span>
    );
  }
  if (item.estadoEvaluado === "cancelado_en_sat") {
    return (
      <span className="inline-flex items-center gap-1 font-label-xs font-semibold text-on-surface-variant">
        <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-error" aria-hidden="true" />
        Cancelado en SAT
      </span>
    );
  }
  if (item.estadoEvaluado === "con_rep") {
    return (
      <span className="inline-flex items-center gap-1 font-label-xs font-medium text-success">
        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        Con REP vinculado
      </span>
    );
  }
  return (
    <span className="font-label-xs text-on-surface-variant">
      {etiquetaEstadoRepEvaluado(item.estadoEvaluado)}
    </span>
  );
}

export function MonitorRepAutomaticoPanel({
  organizationId,
  legalEntityId,
  empresaNombre,
  empresaRfc,
  renglones,
}: {
  organizationId: string;
  legalEntityId: string;
  empresaNombre?: string | undefined;
  empresaRfc?: string | undefined;
  renglones: RenglonPpd[];
}) {
  const [estado, setEstado] = useState<EstadoMonitorRep | null>(null);
  const [programadorAbierto, setProgramadorAbierto] = useState(false);
  const [habilitado, setHabilitado] = useState(false);
  const [intervaloHoras, setIntervaloHoras] = useState<IntervaloMonitorRepHoras>(24);
  const [verificarSoapSat, setVerificarSoapSat] = useState(true);
  const [forzarDescargaSat, setForzarDescargaSat] = useState(false);
  const [tab, setTab] = useState<FiltroTabRep>("pendientes");

  const [cargandoEstado, setCargandoEstado] = useState(false);
  const [guardando, setGuardando] = useState(false);
  const [ejecutando, setEjecutando] = useState(false);
  const [exportandoPdf, setExportandoPdf] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);

  const ppdFallback = useMemo(
    () => ppdMonitorInputDesdeRenglones(renglones, empresaRfc),
    [renglones, empresaRfc],
  );

  const cargarEstado = useCallback(async () => {
    if (!organizationId || !legalEntityId) return;
    setCargandoEstado(true);
    try {
      const data = await obtenerEstadoMonitorRep({ organizationId, legalEntityId });
      setEstado(data);
      setHabilitado(data.configuracion.habilitado);
      setIntervaloHoras(data.configuracion.intervaloHoras);
      setVerificarSoapSat(data.configuracion.verificarSoapSat);
    } catch {
      // Silencioso en carga inicial.
    } finally {
      setCargandoEstado(false);
    }
  }, [organizationId, legalEntityId]);

  useEffect(() => {
    void cargarEstado();
  }, [cargarEstado]);

  const manejarGuardar = async () => {
    setError(null);
    setGuardando(true);
    try {
      const res = await configurarMonitorRep({
        organizationId,
        legalEntityId,
        habilitado,
        intervaloHoras,
        verificarSoapSat,
        ppdFallback,
      });
      setEstado(res);
      setAviso(
        res.configuracion.habilitado
          ? `Monitor automático de REPs activado (cada ${res.configuracion.intervaloHoras} h).`
          : "Monitor automático de REPs pausado.",
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "No se pudo guardar la programación del monitor REP.",
      );
    } finally {
      setGuardando(false);
    }
  };

  const manejarEjecutarAhora = async () => {
    setError(null);
    setEjecutando(true);
    try {
      const res = await ejecutarMonitorRepAhora({
        organizationId,
        legalEntityId,
        verificarSoapSat,
        forzarDescargaSat,
        ppdFallback,
      });
      setEstado(res);
      const ult = res.ultimoResumen;
      if (ult) {
        setAviso(
          `Revisión REP completada: ${ult.totalEvaluados} PPD evaluado(s), ${ult.vencidosDia5} con plazo día 5 vencido y ${ult.canceladosEnSat} cancelado(s) en SAT.`,
        );
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "No se pudo completar la verificación de Complementos de Pago en el SAT.",
      );
    } finally {
      setEjecutando(false);
    }
  };

  const resumen = estado?.ultimoResumen ?? null;

  const filasFiltradas = useMemo(() => {
    if (!resumen) return [];
    if (tab === "pendientes") return resumen.pendientes;
    if (tab === "recibidos") {
      return resumen.pendientes.filter((r) => r.direccion === "recibida" && !r.canceladoEnSat);
    }
    if (tab === "emitidos") {
      return resumen.pendientes.filter((r) => r.direccion === "emitida" && !r.canceladoEnSat);
    }
    return resumen.resultados;
  }, [resumen, tab]);

  const soloPendientesExport = tab !== "todos" && (resumen?.pendientes.length ?? 0) > 0;

  const manejarExportarCsv = () => {
    if (!resumen) return;
    descargarCsvMonitorRep({
      resumen,
      soloPendientes: soloPendientesExport,
      empresaNombre,
      empresaRfc,
    });
  };

  const manejarExportarPdf = async () => {
    if (!resumen) return;
    setError(null);
    setExportandoPdf(true);
    try {
      await descargarPdfMonitorRep({
        resumen,
        soloPendientes: soloPendientesExport,
        empresaNombre,
        empresaRfc,
      });
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "No se pudo generar el reporte PDF de seguimiento REP.",
      );
    } finally {
      setExportandoPdf(false);
    }
  };

  return (
    <Panel>
      <PanelHeader
        title="Monitor automático SAT · Complementos de Pago (REP 2.0)"
        description="Vigila el plazo RMF día 5 del mes siguiente en facturas PPD recibidas (IVA por acreditar) y emitidas (IVA por causar), validando vigencia en SAT SOAP para evitar reclamos sobre facturas canceladas."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant={estado?.configuracion.habilitado ? "secondary" : "outline"}
              onClick={() => setProgramadorAbierto((prev) => !prev)}
            >
              <CalendarClock className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
              {estado?.configuracion.habilitado
                ? `Auto REP (${estado.configuracion.intervaloHoras} h)`
                : "Programar monitor REP"}
            </Button>
            <Button size="sm" variant="outline" disabled={!resumen} onClick={manejarExportarCsv}>
              <Download className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
              CSV Seguimiento REP
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={!resumen || exportandoPdf}
              onClick={() => void manejarExportarPdf()}
            >
              {exportandoPdf ? (
                <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <FileText className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
              )}
              PDF Reporte REP
            </Button>
            <Button
              size="sm"
              variant="primary"
              disabled={ejecutando || guardando}
              onClick={() => void manejarEjecutarAhora()}
            >
              {ejecutando ? (
                <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Globe className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
              )}
              Verificar REPs en SAT
            </Button>
          </div>
        }
      />

      <div className="space-y-4 px-5 py-4">
        {error && (
          <p
            role="alert"
            className="rounded-lg border border-error/40 bg-error-container/25 px-3 py-2 font-body-sm text-error"
          >
            {error}
          </p>
        )}

        {aviso && (
          <div
            role="status"
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-success/40 bg-success-container/20 px-3 py-2 font-body-sm text-on-surface"
          >
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-success" aria-hidden="true" />
              <span>{aviso}</span>
            </div>
            <button
              type="button"
              aria-label="Cerrar aviso del monitor REP"
              onClick={() => setAviso(null)}
              className="rounded p-1 text-on-surface-variant hover:bg-surface-container"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        )}

        {programadorAbierto && (
          <section
            aria-label="Configuración del programador de Complementos de Pago"
            className="space-y-3 rounded-xl border border-outline-variant bg-surface-container-low/40 p-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <CalendarClock className="h-4 w-4 text-primary" aria-hidden="true" />
                <h3 className="font-label-sm font-semibold text-on-surface">
                  Programación automática de vigilancia REP (plazo RMF día 5)
                </h3>
                <span className="rounded border border-outline-variant bg-surface-container px-1.5 py-0.5 font-label-xs font-semibold text-on-surface-variant">
                  {estado?.configuracion.habilitado ? "Activo" : "Pausado"}
                </span>
              </div>
              <button
                type="button"
                aria-label="Cerrar configuración del monitor REP"
                onClick={() => setProgramadorAbierto(false)}
                className="rounded p-1 text-on-surface-variant hover:bg-surface-container"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-4 border-t border-outline-variant/60 pt-3">
              <label className="flex cursor-pointer items-center gap-2 font-body-sm text-on-surface">
                <input
                  type="checkbox"
                  checked={habilitado}
                  onChange={(e) => setHabilitado(e.target.checked)}
                />
                <span>Activar monitoreo automático</span>
              </label>

              <label className="flex items-center gap-2 font-label-xs text-on-surface-variant">
                <span>Frecuencia</span>
                <select
                  aria-label="Frecuencia de monitoreo REP SAT"
                  value={intervaloHoras}
                  onChange={(e) =>
                    setIntervaloHoras(Number(e.target.value) as IntervaloMonitorRepHoras)
                  }
                  className="h-8 rounded-lg border border-outline-variant bg-surface-container-lowest px-2 font-body-sm text-on-surface"
                >
                  <option value={6}>Cada 6 horas</option>
                  <option value={12}>Cada 12 horas</option>
                  <option value={24}>Diario (24 horas)</option>
                  <option value={168}>Semanal (7 días)</option>
                </select>
              </label>

              <label className="flex cursor-pointer items-center gap-1.5 font-label-xs text-on-surface-variant">
                <input
                  type="checkbox"
                  checked={verificarSoapSat}
                  onChange={(e) => setVerificarSoapSat(e.target.checked)}
                />
                <span>Consultar vigencia SOAP en SAT</span>
              </label>

              <label className="flex cursor-pointer items-center gap-1.5 font-label-xs text-on-surface-variant">
                <input
                  type="checkbox"
                  checked={forzarDescargaSat}
                  onChange={(e) => setForzarDescargaSat(e.target.checked)}
                />
                <span>Forzar descarga 69-B</span>
              </label>

              <div className="ml-auto flex items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={guardando || ejecutando}
                  onClick={() => void manejarGuardar()}
                >
                  {guardando && (
                    <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  )}
                  Guardar programación
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="primary"
                  disabled={ejecutando || guardando}
                  onClick={() => void manejarEjecutarAhora()}
                >
                  <Play className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                  Ejecutar ahora
                </Button>
              </div>
            </div>
          </section>
        )}

        {cargandoEstado && !resumen && (
          <p className="font-label-xs text-on-surface-variant">
            Consultando historial del monitor REP…
          </p>
        )}

        {resumen ? (
          <>
            {resumen.advertencia && (
              <p className="font-label-xs text-warning">{resumen.advertencia}</p>
            )}

            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-xl border border-outline-variant border-l-2 border-l-error bg-surface-container-lowest p-3.5">
                <p className="font-label-xs uppercase tracking-wider text-error">
                  Vencidos RMF día 5
                </p>
                <p className="mt-1 font-headline-sm font-semibold tabular-nums text-on-surface">
                  {resumen.vencidosDia5}
                </p>
                <p className="font-label-xs text-on-surface-variant">
                  {resumen.enPlazo} aún en plazo legal
                </p>
              </div>

              <div className="rounded-xl border border-outline-variant border-l-2 border-l-warning bg-surface-container-lowest p-3.5">
                <p className="font-label-xs uppercase tracking-wider text-warning">
                  IVA por acreditar pendiente
                </p>
                <p className="mt-1 font-headline-sm font-semibold tabular-nums text-on-surface">
                  {dineroMxn(resumen.ivaPorAcreditarPendiente)}
                </p>
                <p className="font-label-xs text-on-surface-variant">
                  {resumen.recibidosPorSolicitar} REP(s) por solicitar a proveedor
                </p>
              </div>

              <div className="rounded-xl border border-outline-variant border-l-2 border-l-primary bg-surface-container-lowest p-3.5">
                <p className="font-label-xs uppercase tracking-wider text-primary">
                  IVA trasladado por causar
                </p>
                <p className="mt-1 font-headline-sm font-semibold tabular-nums text-on-surface">
                  {dineroMxn(resumen.ivaTrasladadoPorCausar)}
                </p>
                <p className="font-label-xs text-on-surface-variant">
                  {resumen.emitidosPorEmitir} REP(s) 2.0 por emitir
                </p>
              </div>

              <div className="rounded-xl border border-outline-variant bg-surface-container-lowest p-3.5">
                <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
                  Cancelados en SAT / 69-B
                </p>
                <p className="mt-1 font-headline-sm font-semibold tabular-nums text-on-surface">
                  {resumen.canceladosEnSat} / {resumen.contrapartes69bRiesgo}
                </p>
                <p className="font-label-xs text-on-surface-variant">
                  {resumen.totalEvaluados} PPD · {etiquetaFuenteSat(resumen.fuenteListado69b)}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filtro monitor REP">
                <button
                  type="button"
                  onClick={() => setTab("pendientes")}
                  className={`rounded-lg border px-2.5 py-1 font-label-xs font-semibold ${
                    tab === "pendientes"
                      ? "border-primary bg-primary text-on-primary"
                      : "border-outline-variant bg-surface-container-lowest text-on-surface-variant"
                  }`}
                >
                  Pendientes y alertas ({resumen.pendientes.length})
                </button>
                <button
                  type="button"
                  onClick={() => setTab("recibidos")}
                  className={`rounded-lg border px-2.5 py-1 font-label-xs font-semibold ${
                    tab === "recibidos"
                      ? "border-primary bg-primary text-on-primary"
                      : "border-outline-variant bg-surface-container-lowest text-on-surface-variant"
                  }`}
                >
                  Recibidos por solicitar ({resumen.recibidosPorSolicitar})
                </button>
                <button
                  type="button"
                  onClick={() => setTab("emitidos")}
                  className={`rounded-lg border px-2.5 py-1 font-label-xs font-semibold ${
                    tab === "emitidos"
                      ? "border-primary bg-primary text-on-primary"
                      : "border-outline-variant bg-surface-container-lowest text-on-surface-variant"
                  }`}
                >
                  Emitidos por emitir ({resumen.emitidosPorEmitir})
                </button>
                <button
                  type="button"
                  onClick={() => setTab("todos")}
                  className={`rounded-lg border px-2.5 py-1 font-label-xs font-semibold ${
                    tab === "todos"
                      ? "border-primary bg-primary text-on-primary"
                      : "border-outline-variant bg-surface-container-lowest text-on-surface-variant"
                  }`}
                >
                  Todos ({resumen.totalEvaluados})
                </button>
              </div>

              <span className="font-label-xs tabular-nums text-on-surface-variant">
                Última revisión: {resumen.ejecutadoEn.slice(0, 16).replace("T", " ")} ·{" "}
                {etiquetaOrigenMonitorRep(resumen.origen)}
              </span>
            </div>

            <div className="overflow-x-auto rounded-xl border border-outline-variant bg-surface-container-lowest">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Dirección / Contraparte</TableHead>
                    <TableHead>Pago / Plazo RMF</TableHead>
                    <TableHead className="text-right">Total / IVA</TableHead>
                    <TableHead>Estado REP y SAT</TableHead>
                    <TableHead>Art. 69-B SAT</TableHead>
                    <TableHead>Acción sugerida</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filasFiltradas.map((item) => (
                    <TableRow
                      key={item.uuid}
                      className={
                        item.estadoEvaluado === "pagado_sin_rep_vencido"
                          ? "bg-error-container/10"
                          : undefined
                      }
                    >
                      <TableCell>
                        <p className="font-label-xs font-semibold uppercase tracking-wide text-primary">
                          {item.direccion === "recibida"
                            ? "Recibida · Solicitar REP"
                            : item.direccion === "emitida"
                              ? "Emitida · Emitir REP"
                              : "PPD"}
                        </p>
                        <p className="font-body-sm font-medium text-on-surface">
                          {item.contraparteNombre}
                        </p>
                        <p className="font-mono text-[11px] text-on-surface-variant">
                          {item.contraparteRfc}
                        </p>
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        <p className="font-label-sm tabular-nums text-on-surface">
                          Pago: {item.fechaPago ?? "Sin pago"}
                        </p>
                        <p className="font-label-xs tabular-nums text-on-surface-variant">
                          Límite: {item.fechaLimiteRep ?? "—"} ({item.diasDesdePago} d)
                        </p>
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-right font-label-sm tabular-nums">
                        <p className="font-semibold text-on-surface">{dineroMxn(item.total)}</p>
                        <p className="font-label-xs text-on-surface-variant">
                          IVA {dineroMxn(item.ivaEstimado)}
                        </p>
                      </TableCell>
                      <TableCell>
                        <BadgeEstadoRepSat item={item} />
                        <p className="font-label-xs text-on-surface-variant">
                          {item.cfdiSat?.estado ? `SAT: ${item.cfdiSat.estado}` : "SAT local"}
                        </p>
                      </TableCell>
                      <TableCell className="font-label-xs text-on-surface">
                        {item.estatus69b.etiqueta}
                      </TableCell>
                      <TableCell className="max-w-xs font-label-xs text-on-surface">
                        {item.accionRecomendada}
                      </TableCell>
                    </TableRow>
                  ))}
                  {filasFiltradas.length === 0 && (
                    <TableRow>
                      <TableCell
                        colSpan={6}
                        className="py-5 text-center font-body-sm text-on-surface-variant"
                      >
                        Sin Complementos de Pago pendientes o alertas en esta vista.
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </div>
          </>
        ) : (
          <p className="font-body-sm text-on-surface-variant">
            Ejecuta <strong>Verificar REPs en SAT</strong> para comprobar vencimientos del día 5
            RMF, descartar CFDIs PPD cancelados ante el SAT y cuantificar el IVA pendiente de
            acreditar o trasladar, o activa la programación automática.
          </p>
        )}
      </div>
    </Panel>
  );
}
