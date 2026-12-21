import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  AlertTriangle,
  Banknote,
  CalendarClock,
  CheckCheck,
  Clock,
  Download,
  FileText,
  Globe,
  Loader2,
  Lock,
  Play,
  RefreshCw,
  Search,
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
import {
  cargarCobrosPpdSinRep,
  confirmarCobrosPpdMasivo,
  evaluarLoteCobrosPpdSinRep,
  type CobroPpdEvaluado,
  type EstatusValidacion69B,
  type ResultadoCobroPpdItem,
  type ResultadoConfirmacionMasivaPpd,
  type ResumenLoteCobrosPpd,
} from "@/kontia/services/cobrosPpdMasivo";
import {
  descargarCsvCobrosPpd,
  descargarPdfDocumentoCobrosPpd,
  itemsExportacionDesdeEvaluados,
} from "@/kontia/services/cobrosPpdExport";
import {
  aplicarVerificacionSatALote,
  etiquetaFuenteSat,
  verificarContribuyentesEnSat,
  type RespuestaVerificacionSat,
  type VerificacionSatContribuyente,
} from "@/kontia/services/satVerificacionService";
import {
  configurarProgramador69b,
  ejecutarVerificacionProgramada69b,
  etiquetaIntervalo69b,
  etiquetaOrigenEjecucion,
  obtenerEstadoProgramador69b,
  type EstadoProgramador69b,
  type IntervaloProgramadorHoras,
} from "@/kontia/services/satSchedulerService";

type VistaFiltro = "todos" | "elegibles" | "bloqueados" | "efectivo_2000" | "lista_69b";

const ETIQUETAS_VISTA: Record<VistaFiltro, string> = {
  todos: "Todos los cobros",
  elegibles: "Elegibles",
  bloqueados: "Bloqueados fiscales",
  efectivo_2000: "Efectivo > $2,000",
  lista_69b: "Lista negra 69-B SAT",
};

