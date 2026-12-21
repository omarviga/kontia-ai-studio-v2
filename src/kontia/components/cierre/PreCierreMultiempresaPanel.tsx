import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  AlertTriangle,
  ArrowRight,
  Building2,
  CalendarClock,
  CheckCircle2,
  Download,
  FileText,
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
import {
  configurarPreCierre,
  ejecutarPreCierreAhora,
  etiquetaOrigenPreCierre,
  etiquetaSemaforoPreCierre,
  obtenerEstadoPreCierre,
  periodoSugeridoPreCierre,
  type EmpresaPreCierreEvaluada,
  type EmpresaPreCierreInput,
  type EstadoPreCierre,
  type IntervaloPreCierreHoras,
} from "@/kontia/services/satPreCierreService";
import { descargarCsvPreCierre, descargarPdfPreCierre } from "@/kontia/services/preCierreExport";

type FiltroTabPreCierre = "requieren_accion" | "criticas" | "listas" | "todas";

function BadgeSemaforo({ item }: { item: EmpresaPreCierreEvaluada }) {
  if (item.semaforo === "critico") {
    return (
      <span className="inline-flex items-center gap-1 font-label-xs font-semibold text-error">
        <ShieldAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        {etiquetaSemaforoPreCierre(item.semaforo)}
      </span>
    );
  }
  if (item.semaforo === "atencion") {
    return (
      <span className="inline-flex items-center gap-1 font-label-xs font-semibold text-warning">
        <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        {etiquetaSemaforoPreCierre(item.semaforo)}
      </span>
    );
  }
  if (item.semaforo === "listo") {
    return (
      <span className="inline-flex items-center gap-1 font-label-xs font-semibold text-success">
        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        {etiquetaSemaforoPreCierre(item.semaforo)}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 font-label-xs font-medium text-primary">
      <Building2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      {etiquetaSemaforoPreCierre(item.semaforo)}
    </span>
  );
}

export function PreCierreMultiempresaPanel({
  organizationId,
  despachoNombre,
  periodoInicial,
  empresasFallback,
}: {
  organizationId: string;
  despachoNombre?: string | undefined;
  periodoInicial?: string | undefined;
  empresasFallback?: EmpresaPreCierreInput[] | undefined;
}) {
  const [periodo, setPeriodo] = useState(() =>
    periodoInicial && /^\d{4}-(0[1-9]|1[0-2])$/.test(periodoInicial)
      ? periodoInicial
      : periodoSugeridoPreCierre(),
  );
  const [estado, setEstado] = useState<EstadoPreCierre | null>(null);
  const [programadorAbierto, setProgramadorAbierto] = useState(false);
  const [habilitado, setHabilitado] = useState(false);
  const [intervaloHoras, setIntervaloHoras] = useState<IntervaloPreCierreHoras>(24);
  const [diasAnticipacionDia17, setDiasAnticipacionDia17] = useState(7);
  const [soloAlertarEnVentanaDia17, setSoloAlertarEnVentanaDia17] = useState(false);
  const [tab, setTab] = useState<FiltroTabPreCierre>("requieren_accion");

  const [cargandoEstado, setCargandoEstado] = useState(false);
  const [guardando, setGuardando] = useState(false);
  const [ejecutando, setEjecutando] = useState(false);
  const [exportandoPdf, setExportandoPdf] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);

  const cargarEstado = useCallback(async () => {
    if (!organizationId) return;
    setCargandoEstado(true);
    try {
      const data = await obtenerEstadoPreCierre(organizationId);
      setEstado(data);
      setHabilitado(data.configuracion.habilitado);
      setIntervaloHoras(data.configuracion.intervaloHoras);
      setDiasAnticipacionDia17(data.configuracion.diasAnticipacionDia17);
      setSoloAlertarEnVentanaDia17(data.configuracion.soloAlertarEnVentanaDia17);
    } catch {
      // Silencioso en carga inicial.
    } finally {
      setCargandoEstado(false);
    }
  }, [organizationId]);

  useEffect(() => {
    void cargarEstado();
  }, [cargarEstado]);

  const manejarGuardar = async () => {
    setError(null);
    setGuardando(true);
    try {
      const res = await configurarPreCierre({
        organizationId,
        habilitado,
        intervaloHoras,
        diasAnticipacionDia17,
        soloAlertarEnVentanaDia17,
        ...(empresasFallback ? { empresasFallback } : {}),
      });
      setEstado(res);
      setAviso(
        res.configuracion.habilitado
          ? `Pre-cierre automático activado (cada ${res.configuracion.intervaloHoras} h, alertas desde ${res.configuracion.diasAnticipacionDia17} días antes del 17).`
          : "Pre-cierre automático multiempresa pausado.",
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "No se pudo guardar la programación del pre-cierre multiempresa.",
      );
    } finally {
      setGuardando(false);
    }
  };

  const manejarEjecutarAhora = async () => {
    setError(null);
    setEjecutando(true);
    try {
      const res = await ejecutarPreCierreAhora({
        organizationId,
        periodo,
        ...(empresasFallback ? { empresasFallback } : {}),
      });
      setEstado(res);
      const ult = res.ultimoResumen;
      if (ult) {
        setAviso(
          `Pre-cierre ${ult.periodo} completado: ${ult.empresasListas}/${ult.totalEmpresas} empresas listas para el ${ult.fechaLimiteDia17} y ${ult.empresasCriticas} crítica(s).`,
        );
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "No se pudo ejecutar el pre-cierre multiempresa.",
      );
    } finally {
      setEjecutando(false);
    }
  };

  const resumen = estado?.ultimoResumen ?? null;

  const empresasFiltradas = useMemo(() => {
    if (!resumen) return [];
    if (tab === "requieren_accion") {
      return resumen.empresas.filter((e) => e.semaforo !== "listo");
    }
    if (tab === "criticas") {
      return resumen.empresas.filter((e) => e.semaforo === "critico");
    }
    if (tab === "listas") {
      return resumen.empresas.filter((e) => e.semaforo === "listo");
    }
    return resumen.empresas;
  }, [resumen, tab]);

  const soloPendientesExport = tab !== "todas" && tab !== "listas";

  const manejarExportarCsv = () => {
    if (!resumen) return;
    descargarCsvPreCierre({
      resumen,
      soloPendientes: soloPendientesExport,
      despachoNombre,
    });
  };

  const manejarExportarPdf = async () => {
    if (!resumen) return;
    setError(null);
    setExportandoPdf(true);
    try {
      await descargarPdfPreCierre({
        resumen,
        soloPendientes: soloPendientesExport,
        despachoNombre,
      });
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "No se pudo generar el reporte PDF de pre-cierre multiempresa.",
      );
    } finally {
      setExportandoPdf(false);
    }
  };

  return (
    <Panel>
      <PanelHeader
        title="Pre-cierre automático multiempresa · Rumbo al día 17"
        description="Audita todas las empresas clientes del despacho para detectar CFDIs sin clasificar, bancos sin conciliar, pólizas borrador, REPs faltantes y obligaciones pendientes antes de la fecha límite del día 17."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1.5 font-label-xs text-on-surface-variant">
              <span>Período</span>
              <input
                type="month"
                aria-label="Período del pre-cierre multiempresa"
                value={periodo}
                onChange={(e) => setPeriodo(e.target.value || periodoSugeridoPreCierre())}
                className="h-8 rounded-lg border border-outline-variant bg-surface-container-lowest px-2 font-body-sm text-on-surface"
              />
            </label>
            <Button
              size="sm"
              variant={estado?.configuracion.habilitado ? "secondary" : "outline"}
              onClick={() => setProgramadorAbierto((prev) => !prev)}
            >
              <CalendarClock className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
              {estado?.configuracion.habilitado
                ? `Auto pre-cierre (${estado.configuracion.intervaloHoras} h)`
                : "Programar pre-cierre"}
            </Button>
            <Button size="sm" variant="outline" disabled={!resumen} onClick={manejarExportarCsv}>
              <Download className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
              CSV Despacho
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
              PDF Día 17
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
                <Play className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
              )}
              Ejecutar pre-cierre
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
              aria-label="Cerrar aviso del pre-cierre"
              onClick={() => setAviso(null)}
              className="rounded p-1 text-on-surface-variant hover:bg-surface-container"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        )}

        {programadorAbierto && (
          <section
            aria-label="Configuración del pre-cierre automático multiempresa"
            className="space-y-3 rounded-xl border border-outline-variant bg-surface-container-low/40 p-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <CalendarClock className="h-4 w-4 text-primary" aria-hidden="true" />
                <h3 className="font-label-sm font-semibold text-on-surface">
                  Programación de barrido multiempresa previo al día 17
                </h3>
                <span className="rounded border border-outline-variant bg-surface-container px-1.5 py-0.5 font-label-xs font-semibold text-on-surface-variant">
                  {estado?.configuracion.habilitado ? "Activo" : "Pausado"}
                </span>
              </div>
              <button
                type="button"
                aria-label="Cerrar configuración del pre-cierre"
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
                <span>Activar pre-cierre automático</span>
              </label>

              <label className="flex items-center gap-2 font-label-xs text-on-surface-variant">
                <span>Frecuencia</span>
                <select
                  aria-label="Frecuencia de pre-cierre multiempresa"
                  value={intervaloHoras}
                  onChange={(e) =>
                    setIntervaloHoras(Number(e.target.value) as IntervaloPreCierreHoras)
                  }
                  className="h-8 rounded-lg border border-outline-variant bg-surface-container-lowest px-2 font-body-sm text-on-surface"
                >
                  <option value={6}>Cada 6 horas</option>
                  <option value={12}>Cada 12 horas</option>
                  <option value={24}>Diario (24 horas)</option>
                  <option value={168}>Semanal (7 días)</option>
                </select>
              </label>

              <label className="flex items-center gap-2 font-label-xs text-on-surface-variant">
                <span>Ventana previa al 17</span>
                <select
                  aria-label="Días de anticipación antes del día 17"
                  value={diasAnticipacionDia17}
                  onChange={(e) => setDiasAnticipacionDia17(Number(e.target.value))}
                  className="h-8 rounded-lg border border-outline-variant bg-surface-container-lowest px-2 font-body-sm text-on-surface"
                >
                  <option value={3}>3 días antes</option>
                  <option value={5}>5 días antes</option>
                  <option value={7}>7 días antes</option>
                  <option value={10}>10 días antes</option>
                </select>
              </label>

              <label className="flex cursor-pointer items-center gap-1.5 font-label-xs text-on-surface-variant">
                <input
                  type="checkbox"
                  checked={soloAlertarEnVentanaDia17}
                  onChange={(e) => setSoloAlertarEnVentanaDia17(e.target.checked)}
                />
                <span>Solo emitir alertas dentro de la ventana</span>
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
            Consultando estado del pre-cierre multiempresa…
          </p>
        )}

        {resumen ? (
          <>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-xl border border-outline-variant border-l-2 border-l-primary bg-surface-container-lowest p-3.5">
                <p className="font-label-xs uppercase tracking-wider text-primary">
                  Fecha límite día 17
                </p>
                <p className="mt-1 font-headline-sm font-semibold tabular-nums text-on-surface">
                  {resumen.fechaLimiteDia17}
                </p>
                <p className="font-label-xs text-on-surface-variant">
                  {resumen.diasRestantesDia17 >= 0
                    ? `Faltan ${resumen.diasRestantesDia17} día(s) · Período ${resumen.periodo}`
                    : `Vencido hace ${Math.abs(resumen.diasRestantesDia17)} día(s)`}
                </p>
              </div>

              <div className="rounded-xl border border-outline-variant border-l-2 border-l-success bg-surface-container-lowest p-3.5">
                <p className="font-label-xs uppercase tracking-wider text-success">
                  Empresas listas
                </p>
                <p className="mt-1 font-headline-sm font-semibold tabular-nums text-on-surface">
                  {resumen.empresasListas} / {resumen.totalEmpresas}
                </p>
                <p className="font-label-xs text-on-surface-variant">
                  Avance global del despacho: {resumen.avanceGlobalPorcentaje}%
                </p>
              </div>

              <div className="rounded-xl border border-outline-variant border-l-2 border-l-error bg-surface-container-lowest p-3.5">
                <p className="font-label-xs uppercase tracking-wider text-error">
                  Críticas y Atención
                </p>
                <p className="mt-1 font-headline-sm font-semibold tabular-nums text-on-surface">
                  {resumen.empresasCriticas} críticas · {resumen.empresasAtencion} atención
                </p>
                <p className="font-label-xs text-on-surface-variant">
                  {resumen.empresasEnCamino} en proceso
                </p>
              </div>

              <div className="rounded-xl border border-outline-variant border-l-2 border-l-warning bg-surface-container-lowest p-3.5">
                <p className="font-label-xs uppercase tracking-wider text-warning">
                  Pendientes acumulados
                </p>
                <p className="mt-1 font-headline-sm font-semibold tabular-nums text-on-surface">
                  {resumen.totalObligacionesPendientes} oblig. · {resumen.totalBancoPendiente}{" "}
                  bancos
                </p>
                <p className="font-label-xs text-on-surface-variant">
                  {resumen.totalCfdiSinClasificar} CFDI · {resumen.totalPolizasBorrador} pólizas ·{" "}
                  {resumen.totalPpdSinRep} REP
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div
                className="flex flex-wrap gap-1.5"
                role="group"
                aria-label="Filtro de empresas del pre-cierre"
              >
                <button
                  type="button"
                  onClick={() => setTab("requieren_accion")}
                  className={`rounded-lg border px-2.5 py-1 font-label-xs font-semibold ${
                    tab === "requieren_accion"
                      ? "border-primary bg-primary text-on-primary"
                      : "border-outline-variant bg-surface-container-lowest text-on-surface-variant"
                  }`}
                >
                  Requieren acción ({resumen.totalEmpresas - resumen.empresasListas})
                </button>
                <button
                  type="button"
                  onClick={() => setTab("criticas")}
                  className={`rounded-lg border px-2.5 py-1 font-label-xs font-semibold ${
                    tab === "criticas"
                      ? "border-primary bg-primary text-on-primary"
                      : "border-outline-variant bg-surface-container-lowest text-on-surface-variant"
                  }`}
                >
                  Críticas ({resumen.empresasCriticas})
                </button>
                <button
                  type="button"
                  onClick={() => setTab("listas")}
                  className={`rounded-lg border px-2.5 py-1 font-label-xs font-semibold ${
                    tab === "listas"
                      ? "border-primary bg-primary text-on-primary"
                      : "border-outline-variant bg-surface-container-lowest text-on-surface-variant"
                  }`}
                >
                  Listas día 17 ({resumen.empresasListas})
                </button>
                <button
                  type="button"
                  onClick={() => setTab("todas")}
                  className={`rounded-lg border px-2.5 py-1 font-label-xs font-semibold ${
                    tab === "todas"
                      ? "border-primary bg-primary text-on-primary"
                      : "border-outline-variant bg-surface-container-lowest text-on-surface-variant"
                  }`}
                >
                  Todas ({resumen.totalEmpresas})
                </button>
              </div>

              <span className="font-label-xs tabular-nums text-on-surface-variant">
                Último barrido: {resumen.ejecutadoEn.slice(0, 16).replace("T", " ")} ·{" "}
                {etiquetaOrigenPreCierre(resumen.origen)}
              </span>
            </div>

            <div className="overflow-x-auto rounded-xl border border-outline-variant bg-surface-container-lowest">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Empresa cliente / RFC</TableHead>
                    <TableHead>Semáforo / Avance</TableHead>
                    <TableHead className="text-right">CFDI s/clasif.</TableHead>
                    <TableHead className="text-right">Bancos pend.</TableHead>
                    <TableHead className="text-right">Pól. borr. / REP</TableHead>
                    <TableHead className="text-right">Oblig. día 17</TableHead>
                    <TableHead>Acción prioritaria</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {empresasFiltradas.map((emp) => (
                    <TableRow
                      key={emp.legalEntityId}
                      className={emp.semaforo === "critico" ? "bg-error-container/10" : undefined}
                    >
                      <TableCell>
                        <p className="font-body-sm font-medium text-on-surface">{emp.nombre}</p>
                        <p className="font-mono text-[11px] text-on-surface-variant">
                          {emp.rfc} · Rég. {emp.regimen}
                        </p>
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        <BadgeSemaforo item={emp} />
                        <p className="font-label-xs tabular-nums text-on-surface-variant">
                          {emp.puntajeListo}% listo
                        </p>
                      </TableCell>
                      <TableCell className="text-right font-label-sm tabular-nums">
                        <span
                          className={
                            emp.cfdiSinClasificar > 0
                              ? "font-semibold text-error"
                              : "text-on-surface-variant"
                          }
                        >
                          {emp.cfdiSinClasificar}
                        </span>
                      </TableCell>
                      <TableCell className="text-right font-label-sm tabular-nums">
                        <span
                          className={
                            emp.bancoPendiente > 0
                              ? "font-semibold text-warning"
                              : "text-on-surface-variant"
                          }
                        >
                          {emp.bancoPendiente}
                        </span>
                      </TableCell>
                      <TableCell className="text-right font-label-sm tabular-nums">
                        <span
                          className={
                            emp.polizasBorrador > 0 || emp.ppdSinRep > 0
                              ? "font-semibold text-warning"
                              : "text-on-surface-variant"
                          }
                        >
                          {emp.polizasBorrador} / {emp.ppdSinRep}
                        </span>
                      </TableCell>
                      <TableCell className="text-right font-label-sm tabular-nums">
                        <span
                          className={
                            emp.obligacionesPendientes > 0
                              ? "font-semibold text-error"
                              : "text-success"
                          }
                        >
                          {emp.obligacionesPendientes}
                        </span>
                      </TableCell>
                      <TableCell className="max-w-xs">
                        <p className="font-label-xs text-on-surface">{emp.accionPrioritaria}</p>
                        <Link
                          to={emp.rutaAccion}
                          className="mt-0.5 inline-flex items-center gap-1 font-label-xs font-semibold text-primary hover:underline"
                        >
                          Ir a resolver
                          <ArrowRight className="h-3 w-3" aria-hidden="true" />
                        </Link>
                      </TableCell>
                    </TableRow>
                  ))}
                  {empresasFiltradas.length === 0 && (
                    <TableRow>
                      <TableCell
                        colSpan={7}
                        className="py-5 text-center font-body-sm text-on-surface-variant"
                      >
                        Sin empresas en esta categoría para el período {resumen.periodo}.
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </div>
          </>
        ) : (
          <p className="font-body-sm text-on-surface-variant">
            Ejecuta <strong>Ejecutar pre-cierre</strong> para revisar de un vistazo todas las
            empresas activas del despacho rumbo al vencimiento del día 17, o programa el barrido
            automático diario.
          </p>
        )}
      </div>
    </Panel>
  );
}
