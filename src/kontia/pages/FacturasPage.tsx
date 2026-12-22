// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Facturas (workbench unificado)
 * ---------------------------------------------------------------------------
 * Un solo módulo para comprobantes: tabs Todas/Emitidas/Recibidas, búsqueda,
 * filtros y tabla. Click en fila abre el modal de lectura; desde ahí se puede
 * saltar al drawer de clasificación. Reusa `cargarCfdisUnificados`.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useAuth } from "@/kontia/contexts/AuthContext";
import {
  cargarCfdisUnificados,
  type ConteosDireccionCfdi,
} from "@/kontia/services/contabilidad/capaDatosCfdi";
import type { CfdiUnificado } from "@/kontia/services/contabilidad/adaptadorCfdi";
import { Page, PageHeader } from "@/kontia/components/ui/page";
import { Panel, PanelHeader } from "@/kontia/components/ui/panel";
import { Button } from "@/kontia/components/ui/button";
import { Badge } from "@/kontia/components/ui/badge";
import {
  Table,
  TableHeader,
  TableBody,
  TableRow,
  TableHead,
  TableCell,
} from "@/kontia/components/ui/table";
import {
  AlertCircle,
  CheckCheck,
  CloudDownload,
  SlidersHorizontal,
  UploadCloud,
} from "lucide-react";
import { FacturaDetailModal } from "@/kontia/components/facturas/FacturaDetailModal";
import { FacturaDrawer } from "@/kontia/components/facturas/FacturaDrawer";
import { InvoiceImportPanel } from "@/kontia/components/facturas/InvoiceImportPanel";
import { ConfirmacionMasivaPanel } from "@/kontia/components/facturas/ConfirmacionMasivaPanel";
import {
  analizarLotesMasivosDesdeCfdis,
  confirmarGrupoMasivoEnBd,
  type GrupoSugeridoSimilar,
  type ResultadoAgrupacionMasiva,
} from "@/kontia/services/contabilidad/confirmacionMasiva";
import { obtenerConfigDeducibilidadClienteCached } from "@/kontia/services/contabilidad/reglasDeducibilidadService";

const inputCls =
  "h-9 rounded-lg border border-outline-variant bg-surface-container-lowest px-3 font-body-sm text-on-surface";
type Direccion = "all" | "issued" | "received";
type Revision = "all" | "pending" | "reviewed";
type Orden = "newest" | "oldest" | "folio";

const TIPOS_CFDI = [
  { value: "I", label: "Ingreso" },
  { value: "E", label: "Egreso" },
  { value: "T", label: "Traslado" },
  { value: "N", label: "Nómina" },
  { value: "P", label: "Pago" },
] as const;

const dinero = (n: number, moneda: string) =>
  n.toLocaleString("es-MX", {
    style: "currency",
    currency: moneda || "MXN",
    maximumFractionDigits: 2,
  });

