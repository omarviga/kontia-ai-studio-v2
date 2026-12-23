import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileText,
  MinusCircle,
  RefreshCw,
  Search,
  XCircle,
} from "lucide-react";
import { deCentavos } from "@/kontia/services/calculoImpuestosService";
import {
  cargarComparacionCruzadaIvaIsr,
  generarCsvComparacionCruzada,
  type EstadoCruceFiscal,
  type ResumenComparacionCruzada,
} from "@/kontia/services/comparacionCruzadaIvaIsrService";
import { descargarPdfConciliacionCruzada } from "@/kontia/services/conciliacionCruzadaPdfService";
import type { ObligacionRow } from "@/kontia/services/obligacionesService";

interface ComparacionCruzadaIvaIsrPanelProps {
  organizationId: string | null;
  legalEntityId: string | null;
  rfcEntidad: string | null;
  empresaNombre?: string | null | undefined;
  periodo: string; // YYYY-MM
  obligaciones?:
    | Array<
        Pick<
          ObligacionRow,
          "obligationKey" | "obligationName" | "status" | "calculatedAmount" | "presentedAmount"
        >
      >
    | undefined;
  onResumenCargado?: ((resumen: ResumenComparacionCruzada | null) => void) | undefined;
}

type PestanaActiva = "matriz" | "cfdi";
type FiltroCfdi = "todos" | "discrepancias" | "pf_sin_ret" | "emitidos_ret";

const fmtMxn = (centavos: number): string =>
  new Intl.NumberFormat("es-MX", {
    style: "currency",
    currency: "MXN",
    minimumFractionDigits: 2,
  }).format(deCentavos(centavos));

const fmtDif = (centavos: number): string => {
  if (centavos === 0) return "$0.00";
  const prefijo = centavos > 0 ? "+" : "−";
  return `${prefijo}${fmtMxn(Math.abs(centavos))}`;
};

const META_ESTADO: Record<
  EstadoCruceFiscal,
  { etiqueta: string; textoClase: string; Icono: typeof CheckCircle2 }
> = {
  correcto: {
    etiqueta: "Correcto",
    textoClase: "text-emerald-700",
    Icono: CheckCircle2,
  },
  advertencia: {
    etiqueta: "Advertencia",
    textoClase: "text-amber-700",
    Icono: AlertTriangle,
  },
  discrepancia: {
    etiqueta: "Discrepancia",
    textoClase: "text-rose-700",
    Icono: XCircle,
  },
  sin_datos: {
    etiqueta: "Sin datos",
    textoClase: "text-on-surface-variant",
    Icono: MinusCircle,
  },
};

