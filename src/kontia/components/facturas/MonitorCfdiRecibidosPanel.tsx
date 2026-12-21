import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CalendarClock,
  Download,
  FileText,
  Globe,
  Loader2,
  Play,
  ShieldAlert,
  ShieldCheck,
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
import type { IssuedInvoice } from "@/kontia/services/issuedInvoicesView";
import {
  cfdisInputDesdeIssuedInvoices,
  configurarMonitorCfdi,
  ejecutarMonitorCfdiAhora,
  etiquetaOrigenMonitor,
  obtenerEstadoMonitorCfdi,
  type CfdiRecibidoEvaluado,
  type EstadoMonitorCfdi,
  type IntervaloMonitorCfdiHoras,
} from "@/kontia/services/satCfdiMonitorService";
import {
  descargarCsvMonitorCfdi,
  descargarPdfMonitorCfdi,
} from "@/kontia/services/cfdiMonitorExport";
import { etiquetaFuenteSat } from "@/kontia/services/satVerificacionService";

const dineroMxn = (monto: number, moneda = "MXN"): string =>
  monto.toLocaleString("es-MX", {
    style: "currency",
    currency: moneda || "MXN",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

function BadgeEstadoCfdi({ item }: { item: CfdiRecibidoEvaluado }) {
  if (item.canceladoEnSat) {
    return (
      <span className="inline-flex items-center gap-1 font-label-xs font-semibold text-error">
        <ShieldAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        {item.canceladoPostEmision ? "Cancelado post-emisión" : "Cancelado SAT"}
      </span>
    );
  }
  if (item.severidad === "advertencia") {
    return (
      <span className="inline-flex items-center gap-1 font-label-xs font-semibold text-warning">
        <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        {item.cfdiSat?.estado ? `${item.cfdiSat.estado} · Revisar` : "Revisar"}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 font-label-xs font-medium text-success">
      <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      {item.cfdiSat?.estado ?? "Vigente SAT"}
    </span>
  );
}

export function MonitorCfdiRecibidosPanel({
  organizationId,
  legalEntityId,
  empresaNombre,
  empresaRfc,
  cfdisVisibles,
  periodoFiltro,
  onUpdated,
}: {
  organizationId: string;
  legalEntityId: string;
  empresaNombre?: string | undefined;
  empresaRfc?: string | undefined;
  cfdisVisibles: IssuedInvoice[];
  periodoFiltro?: string | undefined;
  onUpdated?: () => void | Promise<void>;
}) {
  const [estado, setEstado] = useState<EstadoMonitorCfdi | null>(null);
  const [programadorAbierto, setProgramadorAbierto] = useState(false);
  const [habilitado, setHabilitado] = useState(false);
  const [intervaloHoras, setIntervaloHoras] = useState<IntervaloMonitorCfdiHoras>(24);
  const [verificarSoapSat, setVerificarSoapSat] = useState(true);
  const [actualizarEstadoSatDb, setActualizarEstadoSatDb] = useState(true);
  const [forzarDescargaSat, setForzarDescargaSat] = useState(false);
  const [soloHallazgos, setSoloHallazgos] = useState(true);

  const [cargandoEstado, setCargandoEstado] = useState(false);
  const [guardando, setGuardando] = useState(false);
  const [ejecutando, setEjecutando] = useState(false);
  const [exportandoPdf, setExportandoPdf] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);

  const cfdisFallback = useMemo(
    () => cfdisInputDesdeIssuedInvoices(cfdisVisibles),
    [cfdisVisibles],
  );

  const cargarEstado = useCallback(async () => {
    if (!organizationId || !legalEntityId) return;
    setCargandoEstado(true);
    try {
      const data = await obtenerEstadoMonitorCfdi({ organizationId, legalEntityId });
      setEstado(data);
      setHabilitado(data.configuracion.habilitado);
      setIntervaloHoras(data.configuracion.intervaloHoras);
      setVerificarSoapSat(data.configuracion.verificarSoapSat);
      setActualizarEstadoSatDb(data.configuracion.actualizarEstadoSatDb);
    } catch {
      // Silencioso en carga inicial si el endpoint aún no aplica.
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
      const res = await configurarMonitorCfdi({
        organizationId,
        legalEntityId,
        habilitado,
        intervaloHoras,
        verificarSoapSat,
        actualizarEstadoSatDb,
        periodo: periodoFiltro ?? null,
        cfdisFallback,
      });
      setEstado(res);
      setAviso(
        res.configuracion.habilitado
          ? `Monitor automático de CFDIs recibidos activado (cada ${res.configuracion.intervaloHoras} h).`
          : "Monitor automático de CFDIs recibidos pausado.",
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "No se pudo guardar la programación del monitor.",
      );
    } finally {
      setGuardando(false);
    }
  };

  const manejarEjecutarAhora = async () => {
    setError(null);
    setEjecutando(true);
    try {
      const res = await ejecutarMonitorCfdiAhora({
        organizationId,
        legalEntityId,
        periodo: periodoFiltro ?? null,
        verificarSoapSat,
        actualizarEstadoSatDb,
        forzarDescargaSat,
        cfdisFallback,
      });
      setEstado(res);
      const ult = res.ultimoResumen;
      if (ult) {
        setAviso(
          `Monitor SAT completado: ${ult.totalEvaluados} CFDI(s) revisado(s), ${ult.canceladosEnSat} cancelado(s) en SAT y ${ult.conHallazgos} con hallazgo fiscal.`,
        );
        if (actualizarEstadoSatDb && ult.canceladosPostEmision > 0 && onUpdated) {
          await onUpdated();
        }
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "No se pudo completar la verificación de CFDIs recibidos en el SAT.",
      );
    } finally {
      setEjecutando(false);
    }
  };

  const resumen = estado?.ultimoResumen ?? null;
  const filasTabla = resumen ? (soloHallazgos ? resumen.hallazgos : resumen.resultados) : [];

  const manejarExportarCsv = () => {
    if (!resumen) return;
    descargarCsvMonitorCfdi({
      resumen,
      soloHallazgos: soloHallazgos && resumen.hallazgos.length > 0,
      empresaNombre,
      empresaRfc,
    });
  };

  const manejarExportarPdf = async () => {
    if (!resumen) return;
    setError(null);
    setExportandoPdf(true);
    try {
      await descargarPdfMonitorCfdi({
        resumen,
        soloHallazgos: soloHallazgos && resumen.hallazgos.length > 0,
        empresaNombre,
        empresaRfc,
      });
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "No se pudo generar el reporte PDF para el cliente.",
      );
    } finally {
      setExportandoPdf(false);
    }
  };

  return (
    <Panel>
      <PanelHeader
        title="Monitor automático SAT · CFDIs recibidos (gastos y compras)"
        description="Detecta facturas canceladas en el SAT después de emitirse, proveedores en Art. 69-B y pagos en efectivo > $2,000 MXN para entregar reporte de corrección al cliente."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant={estado?.configuracion.habilitado ? "secondary" : "outline"}
              onClick={() => setProgramadorAbierto((prev) => !prev)}
            >
              <CalendarClock className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
              {estado?.configuracion.habilitado
                ? `Auto CFDI (${estado.configuracion.intervaloHoras} h)`
                : "Programar monitor"}
            </Button>
            <Button size="sm" variant="outline" disabled={!resumen} onClick={manejarExportarCsv}>
              <Download className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
              CSV Cliente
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
              Reporte PDF Cliente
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
              Verificar lote en SAT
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
              <ShieldCheck className="h-4 w-4 shrink-0 text-success" aria-hidden="true" />
              <span>{aviso}</span>
            </div>
            <button
              type="button"
              aria-label="Cerrar aviso del monitor CFDI"
              onClick={() => setAviso(null)}
              className="rounded p-1 text-on-surface-variant hover:bg-surface-container"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        )}

        {programadorAbierto && (
          <section
            aria-label="Configuración del programador CFDI recibidos"
            className="space-y-3 rounded-xl border border-outline-variant bg-surface-container-low/40 p-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <CalendarClock className="h-4 w-4 text-primary" aria-hidden="true" />
                <h3 className="font-label-sm font-semibold text-on-surface">
                  Programación automática de revisión ante el SAT
                </h3>
                <span className="rounded border border-outline-variant bg-surface-container px-1.5 py-0.5 font-label-xs font-semibold text-on-surface-variant">
                  {estado?.configuracion.habilitado ? "Activo" : "Pausado"}
                </span>
              </div>
              <button
                type="button"
                aria-label="Cerrar configuración del monitor"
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
                  aria-label="Frecuencia de monitoreo CFDI SAT"
                  value={intervaloHoras}
                  onChange={(e) =>
                    setIntervaloHoras(Number(e.target.value) as IntervaloMonitorCfdiHoras)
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
                  checked={actualizarEstadoSatDb}
                  onChange={(e) => setActualizarEstadoSatDb(e.target.checked)}
                />
                <span>Actualizar cancelados detectados en BD</span>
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
            Consultando historial del monitor…
          </p>
        )}

        {resumen ? (
          <>
            {resumen.advertencia && (
              <p className="font-label-xs text-warning">{resumen.advertencia}</p>
            )}

            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-xl border border-outline-variant bg-surface-container-lowest p-3.5">
                <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
                  CFDIs revisados
                </p>
                <p className="mt-1 font-headline-sm font-semibold tabular-nums text-on-surface">
                  {resumen.totalEvaluados}
                </p>
                <p className="font-label-xs text-on-surface-variant">
                  {resumen.vigentesSinHallazgos} sin hallazgos ·{" "}
                  {etiquetaFuenteSat(resumen.fuenteListado69b)}
                </p>
              </div>

              <div className="rounded-xl border border-outline-variant border-l-2 border-l-error bg-surface-container-lowest p-3.5">
                <p className="font-label-xs uppercase tracking-wider text-error">
                  Cancelados en SAT
                </p>
                <p className="mt-1 font-headline-sm font-semibold tabular-nums text-on-surface">
                  {resumen.canceladosEnSat}
                </p>
                <p className="font-label-xs text-on-surface-variant">
                  {resumen.canceladosPostEmision} detectado(s) post-emisión
                </p>
              </div>

              <div className="rounded-xl border border-outline-variant border-l-2 border-l-warning bg-surface-container-lowest p-3.5">
                <p className="font-label-xs uppercase tracking-wider text-warning">
                  69-B y Efectivo &gt; $2,000
                </p>
                <p className="mt-1 font-headline-sm font-semibold tabular-nums text-on-surface">
                  {resumen.proveedores69bDefinitivos +
                    resumen.proveedores69bPresuntos +
                    resumen.efectivoNoDeducible}
                </p>
                <p className="font-label-xs text-on-surface-variant">
                  {resumen.proveedores69bDefinitivos} def. · {resumen.proveedores69bPresuntos} pres.
                  · {resumen.efectivoNoDeducible} efec.
                </p>
              </div>

              <div className="rounded-xl border border-outline-variant border-l-2 border-l-error bg-surface-container-lowest p-3.5">
                <p className="font-label-xs uppercase tracking-wider text-error">
                  IVA en riesgo de acreditar
                </p>
                <p className="mt-1 font-headline-sm font-semibold tabular-nums text-on-surface">
                  {dineroMxn(resumen.ivaEnRiesgoTotal)}
                </p>
                <p className="font-label-xs tabular-nums text-on-surface-variant">
                  Base afectada: {dineroMxn(resumen.subtotalEnRiesgoTotal)}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex gap-1.5" role="group" aria-label="Filtro del monitor CFDI">
                <button
                  type="button"
                  onClick={() => setSoloHallazgos(true)}
                  className={`rounded-lg border px-2.5 py-1 font-label-xs font-semibold ${
                    soloHallazgos
                      ? "border-primary bg-primary text-on-primary"
                      : "border-outline-variant bg-surface-container-lowest text-on-surface-variant"
                  }`}
                >
                  Hallazgos para el cliente ({resumen.conHallazgos})
                </button>
                <button
                  type="button"
                  onClick={() => setSoloHallazgos(false)}
                  className={`rounded-lg border px-2.5 py-1 font-label-xs font-semibold ${
                    !soloHallazgos
                      ? "border-primary bg-primary text-on-primary"
                      : "border-outline-variant bg-surface-container-lowest text-on-surface-variant"
                  }`}
                >
                  Todos los evaluados ({resumen.totalEvaluados})
                </button>
              </div>

              <span className="font-label-xs tabular-nums text-on-surface-variant">
                Última revisión: {resumen.ejecutadoEn.slice(0, 16).replace("T", " ")} ·{" "}
                {etiquetaOrigenMonitor(resumen.origen)}
              </span>
            </div>

            <div className="overflow-x-auto rounded-xl border border-outline-variant bg-surface-container-lowest">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Fecha / Folio</TableHead>
                    <TableHead>Proveedor / RFC</TableHead>
                    <TableHead className="text-right">Total / IVA</TableHead>
                    <TableHead>Estado CFDI SAT</TableHead>
                    <TableHead>Art. 69-B SAT</TableHead>
                    <TableHead>Acción recomendada para el cliente</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filasTabla.map((item) => (
                    <TableRow
                      key={item.uuid}
                      className={item.severidad === "critico" ? "bg-error-container/10" : undefined}
                    >
                      <TableCell>
                        <p className="font-label-sm font-semibold text-on-surface">
                          {item.serieFolio}
                        </p>
                        <p className="font-label-xs tabular-nums text-on-surface-variant">
                          {item.issueDate}
                        </p>
                      </TableCell>
                      <TableCell>
                        <p className="font-body-sm font-medium text-on-surface">
                          {item.issuerName}
                        </p>
                        <p className="font-mono text-[11px] text-on-surface-variant">
                          {item.issuerRfc}
                        </p>
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-right font-label-sm tabular-nums">
                        <p className="font-semibold text-on-surface">
                          {dineroMxn(item.totalAmount, item.currency)}
                        </p>
                        <p
                          className={`font-label-xs ${
                            item.ivaEnRiesgo > 0
                              ? "font-semibold text-error"
                              : "text-on-surface-variant"
                          }`}
                        >
                          IVA {dineroMxn(item.ivaAmount, item.currency)}
                        </p>
                      </TableCell>
                      <TableCell>
                        <BadgeEstadoCfdi item={item} />
                        <p className="font-label-xs text-on-surface-variant">
                          {item.paymentMethod ?? "—"} · Forma {item.paymentForm ?? "—"}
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
                  {filasTabla.length === 0 && (
                    <TableRow>
                      <TableCell
                        colSpan={6}
                        className="py-5 text-center font-body-sm text-on-surface-variant"
                      >
                        Sin hallazgos fiscales críticos en los comprobantes recibidos evaluados.
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </div>
          </>
        ) : (
          <p className="font-body-sm text-on-surface-variant">
            Ejecuta <strong>Verificar lote en SAT</strong> para comprobar en tiempo real si algún
            proveedor canceló sus facturas o aparece en el Art. 69-B, o activa el monitoreo
            automático periódico antes de cada cierre mensual.
          </p>
        )}
      </div>
    </Panel>
  );
}