const dineroCents = (cents: number, moneda = "MXN"): string =>
  (cents / 100).toLocaleString("es-MX", {
    style: "currency",
    currency: moneda || "MXN",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

const etiquetaFormaPago = (forma: string | null): string => {
  const f = String(forma ?? "").trim();
  if (f === "01") return "01 · Efectivo";
  if (f === "02") return "02 · Cheque";
  if (f === "03") return "03 · Transferencia";
  if (f === "04") return "04 · Tarjeta crédito";
  if (f === "28") return "28 · Tarjeta débito";
  return f ? `${f}` : "Sin forma";
};

function Estatus69bCelda({
  estatus,
  verificacionSat,
}: {
  estatus: EstatusValidacion69B;
  verificacionSat?: VerificacionSatContribuyente | undefined;
}) {
  const esDefinitivo = estatus.codigo === "definitivo";
  const esPresunto = estatus.codigo === "presunto";
  const colorClase = esDefinitivo
    ? "text-error font-semibold"
    : esPresunto
      ? "text-warning font-semibold"
      : "text-success font-medium";

  const meta = [
    estatus.fechaPublicacion ? `Pub. ${estatus.fechaPublicacion}` : null,
    estatus.oficio ? `Of. ${estatus.oficio}` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div className="space-y-0.5" title={estatus.detalle}>
      <div className={`flex items-center gap-1.5 font-label-xs ${colorClase}`}>
        {esDefinitivo ? (
          <ShieldAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        ) : esPresunto ? (
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        ) : (
          <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        )}
        <span>{estatus.etiqueta}</span>
      </div>
      {meta && <p className="font-label-xs tabular-nums text-on-surface-variant">{meta}</p>}
      {verificacionSat && (
        <p
          className={`font-label-xs ${
            verificacionSat.estructuraRfcValida ? "text-primary" : "font-semibold text-error"
          }`}
        >
          {etiquetaFuenteSat(verificacionSat.fuente)} ·{" "}
          {verificacionSat.estructuraRfcValida
            ? verificacionSat.tipoPersona === "persona_moral"
              ? "RFC Moral"
              : verificacionSat.tipoPersona === "persona_fisica"
                ? "RFC Física"
                : "RFC Genérico"
            : "RFC Inválido"}
          {verificacionSat.cfdiSat ? ` · CFDI ${verificacionSat.cfdiSat.estado}` : ""}
        </p>
      )}
    </div>
  );
}

function DetalleVerificacionSatPanel({
  verificacion,
  cargandoReconsulta,
  onReconsultar,
  onCerrar,
}: {
  verificacion: VerificacionSatContribuyente;
  cargandoReconsulta?: boolean;
  onReconsultar?: () => void;
  onCerrar: () => void;
}) {
  const colorSemaforo =
    verificacion.semaforoFiscal === "bloqueado"
      ? "border-l-error text-error"
      : verificacion.semaforoFiscal === "precaucion"
        ? "border-l-warning text-warning"
        : "border-l-success text-success";

  const etiquetaSemaforo =
    verificacion.semaforoFiscal === "bloqueado"
      ? "Bloqueado fiscalmente"
      : verificacion.semaforoFiscal === "precaucion"
        ? "Requiere revisión"
        : "Contribuyente regular en SAT";

  return (
    <div
      className={`rounded-xl border border-outline-variant border-l-2 bg-surface-container-lowest p-3.5 ${colorSemaforo.split(" ")[0]}`}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-xs font-semibold text-on-surface">
              {verificacion.rfc}
            </span>
            {verificacion.razonSocialSat && (
              <span className="font-body-sm font-medium text-on-surface">
                · {verificacion.razonSocialSat}
              </span>
            )}
            <span className={`font-label-xs font-semibold ${colorSemaforo.split(" ")[1]}`}>
              · {etiquetaSemaforo}
            </span>
          </div>
          <p className="font-label-xs text-on-surface-variant">{verificacion.resumenFiscal}</p>
        </div>

        <div className="flex items-center gap-1.5">
          {onReconsultar && (
            <Button
              size="sm"
              variant="outline"
              disabled={cargandoReconsulta}
              onClick={onReconsultar}
            >
              <RefreshCw
                className={`mr-1.5 h-3 w-3 ${cargandoReconsulta ? "animate-spin" : ""}`}
                aria-hidden="true"
              />
              Actualizar SAT en vivo
            </Button>
          )}
          <button
            type="button"
            aria-label="Cerrar verificación SAT"
            onClick={onCerrar}
            className="rounded p-1 text-on-surface-variant hover:bg-surface-container hover:text-on-surface"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      <dl className="mt-3 grid gap-2.5 border-t border-outline-variant/60 pt-2.5 sm:grid-cols-3">
        <div>
          <dt className="font-label-xs uppercase tracking-wider text-on-surface-variant">
            Validación de RFC (SAT)
          </dt>
          <dd className="mt-0.5 font-label-xs text-on-surface">{verificacion.detalleEstructura}</dd>
        </div>

        <div>
          <dt className="font-label-xs uppercase tracking-wider text-on-surface-variant">
            Estatus Art. 69-B SAT
          </dt>
          <dd className="mt-0.5 font-label-xs text-on-surface">
            <span className="font-semibold">{verificacion.estatus69b.etiqueta}</span>
            {(verificacion.estatus69b.fechaPublicacion || verificacion.estatus69b.oficio) && (
              <span className="block tabular-nums text-on-surface-variant">
                {[
                  verificacion.estatus69b.fechaPublicacion
                    ? `Pub. ${verificacion.estatus69b.fechaPublicacion}`
                    : null,
                  verificacion.estatus69b.oficio ? `Of. ${verificacion.estatus69b.oficio}` : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            )}
          </dd>
        </div>

        <div>
          <dt className="font-label-xs uppercase tracking-wider text-on-surface-variant">
            {verificacion.cfdiSat ? "ConsultaCFDI (SAT SOAP)" : "Fuente y vigencia"}
          </dt>
          <dd className="mt-0.5 font-label-xs text-on-surface">
            {verificacion.cfdiSat ? (
              <>
                <span className="font-semibold">
                  {verificacion.cfdiSat.estado}
                  {verificacion.cfdiSat.validacionEfos
                    ? ` · EFOS ${verificacion.cfdiSat.validacionEfos}`
                    : ""}
                </span>
                <span className="block font-mono text-[11px] text-on-surface-variant">
                  {verificacion.cfdiSat.uuid}
                </span>
              </>
            ) : (
              <>
                <span>{etiquetaFuenteSat(verificacion.fuente)}</span>
                <span className="block tabular-nums text-on-surface-variant">
                  {verificacion.fechaActualizacionSat
                    ? `Padrón SAT al ${verificacion.fechaActualizacionSat}`
                    : `Consultado ${verificacion.verificadoEn.slice(0, 16).replace("T", " ")}`}
                </span>
              </>
            )}
          </dd>
        </div>
      </dl>
    </div>
  );
}

interface UltimaEjecucion {
  detalles: ResultadoCobroPpdItem[];
  resumen: Pick<
    ResultadoConfirmacionMasivaPpd,
    "confirmados" | "omitidos" | "fallidos" | "polizasPropuestas"
  >;
  ejecutadoEn: string;
}

export function ConfirmacionMasivaCobrosPpdPanel({
  organizationId,
  legalEntityId,
  empresaNombre,
  empresaRfc,
  cuentasPoliza,
  onConfirmed,
  refreshTrigger = 0,
}: {
  organizationId: string;
  legalEntityId: string;
  empresaNombre?: string | undefined;
  empresaRfc?: string | undefined;
  cuentasPoliza?: {
    bancoAccountId?: string | null;
    clienteAccountId?: string | null;
    anticipoAccountId?: string | null;
  };
  onConfirmed?: () => void | Promise<void>;
  refreshTrigger?: number;
}) {
  const [resumen, setResumen] = useState<ResumenLoteCobrosPpd | null>(null);
  const [cargando, setCargando] = useState(true);
  const [confirmando, setConfirmando] = useState(false);
  const [exportandoPdf, setExportandoPdf] = useState(false);
  const [verificandoLoteSat, setVerificandoLoteSat] = useState(false);
  const [verificandoCobroId, setVerificandoCobroId] = useState<string | null>(null);
  const [verificacionesSat, setVerificacionesSat] = useState<
    Record<string, VerificacionSatContribuyente>
  >({});
  const [metadataSat, setMetadataSat] = useState<RespuestaVerificacionSat["metadata"] | null>(null);
  const [detalleSatCobroId, setDetalleSatCobroId] = useState<string | null>(null);

  const [rfcConsultaDirecta, setRfcConsultaDirecta] = useState("");
  const [consultandoRfcDirecto, setConsultandoRfcDirecto] = useState(false);
  const [resultadoRfcDirecto, setResultadoRfcDirecto] =
    useState<VerificacionSatContribuyente | null>(null);

  const [programadorAbierto, setProgramadorAbierto] = useState(false);
  const [estadoProgramador, setEstadoProgramador] = useState<EstadoProgramador69b | null>(null);
  const [habilitadoProg, setHabilitadoProg] = useState(false);
  const [intervaloProg, setIntervaloProg] = useState<IntervaloProgramadorHoras>(24);
  const [forzarDescargaProg, setForzarDescargaProg] = useState(false);
  const [guardandoProg, setGuardandoProg] = useState(false);
  const [ejecutandoProg, setEjecutandoProg] = useState(false);

  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [vista, setVista] = useState<VistaFiltro>("todos");
  const [busqueda, setBusqueda] = useState("");
  const [autorizarSinBanco, setAutorizarSinBanco] = useState(false);
  const [seleccionIds, setSeleccionIds] = useState<Set<string>>(new Set());
  const [ultimaEjecucion, setUltimaEjecucion] = useState<UltimaEjecucion | null>(null);

  const recargar = useCallback(async () => {
    if (!organizationId || !legalEntityId) return;
    setCargando(true);
    setError(null);
    try {
      const data = await cargarCobrosPpdSinRep({
        organizationId,
        legalEntityId,
      });
      setResumen(data);
      const preseleccion = new Set(data.elegiblesConBanco.map((e) => e.cobro.id));
      setSeleccionIds(preseleccion);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "No se pudieron cargar los cobros PPD sin REP.",
      );
    } finally {
      setCargando(false);
    }
  }, [organizationId, legalEntityId]);

  useEffect(() => {
    void recargar();
  }, [recargar, refreshTrigger]);

  const cargarEstadoProgramador = useCallback(async () => {
    if (!organizationId || !legalEntityId) return;
    try {
      const estado = await obtenerEstadoProgramador69b({ organizationId, legalEntityId });
      setEstadoProgramador(estado);
      setHabilitadoProg(estado.configuracion.habilitado);
      setIntervaloProg(estado.configuracion.intervaloHoras);
      setForzarDescargaProg(estado.configuracion.forzarDescargaSat);
    } catch {
      // Silencioso en carga inicial cuando el endpoint no está disponible en vistas previas.
    }
  }, [organizationId, legalEntityId]);

  useEffect(() => {
    void cargarEstadoProgramador();
  }, [cargarEstadoProgramador]);

  const esSeleccionable = useCallback(
    (item: CobroPpdEvaluado) =>
      autorizarSinBanco ? item.elegibleConExcepcionBanco : item.elegible,
    [autorizarSinBanco],
  );

  // Cuando cambia el toggle de excepción sin banco, sincroniza selección segura.
  useEffect(() => {
    if (!resumen) return;
    setSeleccionIds((prev) => {
      const siguiente = new Set<string>();
      for (const item of resumen.todos) {
        if (esSeleccionable(item) && (prev.has(item.cobro.id) || item.elegible)) {
          siguiente.add(item.cobro.id);
        }
      }
      return siguiente;
    });
  }, [autorizarSinBanco, resumen, esSeleccionable]);

  const filasVisibles = useMemo(() => {
    if (!resumen) return [];
    const texto = busqueda.trim().toUpperCase();
    return resumen.todos.filter((item) => {
      if (vista === "elegibles" && !esSeleccionable(item)) return false;
      if (vista === "bloqueados" && !item.bloqueadoFiscal) return false;
      if (vista === "efectivo_2000" && !item.bloqueadoEfectivo) return false;
      if (vista === "lista_69b" && !item.bloqueado69b) return false;
      if (texto) {
        const hay = [
          item.cobro.collectionNumber,
          item.cobro.customerRfc,
          item.cobro.customerName,
          item.cobro.reference ?? "",
          item.estatus69b.etiqueta,
        ].some((v) => v.toUpperCase().includes(texto));
        if (!hay) return false;
      }
      return true;
    });
  }, [resumen, vista, busqueda, esSeleccionable]);

  const elegiblesDisponibles = useMemo(
    () => (resumen ? resumen.todos.filter(esSeleccionable) : []),
    [resumen, esSeleccionable],
  );

  const seleccionados = useMemo(
    () => elegiblesDisponibles.filter((item) => seleccionIds.has(item.cobro.id)),
    [elegiblesDisponibles, seleccionIds],
  );

  const montoSeleccionadoCents = useMemo(
    () => seleccionados.reduce((acc, item) => acc + item.cobro.amountCents, 0),
    [seleccionados],
  );

  const alternarUno = (item: CobroPpdEvaluado) => {
    if (!esSeleccionable(item)) return;
    setSeleccionIds((prev) => {
      const next = new Set(prev);
      if (next.has(item.cobro.id)) next.delete(item.cobro.id);
      else next.add(item.cobro.id);
      return next;
    });
  };

  const seleccionarTodosElegibles = () => {
    setSeleccionIds(new Set(elegiblesDisponibles.map((e) => e.cobro.id)));
  };

  const limpiarSeleccion = () => {
    setSeleccionIds(new Set());
  };

  const registrarResultadosSat = (resp: RespuestaVerificacionSat) => {
    setMetadataSat(resp.metadata);
    setVerificacionesSat((prev) => {
      const copia = { ...prev };
      for (const r of resp.resultados) {
        if (r.collectionId) copia[r.collectionId] = r;
        if (r.rfc) copia[r.rfc.toUpperCase()] = r;
      }
      return copia;
    });
    setResumen((prev) => (prev ? aplicarVerificacionSatALote(prev, resp.resultados) : prev));
  };

  const manejarVerificarLoteSat = async (forzarActualizacion = false) => {
    if (!resumen || resumen.todos.length === 0) return;
    setError(null);
    setVerificandoLoteSat(true);
    try {
      const objetivos = (filasVisibles.length > 0 ? filasVisibles : resumen.todos).slice(0, 25);
      const resp = await verificarContribuyentesEnSat({
        organizationId,
        legalEntityId,
        forzarActualizacion,
        contribuyentes: objetivos.map((item) => ({
          rfc: item.cobro.customerRfc,
          collectionId: item.cobro.id,
          nombre: item.cobro.customerName,
        })),
      });
      registrarResultadosSat(resp);
      const bloqueadosSat = resp.resultados.filter(
        (r) => r.semaforoFiscal === "bloqueado" || r.semaforoFiscal === "precaucion",
      ).length;
      setAviso(
        `Verificación SAT completada para ${resp.resultados.length} contribuyente(s) (${etiquetaFuenteSat(resp.metadata.fuentePrincipal)})${
          bloqueadosSat > 0 ? ` · ${bloqueadosSat} con alerta fiscal` : " · sin hallazgos 69-B"
        }.`,
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "No se pudo completar la verificación contra el API del SAT.",
      );
    } finally {
      setVerificandoLoteSat(false);
    }
  };

  const manejarVerificarUnoSat = async (item: CobroPpdEvaluado, forzarActualizacion = false) => {
    setError(null);
    setVerificandoCobroId(item.cobro.id);
    try {
      const resp = await verificarContribuyentesEnSat({
        organizationId,
        legalEntityId,
        forzarActualizacion,
        contribuyentes: [
          {
            rfc: item.cobro.customerRfc,
            collectionId: item.cobro.id,
            nombre: item.cobro.customerName,
          },
        ],
      });
      registrarResultadosSat(resp);
      setDetalleSatCobroId(item.cobro.id);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : `No se pudo verificar el RFC ${item.cobro.customerRfc} en el SAT.`,
      );
    } finally {
      setVerificandoCobroId(null);
    }
  };

  const manejarConsultaRfcDirecta = async (forzarActualizacion = false) => {
    const rfcLimpio = rfcConsultaDirecta.trim().toUpperCase();
    if (!rfcLimpio) return;
    setError(null);
    setConsultandoRfcDirecto(true);
    try {
      const resp = await verificarContribuyentesEnSat({
        organizationId,
        legalEntityId,
        forzarActualizacion,
        contribuyentes: [{ rfc: rfcLimpio }],
      });
      registrarResultadosSat(resp);
      setResultadoRfcDirecto(resp.resultados[0] ?? null);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "No se pudo consultar el RFC en el API del SAT.",
      );
    } finally {
      setConsultandoRfcDirecto(false);
    }
  };

  const clientesFallbackProgramador = useMemo(() => {
    if (!resumen) return [];
    const vistos = new Set<string>();
    const lista: Array<{ rfc: string; nombre: string }> = [];
    for (const item of resumen.todos) {
      const rfc = item.cobro.customerRfc.trim().toUpperCase();
      if (!rfc || vistos.has(rfc)) continue;
      vistos.add(rfc);
      lista.push({ rfc, nombre: item.cobro.customerName });
    }
    return lista;
  }, [resumen]);

  const aplicarResultadoProgramadorALote = (estado: EstadoProgramador69b) => {
    const evaluados = estado.ultimoResumen?.clientesEvaluados ?? [];
    if (evaluados.length === 0) return;
    const porRfc = new Map(evaluados.map((e) => [e.rfc.toUpperCase(), e.estado69b]));
    setResumen((prev) => {
      if (!prev) return prev;
      const actualizados = prev.todos.map((item) => {
        const estado69b = porRfc.get(item.cobro.customerRfc.trim().toUpperCase());
        return estado69b ? { ...item.cobro, estado69b } : item.cobro;
      });
      return evaluarLoteCobrosPpdSinRep(actualizados);
    });
  };

  const manejarGuardarProgramador = async () => {
    setError(null);
    setGuardandoProg(true);
    try {
      const estado = await configurarProgramador69b({
        organizationId,
        legalEntityId,
        habilitado: habilitadoProg,
        intervaloHoras: intervaloProg,
        forzarDescargaSat: forzarDescargaProg,
        clientesFallback: clientesFallbackProgramador,
      });
      setEstadoProgramador(estado);
      setAviso(
        estado.configuracion.habilitado
          ? `Programador 69-B activado (${etiquetaIntervalo69b(estado.configuracion.intervaloHoras)}) para clientes activos.`
          : "Programador automático Art. 69-B pausado.",
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "No se pudo guardar la programación 69-B del SAT.",
      );
    } finally {
      setGuardandoProg(false);
    }
  };

  const manejarEjecutarProgramadorAhora = async () => {
    setError(null);
    setEjecutandoProg(true);
    try {
      const estado = await ejecutarVerificacionProgramada69b({
        organizationId,
        legalEntityId,
        forzarDescargaSat: forzarDescargaProg,
        clientesFallback: clientesFallbackProgramador,
      });
      setEstadoProgramador(estado);
      aplicarResultadoProgramadorALote(estado);
      const ult = estado.ultimoResumen;
      if (ult) {
        setAviso(
          `Barrido 69-B completado para ${ult.totalClientesEvaluados} cliente(s) activo(s): ${ult.definitivos} definitivo(s), ${ult.presuntos} presunto(s).`,
        );
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "No se pudo ejecutar la verificación automática 69-B.",
      );
    } finally {
      setEjecutandoProg(false);
    }
  };

  const construirPayloadExportacion = (usarResultadosLote: boolean) => {
    if (usarResultadosLote && ultimaEjecucion && ultimaEjecucion.detalles.length > 0) {
      return {
        items: ultimaEjecucion.detalles,
        empresaNombre,
        empresaRfc,
        filtroAplicado: "Resultados de confirmación masiva",
        resumenEjecucion: ultimaEjecucion.resumen,
        verificacionesSat,
        generadoEn: ultimaEjecucion.ejecutadoEn,
      };
    }
    return {
      items: itemsExportacionDesdeEvaluados(filasVisibles),
      empresaNombre,
      empresaRfc,
      filtroAplicado: ETIQUETAS_VISTA[vista],
      verificacionesSat,
      generadoEn: new Date().toISOString(),
    };
  };

  const manejarExportarCsv = (usarResultadosLote = false) => {
    setError(null);
    const usarLote = usarResultadosLote || (filasVisibles.length === 0 && Boolean(ultimaEjecucion));
    const payload = construirPayloadExportacion(usarLote);
    if (payload.items.length === 0) return;
    descargarCsvCobrosPpd(payload);
  };

  const manejarExportarPdf = async (usarResultadosLote = false) => {
    setError(null);
    const usarLote = usarResultadosLote || (filasVisibles.length === 0 && Boolean(ultimaEjecucion));
    const payload = construirPayloadExportacion(usarLote);
    if (payload.items.length === 0) return;
    setExportandoPdf(true);
    try {
      await descargarPdfDocumentoCobrosPpd(payload);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "No se pudo generar el documento PDF de cobros PPD.",
      );
    } finally {
      setExportandoPdf(false);
    }
  };

  const ejecutarConfirmacionMasiva = async () => {
    if (seleccionados.length === 0) return;
    setConfirmando(true);
    setError(null);
    setAviso(null);
    try {
      const res = await confirmarCobrosPpdMasivo({
        items: seleccionados,
        organizationId,
        legalEntityId,
        autorizarSinBanco,
        ...(cuentasPoliza ? { cuentasPoliza } : {}),
      });
      setUltimaEjecucion({
        detalles: res.detalles,
        resumen: {
          confirmados: res.confirmados,
          omitidos: res.omitidos,
          fallidos: res.fallidos,
          polizasPropuestas: res.polizasPropuestas,
        },
        ejecutadoEn: new Date().toISOString(),
      });
      const partes = [`${res.confirmados} cobro(s) PPD sin REP confirmado(s)`];
      if (res.polizasPropuestas > 0) {
        partes.push(`${res.polizasPropuestas} póliza(s) propuesta(s)`);
      }
      if (res.omitidos > 0) {
        partes.push(`${res.omitidos} omitido(s) por filtros automáticos`);
      }
      if (res.fallidos > 0) {
        partes.push(`${res.fallidos} con error`);
      }
      setAviso(partes.join(" · ") + ".");
      if (res.errores.length > 0) {
        setError(res.errores.map((e) => `${e.collectionNumber}: ${e.error}`).join(" | "));
      }
      await recargar();
      if (onConfirmed) await onConfirmed();
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo completar la confirmación masiva.");
    } finally {
      setConfirmando(false);
    }
  };

  const totalCola = resumen?.todos.length ?? 0;
  const totalBloqueadosFiscales = resumen
    ? resumen.todos.filter((t) => t.bloqueadoFiscal).length
    : 0;
  const hayDatosExportables = filasVisibles.length > 0 || Boolean(ultimaEjecucion);

  return (
    <Panel>
      <PanelHeader
        title="Confirmación masiva de cobros PPD sin REP"
        description="Valida en lote efectivo mayor a $2,000.00 MXN (Art. 27 LISR), estatus Art. 69-B del SAT y verificación interactiva vía API del SAT."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant={estadoProgramador?.configuracion.habilitado ? "secondary" : "outline"}
              onClick={() => setProgramadorAbierto((prev) => !prev)}
            >
              <CalendarClock className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
              {estadoProgramador?.configuracion.habilitado
                ? `Auto 69-B (${estadoProgramador.configuracion.intervaloHoras} h)`
                : "Programador 69-B"}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={cargando || confirmando || verificandoLoteSat || totalCola === 0}
              onClick={() => void manejarVerificarLoteSat(false)}
            >
              {verificandoLoteSat ? (
                <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Globe className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
              )}
              Verificar en API SAT
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={cargando || !hayDatosExportables}
              onClick={() => manejarExportarCsv(false)}
            >
              <Download className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
              Exportar CSV
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={cargando || exportandoPdf || !hayDatosExportables}
              onClick={() => void manejarExportarPdf(false)}
            >
              {exportandoPdf ? (
                <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <FileText className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
              )}
              Documento PDF
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={cargando || confirmando}
              onClick={() => void recargar()}
            >
              <RefreshCw
                className={`mr-1.5 h-3.5 w-3.5 ${cargando ? "animate-spin" : ""}`}
                aria-hidden="true"
              />
              Revalidar filtros
            </Button>
            <Button
              size="sm"
              variant="primary"
              disabled={cargando || confirmando || seleccionados.length === 0}
              onClick={() => void ejecutarConfirmacionMasiva()}
            >
              {confirmando ? (
                <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <CheckCheck className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
              )}
              Confirmar {seleccionados.length} cobro(s)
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
            {ultimaEjecucion && ultimaEjecucion.detalles.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <Button size="sm" variant="outline" onClick={() => manejarExportarCsv(true)}>
                  <Download className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                  Exportar resultados CSV
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={exportandoPdf}
                  onClick={() => void manejarExportarPdf(true)}
                >
                  <FileText className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                  Dictamen PDF del lote
                </Button>
                <button
                  type="button"
                  aria-label="Cerrar resumen de ejecución"
                  onClick={() => {
                    setAviso(null);
                    setUltimaEjecucion(null);
                  }}
                  className="rounded p-1 text-on-surface-variant hover:bg-surface-container hover:text-on-surface"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            )}
          </div>
        )}

        {programadorAbierto && (
          <section
            aria-label="Programador automático Art. 69-B SAT"
            className="space-y-3 rounded-xl border border-outline-variant bg-surface-container-lowest p-4"
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="space-y-0.5">
                <div className="flex items-center gap-2">
                  <CalendarClock className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                  <h3 className="font-label-sm font-semibold text-on-surface">
                    Programador automático Art. 69-B SAT (clientes activos)
                  </h3>
                  <span
                    className={`rounded border px-1.5 py-0.5 font-label-xs font-semibold ${
                      estadoProgramador?.configuracion.habilitado
                        ? "border-success/40 bg-success-container/20 text-success"
                        : "border-outline-variant bg-surface-container text-on-surface-variant"
                    }`}
                  >
                    {estadoProgramador?.configuracion.habilitado ? "Activo" : "Pausado"}
                  </span>
                </div>
                <p className="font-label-xs text-on-surface-variant">
                  Evalúa en segundo plano el padrón de clientes activos, cobros PPD y CFDIs emitidos
                  vigentes contra la lista 69-B del SAT.
                </p>
              </div>

              <button
                type="button"
                aria-label="Cerrar programador 69-B"
                onClick={() => setProgramadorAbierto(false)}
                className="rounded p-1 text-on-surface-variant hover:bg-surface-container hover:text-on-surface"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-3 border-t border-outline-variant/60 pt-3">
              <label className="flex cursor-pointer items-center gap-2 font-body-sm text-on-surface">
                <input
                  type="checkbox"
                  checked={habilitadoProg}
                  onChange={(e) => setHabilitadoProg(e.target.checked)}
                />
                <span>Activar verificación automática</span>
              </label>

              <label className="flex items-center gap-2 font-label-xs text-on-surface-variant">
                <span>Frecuencia</span>
                <select
                  aria-label="Frecuencia de verificación 69-B"
                  value={intervaloProg}
                  onChange={(e) =>
                    setIntervaloProg(Number(e.target.value) as IntervaloProgramadorHoras)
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
                  checked={forzarDescargaProg}
                  onChange={(e) => setForzarDescargaProg(e.target.checked)}
                />
                <span>Forzar descarga fresca del SAT</span>
              </label>

              <div className="ml-auto flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={guardandoProg || ejecutandoProg}
                  onClick={() => void manejarGuardarProgramador()}
                >
                  {guardandoProg && (
                    <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  )}
                  Guardar programación
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="primary"
                  disabled={ejecutandoProg || guardandoProg}
                  onClick={() => void manejarEjecutarProgramadorAhora()}
                >
                  {ejecutandoProg ? (
                    <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Play className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  Ejecutar verificación ahora
                </Button>
              </div>
            </div>

            {estadoProgramador && (
              <div className="space-y-3 border-t border-outline-variant/60 pt-3">
                <div className="flex flex-wrap items-center gap-4 font-label-xs tabular-nums text-on-surface-variant">
                  <span className="inline-flex items-center gap-1">
                    <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                    Última ejecución:{" "}
                    <strong className="text-on-surface">
                      {estadoProgramador.ultimaEjecucionEn
                        ? estadoProgramador.ultimaEjecucionEn.slice(0, 16).replace("T", " ")
                        : "Sin ejecuciones aún"}
                    </strong>
                  </span>
                  <span>
                    Próxima ejecución:{" "}
                    <strong className="text-on-surface">
                      {estadoProgramador.proximaEjecucionEn
                        ? estadoProgramador.proximaEjecucionEn.slice(0, 16).replace("T", " ")
                        : "En pausa"}
                    </strong>
                  </span>
                </div>

                {estadoProgramador.ultimoResumen && (
                  <>
                    <div className="grid gap-2.5 sm:grid-cols-4">
                      <div className="rounded-lg border border-outline-variant bg-surface-container-low/40 p-2.5">
                        <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
                          Clientes activos evaluados
                        </p>
                        <p className="mt-0.5 font-headline-sm font-semibold tabular-nums text-on-surface">
                          {estadoProgramador.ultimoResumen.totalClientesEvaluados}
                        </p>
                      </div>
                      <div className="rounded-lg border border-outline-variant bg-surface-container-low/40 p-2.5">
                        <p className="font-label-xs uppercase tracking-wider text-success">
                          Sin antecedentes
                        </p>
                        <p className="mt-0.5 font-headline-sm font-semibold tabular-nums text-on-surface">
                          {estadoProgramador.ultimoResumen.limpios}
                        </p>
                      </div>
                      <div className="rounded-lg border border-outline-variant bg-surface-container-low/40 p-2.5">
                        <p className="font-label-xs uppercase tracking-wider text-error">
                          Definitivos 69-B
                        </p>
                        <p className="mt-0.5 font-headline-sm font-semibold tabular-nums text-on-surface">
                          {estadoProgramador.ultimoResumen.definitivos}
                        </p>
                      </div>
                      <div className="rounded-lg border border-outline-variant bg-surface-container-low/40 p-2.5">
                        <p className="font-label-xs uppercase tracking-wider text-warning">
                          Presuntos 69-B
                        </p>
                        <p className="mt-0.5 font-headline-sm font-semibold tabular-nums text-on-surface">
                          {estadoProgramador.ultimoResumen.presuntos}
                        </p>
                      </div>
                    </div>

                    {estadoProgramador.ultimoResumen.clientesConRiesgo.length > 0 && (
                      <div className="rounded-lg border border-error/30 bg-error-container/15 p-3">
                        <p className="font-label-xs font-semibold text-error">
                          Clientes activos detectados en lista Art. 69-B SAT
                        </p>
                        <ul className="mt-1.5 space-y-1">
                          {estadoProgramador.ultimoResumen.clientesConRiesgo.map((cliente) => (
                            <li
                              key={cliente.rfc}
                              className="flex flex-wrap items-center justify-between gap-2 font-label-xs text-on-surface"
                            >
                              <span>
                                <strong className="font-mono">{cliente.rfc}</strong> ·{" "}
                                {cliente.nombre}
                              </span>
                              <span
                                className={
                                  cliente.estatus69b.codigo === "definitivo"
                                    ? "font-semibold text-error"
                                    : "font-semibold text-warning"
                                }
                              >
                                {cliente.estatus69b.etiqueta}
                                {cliente.estatus69b.oficio
                                  ? ` · Of. ${cliente.estatus69b.oficio}`
                                  : ""}
                              </span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </>
                )}

                {estadoProgramador.historial.length > 0 && (
                  <div className="space-y-1.5">
                    <p className="font-label-xs font-semibold uppercase tracking-wider text-on-surface-variant">
                      Historial reciente de barridos automáticos
                    </p>
                    <ul className="divide-y divide-outline-variant/60 rounded-lg border border-outline-variant">
                      {estadoProgramador.historial.slice(0, 5).map((h) => (
                        <li
                          key={h.id}
                          className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 font-label-xs tabular-nums"
                        >
                          <span className="text-on-surface">
                            {h.ejecutadoEn.slice(0, 16).replace("T", " ")} ·{" "}
                            {etiquetaOrigenEjecucion(h.origen)}
                          </span>
                          <span className="text-on-surface-variant">
                            {h.totalClientesEvaluados} clientes · {h.definitivos} def. ·{" "}
                            {h.presuntos} pres. · {etiquetaFuenteSat(h.fuenteListado)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}
          </section>
        )}

        {/* Consulta interactiva directa de RFC contra el API del SAT */}
        <div className="rounded-xl border border-outline-variant bg-surface-container-low/40 p-3">
          <form
            className="flex flex-wrap items-center justify-between gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void manejarConsultaRfcDirecta(false);
            }}
          >
            <div className="flex items-center gap-2">
              <Globe className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
              <span className="font-label-xs font-semibold uppercase tracking-wider text-on-surface">
                Consulta directa en API del SAT
              </span>
              {metadataSat && (
                <span className="font-label-xs tabular-nums text-on-surface-variant">
                  · {etiquetaFuenteSat(metadataSat.fuentePrincipal)}
                  {metadataSat.fechaActualizacionSat
                    ? ` (Padrón 69-B al ${metadataSat.fechaActualizacionSat})`
                    : ""}
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search
                  className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-on-surface-variant"
                  aria-hidden="true"
                />
                <input
                  type="text"
                  value={rfcConsultaDirecta}
                  onChange={(e) => setRfcConsultaDirecta(e.target.value.toUpperCase())}
                  placeholder="Consultar RFC en SAT (ej. EFOS010101AAA)"
                  aria-label="Consultar RFC en API SAT"
                  maxLength={13}
                  className="h-8 w-64 rounded-lg border border-outline-variant bg-surface-container-lowest pl-8 pr-2.5 font-mono text-xs uppercase text-on-surface placeholder:font-sans placeholder:normal-case placeholder:text-on-surface-variant/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                />
              </div>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={consultandoRfcDirecto || !rfcConsultaDirecta.trim()}
                onClick={() => void manejarConsultaRfcDirecta(false)}
              >
                {consultandoRfcDirecto ? (
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <ShieldCheck className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                )}
                Consultar SAT
              </Button>
            </div>
          </form>

          {metadataSat?.advertencia && (
            <p className="mt-2 font-label-xs text-warning">{metadataSat.advertencia}</p>
          )}

          {resultadoRfcDirecto && (
            <div className="mt-3">
              <DetalleVerificacionSatPanel
                verificacion={resultadoRfcDirecto}
                cargandoReconsulta={consultandoRfcDirecto}
                onReconsultar={() => void manejarConsultaRfcDirecta(true)}
                onCerrar={() => setResultadoRfcDirecto(null)}
              />
            </div>
          )}
        </div>

        {cargando ? (
          <div
            className="flex items-center gap-2 py-4 font-body-sm text-on-surface-variant"
            role="status"
          >
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            <span>Validando cobros PPD sin REP contra efectivo &gt; $2,000 y listas 69-B SAT…</span>
          </div>
        ) : !resumen || totalCola === 0 ? (
          <div className="flex items-center gap-2.5 rounded-xl border border-outline-variant bg-surface-container-lowest px-4 py-3 font-body-sm text-on-surface-variant">
            <ShieldCheck className="h-4 w-4 shrink-0 text-success" aria-hidden="true" />
            <span>
              No hay cobros PPD en borrador sin REP pendientes de confirmar en esta entidad.
            </span>
          </div>
        ) : (
          <>
            {/* Resumen ejecutivo de filtros automáticos */}
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-xl border border-outline-variant border-l-2 border-l-success bg-surface-container-lowest p-3.5">
                <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
                  Elegibles sin bloqueo
                </p>
                <p className="mt-1 font-headline-sm font-semibold tabular-nums text-on-surface">
                  {elegiblesDisponibles.length}
                </p>
                <p className="font-label-xs tabular-nums text-on-surface-variant">
                  {dineroCents(elegiblesDisponibles.reduce((a, b) => a + b.cobro.amountCents, 0))}
                </p>
              </div>

              <div className="rounded-xl border border-outline-variant border-l-2 border-l-warning bg-surface-container-lowest p-3.5">
                <div className="flex items-center gap-1.5 font-label-xs uppercase tracking-wider text-warning">
                  <Banknote className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Efectivo &gt; $2,000</span>
                </div>
                <p className="mt-1 font-headline-sm font-semibold tabular-nums text-on-surface">
                  {resumen.bloqueadosEfectivo.length}
                </p>
                <p className="font-label-xs text-on-surface-variant">Art. 27 fracc. III LISR</p>
              </div>

              <div className="rounded-xl border border-outline-variant border-l-2 border-l-error bg-surface-container-lowest p-3.5">
                <div className="flex items-center gap-1.5 font-label-xs uppercase tracking-wider text-error">
                  <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Lista negra 69-B SAT</span>
                </div>
                <p className="mt-1 font-headline-sm font-semibold tabular-nums text-on-surface">
                  {resumen.bloqueados69b.length}
                </p>
                <p className="font-label-xs text-on-surface-variant">
                  Definitivos / presuntos bloqueados
                </p>
              </div>

              <div className="rounded-xl border border-outline-variant bg-surface-container-lowest p-3.5">
                <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
                  Sin respaldo bancario
                </p>
                <p className="mt-1 font-headline-sm font-semibold tabular-nums text-on-surface">
                  {resumen.requierenExcepcionBanco.length}
                </p>
                <label className="mt-1 flex cursor-pointer items-center gap-1.5 font-label-xs text-on-surface">
                  <input
                    type="checkbox"
                    checked={autorizarSinBanco}
                    onChange={(e) => setAutorizarSinBanco(e.target.checked)}
                  />
                  <span>Autorizar excepción sin banco</span>
                </label>
              </div>
            </div>

            {/* Controles de filtro automático + búsqueda */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filtros automáticos">
                {(
                  [
                    ["todos", `Todos (${totalCola})`],
                    ["elegibles", `Elegibles (${elegiblesDisponibles.length})`],
                    ["bloqueados", `Bloqueados (${totalBloqueadosFiscales})`],
                    ["efectivo_2000", `Efectivo > $2,000 (${resumen.bloqueadosEfectivo.length})`],
                    ["lista_69b", `69-B SAT (${resumen.bloqueados69b.length})`],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setVista(id)}
                    className={`rounded-lg border px-2.5 py-1 font-label-xs font-semibold transition-colors ${
                      vista === id
                        ? "border-primary bg-primary text-on-primary"
                        : "border-outline-variant bg-surface-container-lowest text-on-surface-variant hover:text-on-surface"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="search"
                  value={busqueda}
                  onChange={(e) => setBusqueda(e.target.value)}
                  placeholder="Buscar RFC, cliente o cobro…"
                  aria-label="Buscar cobros PPD sin REP"
                  className="h-8 rounded-lg border border-outline-variant bg-surface-container-lowest px-2.5 font-body-sm text-on-surface placeholder:text-on-surface-variant/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                />
                <Button
                  size="sm"
                  variant="outline"
                  disabled={elegiblesDisponibles.length === 0 || confirmando}
                  onClick={seleccionarTodosElegibles}
                >
                  Seleccionar elegibles
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={seleccionados.length === 0 || confirmando}
                  onClick={limpiarSeleccion}
                >
                  Limpiar
                </Button>
              </div>
            </div>

            {/* Tabla */}
            <div className="overflow-x-auto rounded-xl border border-outline-variant bg-surface-container-lowest">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-10">Sel.</TableHead>
                    <TableHead>Cobro PPD</TableHead>
                    <TableHead>Cliente / RFC</TableHead>
                    <TableHead>Forma pago</TableHead>
                    <TableHead className="text-right">Importe</TableHead>
                    <TableHead>Estatus Art. 69-B SAT</TableHead>
                    <TableHead>Validación ($2,000 · Banco)</TableHead>
                    <TableHead>Acción</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filasVisibles.map((item) => {
                    const { cobro } = item;
                    const permitido = esSeleccionable(item);
                    const marcado = permitido && seleccionIds.has(cobro.id);
                    const verSat =
                      verificacionesSat[cobro.id] ??
                      verificacionesSat[cobro.customerRfc.trim().toUpperCase()];
                    const detalleAbierto = detalleSatCobroId === cobro.id && Boolean(verSat);
                    const verificandoFila = verificandoCobroId === cobro.id;

                    return (
                      <Fragment key={cobro.id}>
                        <TableRow
                          className={item.bloqueadoFiscal ? "bg-error-container/10" : undefined}
                        >
                          <TableCell>
                            {permitido ? (
                              <input
                                type="checkbox"
                                checked={marcado}
                                onChange={() => alternarUno(item)}
                                aria-label={`Seleccionar cobro ${cobro.collectionNumber}`}
                                className="h-4 w-4 rounded border-outline text-primary"
                              />
                            ) : (
                              <span
                                title={item.motivosBloqueo.map((m) => m.titulo).join(" · ")}
                                aria-label={`Bloqueado ${cobro.collectionNumber}`}
                                className="inline-flex text-on-surface-variant"
                              >
                                <Lock className="h-4 w-4" aria-hidden="true" />
                              </span>
                            )}
                          </TableCell>
                          <TableCell>
                            <p className="font-label-sm font-semibold text-on-surface">
                              {cobro.collectionNumber}
                            </p>
                            <p className="font-label-xs tabular-nums text-on-surface-variant">
                              {cobro.collectionDate} · {cobro.facturasCount} factura(s) · Sin REP
                            </p>
                          </TableCell>
                          <TableCell>
                            <p className="font-body-sm font-medium text-on-surface">
                              {cobro.customerName}
                            </p>
                            <p className="font-mono text-[11px] text-on-surface-variant">
                              {cobro.customerRfc}
                            </p>
                          </TableCell>
                          <TableCell className="whitespace-nowrap font-body-sm">
                            {etiquetaFormaPago(cobro.paymentForm)}
                          </TableCell>
                          <TableCell className="whitespace-nowrap text-right font-label-sm font-semibold tabular-nums">
                            {dineroCents(cobro.amountCents, cobro.currency)}
                          </TableCell>
                          <TableCell className="min-w-[205px]">
                            <Estatus69bCelda estatus={item.estatus69b} verificacionSat={verSat} />
                          </TableCell>
                          <TableCell>
                            {item.motivosBloqueo.length === 0 ? (
                              <span className="inline-flex items-center gap-1 font-label-xs font-medium text-success">
                                <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                Aprobado para lote
                              </span>
                            ) : (
                              <ul className="space-y-1">
                                {item.motivosBloqueo.map((m) => (
                                  <li
                                    key={m.codigo}
                                    className="flex items-start gap-1.5 font-label-xs"
                                  >
                                    {m.severidad === "critico" ? (
                                      <ShieldAlert
                                        className="mt-0.5 h-3.5 w-3.5 shrink-0 text-error"
                                        aria-hidden="true"
                                      />
                                    ) : m.severidad === "advertencia" ? (
                                      <AlertTriangle
                                        className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning"
                                        aria-hidden="true"
                                      />
                                    ) : (
                                      <Lock
                                        className="mt-0.5 h-3.5 w-3.5 shrink-0 text-on-surface-variant"
                                        aria-hidden="true"
                                      />
                                    )}
                                    <span
                                      className={
                                        m.severidad === "critico"
                                          ? "font-semibold text-error"
                                          : m.severidad === "advertencia"
                                            ? "font-semibold text-warning"
                                            : "text-on-surface-variant"
                                      }
                                      title={m.fundamento}
                                    >
                                      {m.titulo}
                                    </span>
                                  </li>
                                ))}
                              </ul>
                            )}
                          </TableCell>
                          <TableCell>
                            <div className="flex flex-col items-start gap-1">
                              <button
                                type="button"
                                disabled={verificandoFila || verificandoLoteSat}
                                onClick={() => {
                                  if (verSat && !detalleAbierto) {
                                    setDetalleSatCobroId(cobro.id);
                                  } else if (detalleAbierto) {
                                    setDetalleSatCobroId(null);
                                  } else {
                                    void manejarVerificarUnoSat(item, false);
                                  }
                                }}
                                aria-label={`Verificar RFC ${cobro.customerRfc} en SAT`}
                                className="inline-flex items-center gap-1 font-label-xs font-semibold text-primary hover:underline disabled:opacity-50"
                              >
                                {verificandoFila ? (
                                  <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                                ) : (
                                  <Globe className="h-3 w-3" aria-hidden="true" />
                                )}
                                {detalleAbierto
                                  ? "Ocultar SAT"
                                  : verSat
                                    ? "Ver dictamen SAT"
                                    : "Verificar SAT"}
                              </button>
                              <Link
                                to={`/cobranza/ppd/${cobro.id}`}
                                className="font-label-xs font-medium text-on-surface-variant hover:text-primary hover:underline"
                              >
                                Ver detalle
                              </Link>
                            </div>
                          </TableCell>
                        </TableRow>
                        {detalleAbierto && verSat && (
                          <TableRow className="bg-surface-container-low/40">
                            <TableCell colSpan={8} className="p-3">
                              <DetalleVerificacionSatPanel
                                verificacion={verSat}
                                cargandoReconsulta={verificandoFila}
                                onReconsultar={() => void manejarVerificarUnoSat(item, true)}
                                onCerrar={() => setDetalleSatCobroId(null)}
                              />
                            </TableCell>
                          </TableRow>
                        )}
                      </Fragment>
                    );
                  })}
                  {filasVisibles.length === 0 && (
                    <TableRow>
                      <TableCell
                        colSpan={8}
                        className="py-6 text-center font-body-sm text-on-surface-variant"
                      >
                        Ningún cobro PPD sin REP coincide con los filtros seleccionados.
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-outline-variant pt-3 font-body-sm">
              <span className="text-on-surface-variant">
                Seleccionados:{" "}
                <strong className="tabular-nums text-on-surface">{seleccionados.length}</strong>{" "}
                cobro(s) ·{" "}
                <strong className="tabular-nums text-on-surface">
                  {dineroCents(montoSeleccionadoCents)}
                </strong>
              </span>
              <span className="font-label-xs text-on-surface-variant">
                Los bloqueos por efectivo &gt; $2,000 MXN y listas negras 69-B SAT nunca pueden
                confirmarse en lote.
              </span>
            </div>
          </>
        )}
      </div>
    </Panel>
  );
}