export function ComparacionCruzadaIvaIsrPanel({
  organizationId,
  legalEntityId,
  rfcEntidad,
  empresaNombre,
  periodo,
  obligaciones,
  onResumenCargado,
}: ComparacionCruzadaIvaIsrPanelProps) {
  const [resumen, setResumen] = useState<ResumenComparacionCruzada | null>(null);
  const [cargando, setCargando] = useState(false);
  const [exportandoPdf, setExportandoPdf] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toleranciaCentavos, setToleranciaCentavos] = useState<number>(100);
  const [pestana, setPestana] = useState<PestanaActiva>("matriz");
  const [filtroCfdi, setFiltroCfdi] = useState<FiltroCfdi>("todos");
  const [busqueda, setBusqueda] = useState("");

  const periodoMatch = /^(\d{4})-(\d{2})$/.exec(periodo);
  const anio = periodoMatch ? Number(periodoMatch[1]) : 0;
  const mes = periodoMatch ? Number(periodoMatch[2]) : 0;

  const ejecutarCruce = useCallback(async () => {
    if (!organizationId || !legalEntityId || !rfcEntidad || !anio || !mes) return;
    setCargando(true);
    setError(null);
    try {
      const resultado = await cargarComparacionCruzadaIvaIsr({
        organizationId,
        legalEntityId,
        rfcEntidad,
        anio,
        mes,
        obligaciones,
        toleranciaCentavos,
      });
      setResumen(resultado);
      onResumenCargado?.(resultado);
    } catch (e) {
      setError((e as Error).message);
      onResumenCargado?.(null);
    } finally {
      setCargando(false);
    }
  }, [
    organizationId,
    legalEntityId,
    rfcEntidad,
    anio,
    mes,
    obligaciones,
    toleranciaCentavos,
    onResumenCargado,
  ]);

  useEffect(() => {
    void ejecutarCruce();
  }, [ejecutarCruce]);

  const detallesFiltrados = useMemo(() => {
    if (!resumen) return [];
    const q = busqueda.trim().toLowerCase();
    return resumen.detallesCfdi.filter((d) => {
      if (filtroCfdi === "discrepancias" && d.severidad === "correcto") return false;
      if (filtroCfdi === "pf_sin_ret" && d.tipoDiscrepancia !== "sin_retencion_isr_pf") {
        return false;
      }
      if (filtroCfdi === "emitidos_ret" && d.direccion !== "emitido") return false;
      if (!q) return true;
      return (
        d.uuid.toLowerCase().includes(q) ||
        d.contraparteRfc.toLowerCase().includes(q) ||
        d.contraparteNombre.toLowerCase().includes(q) ||
        d.diagnostico.toLowerCase().includes(q)
      );
    });
  }, [resumen, filtroCfdi, busqueda]);

  const exportarCsv = () => {
    if (!resumen) return;
    const csv = generarCsvComparacionCruzada(resumen);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `cruce-iva-isr-${resumen.rfcEntidad || "entidad"}-${resumen.periodo}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const exportarPdf = async () => {
    if (!resumen) return;
    setExportandoPdf(true);
    setError(null);
    try {
      await descargarPdfConciliacionCruzada(resumen, { empresaNombre });
    } catch (e) {
      setError(`No se pudo generar el PDF: ${(e as Error).message}`);
    } finally {
      setExportandoPdf(false);
    }
  };

  if (!organizationId || !legalEntityId || !rfcEntidad) {
    return null;
  }

  const hayActividad =
    resumen &&
    (resumen.cfdisEmitidosVigentes > 0 ||
      resumen.cfdisRecibidosVigentes > 0 ||
      resumen.ivaTrasladadoBalanzaCentavos !== 0 ||
      resumen.ivaAcreditableBalanzaCentavos !== 0 ||
      resumen.retIsrObligacionCentavos !== 0 ||
      resumen.retIvaObligacionCentavos !== 0);

  const metaGeneral = resumen ? META_ESTADO[resumen.estadoGeneral] : META_ESTADO.sin_datos;
  const IconoGeneral = metaGeneral.Icono;

  return (
    <section
      aria-label="Comparación cruzada entre IVA y retenciones de ISR"
      className="mt-5 rounded-2xl border border-outline-variant bg-surface overflow-hidden"
    >
      {/* Encabezado */}
      <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
        <div className="min-w-0">
          <h2 className="text-base font-semibold tracking-tight text-on-surface">
            Comparación cruzada IVA vs. retenciones ISR
          </h2>
          <p className="mt-0.5 text-xs text-on-surface-variant">
            <span>Período {periodo}</span>
            <span aria-hidden="true" className="mx-1.5">
              ·
            </span>
            <span className="font-mono">{rfcEntidad.toUpperCase()}</span>
            <span aria-hidden="true" className="mx-1.5">
              ·
            </span>
            <span>Balanza, CFDI vigentes y obligaciones SAT</span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <label className="flex items-center gap-1.5 text-xs text-on-surface-variant whitespace-nowrap">
            <span>Tolerancia</span>
            <select
              aria-label="Tolerancia de conciliación fiscal"
              value={toleranciaCentavos}
              onChange={(e) => setToleranciaCentavos(Number(e.target.value))}
              className="rounded-lg border border-outline-variant bg-surface-container-lowest px-2.5 py-1.5 text-xs font-mono tabular-nums text-on-surface focus:outline-none focus:ring-2 focus:ring-primary/40"
            >
              <option value={1}>±$0.01</option>
              <option value={100}>±$1.00</option>
              <option value={1000}>±$10.00</option>
            </select>
          </label>

          <button
            type="button"
            onClick={() => void ejecutarCruce()}
            disabled={cargando}
            className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3.5 py-2 text-xs font-semibold text-on-primary transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${cargando ? "animate-spin" : ""}`} />
            {cargando ? "Analizando…" : "Actualizar cruce"}
          </button>

          <button
            type="button"
            onClick={exportarCsv}
            disabled={!resumen || cargando}
            className="inline-flex items-center gap-1.5 rounded-lg border border-outline-variant bg-surface-container-lowest px-3.5 py-2 text-xs font-medium text-on-surface transition-colors hover:bg-surface-container-low focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <Download className="h-3.5 w-3.5" />
            Exportar CSV
          </button>

          <button
            type="button"
            onClick={() => void exportarPdf()}
            disabled={!resumen || cargando || exportandoPdf}
            className="inline-flex items-center gap-1.5 rounded-lg border border-outline-variant bg-surface-container-lowest px-3.5 py-2 text-xs font-medium text-on-surface transition-colors hover:bg-surface-container-low focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <FileText className="h-3.5 w-3.5" />
            {exportandoPdf ? "Generando PDF…" : "Exportar PDF"}
          </button>
        </div>
      </div>

      {/* Error */}
      {error && (
        <div
          role="alert"
          className="border-t border-outline-variant px-5 py-3 text-xs text-rose-800 bg-rose-50/70 flex flex-wrap items-center justify-between gap-2"
        >
          <span>No se pudo ejecutar la comparación cruzada: {error}</span>
          <button
            type="button"
            onClick={() => void ejecutarCruce()}
            className="font-semibold underline hover:opacity-80 whitespace-nowrap"
          >
            Reintentar
          </button>
        </div>
      )}

      {/* Tira KPI de elevación única dividida por líneas finas */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 border-t border-b border-outline-variant divide-y sm:divide-y-0 sm:divide-x divide-outline-variant">
        <div className="px-5 py-3.5">
          <p className="text-xs text-on-surface-variant">IVA trasladado (CFDI vs. balanza)</p>
          <p className="mt-1 text-lg font-semibold font-mono tabular-nums text-on-surface">
            {cargando && !resumen ? "—" : fmtMxn(resumen?.ivaTrasladadoCfdiCentavos ?? 0)}
          </p>
          <p className="mt-0.5 text-xs font-mono tabular-nums text-on-surface-variant">
            {resumen
              ? `Balanza ${fmtMxn(resumen.ivaTrasladadoBalanzaCentavos)} · Dif. ${fmtDif(
                  resumen.ivaTrasladadoCfdiCentavos - resumen.ivaTrasladadoBalanzaCentavos,
                )}`
              : "Esperando análisis"}
          </p>
        </div>

        <div className="px-5 py-3.5">
          <p className="text-xs text-on-surface-variant">IVA acreditable (CFDI vs. balanza)</p>
          <p className="mt-1 text-lg font-semibold font-mono tabular-nums text-on-surface">
            {cargando && !resumen ? "—" : fmtMxn(resumen?.ivaAcreditableCfdiCentavos ?? 0)}
          </p>
          <p className="mt-0.5 text-xs font-mono tabular-nums text-on-surface-variant">
            {resumen
              ? `Balanza ${fmtMxn(resumen.ivaAcreditableBalanzaCentavos)} · Dif. ${fmtDif(
                  resumen.ivaAcreditableCfdiCentavos - resumen.ivaAcreditableBalanzaCentavos,
                )}`
              : "Esperando análisis"}
          </p>
        </div>

        <div className="px-5 py-3.5">
          <p className="text-xs text-on-surface-variant">Retención ISR declarada (CFDI/REP)</p>
          <p className="mt-1 text-lg font-semibold font-mono tabular-nums text-on-surface">
            {cargando && !resumen ? "—" : fmtMxn(resumen?.retIsrCfdiCentavos ?? 0)}
          </p>
          <p className="mt-0.5 text-xs font-mono tabular-nums text-on-surface-variant">
            {resumen
              ? `Esperado ${fmtMxn(resumen.retIsrEsperadoCentavos)} · Oblig. ${fmtMxn(
                  resumen.retIsrObligacionCentavos,
                )}`
              : "Esperando análisis"}
          </p>
        </div>

        <div className="px-5 py-3.5">
          <p className="text-xs text-on-surface-variant">Resultado del cruce fiscal</p>
          <p
            className={`mt-1 inline-flex items-center gap-1.5 text-lg font-semibold ${metaGeneral.textoClase}`}
          >
            <IconoGeneral className="h-4 w-4 shrink-0" />
            <span>{cargando && !resumen ? "Analizando…" : metaGeneral.etiqueta}</span>
          </p>
          <p className="mt-0.5 text-xs tabular-nums text-on-surface-variant">
            {resumen
              ? `${resumen.totalDiscrepancias} discrepancia(s) · ${resumen.totalAdvertencias} advertencia(s) · ${resumen.cfdisPfSinRetencionIsr} PF sin ret.`
              : "Calculando reglas automáticas"}
          </p>
        </div>
      </div>

      {/* Barra de pestañas y filtros */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 border-b border-outline-variant bg-surface-container-lowest/40">
        <div
          role="tablist"
          aria-label="Vistas de comparación cruzada"
          className="inline-flex items-center gap-1 rounded-lg bg-surface-container-low p-1"
        >
          <button
            role="tab"
            type="button"
            aria-selected={pestana === "matriz"}
            onClick={() => setPestana("matriz")}
            className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              pestana === "matriz"
                ? "bg-surface text-on-surface shadow-sm"
                : "text-on-surface-variant hover:text-on-surface"
            }`}
          >
            Matriz de cruces ({resumen?.totalCruces ?? 0})
          </button>
          <button
            role="tab"
            type="button"
            aria-selected={pestana === "cfdi"}
            onClick={() => setPestana("cfdi")}
            className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              pestana === "cfdi"
                ? "bg-surface text-on-surface shadow-sm"
                : "text-on-surface-variant hover:text-on-surface"
            }`}
          >
            Detalle por CFDI ({resumen?.detallesCfdi.length ?? 0})
          </button>
        </div>

        {pestana === "cfdi" && (
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-on-surface-variant" />
              <input
                type="search"
                aria-label="Buscar CFDI por RFC, nombre o UUID"
                placeholder="Buscar RFC, nombre o UUID"
                value={busqueda}
                onChange={(e) => setBusqueda(e.target.value)}
                className="w-56 rounded-lg border border-outline-variant bg-surface-container-lowest pl-8 pr-2.5 py-1.5 text-xs text-on-surface placeholder:text-on-surface-variant focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
            </div>

            <select
              aria-label="Filtrar CFDI por tipo de hallazgo"
              value={filtroCfdi}
              onChange={(e) => setFiltroCfdi(e.target.value as FiltroCfdi)}
              className="rounded-lg border border-outline-variant bg-surface-container-lowest px-2.5 py-1.5 text-xs text-on-surface focus:outline-none focus:ring-2 focus:ring-primary/40"
            >
              <option value="todos">Todos los CFDI</option>
              <option value="discrepancias">Con discrepancia o advertencia</option>
              <option value="pf_sin_ret">PF con IVA sin retención ISR</option>
              <option value="emitidos_ret">Emitidos con retención</option>
            </select>
          </div>
        )}
      </div>

      {/* Estado de carga */}
      {cargando && !resumen && (
        <div className="px-5 py-4 space-y-2.5" aria-busy="true">
          {[0, 1, 2, 3, 4].map((idx) => (
            <div
              key={idx}
              className="h-9 w-full rounded-md bg-surface-container-low animate-pulse"
            />
          ))}
        </div>
      )}

      {/* Estado vacío */}
      {!cargando && resumen && !hayActividad && (
        <div className="px-5 py-10 text-center">
          <p className="text-sm font-medium text-on-surface">
            Sin movimientos de IVA ni retenciones para {periodo}
          </p>
          <p className="mt-1 text-xs text-on-surface-variant max-w-md mx-auto">
            Importa los CFDI vigentes emitidos/recibidos o registra pólizas en la balanza de este
            período para ejecutar el cruce fiscal automático.
          </p>
          <button
            type="button"
            onClick={() => void ejecutarCruce()}
            className="mt-4 inline-flex items-center gap-1.5 rounded-lg border border-outline-variant bg-surface-container-lowest px-3.5 py-2 text-xs font-medium text-on-surface hover:bg-surface-container-low"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Volver a verificar
          </button>
        </div>
      )}

      {/* Tabla: Matriz de cruces */}
      {resumen && hayActividad && pestana === "matriz" && (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[880px] border-collapse text-left">
            <thead>
              <tr className="border-b border-outline-variant text-xs font-medium text-on-surface-variant">
                <th className="px-5 py-2.5">Cruce fiscal</th>
                <th className="px-3 py-2.5 text-right">Fuente A</th>
                <th className="px-3 py-2.5 text-right">Fuente B</th>
                <th className="px-3 py-2.5 text-right">Diferencia</th>
                <th className="px-3 py-2.5">Estado</th>
                <th className="px-5 py-2.5">Diagnóstico y fundamento</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-outline-variant text-xs">
              {resumen.cruces.map((c) => {
                const meta = META_ESTADO[c.estado];
                const Icono = meta.Icono;
                return (
                  <tr
                    key={c.codigo}
                    className="align-top transition-colors hover:bg-surface-container-low/50"
                  >
                    <td className="px-5 py-3">
                      <p className="font-medium text-on-surface">{c.titulo}</p>
                      <p className="mt-0.5 text-on-surface-variant">
                        {c.categoria} · <span className="font-mono">{c.codigo}</span>
                      </p>
                    </td>
                    <td className="px-3 py-3 text-right whitespace-nowrap">
                      <p className="font-mono tabular-nums font-medium text-on-surface">
                        {fmtMxn(c.fuenteACentavos)}
                      </p>
                      <p className="mt-0.5 text-on-surface-variant">{c.fuenteALabel}</p>
                    </td>
                    <td className="px-3 py-3 text-right whitespace-nowrap">
                      <p className="font-mono tabular-nums font-medium text-on-surface">
                        {fmtMxn(c.fuenteBCentavos)}
                      </p>
                      <p className="mt-0.5 text-on-surface-variant">{c.fuenteBLabel}</p>
                    </td>
                    <td
                      className={`px-3 py-3 text-right font-mono tabular-nums font-semibold whitespace-nowrap ${
                        c.estado === "discrepancia"
                          ? "text-rose-700"
                          : c.estado === "advertencia"
                            ? "text-amber-700"
                            : "text-on-surface"
                      }`}
                    >
                      {fmtDif(c.diferenciaCentavos)}
                    </td>
                    <td className="px-3 py-3 whitespace-nowrap">
                      <span
                        className={`inline-flex items-center gap-1 font-medium ${meta.textoClase}`}
                      >
                        <Icono className="h-3.5 w-3.5 shrink-0" />
                        {meta.etiqueta}
                      </span>
                    </td>
                    <td className="px-5 py-3 max-w-sm">
                      <p className="text-on-surface leading-relaxed">{c.diagnostico}</p>
                      <p className="mt-0.5 text-on-surface-variant">{c.fundamento}</p>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Tabla: Detalle por CFDI */}
      {resumen && hayActividad && pestana === "cfdi" && (
        <div className="overflow-x-auto">
          {detallesFiltrados.length === 0 ? (
            <p className="px-5 py-8 text-center text-xs text-on-surface-variant">
              Ningún comprobante coincide con el filtro actual.
            </p>
          ) : (
            <table className="w-full min-w-[940px] border-collapse text-left">
              <thead>
                <tr className="border-b border-outline-variant text-xs font-medium text-on-surface-variant">
                  <th className="px-5 py-2.5">Comprobante / contraparte</th>
                  <th className="px-3 py-2.5">Método</th>
                  <th className="px-3 py-2.5 text-right">Subtotal</th>
                  <th className="px-3 py-2.5 text-right">IVA</th>
                  <th className="px-3 py-2.5 text-right">ISR decl.</th>
                  <th className="px-3 py-2.5 text-right">ISR esp.</th>
                  <th className="px-3 py-2.5 text-right">Dif. ISR</th>
                  <th className="px-3 py-2.5">Estado</th>
                  <th className="px-5 py-2.5">Diagnóstico</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-outline-variant text-xs">
                {detallesFiltrados.map((d) => {
                  const meta = META_ESTADO[d.severidad];
                  const Icono = meta.Icono;
                  return (
                    <tr
                      key={`${d.direccion}-${d.id}`}
                      className="align-top transition-colors hover:bg-surface-container-low/50"
                    >
                      <td className="px-5 py-3">
                        <p className="font-medium text-on-surface truncate max-w-[230px]">
                          {d.contraparteNombre}
                        </p>
                        <p className="mt-0.5 text-on-surface-variant font-mono">
                          {d.contraparteRfc} · {d.direccion === "emitido" ? "Emitido" : "Recibido"}{" "}
                          · {d.fecha}
                        </p>
                      </td>
                      <td className="px-3 py-3 font-mono text-on-surface whitespace-nowrap">
                        {d.metodoPago}
                      </td>
                      <td className="px-3 py-3 text-right font-mono tabular-nums whitespace-nowrap">
                        {fmtMxn(d.subtotalCentavos)}
                      </td>
                      <td className="px-3 py-3 text-right font-mono tabular-nums whitespace-nowrap">
                        {fmtMxn(d.ivaCentavos)}
                      </td>
                      <td className="px-3 py-3 text-right font-mono tabular-nums whitespace-nowrap">
                        {fmtMxn(d.retIsrDeclaradoCentavos)}
                      </td>
                      <td className="px-3 py-3 text-right font-mono tabular-nums whitespace-nowrap">
                        {fmtMxn(d.retIsrEsperadoCentavos)}
                      </td>
                      <td
                        className={`px-3 py-3 text-right font-mono tabular-nums font-semibold whitespace-nowrap ${
                          d.severidad === "discrepancia"
                            ? "text-rose-700"
                            : d.severidad === "advertencia"
                              ? "text-amber-700"
                              : "text-on-surface"
                        }`}
                      >
                        {fmtDif(d.diferenciaIsrCentavos)}
                      </td>
                      <td className="px-3 py-3 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center gap-1 font-medium ${meta.textoClase}`}
                        >
                          <Icono className="h-3.5 w-3.5 shrink-0" />
                          {meta.etiqueta}
                        </span>
                      </td>
                      <td className="px-5 py-3 max-w-xs">
                        <p className="text-on-surface leading-relaxed">{d.diagnostico}</p>
                        {d.relacionRetIsrSobreIvaPct !== null && (
                          <p className="mt-0.5 text-on-surface-variant font-mono tabular-nums">
                            ISR ret. / IVA: {d.relacionRetIsrSobreIvaPct.toFixed(1)}%
                          </p>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      )}

      {/* Nota metodológica */}
      <div className="border-t border-outline-variant px-5 py-2.5 text-xs text-on-surface-variant flex flex-wrap items-center justify-between gap-2">
        <span>
          Los cálculos se realizan en centavos enteros. Las facturas PPD se difieren al flujo de
          efectivo (REP) para evitar falsos positivos en retenciones.
        </span>
        {resumen && (
          <span className="font-mono tabular-nums whitespace-nowrap">
            {resumen.cfdisEmitidosVigentes} emitidos · {resumen.cfdisRecibidosVigentes} recibidos
          </span>
        )}
      </div>
    </section>
  );
}