export default function FacturasPage() {
  const { user, activeOrganization, activeLegalEntity } = useAuth();
  const [cfdis, setCfdis] = useState<CfdiUnificado[]>([]);
  const [totalServidor, setTotalServidor] = useState<number | null>(null);
  const [conteosServidor, setConteosServidor] = useState<ConteosDireccionCfdi | null>(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState("");
  // Encargo 2026-12-10: las redirecciones de /reportes/cfdi-emitidos y cfdi-recibidos
  // llegan como ?tab=emitidas|recibidas; la pagina debe respetarlo en vez de caer en Todas.
  const [searchParams] = useSearchParams();
  const tabUrl = searchParams.get("tab");
  const [direccion, setDireccion] = useState<Direccion>(
    tabUrl === "emitidas" ? "issued" : tabUrl === "recibidas" ? "received" : "all",
  );
  const [revision, setRevision] = useState<Revision>("all");
  const [moneda, setMoneda] = useState("all");
  const [orden, setOrden] = useState<Orden>("newest");
  const [tipoCfdi, setTipoCfdi] = useState("all");
  const [fechaDesde, setFechaDesde] = useState("");
  const [fechaHasta, setFechaHasta] = useState("");
  const [busqueda, setBusqueda] = useState("");
  // Retenciones PF→PM: filtro por si el CFDI declara retención de ISR o IVA.
  // No afirma «faltante»: eso requiere el motor y la naturaleza del concepto.
  const [retencion, setRetencion] = useState<"all" | "con" | "sin">("all");
  const radio = activeLegalEntity?.rfc ?? "";
  const [mostrarImportador, setMostrarImportador] = useState(
    () => searchParams.get("importar") === "1",
  );

  // Dos capas de UI: modal para leer, drawer para clasificar.
  const [detalle, setDetalle] = useState<CfdiUnificado | null>(null);
  const [clasificando, setClasificando] = useState<CfdiUnificado | null>(null);
  const [mostrarMasivo, setMostrarMasivo] = useState(false);
  const [analizandoMasivo, setAnalizandoMasivo] = useState(false);
  const [resultadoMasivo, setResultadoMasivo] = useState<ResultadoAgrupacionMasiva | null>(null);
  const [confirmandoMasivoKey, setConfirmandoMasivoKey] = useState<string | null>(null);
  const [mensajeMasivo, setMensajeMasivo] = useState("");

  const rangoFechasInvalido = Boolean(fechaDesde && fechaHasta && fechaDesde > fechaHasta);

  const recargar = useCallback(async () => {
    const org = activeOrganization?.id;
    const ent = activeLegalEntity?.id;
    if (!org || !ent) return [] as CfdiUnificado[];
    if (fechaDesde && fechaHasta && fechaDesde > fechaHasta) {
      setError("La fecha inicial no puede ser mayor que la fecha final.");
      return [] as CfdiUnificado[];
    }
    setCargando(true);
    setError("");
    try {
      const r = await cargarCfdisUnificados({
        organizationId: org,
        legalEntityId: ent,
        rfc: radio || undefined,
        desde: fechaDesde || undefined,
        hasta: fechaHasta || undefined,
        cargarTodo: true,
      });
      setCfdis(r.items);
      setTotalServidor(typeof r.total === "number" ? r.total : r.items.length);
      setConteosServidor(r.conteos ?? null);
      return r.items;
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudieron cargar los comprobantes");
      return [] as CfdiUnificado[];
    } finally {
      setCargando(false);
    }
  }, [activeOrganization?.id, activeLegalEntity?.id, radio, fechaDesde, fechaHasta]);

  useEffect(() => {
    void recargar();
  }, [recargar]);

  const analizarLotes = async (fuente = cfdis) => {
    if (fuente.length === 0) {
      setMensajeMasivo("No hay comprobantes cargados para agrupar en lote.");
      return;
    }
    setMostrarMasivo(true);
    setAnalizandoMasivo(true);
    setMensajeMasivo("");
    try {
      const configCliente =
        activeOrganization?.id && activeLegalEntity?.id
          ? await obtenerConfigDeducibilidadClienteCached(
              activeOrganization.id,
              activeLegalEntity.id,
            ).catch(() => null)
          : null;
      const res = await analizarLotesMasivosDesdeCfdis({
        cfdis: fuente,
        entityRfc: radio,
        configCliente,
      });
      setResultadoMasivo(res);
    } catch (e) {
      setMensajeMasivo(
        e instanceof Error ? e.message : "No se pudieron analizar los lotes similares",
      );
    } finally {
      setAnalizandoMasivo(false);
    }
  };

  const confirmarLoteEnBd = async (grupos: GrupoSugeridoSimilar[], key: string) => {
    const org = activeOrganization?.id;
    const ent = activeLegalEntity?.id;
    const uid = user?.id;
    if (!org || !ent || !uid) {
      setMensajeMasivo("Inicia sesión y selecciona empresa para confirmar lotes.");
      return;
    }
    const items = grupos.flatMap((g) => g.items);
    if (items.length === 0) return;
    setConfirmandoMasivoKey(key);
    setMensajeMasivo("");
    try {
      const res = await confirmarGrupoMasivoEnBd({
        items,
        organizationId: org,
        legalEntityId: ent,
        userId: uid,
      });
      const actualizados = await recargar();
      await analizarLotes(actualizados);
      setMensajeMasivo(
        `Confirmación masiva: ${res.confirmados} confirmado(s)${res.fallidos > 0 ? `, ${res.fallidos} omitido(s) por candados` : ""}${res.detalleRegla ? ` · Regla: ${res.detalleRegla}` : ""}.`,
      );
    } catch (e) {
      setMensajeMasivo(e instanceof Error ? e.message : "No se pudo confirmar el lote");
    } finally {
      setConfirmandoMasivoKey(null);
    }
  };

  const esEmitida = (c: CfdiUnificado) => c.emisor.rfc.toUpperCase() === radio.toUpperCase();
  const esRecibida = (c: CfdiUnificado) =>
    c.receptor.rfc.toUpperCase() === radio.toUpperCase() &&
    c.emisor.rfc.toUpperCase() !== radio.toUpperCase();
  const cuenta = useMemo(() => {
    if (conteosServidor) return conteosServidor;
    return {
      todas: cfdis.length,
      emitidas: cfdis.filter(esEmitida).length,
      // No se asume "recibida" para lo indeterminado: solo cuenta el receptor real.
      recibidas: cfdis.filter(esRecibida).length,
    };
  }, [conteosServidor, cfdis, radio]);

  const monedas = useMemo(() => [...new Set(cfdis.map((c) => c.moneda))].sort(), [cfdis]);

  const filtradas = useMemo(() => {
    const texto = busqueda.trim().toUpperCase();
    const lista = cfdis.filter((c) => {
      if (direccion === "issued" && !esEmitida(c)) return false;
      if (direccion === "received" && esEmitida(c)) return false;
      if (moneda !== "all" && c.moneda !== moneda) return false;
      if (tipoCfdi !== "all" && c.cfdiType !== tipoCfdi) return false;
      if (fechaDesde && (!c.fecha || c.fecha.slice(0, 10) < fechaDesde)) return false;
      if (fechaHasta && (!c.fecha || c.fecha.slice(0, 10) > fechaHasta)) return false;
      if (revision === "reviewed" && c.estadoCierre.contable !== "contabilizada") return false;
      if (revision === "pending" && c.estadoCierre.contable === "contabilizada") return false;
      const declaraRetencion = c.impuestos.retenidos.isr > 0 || c.impuestos.retenidos.iva > 0;
      if (retencion === "con" && !declaraRetencion) return false;
      if (retencion === "sin" && declaraRetencion) return false;
      if (
        texto &&
        ![
          c.uuid,
          c.emisor.rfc,
          c.receptor.rfc,
          c.emisor.nombre ?? "",
          c.receptor.nombre ?? "",
        ].some((v) => v.toUpperCase().includes(texto))
      )
        return false;
      return true;
    });
    const fecha = (c: CfdiUnificado) => c.fecha ?? "";
    return [...lista].sort((a, b) =>
      orden === "oldest"
        ? fecha(a).localeCompare(fecha(b))
        : orden === "folio"
          ? a.uuid.localeCompare(b.uuid)
          : fecha(b).localeCompare(fecha(a)),
    );
  }, [
    cfdis,
    direccion,
    moneda,
    revision,
    retencion,
    busqueda,
    orden,
    radio,
    tipoCfdi,
    fechaDesde,
    fechaHasta,
  ]);

  const periodo = useMemo(() => {
    if (fechaDesde && fechaHasta) {
      const mesDesde = fechaDesde.slice(0, 7);
      const mesHasta = fechaHasta.slice(0, 7);
      if (mesDesde === mesHasta) return mesDesde;
      return `${fechaDesde} a ${fechaHasta}`;
    }
    if (fechaDesde) return `desde ${fechaDesde}`;
    if (fechaHasta) return `hasta ${fechaHasta}`;
    const fechas = cfdis
      .map((c) => c.fecha)
      .filter(Boolean)
      .sort() as string[];
    if (fechas.length === 0) return "";
    return fechas[fechas.length - 1].slice(0, 7);
  }, [fechaDesde, fechaHasta, cfdis]);

  const TAB = [
    { value: "all" as Direccion, label: "Todas", count: cuenta.todas },
    { value: "issued" as Direccion, label: "Emitidas", count: cuenta.emitidas },
    { value: "received" as Direccion, label: "Recibidas", count: cuenta.recibidas },
  ];

  function abrirModal(c: CfdiUnificado) {
    setDetalle(c);
  }
  function saltarAClasificar(c: CfdiUnificado) {
    setDetalle(null);
    setClasificando(c);
  }

  return (
    <Page>
      <PageHeader
        eyebrow="OPERAR"
        title="Tus facturas, en orden"
        description={`${activeLegalEntity?.legal_name ?? "Empresa"} · ${radio || "RFC no configurado"}`}
        actions={
          <>
            {activeLegalEntity?.id && (
              <Link
                to={`/clientes/${activeLegalEntity.id}/configuracion?tab=deducibilidad`}
                className="inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-lg border border-outline-variant px-3 font-label-sm font-semibold text-on-surface hover:bg-surface-container-low"
              >
                <SlidersHorizontal size={15} /> Reglas fiscales
              </Link>
            )}
            <Button
              variant="secondary"
              disabled={analizandoMasivo || cfdis.length === 0}
              onClick={() => {
                if (mostrarMasivo) {
                  setMostrarMasivo(false);
                  return;
                }
                void analizarLotes();
              }}
            >
              <CheckCheck size={15} className="mr-1.5" />
              {mostrarMasivo ? "Ocultar lotes" : "Lotes similares"}
            </Button>
            <Link
              to="/contabilidad/bandeja-cfdi"
              className="inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-lg border border-outline-variant px-3 font-label-sm font-semibold text-on-surface hover:bg-surface-container-low"
            >
              <CloudDownload size={15} /> Descargar del SAT
            </Link>
            <Button variant="primary" onClick={() => setMostrarImportador((v) => !v)}>
              <UploadCloud size={15} className="mr-1.5" />
              {mostrarImportador ? "Ocultar importador" : "Cargar XML / ZIP"}
            </Button>
          </>
        }
      />

      {mensajeMasivo && (
        <p role="status" className="font-body-sm text-on-surface">
          {mensajeMasivo}
        </p>
      )}
      {mostrarMasivo && (
        <ConfirmacionMasivaPanel
          resultado={resultadoMasivo}
          cargando={analizandoMasivo}
          confirmandoKey={confirmandoMasivoKey}
          onConfirmarGrupo={(g) => void confirmarLoteEnBd([g], g.key)}
          onConfirmarTodosSimilares={() =>
            void confirmarLoteEnBd(resultadoMasivo?.gruposSimilares ?? [], "__ALL_SIMILARS__")
          }
        />
      )}

      {activeOrganization?.id &&
        activeLegalEntity?.id &&
        radio &&
        (mostrarImportador || (!cargando && cfdis.length === 0)) && (
          <InvoiceImportPanel
            key={`facturas-import:${activeOrganization.id}:${activeLegalEntity.id}:${direccion}`}
            org={activeOrganization.id}
            entity={activeLegalEntity.id}
            rfc={radio}
            direction={direccion === "all" ? "auto" : direccion}
            defaultOpen={mostrarImportador || (!cargando && cfdis.length === 0)}
            onImported={() => void recargar()}
          />
        )}
      {mostrarImportador && (!activeLegalEntity?.id || !radio) && (
        <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          Selecciona primero una empresa con RFC para subir tus archivos XML o ZIP.{" "}
          <Link to="/configuracion/empresas" className="font-semibold underline">
            Ir a Empresas y RFC
          </Link>
        </p>
      )}

      <div
        className="flex flex-wrap gap-1 border-b border-outline-variant"
        role="tablist"
        aria-label="Tipo de facturas"
      >
        {TAB.map((t) => (
          <button
            key={t.value}
            type="button"
            role="tab"
            aria-selected={direccion === t.value}
            onClick={() => setDireccion(t.value)}
            className={`inline-flex items-center gap-2 border-b-2 px-3 py-2 font-label-sm font-semibold ${direccion === t.value ? "border-primary text-primary" : "border-transparent text-on-surface-variant"}`}
          >
            {t.label}
            <span className="rounded-full bg-surface-container px-2 text-[11px]">{t.count}</span>
          </button>
        ))}
      </div>

      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5" aria-label="Filtros">
        <label className="flex flex-col gap-1 font-label-xs">
          Buscar
          <input
            className={inputCls}
            placeholder="Empresa, RFC, folio o UUID…"
            value={busqueda}
            onChange={(e) => setBusqueda(e.target.value)}
          />
        </label>
        <label className="flex flex-col gap-1 font-label-xs">
          Revisión
          <select
            className={inputCls}
            value={revision}
            onChange={(e) => setRevision(e.target.value as Revision)}
          >
            <option value="all">Todas</option>
            <option value="pending">Por revisar</option>
            <option value="reviewed">Revisadas</option>
          </select>
        </label>
        <label className="flex flex-col gap-1 font-label-xs">
          Tipo de CFDI
          <select
            className={inputCls}
            value={tipoCfdi}
            onChange={(e) => setTipoCfdi(e.target.value)}
          >
            <option value="all">Todos los tipos</option>
            {TIPOS_CFDI.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 font-label-xs">
          Moneda
          <select className={inputCls} value={moneda} onChange={(e) => setMoneda(e.target.value)}>
            <option value="all">Todas</option>
            {monedas.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 font-label-xs">
          Retención
          <select
            className={inputCls}
            value={retencion}
            onChange={(e) => setRetencion(e.target.value as "all" | "con" | "sin")}
          >
            <option value="all">Todas</option>
            <option value="con">Con retención</option>
            <option value="sin">Sin retención</option>
          </select>
        </label>
        <label className="flex flex-col gap-1 font-label-xs">
          Desde
          <input
            type="date"
            className={inputCls}
            value={fechaDesde}
            onChange={(e) => setFechaDesde(e.target.value)}
          />
        </label>
        <label className="flex flex-col gap-1 font-label-xs">
          Hasta
          <input
            type="date"
            className={inputCls}
            value={fechaHasta}
            onChange={(e) => setFechaHasta(e.target.value)}
          />
        </label>
      </div>

      {error && (
        <p role="alert" className="font-body-sm text-error">
          {error}
        </p>
      )}
      {cargando && (
        <p role="status" className="font-body-sm">
          Cargando comprobantes…
        </p>
      )}
      {!cargando && !error && !rangoFechasInvalido && (
        <p className="font-body-sm text-on-surface-variant" role="status">
          {filtradas.length} de {totalServidor ?? cfdis.length} comprobantes
          {periodo ? ` · ${periodo}` : ""}
        </p>
      )}

      <Panel>
        <PanelHeader title="Comprobantes" description="Emitidas y recibidas de la empresa activa" />
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Comprobante / empresa</TableHead>
                <TableHead>Tipo</TableHead>
                <TableHead aria-label="Hallazgos fiscales" />
                <TableHead>Fecha</TableHead>
                <TableHead className="text-right">Importe</TableHead>
                <TableHead>Revisión</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtradas.map((c) => {
                const emitida = esEmitida(c);
                const contraparte = emitida ? c.receptor : c.emisor;
                // Hallazgos ya calculados al mapear (sin consultas por fila).
                const erroresFiscales = (c.hallazgosFiscales ?? []).filter(
                  (h) => h.severity === "error",
                );
                // Retención declarada en el XML (ISR o IVA). No afirma faltante:
                // eso exige el motor y la naturaleza del concepto.
                const isrRet = c.impuestos.retenidos.isr;
                const ivaRet = c.impuestos.retenidos.iva;
                const declaraRetencion = isrRet > 0 || ivaRet > 0;
                return (
                  <TableRow
                    key={c.uuid}
                    onClick={() => abrirModal(c)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        abrirModal(c);
                      }
                    }}
                    tabIndex={0}
                    role="button"
                    className="cursor-pointer outline-none hover:bg-surface-container-lowest focus-visible:bg-surface-container-lowest"
                  >
                    <TableCell>
                      <span className="block font-semibold">
                        {contraparte.nombre ?? contraparte.rfc}
                      </span>
                      <span className="block font-mono text-[11px] text-on-surface-variant">
                        {c.uuid.slice(0, 8)}…{contraparte.rfc ? ` · ${contraparte.rfc}` : ""}
                      </span>
                    </TableCell>
                    <TableCell>
                      {erroresFiscales.length > 0 && (
                        <span
                          className="inline-flex items-center gap-1 rounded-full bg-error-container px-2 py-0.5 font-label-xs text-on-error-container"
                          title={erroresFiscales.map((h) => h.message).join("\n")}
                          aria-label={`${erroresFiscales.length} hallazgo(s) fiscal(es)`}
                        >
                          <AlertCircle size={12} aria-hidden="true" />
                          {erroresFiscales.length}
                        </span>
                      )}
                      {declaraRetencion && (
                        <span
                          className="ml-1 inline-flex items-center gap-1 rounded-full bg-secondary-container px-2 py-0.5 font-label-xs text-on-secondary-container"
                          title={`Retención declarada: ISR ${isrRet.toFixed(2)}, IVA ${ivaRet.toFixed(2)}`}
                          aria-label="CFDI con retención declarada"
                        >
                          Ret.
                        </span>
                      )}
                    </TableCell>
                    <TableCell>
                      <Badge variant={emitida ? "info" : "neutral"}>
                        {emitida ? "Emitida" : "Recibida"}
                      </Badge>
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      {c.fecha ? c.fecha.slice(0, 10).split("-").reverse().join("/") : "—"}
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-right">
                      {dinero(c.total, c.moneda)}
                      <span className="block text-[11px] text-on-surface-variant">{c.moneda}</span>
                    </TableCell>
                    <TableCell>
                      <Badge
                        variant={
                          c.estadoCierre.contable === "contabilizada" ? "success" : "warning"
                        }
                      >
                        {c.estadoCierre.contable === "contabilizada" ? "Revisada" : "Por revisar"}
                      </Badge>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
        {!cargando && filtradas.length === 0 && (
          <p className="px-5 py-6 font-body-sm text-on-surface-variant">
            No hay comprobantes con estos filtros.
          </p>
        )}
      </Panel>

      {/* Modal de lectura */}
      <FacturaDetailModal
        cfdi={detalle}
        rfcEntidad={radio}
        onClose={() => setDetalle(null)}
        onClasificar={saltarAClasificar}
      />

      {/* Drawer de clasificación */}
      <FacturaDrawer
        cfdi={clasificando}
        organizationId={activeOrganization?.id}
        legalEntityId={activeLegalEntity?.id}
        direccion={
          clasificando
            ? esEmitida(clasificando)
              ? "emitida"
              : esRecibida(clasificando)
                ? "recibida"
                : undefined
            : undefined
        }
        onClose={() => setClasificando(null)}
        onSaved={recargar}
      />
    </Page>
  );
}
