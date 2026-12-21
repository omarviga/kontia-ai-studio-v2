import { useCallback, useEffect, useState, type ChangeEvent } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileCheck2,
  FileText,
  Loader2,
  ShieldAlert,
  ShieldCheck,
  Upload,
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
  ejecutarPreValidacionDiotAnexo24,
  etiquetaEstadoGlobal,
  etiquetaModuloPreValidacion,
  obtenerUltimoPreValidador,
  validarTxtDiotExterno,
  type ResultadoPreValidacionFiscal,
  type ResultadoValidacionTxtDiotCon69b,
} from "@/kontia/services/preValidadorFiscalService";
import {
  descargarCsvPreValidacion,
  descargarPdfPreValidacion,
} from "@/kontia/services/preValidadorExport";
import type { TipoArchivoSat } from "@/kontia/services/contabilidad/paqueteAnexo24";

type TabPreValidador = "hallazgos" | "anexo24" | "diot" | "txt";

const monedaMxn = (n: number | null | undefined) =>
  typeof n === "number" && Number.isFinite(n)
    ? n.toLocaleString("es-MX", { style: "currency", currency: "MXN" })
    : "—";

function descargarTexto(nombre: string, contenido: string) {
  const blob = new Blob([contenido], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = nombre;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function PreValidadorDiotAnexo24Panel({
  organizationId,
  legalEntityId,
  entidadRfc,
  despachoNombre,
  periodo,
  tiposAnexo24 = ["CT", "BN"],
  tipoSolicitud,
  numOrden,
  numTramite,
  fechaModificacion,
  onPreValidado,
}: {
  organizationId: string;
  legalEntityId: string;
  entidadRfc?: string | undefined;
  despachoNombre?: string | undefined;
  periodo: string;
  tiposAnexo24?: TipoArchivoSat[] | undefined;
  tipoSolicitud?: "AF" | "FC" | "DE" | "CO" | undefined;
  numOrden?: string | undefined;
  numTramite?: string | undefined;
  fechaModificacion?: string | undefined;
  onPreValidado?: ((resultado: ResultadoPreValidacionFiscal) => void) | undefined;
}) {
  const [resultado, setResultado] = useState<ResultadoPreValidacionFiscal | null>(null);
  const [resTxt, setResTxt] = useState<ResultadoValidacionTxtDiotCon69b | null>(null);
  const [tab, setTab] = useState<TabPreValidador>("hallazgos");
  const [verificar69bSat, setVerificar69bSat] = useState(true);
  const [ejecutando, setEjecutando] = useState(false);
  const [validandoTxt, setValidandoTxt] = useState(false);
  const [exportandoPdf, setExportandoPdf] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);

  useEffect(() => {
    let vivo = true;
    setResultado(null);
    setResTxt(null);
    setError(null);
    if (!organizationId || !legalEntityId) return;
    void obtenerUltimoPreValidador({ organizationId, legalEntityId })
      .then((cache) => {
        if (!vivo || !cache || !cache.resumen) return;
        if (cache.periodo === periodo && Array.isArray(cache.hallazgos)) {
          setResultado(cache as ResultadoPreValidacionFiscal);
        }
      })
      .catch(() => {
        // Silencioso en carga inicial.
      });
    return () => {
      vivo = false;
    };
  }, [organizationId, legalEntityId, periodo]);

  const manejarPreValidar = useCallback(async () => {
    if (!organizationId || !legalEntityId) return;
    setError(null);
    setAviso(null);
    setEjecutando(true);
    try {
      const data = await ejecutarPreValidacionDiotAnexo24({
        organizationId,
        legalEntityId,
        periodo,
        tiposAnexo24,
        ...(tipoSolicitud ? { tipoSolicitud } : {}),
        ...(numOrden ? { numOrden } : {}),
        ...(numTramite ? { numTramite } : {}),
        ...(fechaModificacion ? { fechaModificacion } : {}),
        verificar69bSat,
      });
      setResultado(data);
      setAviso(
        data.estadoGlobal === "listo_para_sat"
          ? `Pre-validación limpia para ${data.entidadRfc} (${data.periodo}): listo para generar XML Anexo 24 y TXT DIOT.`
          : `Auditoría completada: ${data.resumen.bloqueantes} bloqueo(s) y ${data.resumen.advertencias} advertencia(s) detectada(s).`,
      );
      onPreValidado?.(data);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "No se pudo ejecutar el pre-validador DIOT y Anexo 24.",
      );
    } finally {
      setEjecutando(false);
    }
  }, [
    organizationId,
    legalEntityId,
    periodo,
    tiposAnexo24,
    tipoSolicitud,
    numOrden,
    numTramite,
    fechaModificacion,
    verificar69bSat,
    onPreValidado,
  ]);

  const manejarSubirTxt = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !organizationId) return;
    setError(null);
    setAviso(null);
    setValidandoTxt(true);
    try {
      const contenido = await file.text();
      const validacion = await validarTxtDiotExterno({
        organizationId,
        legalEntityId,
        nombreArchivo: file.name,
        contenido,
      });
      setResTxt(validacion);
      setTab("txt");
      setAviso(
        validacion.valido
          ? `TXT «${validacion.nombreArchivo}» aprobado (${validacion.registros} registro(s), sin errores ni EFOS definitivos).`
          : `TXT «${validacion.nombreArchivo}» presentó ${validacion.errores.length} observación(es).`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo validar el archivo TXT de DIOT.");
    } finally {
      setValidandoTxt(false);
    }
  };

  const manejarPdf = async () => {
    if (!resultado) return;
    setExportandoPdf(true);
    setError(null);
    try {
      await descargarPdfPreValidacion({ resultado, despachoNombre });
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "No se pudo generar el PDF de papel de trabajo.",
      );
    } finally {
      setExportandoPdf(false);
    }
  };

  const r = resultado?.resumen;

  return (
    <Panel className="space-y-4">
      <PanelHeader
        title="Pre-validador fiscal DIOT 2025 y Anexo 24"
        description={`Audita catálogo SAT, balanza, pólizas en borrador, 54 campos DIOT y Art. 69-B antes de generar archivos para el portal del SAT (${entidadRfc || "entidad activa"} · ${periodo}).`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex items-center gap-1.5 font-label-xs text-on-surface-variant cursor-pointer mr-1">
              <input
                type="checkbox"
                checked={verificar69bSat}
                onChange={(e) => setVerificar69bSat(e.target.checked)}
              />
              Cruzar proveedores vs 69-B SAT
            </label>
            <Button
              size="sm"
              variant="primary"
              disabled={ejecutando || !organizationId || !legalEntityId}
              onClick={() => void manejarPreValidar()}
            >
              {ejecutando ? (
                <>
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  Pre-validando…
                </>
              ) : (
                <>
                  <ShieldCheck className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                  Pre-validar DIOT y Anexo 24
                </>
              )}
            </Button>
            {resultado?.txtDiotGenerado && (
              <Button
                size="sm"
                variant="secondary"
                onClick={() =>
                  descargarTexto(
                    `DIOT_${resultado.entidadRfc}_${resultado.periodo.replace("-", "")}.txt`,
                    resultado.txtDiotGenerado ?? "",
                  )
                }
              >
                <Download className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                TXT DIOT
              </Button>
            )}
            {resultado && (
              <>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => descargarCsvPreValidacion({ resultado, despachoNombre })}
                >
                  <Download className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                  CSV
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={exportandoPdf}
                  onClick={() => void manejarPdf()}
                >
                  <FileText className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                  {exportandoPdf ? "Generando PDF…" : "PDF"}
                </Button>
              </>
            )}
          </div>
        }
      />

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-error/30 bg-error-container/30 px-4 py-3 font-body-sm text-error"
        >
          {error}
        </div>
      )}

      {aviso && (
        <div
          role="status"
          className="rounded-xl border border-outline-variant bg-surface-container-low px-4 py-2.5 font-body-sm text-on-surface"
        >
          {aviso}
        </div>
      )}

      {resultado?.advertenciaFuente69b && (
        <p className="font-label-xs text-warning">{resultado.advertenciaFuente69b}</p>
      )}

      {resultado && r ? (
        <>
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
            <div className="rounded-xl border border-outline-variant bg-surface-container-lowest p-3.5">
              <p className="font-label-xs uppercase text-on-surface-variant">Dictamen SAT</p>
              <p
                className={`mt-1 font-headline-sm font-semibold ${
                  resultado.estadoGlobal === "bloqueado"
                    ? "text-error"
                    : resultado.estadoGlobal === "con_advertencias"
                      ? "text-warning"
                      : "text-success"
                }`}
              >
                {etiquetaEstadoGlobal(resultado.estadoGlobal)}
              </p>
              <p className="mt-1 font-label-xs text-on-surface-variant">
                {r.bloqueantes} bloqueante(s) · {r.advertencias} advertencia(s)
              </p>
            </div>

            <div className="rounded-xl border border-outline-variant bg-surface-container-lowest p-3.5">
              <p className="font-label-xs uppercase text-on-surface-variant">
                Anexo 24 (Catálogo y Balanza)
              </p>
              <p
                className={`mt-1 font-headline-sm font-semibold ${
                  r.anexo24Listo ? "text-success" : "text-error"
                }`}
              >
                {r.anexo24Listo ? "Listo para XML" : "Requiere corrección"}
              </p>
              <p className="mt-1 font-label-xs text-on-surface-variant">
                {r.cuentasSinAgrupador} s/CodAgrup · {r.polizasContabilizadas} post. /{" "}
                {r.polizasBorrador} borr.
              </p>
            </div>

            <div className="rounded-xl border border-outline-variant bg-surface-container-lowest p-3.5">
              <p className="font-label-xs uppercase text-on-surface-variant">
                DIOT 2025 (54 campos)
              </p>
              <p className="mt-1 font-headline-sm font-semibold text-on-surface tabular-nums">
                {r.diotProveedores} proveedor(es)
              </p>
              <p className="mt-1 font-label-xs text-on-surface-variant">
                Base 16%: {monedaMxn(r.diotBase16Mxn)} · IVA: {monedaMxn(r.diotIvaAcreditableMxn)}
              </p>
            </div>

            <div className="rounded-xl border border-outline-variant bg-surface-container-lowest p-3.5">
              <p className="font-label-xs uppercase text-on-surface-variant">
                Riesgo 69-B y Efectivo &gt; $2k
              </p>
              <p
                className={`mt-1 font-headline-sm font-semibold tabular-nums ${
                  r.proveedores69bDefinitivos > 0
                    ? "text-error"
                    : r.proveedores69bPresuntos > 0 || r.efectivoMayor2000Count > 0
                      ? "text-warning"
                      : "text-success"
                }`}
              >
                {r.proveedores69bDefinitivos} def. / {r.proveedores69bPresuntos} pres.
              </p>
              <p className="mt-1 font-label-xs text-on-surface-variant">
                IVA riesgo 69-B: {monedaMxn(r.ivaRiesgo69bMxn)} · Efectivo:{" "}
                {r.efectivoMayor2000Count}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-outline-variant pb-2">
            <div className="flex flex-wrap gap-2">
              {(
                [
                  ["hallazgos", `Hallazgos (${resultado.hallazgos.length})`],
                  ["anexo24", `Anexo 24 (${resultado.archivosAnexo24.length})`],
                  ["diot", `Proveedores DIOT (${resultado.proveedoresDiot.length})`],
                  ["txt", "Validar TXT DIOT externo"],
                ] as const
              ).map(([clave, etiqueta]) => (
                <Button
                  key={clave}
                  size="sm"
                  variant={tab === clave ? "primary" : "ghost"}
                  onClick={() => setTab(clave)}
                >
                  {etiqueta}
                </Button>
              ))}
            </div>
          </div>
        </>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-outline-variant bg-surface-container-lowest px-4 py-3">
          <p className="font-body-sm text-on-surface-variant">
            Ejecuta la pre-validación para revisar código agrupador SAT, pólizas descuadradas o en
            borrador, neteo DIOT de notas de crédito y proveedores en Art. 69-B, o valida un TXT
            DIOT externo.
          </p>
          <Button size="sm" variant="secondary" onClick={() => setTab("txt")}>
            Validar TXT DIOT externo
          </Button>
        </div>
      )}

      {resultado && tab === "hallazgos" && (
        <div className="overflow-x-auto">
          {resultado.hallazgos.length === 0 ? (
            <div className="flex items-center gap-2 rounded-xl border border-success/30 bg-success-container/20 px-4 py-3 font-body-sm text-success">
              <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
              Sin bloqueos ni advertencias detectadas. Puedes proceder a generar los XML Anexo 24 y
              el TXT DIOT.
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Módulo</TableHead>
                  <TableHead>Severidad</TableHead>
                  <TableHead>Hallazgo</TableHead>
                  <TableHead className="text-right">Riesgo MXN</TableHead>
                  <TableHead>Acción recomendada</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {resultado.hallazgos.map((h) => (
                  <TableRow key={h.id}>
                    <TableCell className="font-medium">
                      {etiquetaModuloPreValidacion(h.modulo)}
                    </TableCell>
                    <TableCell>
                      {h.severidad === "bloqueante" ? (
                        <span className="inline-flex items-center gap-1 font-label-xs font-semibold text-error">
                          <ShieldAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                          Bloqueante
                        </span>
                      ) : h.severidad === "advertencia" ? (
                        <span className="inline-flex items-center gap-1 font-label-xs font-semibold text-warning">
                          <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                          Advertencia
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 font-label-xs text-primary">
                          <FileCheck2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                          Informativo
                        </span>
                      )}
                    </TableCell>
                    <TableCell>
                      <p className="font-medium text-on-surface">{h.titulo}</p>
                      <p className="font-label-xs text-on-surface-variant">{h.detalle}</p>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {h.montoRiesgoMxn != null && h.montoRiesgoMxn > 0
                        ? monedaMxn(h.montoRiesgoMxn)
                        : "—"}
                    </TableCell>
                    <TableCell className="font-label-xs text-on-surface-variant">
                      {h.accionSugerida}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </div>
      )}

      {resultado && r && tab === "anexo24" && (
        <div className="space-y-3">
          <div className="grid gap-3 md:grid-cols-3">
            <div className="rounded-xl border border-outline-variant p-3">
              <p className="font-label-xs text-on-surface-variant">Cuadre de balanza</p>
              <p
                className={`font-label-sm font-semibold ${
                  r.balanzaCuadra ? "text-success" : "text-error"
                }`}
              >
                {r.balanzaCuadra
                  ? "Exacta (Debe = Haber)"
                  : `Descuadre: ${monedaMxn(r.diferenciaBalanzaMxn)}`}
              </p>
            </div>
            <div className="rounded-xl border border-outline-variant p-3">
              <p className="font-label-xs text-on-surface-variant">
                Cruce IVA DIOT vs Contabilidad
              </p>
              <p className="font-label-sm font-semibold tabular-nums">
                {monedaMxn(r.diotIvaAcreditableMxn)} vs {monedaMxn(r.ivaContablePeriodoMxn)}
              </p>
            </div>
            <div className="rounded-xl border border-outline-variant p-3">
              <p className="font-label-xs text-on-surface-variant">ISR retenido (fuera de DIOT)</p>
              <p className="font-label-sm font-semibold tabular-nums">
                {monedaMxn(r.diotRetIsrExcluidoMxn)}
              </p>
            </div>
          </div>

          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Archivo SAT</TableHead>
                <TableHead>Nombre esperado</TableHead>
                <TableHead>Estado previo</TableHead>
                <TableHead>Observaciones técnicas</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {resultado.archivosAnexo24.map((a) => (
                <TableRow key={a.tipo}>
                  <TableCell className="font-semibold">{a.tipo}</TableCell>
                  <TableCell className="font-mono text-xs">{a.nombreArchivo}</TableCell>
                  <TableCell>
                    {a.listo ? (
                      <span className="font-label-xs font-semibold text-success">Listo</span>
                    ) : (
                      <span className="font-label-xs font-semibold text-error">Bloqueado</span>
                    )}
                  </TableCell>
                  <TableCell className="font-label-xs text-on-surface-variant">
                    {a.advertencias.join(" · ") || "Estructura validada"}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      {resultado && tab === "diot" && (
        <div className="overflow-x-auto">
          {resultado.proveedoresDiot.length === 0 ? (
            <p className="font-body-sm text-on-surface-variant">
              No se detectaron proveedores con operaciones vigentes para DIOT en {resultado.periodo}
              .
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>RFC / Proveedor</TableHead>
                  <TableHead>Tercero / Op.</TableHead>
                  <TableHead className="text-right">Base 16%</TableHead>
                  <TableHead className="text-right">IVA acred.</TableHead>
                  <TableHead className="text-right">Ret. IVA</TableHead>
                  <TableHead>Estatus Art. 69-B</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {resultado.proveedoresDiot.map((p) => (
                  <TableRow key={p.rfc}>
                    <TableCell>
                      <p className="font-mono text-xs font-semibold">{p.rfc}</p>
                      <p className="font-label-xs text-on-surface-variant">{p.nombre || "—"}</p>
                    </TableCell>
                    <TableCell className="font-mono text-xs">
                      {p.tipoTercero} / {p.tipoOperacion}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{monedaMxn(p.base16)}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {monedaMxn(p.iva16Acreditable)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {monedaMxn(p.retIvaRetenido)}
                    </TableCell>
                    <TableCell>
                      <span
                        className={`font-label-xs font-semibold ${
                          p.semaforo69b === "bloqueado"
                            ? "text-error"
                            : p.semaforo69b === "precaucion"
                              ? "text-warning"
                              : "text-success"
                        }`}
                      >
                        {p.etiqueta69b}
                      </span>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </div>
      )}

      {tab === "txt" && (
        <div className="space-y-3 rounded-xl border border-outline-variant bg-surface-container-lowest p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="font-label-sm font-semibold">
                Validar TXT de carga masiva DIOT (54 campos + tope 16% + Art. 69-B SAT)
              </p>
              <p className="font-label-xs text-on-surface-variant">
                Sube el archivo .txt antes de importarlo al portal del SAT para validar pipes,
                enteros sin decimales, catálogo tercero/operación y EFOS.
              </p>
            </div>
            <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-outline-variant bg-surface-container-low px-3 py-1.5 font-label-xs font-medium hover:bg-surface-container">
              <Upload className="h-3.5 w-3.5" aria-hidden="true" />
              {validandoTxt ? "Validando…" : "Seleccionar archivo .txt"}
              <input
                type="file"
                accept=".txt,text/plain"
                className="sr-only"
                disabled={validandoTxt}
                onChange={(e) => void manejarSubirTxt(e)}
              />
            </label>
          </div>

          {resTxt && (
            <div className="space-y-3">
              <div
                className={`rounded-lg border px-3 py-2 font-body-sm ${
                  resTxt.valido
                    ? "border-success/30 bg-success-container/20 text-success"
                    : "border-error/30 bg-error-container/20 text-error"
                }`}
              >
                Archivo <strong>{resTxt.nombreArchivo}</strong>: {resTxt.registros} fila(s) ·{" "}
                {resTxt.valido
                  ? "Layout 54 campos y RFCs aprobados"
                  : `${resTxt.errores.length} error(es) bloqueante(s)`}{" "}
                · EFOS definitivos: {resTxt.proveedoresDefinitivos69b} · Presuntos:{" "}
                {resTxt.proveedoresPresuntos69b}
              </div>
              {resTxt.errores.length > 0 && (
                <ul className="list-disc pl-5 font-label-xs text-error space-y-1">
                  {resTxt.errores.slice(0, 12).map((errLine, idx) => (
                    <li key={idx}>{errLine}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      )}
    </Panel>
  );
}
