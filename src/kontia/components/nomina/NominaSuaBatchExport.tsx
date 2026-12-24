/**
 * KONTIA — Componente de Exportación Batch TXT de Nómina y Dispersión
 * ---------------------------------------------------------------------------
 * Carga los recibos reales de nómina de la empresa activa (CFDI Nómina 1.2 en
 * DFN o, como respaldo, líneas de dispersiones bancarias persistidas), permite
 * seleccionar el periodo real y fecha de pago, y descarga el TXT generado sin
 * datos ficticios ni cuotas patronales inventadas.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, CreditCard, Download, FileText, RefreshCw } from "lucide-react";
import { Link } from "react-router-dom";
import { Button } from "@/kontia/components/ui/button";
import {
  agruparRecibosPorPeriodo,
  cargarRecibosNominaPorPeriodo,
  esReciboNominaCancelado,
  type OrigenReciboNomina,
  type ReciboNominaExportable,
} from "@/kontia/services/nominaExportService";
import {
  listarLineasDispersion,
  type DispersionListada,
} from "@/kontia/services/nominaService";
import {
  construirBatchNominaTxt,
  esClabeValida,
  esRfcValido,
  resumirRecibosParaBatch,
  type FormatoBatchNominaTxt,
  type LineaDispersionConFecha,
} from "@/kontia/services/nominaBatchTxt";
import {
  cargarCatalogoClabes,
  combinarClabesConCatalogo,
  type RegistroClabeTrabajador,
} from "@/kontia/services/nominaClabeCatalogo";
import { NominaClabeCatalogoPanel } from "@/kontia/components/nomina/NominaClabeCatalogoPanel";

const EMPTY_DISPERSIONES: DispersionListada[] = [];

const dinero = (n: number) =>
  n.toLocaleString("es-MX", { style: "currency", currency: "MXN", minimumFractionDigits: 2 });

const fechaCorta = (iso: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || "");
  return m ? `${m[3]}/${m[2]}/${m[1]}` : iso || "—";
};

export interface NominaSuaBatchExportProps {
  organizationId?: string | null;
  legalEntityId: string | null;
  empresaRfc?: string | null;
  dispersiones?: DispersionListada[];
  periodo?: string;
  refreshKey?: number;
}

export function NominaSuaBatchExport({
  organizationId = null,
  legalEntityId,
  empresaRfc = null,
  dispersiones = EMPTY_DISPERSIONES,
  periodo,
  refreshKey = 0,
}: NominaSuaBatchExportProps) {
  const [recibos, setRecibos] = useState<ReciboNominaExportable[]>([]);
  const [lineasDispersion, setLineasDispersion] = useState<LineaDispersionConFecha[]>([]);
  const [origen, setOrigen] = useState<OrigenReciboNomina | "vacio">("vacio");
  const [cargando, setCargando] = useState(false);
  const [generando, setGenerando] = useState(false);
  const [periodoSel, setPeriodoSel] = useState<string>("");
  const [fechaPagoSel, setFechaPagoSel] = useState<string>("todas");
  const [formato, setFormato] = useState<FormatoBatchNominaTxt>("detalle_tsv");
  const [error, setError] = useState<string | null>(null);
  const [mensaje, setMensaje] = useState<string | null>(null);
  const [catalogoClabes, setCatalogoClabes] = useState<RegistroClabeTrabajador[]>([]);
  const [mostrarCatalogo, setMostrarCatalogo] = useState(false);
  const requestIdRef = useRef(0);

  useEffect(() => {
    setCatalogoClabes(cargarCatalogoClabes(legalEntityId));
  }, [legalEntityId]);

  const dispersionesKey = useMemo(
    () => dispersiones.map((d) => `${d.id}:${d.period_date}:${d.total}:${d.lineas}`).join("|"),
    [dispersiones],
  );

  const cargarDatos = useCallback(async () => {
    if (!organizationId || !legalEntityId) {
      setRecibos([]);
      setLineasDispersion([]);
      setOrigen("vacio");
      setPeriodoSel("");
      setFechaPagoSel("todas");
      return;
    }

    const reqId = ++requestIdRef.current;
    setCargando(true);
    setError(null);
    setMensaje(null);
    try {
      const [resRecibos, listasLineas] = await Promise.all([
        cargarRecibosNominaPorPeriodo({
          organizationId,
          legalEntityId,
          dispersiones,
          cargarTodo: true,
        }),
        Promise.all(
          dispersiones.map(async (d) => {
            try {
              const ls = await listarLineasDispersion(d.id);
              return ls.map((l) => ({ ...l, fechaPago: d.period_date }));
            } catch {
              return [] as LineaDispersionConFecha[];
            }
          }),
        ),
      ]);
      if (reqId !== requestIdRef.current) return;

      const vigentes = resRecibos.recibos.filter((r) => !esReciboNominaCancelado(r));
      setRecibos(vigentes);
      setLineasDispersion(listasLineas.flat());
      setOrigen(vigentes.length > 0 ? resRecibos.origenPrincipal : "vacio");

      const agrupados = agruparRecibosPorPeriodo(vigentes);
      const periodosDisponibles = agrupados.map((p) => p.periodo);
      setPeriodoSel((prev) => {
        if (prev && periodosDisponibles.includes(prev)) return prev;
        if (periodo && periodosDisponibles.includes(periodo)) return periodo;
        return periodosDisponibles[0] ?? "";
      });
    } catch (e) {
      if (reqId !== requestIdRef.current) return;
      setRecibos([]);
      setLineasDispersion([]);
      setOrigen("vacio");
      setError(e instanceof Error ? e.message : "No se pudieron cargar los recibos de nómina.");
    } finally {
      if (reqId === requestIdRef.current) {
        setCargando(false);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [organizationId, legalEntityId, dispersionesKey, refreshKey, periodo]);

  useEffect(() => {
    void cargarDatos();
  }, [cargarDatos]);

  const periodos = useMemo(() => agruparRecibosPorPeriodo(recibos), [recibos]);

  const recibosDelPeriodo = useMemo(() => {
    if (!periodoSel) return [] as ReciboNominaExportable[];
    return recibos.filter((r) => r.periodo === periodoSel);
  }, [recibos, periodoSel]);

  const fechasPagoDisponibles = useMemo(() => {
    const fechas = new Set<string>();
    for (const r of recibosDelPeriodo) {
      if (r.fechaPago) fechas.add(r.fechaPago);
    }
    return [...fechas].sort();
  }, [recibosDelPeriodo]);

  useEffect(() => {
    setFechaPagoSel((prev) =>
      prev === "todas" || fechasPagoDisponibles.includes(prev) ? prev : "todas",
    );
  }, [fechasPagoDisponibles]);

  const recibosFiltrados = useMemo(() => {
    if (fechaPagoSel === "todas") return recibosDelPeriodo;
    return recibosDelPeriodo.filter((r) => r.fechaPago === fechaPagoSel);
  }, [recibosDelPeriodo, fechaPagoSel]);

  const clabesPorRecibo = useMemo(
    () => combinarClabesConCatalogo(recibosFiltrados, lineasDispersion, catalogoClabes),
    [recibosFiltrados, lineasDispersion, catalogoClabes],
  );

  const recibosSinClabe = useMemo(
    () => recibosFiltrados.filter((r) => !esClabeValida(clabesPorRecibo.get(r.id))),
    [recibosFiltrados, clabesPorRecibo],
  );

  const resumen = useMemo(
    () => resumirRecibosParaBatch(recibosFiltrados, clabesPorRecibo),
    [recibosFiltrados, clabesPorRecibo],
  );

  const bloqueadoPorPipe = useMemo(() => {
    if (formato !== "dispersion_pipe_6") return false;
    return recibosFiltrados.some(
      (r) =>
        !esClabeValida(clabesPorRecibo.get(r.id)) ||
        !esRfcValido(r.rfc) ||
        !Number.isFinite(r.neto) ||
        r.neto <= 0,
    );
  }, [formato, recibosFiltrados, clabesPorRecibo]);

  const exportarBatchTxt = () => {
    if (!legalEntityId) {
      setError("Selecciona una empresa activa para exportar el lote.");
      return;
    }
    if (recibosFiltrados.length === 0) {
      setError("No hay recibos de nómina reales en el periodo seleccionado.");
      return;
    }

    setGenerando(true);
    setError(null);
    setMensaje(null);
    try {
      const resultado = construirBatchNominaTxt({
        recibos: recibosFiltrados,
        periodo: periodoSel,
        formato,
        empresaRfc,
        fechaPago: fechaPagoSel === "todas" ? null : fechaPagoSel,
        clabesPorRecibo,
      });

      const blob = new Blob([resultado.contenido], { type: "text/plain;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = resultado.nombreArchivo;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);

      setMensaje(
        `Archivo ${resultado.nombreArchivo} generado con ${resultado.resumen.recibos} recibo(s) reales · Neto ${dinero(resultado.resumen.neto)}.`,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Error al generar el archivo TXT.");
    } finally {
      setGenerando(false);
    }
  };

  return (
    <div className="rounded-xl border border-outline-variant bg-surface-container-low p-4 space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-2">
          <FileText size={18} className="text-primary mt-0.5 shrink-0" aria-hidden="true" />
          <div>
            <p className="font-label-md font-semibold">
              Exportación Batch de Nómina y Dispersión (TXT)
            </p>
            <p className="font-label-xs text-on-surface-variant">
              Genera el archivo TXT con los recibos reales vigentes de la empresa activa
              {origen === "cfdi_dfn"
                ? " (fuente: CFDI Nómina 1.2)."
                : origen === "dispersion"
                  ? " (fuente: dispersiones bancarias)."
                  : "."}{" "}
              Para archivos posicionales oficiales de SUA 3.7.1 usa la pestaña{" "}
              <Link to="/nomina/sua" className="underline text-primary">
                SUA e IDSE
              </Link>
              .
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={!legalEntityId}
            onClick={() => setMostrarCatalogo((v) => !v)}
          >
            <CreditCard size={14} className="mr-1.5" />
            Catálogo CLABEs ({catalogoClabes.length})
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={cargando || !organizationId || !legalEntityId}
            onClick={() => void cargarDatos()}
            title="Recargar recibos de nómina"
          >
            <RefreshCw size={14} className={cargando ? "animate-spin" : ""} />
          </Button>
          <Button
            size="sm"
            variant="primary"
            disabled={
              generando ||
              cargando ||
              !legalEntityId ||
              recibosFiltrados.length === 0 ||
              bloqueadoPorPipe
            }
            onClick={exportarBatchTxt}
          >
            <Download size={14} className="mr-1.5" />
            {generando ? "Generando TXT…" : "Descargar TXT real"}
          </Button>
        </div>
      </div>

      {!cargando && periodos.length > 0 && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
          <label className="flex flex-col gap-1">
            <span className="font-label-xs text-on-surface-variant">Periodo</span>
            <select
              value={periodoSel}
              onChange={(e) => setPeriodoSel(e.target.value)}
              className="font-label-xs px-2.5 py-1.5 rounded-lg bg-surface-container-lowest border border-outline-variant"
            >
              {periodos.map((p) => (
                <option key={p.periodo} value={p.periodo}>
                  {p.etiqueta} ({p.periodo}) — {p.totales.recibos} recibo(s)
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            <span className="font-label-xs text-on-surface-variant">Fecha de pago</span>
            <select
              value={fechaPagoSel}
              onChange={(e) => setFechaPagoSel(e.target.value)}
              className="font-label-xs px-2.5 py-1.5 rounded-lg bg-surface-container-lowest border border-outline-variant"
            >
              <option value="todas">Todas las fechas ({fechasPagoDisponibles.length})</option>
              {fechasPagoDisponibles.map((f) => (
                <option key={f} value={f}>
                  {fechaCorta(f)}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            <span className="font-label-xs text-on-surface-variant">Formato TXT</span>
            <select
              value={formato}
              onChange={(e) => setFormato(e.target.value as FormatoBatchNominaTxt)}
              className="font-label-xs px-2.5 py-1.5 rounded-lg bg-surface-container-lowest border border-outline-variant"
            >
              <option value="detalle_tsv">Detalle nómina (TSV con encabezados)</option>
              <option value="dispersion_pipe_6">Dispersión bancaria (6 campos pipe)</option>
            </select>
          </label>
        </div>
      )}

      {!cargando && recibosFiltrados.length > 0 && (
        <div className="grid grid-cols-2 md:grid-cols-5 gap-2">
          <div className="rounded-lg bg-surface-container-lowest px-3 py-2 border border-outline-variant/60">
            <p className="font-label-xs text-on-surface-variant">Recibos</p>
            <p className="font-label-md font-bold tabular-nums">{resumen.recibos}</p>
          </div>
          <div className="rounded-lg bg-surface-container-lowest px-3 py-2 border border-outline-variant/60">
            <p className="font-label-xs text-on-surface-variant">Neto a pagar</p>
            <p className="font-label-md font-bold tabular-nums">{dinero(resumen.neto)}</p>
          </div>
          <div className="rounded-lg bg-surface-container-lowest px-3 py-2 border border-outline-variant/60">
            <p className="font-label-xs text-on-surface-variant">ISR retenido</p>
            <p className="font-label-md font-semibold tabular-nums">
              {dinero(resumen.isrRetenido)}
            </p>
          </div>
          <div className="rounded-lg bg-surface-container-lowest px-3 py-2 border border-outline-variant/60">
            <p className="font-label-xs text-on-surface-variant">IMSS obrero</p>
            <p className="font-label-md font-semibold tabular-nums">{dinero(resumen.imssObrero)}</p>
          </div>
          <div className="rounded-lg bg-surface-container-lowest px-3 py-2 border border-outline-variant/60">
            <p className="font-label-xs text-on-surface-variant">Con CLABE 18 díg.</p>
            <p className="font-label-md font-semibold tabular-nums">
              {resumen.conClabeValida} / {resumen.recibos}
            </p>
          </div>
        </div>
      )}

      {!cargando &&
        recibosFiltrados.length > 0 &&
        formato === "dispersion_pipe_6" &&
        bloqueadoPorPipe && (
          <div className="flex items-start gap-2 rounded-lg border-l-2 border-amber-700 bg-amber-500/10 px-3 py-2">
            <AlertCircle size={15} className="text-amber-800 shrink-0 mt-0.5" />
            <p className="font-label-xs text-amber-900">
              El layout bancario de 6 campos exige CLABE real de 18 dígitos, RFC válido y neto mayor
              que $0.00 en cada fila. Faltan datos en {resumen.sinClabeValida} recibo(s) sin CLABE
              (los CFDI de nómina normalmente no incluyen la CLABE del trabajador). Usa el formato{" "}
              <strong>Detalle nómina (TSV con encabezados)</strong>, captura las cuentas en{" "}
              <button
                type="button"
                className="underline font-semibold"
                onClick={() => setMostrarCatalogo(true)}
              >
                Catálogo CLABEs
              </button>{" "}
              o importa la dispersión bancaria con CLABEs reales.
            </p>
          </div>
        )}

      {mostrarCatalogo && legalEntityId && (
        <NominaClabeCatalogoPanel
          legalEntityId={legalEntityId}
          empresaRfc={empresaRfc}
          registros={catalogoClabes}
          recibosSinClabe={recibosSinClabe}
          lineasDispersion={lineasDispersion}
          onChange={setCatalogoClabes}
        />
      )}

      {!cargando &&
        recibosFiltrados.length > 0 &&
        formato === "detalle_tsv" &&
        resumen.sinClabeValida > 0 && (
          <p className="font-label-xs text-on-surface-variant">
            Nota: la columna <code>CLABE</code> queda en blanco en {resumen.sinClabeValida}{" "}
            recibo(s) sin cuenta bancaria registrada; no se inventan CLABEs ni cuotas patronales
            IMSS (las cuotas patronales requieren NSS/SBC en la pestaña SUA e IDSE).
          </p>
        )}

      {cargando && (
        <p className="font-label-xs text-on-surface-variant">Cargando recibos de nómina reales…</p>
      )}

      {!cargando && !error && periodos.length === 0 && (
        <p className="rounded-lg bg-surface-container-lowest px-3 py-2 text-xs text-on-surface-variant border border-outline-variant/60">
          No hay recibos de nómina vigentes ni dispersiones importadas para la empresa activa. No se
          genera ningún archivo con datos de ejemplo.
        </p>
      )}

      {error && (
        <p className="rounded-lg bg-error-container/40 border-l-2 border-error px-3 py-2 text-xs font-semibold text-on-error-container">
          {error}
        </p>
      )}
      {mensaje && (
        <p className="rounded-lg bg-emerald-500/10 border-l-2 border-emerald-600 px-3 py-2 text-xs font-semibold text-emerald-800">
          {mensaje}
        </p>
      )}
    </div>
  );
}
