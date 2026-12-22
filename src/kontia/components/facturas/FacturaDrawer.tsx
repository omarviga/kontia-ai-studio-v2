// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Drawer de clasificación de un CFDI
 * ---------------------------------------------------------------------------
 * Se abre al hacer clic en una fila de Facturas. Muestra la sugerencia del
 * motor, permite cambiarla, confirmarla o rechazarla. Persiste en
 * cfdi_documents. No contabiliza: solo deja el dictamen listo para el ERP.
 */
import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import {
  X,
  Check,
  AlertTriangle,
  ChevronRight,
  Search,
  Loader2,
  ArrowRight,
  RotateCcw,
} from "lucide-react";
import { Button } from "@/kontia/components/ui/button";
import { supabase } from "../../lib/supabase";
import { Badge } from "@/kontia/components/ui/badge";
import type { CfdiUnificado } from "@/kontia/services/contabilidad/adaptadorCfdi";
import type { ClassificationSuggestion } from "@/kontia/services/motorClasificacion";
import type {
  SatGroup,
  BusinessContext,
  TargetSubmodule,
} from "@/kontia/services/satGroupingCatalog";
import {
  clasificarCfdi,
  cargarSatGroups,
  confirmarClasificacion,
  rechazarClasificacion,
} from "@/kontia/services/contabilidad/clasificacionCfdi";
import {
  prellenadoDesdeAgrupador,
  submoduloDesdeRama,
} from "@/kontia/services/contabilidad/prellenadoClasificacion";
import { HallazgosFiscales } from "./HallazgosFiscales";
import { SeccionRetenciones } from "./SeccionRetenciones";
import { EscudoFiscalPanel } from "./EscudoFiscalPanel";
import { errorParaUsuario, registrarError } from "@/kontia/lib/erroresUsuario";
import {
  evaluarEscudoFiscalCfdi,
  type DiagnosticoEscudoFiscal,
} from "@/kontia/services/fiscal/escudoFiscalDrawer";
import { useAuth } from "@/kontia/contexts/AuthContext";

const CONTEXT_LABEL: Record<BusinessContext, string> = {
  gasto_general: "Gasto general",
  gasto_venta: "Gasto de venta",
  financiero: "Financiero",
  costo: "Costo",
  ingreso: "Ingreso",
};
const SUBMODULE_LABEL: Record<TargetSubmodule, string> = {
  gastos: "Gastos",
  viaticos: "Viáticos",
  caja_chica: "Caja chica",
  activos_fijos: "Activos fijos",
  nomina: "Nómina",
  inventarios: "Inventarios",
  compras: "Compras",
  ventas: "Ventas",
};

const fmtDinero = (n: number, m: string) =>
  n.toLocaleString("es-MX", { style: "currency", currency: m || "MXN", maximumFractionDigits: 2 });
const fmtFecha = (f: string | null | undefined) =>
  f ? f.slice(0, 10).split("-").reverse().join("/") : "—";
const pct = (n: number) => `${Math.round(n * 100)}%`;

interface Props {
  cfdi: CfdiUnificado | null;
  onClose: () => void;
  onSaved?: () => void;
  /** Organización activa; si falta se toma del contexto de autenticación. */
  organizationId?: string;
  /** Contribuyente activo; si falta se toma del contexto de autenticación. */
  legalEntityId?: string;
  /**
   * Encargo A: dirección del CFDI respecto al contribuyente activo. Se muestra
   * junto a la sugerencia para que una incoherencia (venta con regla de gasto)
   * se vea ANTES de confirmar.
   */
  direccion?: "emitida" | "recibida";
}

export function FacturaDrawer({
  cfdi,
  onClose,
  onSaved,
  organizationId,
  legalEntityId,
  direccion: direccionProp,
}: Props) {
  const { activeOrganization, activeLegalEntity } = useAuth();
  // Convención: el UUID fiscal nunca basta. Se confirma/rechaza con la
  // organización y el contribuyente activos (y el id interno del CFDI).
  const orgId = organizationId ?? activeOrganization?.id ?? "";
  const entId = legalEntityId ?? activeLegalEntity?.id ?? "";
  const [tab, setTab] = useState<"clasificacion" | "detalle">("clasificacion");
  const [modo, setModo] = useState<"ver" | "cambiar">("ver");
  const [sugerencia, setSugerencia] = useState<ClassificationSuggestion | null>(null);
  const [conceptos, setConceptos] = useState<
    Array<{
      numero: number;
      code: string;
      status: string;
      confidence: number;
      satGroup: string | null;
    }>
  >([]);
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState("");
  const [guardando, setGuardando] = useState(false);
  const [estadoGuardado, setEstadoGuardado] = useState<"idle" | "confirmed" | "rejected">("idle");
  // B4: aviso de si la corrección se guardó como regla para los CFDI hermanos.
  const [avisoRegla, setAvisoRegla] = useState<{ tipo: "ok" | "no"; texto: string } | null>(null);
  const [elegidoManual, setElegidoManual] = useState<SatGroup | null>(null);
  const [catalogoSat, setCatalogoSat] = useState<SatGroup[] | null>(null);
  const [cargandoCatalogo, setCargandoCatalogo] = useState(false);
  const [retryCatalogoSat, setRetryCatalogoSat] = useState(0);
  const [busquedaPicker, setBusquedaPicker] = useState("");
  // B4.1: rama y submódulo capturados en pantalla. Sin ellos B4 nunca aprende en
  // el flujo manual, porque el motor no los sugiere cuando no hay regla.
  const [rama, setRama] = useState<BusinessContext | "">("");
  const [submodulo, setSubmodulo] = useState<TargetSubmodule | "">("");
  // Edición por concepto para CFDIs mixtos (permite asignar cuenta SAT distinta por línea).
  const [conceptosEditados, setConceptosEditados] = useState<
    Record<
      number,
      { satGroup: SatGroup | null; rama: BusinessContext | ""; submodulo: TargetSubmodule | "" }
    >
  >({});
  const [conceptoEnEdicion, setConceptoEnEdicion] = useState<number | null>(null);
  const [escudoFiscal, setEscudoFiscal] = useState<DiagnosticoEscudoFiscal | null>(null);
  const [cargandoEscudo, setCargandoEscudo] = useState(false);

  // Cargar clasificación y escudo fiscal preventivo al abrir.
  useEffect(() => {
    if (!cfdi) return;
    let vivo = true;
    setSugerencia(null);
    setError("");
    setElegidoManual(null);
    setEstadoGuardado("idle");
    setAvisoRegla(null);
    setModo("ver");
    setTab("clasificacion");
    setConceptosEditados({});
    setConceptoEnEdicion(null);
    setEscudoFiscal(null);
    if (!cfdi.uuid) return;
    setCargando(true);
    setCargandoEscudo(true);

    evaluarEscudoFiscalCfdi(cfdi, direccionProp, {
      organizationId: orgId,
      legalEntityId: entId,
    })
      .then((diag) => {
        if (vivo) setEscudoFiscal(diag);
      })
      .catch((e) => {
        if (vivo) setEscudoFiscal(null);
        registrarError("drawer/escudo-fiscal", e);
      })
      .finally(() => {
        if (vivo) setCargandoEscudo(false);
      });

    clasificarCfdi(cfdi.uuid)
      .then(({ classification, concepts }) => {
        if (!vivo) return;
        setSugerencia(classification);
        setConceptos(concepts);
        // B4.1: si el motor sugirió rama/submódulo, se parten de ahí.
        setRama(classification.businessContext ?? "");
        setSubmodulo(classification.targetSubmodule ?? "");
        if (concepts.length > 1) {
          const inicial: Record<
            number,
            {
              satGroup: SatGroup | null;
              rama: BusinessContext | "";
              submodulo: TargetSubmodule | "";
            }
          > = {};
          for (const c of concepts) {
            const pre = c.satGroup
              ? prellenadoDesdeAgrupador(c.satGroup)
              : { rama: null, submodulo: null };
            inicial[c.numero] = {
              satGroup: c.satGroup
                ? {
                    code: c.satGroup,
                    name: c.satGroupName ?? c.satGroup,
                    level: 2,
                    parentCode: c.satGroup.slice(0, 3),
                    isPostable: true,
                    nature: "deudora",
                    releaseVersion: "2026-01",
                  }
                : null,
              rama: c.businessContext ?? pre.rama ?? "",
              submodulo: c.targetSubmodule ?? pre.submodulo ?? "",
            };
          }
          setConceptosEditados(inicial);
        }
      })
      .catch((e) => {
        if (!vivo) return;
        // Nunca mostrar «column … does not exist»: mensaje corto + detalle al registro.
        const amigable = errorParaUsuario(e, "No se pudo clasificar el CFDI.");
        registrarError("drawer/clasificar", amigable.tecnico);
        setError(amigable.mensaje);
      })
      .finally(() => {
        if (vivo) setCargando(false);
      });

    return () => {
      vivo = false;
    };
  }, [cfdi?.uuid, direccionProp, orgId, entId]);

  // Cargar catálogo SAT la primera vez que se entra en "cambiar".
  useEffect(() => {
    if (modo !== "cambiar" || catalogoSat) return;
    setCargandoCatalogo(true);
    cargarSatGroups(true)
      .then(setCatalogoSat)
      .catch((e) => {
        const amigable = errorParaUsuario(e, "No se pudo cargar el catálogo de cuentas SAT.");
        registrarError("drawer/catalogo-sat", amigable.tecnico);
        setError(amigable.mensaje);
      })
      .finally(() => setCargandoCatalogo(false));
  }, [modo, catalogoSat]);

  // Reintento explícito del catálogo SAT tras un fallo de carga: el botón
  // «Reintentar» sube el contador; nunca se muestra el error crudo en pantalla.
  useEffect(() => {
    if (retryCatalogoSat === 0) return;
    if (modo !== "cambiar" || catalogoSat) return;
    setCargandoCatalogo(true);
    setError("");
    cargarSatGroups(true)
      .then(setCatalogoSat)
      .catch((e) => {
        const amigable = errorParaUsuario(e, "No se pudo cargar el catálogo de cuentas SAT.");
        registrarError("drawer/catalogo-sat/reintento", amigable.tecnico);
        setError(amigable.mensaje);
      })
      .finally(() => setCargandoCatalogo(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [retryCatalogoSat]);

  const esMixto = useMemo(() => {
    if (conceptos.length <= 1) return false;
    const clases = new Set(
      conceptos
        .map((c) =>
          String(c.code ?? "")
            .trim()
            .slice(0, 6),
        )
        .filter((x) => x.length === 6),
    );
    return clases.size > 1;
  }, [conceptos]);

  const todosConceptosResueltos = useMemo(() => {
    if (!esMixto) return false;
    return conceptos.every((c) => Boolean(conceptosEditados[c.numero]?.satGroup));
  }, [esMixto, conceptos, conceptosEditados]);

  const grupoActual = elegidoManual ?? sugerencia?.satGroup ?? null;
  const requiereRevision = sugerencia?.status === "review" || sugerencia?.status === "ambiguous";
  const puedeConfirmar =
    estadoGuardado === "idle" &&
    ((Boolean(grupoActual) && (!requiereRevision || Boolean(elegidoManual))) ||
      (esMixto && todosConceptosResueltos));

  const gruposFiltrados = useMemo(() => {
    if (!catalogoSat) return [];
    const t = busquedaPicker.trim().toUpperCase();
    if (!t) return catalogoSat.slice(0, 60);
    return catalogoSat.filter((g) => `${g.code} ${g.name}`.toUpperCase().includes(t)).slice(0, 60);
  }, [catalogoSat, busquedaPicker]);

  async function onConfirm() {
    if (!cfdi) return;
    const grupoPrincipal =
      grupoActual ??
      (esMixto ? (conceptosEditados[conceptos[0]?.numero ?? 1]?.satGroup ?? null) : null);
    if (!grupoPrincipal) return;
    setGuardando(true);
    setError("");
    try {
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) throw new Error("Sesión expirada.");
      const conceptDecisions =
        esMixto && todosConceptosResueltos
          ? conceptos.map((c) => {
              const ed = conceptosEditados[c.numero];
              const g = ed?.satGroup ?? grupoPrincipal;
              const pre = prellenadoDesdeAgrupador(g.code);
              return {
                numero: c.numero,
                claveProdServ: c.code,
                satGroupingCode: g.code,
                businessContext: (ed?.rama || pre.rama || rama || null) as BusinessContext | null,
                targetSubmodule: (ed?.submodulo ||
                  pre.submodulo ||
                  submodulo ||
                  null) as TargetSubmodule | null,
              };
            })
          : undefined;
      const r = await confirmarClasificacion({
        uuid: cfdi.uuid,
        organizationId: orgId,
        legalEntityId: entId,
        cfdiId: cfdi.id,
        satGroupingCode: grupoPrincipal.code,
        businessContext: (rama ||
          conceptDecisions?.[0]?.businessContext ||
          null) as BusinessContext | null,
        targetSubmodule: (submodulo ||
          conceptDecisions?.[0]?.targetSubmodule ||
          null) as TargetSubmodule | null,
        userId: user.id,
        conceptDecisions,
      });
      if (!r.aplicado)
        throw new Error(
          r.motivo ?? "No se encontró el CFDI en la organización y contribuyente activos.",
        );
      setAvisoRegla(
        r.aprendida
          ? { tipo: "ok", texto: `Regla guardada para los siguientes: ${r.detalle}` }
          : { tipo: "no", texto: r.motivo ?? "No se aprendió regla." },
      );
      setEstadoGuardado("confirmed");
      onSaved?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo confirmar.");
    } finally {
      setGuardando(false);
    }
  }

  async function onReject() {
    if (!cfdi) return;
    setGuardando(true);
    setError("");
    try {
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) throw new Error("Sesión expirada.");
      const r = await rechazarClasificacion(
        {
          uuid: cfdi.uuid,
          organizationId: orgId,
          legalEntityId: entId,
          cfdiId: cfdi.id,
        },
        user.id,
      );
      if (!r.aplicado)
        throw new Error("No se encontró el CFDI en la organización y contribuyente activos.");
      setEstadoGuardado("rejected");
      onSaved?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo rechazar.");
    } finally {
      setGuardando(false);
    }
  }

  function pickGroup(g: SatGroup) {
    const pre = prellenadoDesdeAgrupador(g.code);
    if (conceptoEnEdicion !== null) {
      setConceptosEditados((prev) => ({
        ...prev,
        [conceptoEnEdicion]: {
          satGroup: g,
          rama: pre.rama ?? prev[conceptoEnEdicion]?.rama ?? "",
          submodulo: pre.submodulo ?? prev[conceptoEnEdicion]?.submodulo ?? "",
        },
      }));
      setConceptoEnEdicion(null);
      setModo("ver");
      setBusquedaPicker("");
      return;
    }
    setElegidoManual(g);
    setModo("ver");
    setBusquedaPicker("");
    // B4.1: prellenado por familia del agrupador. Sustituye a la sugerencia
    // porque el contador acaba de elegir otra cuenta. Editable en pantalla.
    setRama(pre.rama ?? "");
    setSubmodulo(pre.submodulo ?? "");
  }

  if (!cfdi) return null;

  const emitida =
    cfdi.emisor.rfc.toUpperCase() === (cfdi.receptor.rfc ? cfdi.receptor.rfc.toUpperCase() : false);
  // La dirección la decide el Page al pasar el cfdi; aquí usamos heurística simple:
  // mostramos ambos y que el usuario lea. (El Page puede pasar `direccion` si quiere.)
  const contraparte = cfdi.emisor;

  return createPortal(
    <div className="fixed inset-0 z-50 flex">
      <button
        type="button"
        aria-label="Cerrar drawer"
        onClick={onClose}
        className="absolute inset-0 bg-black/40 backdrop-blur-[1px]"
      />
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="Clasificación del comprobante"
        className="relative ml-auto flex h-full w-full max-w-xl flex-col border-l border-outline-variant bg-surface shadow-2xl"
      >
        {/* Header */}
        <header className="flex items-start justify-between gap-3 border-b border-outline-variant px-5 py-4">
          <div className="min-w-0">
            <p className="font-label-xs uppercase tracking-wide text-on-surface-variant">
              {cfdi.cfdiType === "I"
                ? "Ingreso"
                : cfdi.cfdiType === "E"
                  ? "Egreso"
                  : cfdi.cfdiType === "P"
                    ? "Pago"
                    : cfdi.cfdiType === "N"
                      ? "Nómina"
                      : "Traslado"}
              {" · "}
              {fmtFecha(cfdi.fecha)}
            </p>
            <h2 className="truncate font-headline-sm text-on-surface">
              {contraparte.nombre ?? contraparte.rfc}
            </h2>
            <p className="truncate font-mono text-[11px] text-on-surface-variant">{cfdi.uuid}</p>
          </div>
          <button
            type="button"
            aria-label="Cerrar"
            onClick={onClose}
            className="rounded-full p-1 text-on-surface-variant hover:bg-surface-container"
          >
            <X className="h-5 w-5" />
          </button>
        </header>

        {/* Tabs */}
        <div
          role="tablist"
          aria-label="Secciones del comprobante"
          className="flex border-b border-outline-variant px-3"
        >
          {(
            [
              ["clasificacion", "Clasificación"],
              ["detalle", "Detalle del CFDI"],
            ] as const
          ).map(([v, l]) => (
            <button
              key={v}
              type="button"
              role="tab"
              aria-selected={tab === v}
              onClick={() => setTab(v)}
              className={`border-b-2 px-3 py-2 font-label-sm font-semibold ${
                tab === v
                  ? "border-primary text-primary"
                  : "border-transparent text-on-surface-variant"
              }`}
            >
              {l}
            </button>
          ))}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4">
          {cargando && (
            <div className="flex items-center gap-2 font-body-sm text-on-surface-variant">
              <Loader2 className="h-4 w-4 animate-spin" /> Clasificando…
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="mb-3 flex items-start gap-2 rounded-lg bg-error-container/40 p-3 font-body-sm text-error"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {/* Escudo fiscal preventivo: efectivo > $2,000, lista 69-B y PPD sin REP */}
          <EscudoFiscalPanel diagnostico={escudoFiscal} cargando={cargandoEscudo} />

          {/* Hallazgos fiscales: visibles antes de confirmar, sin bloquear nada. */}
          <HallazgosFiscales hallazgos={cfdi.hallazgosFiscales ?? []} />

          {/* Retenciones PF→PM: desglose y hallazgos del motor aprobado. */}
          <SeccionRetenciones cfdi={cfdi} />

          {!cargando && tab === "clasificacion" && sugerencia && modo === "ver" && (
            <>
              <ClassificationView
                sugerencia={sugerencia}
                grupoActual={grupoActual}
                elegidoManual={elegidoManual}
                estadoGuardado={estadoGuardado}
                onPickCandidate={pickGroup}
                rama={rama}
                submodulo={submodulo}
                onRama={(v) => {
                  setRama(v);
                  setSubmodulo(submoduloDesdeRama(v || null) ?? "");
                }}
                onSubmodulo={setSubmodulo}
                direccion={direccionProp}
              />
              {/* B13: desglose por concepto (editable en CFDIs mixtos para aprender reglas por clase). */}
              {conceptos.length > 1 && (
                <div className="mt-4">
                  <div className="mb-1 flex items-center justify-between">
                    <p className="font-label-xs uppercase tracking-wide text-on-surface-variant">
                      Desglose por concepto {esMixto ? "· CFDI mixto" : ""}
                    </p>
                    {esMixto && (
                      <span className="font-label-xs text-on-surface-variant">
                        Puedes asignar cuenta por línea
                      </span>
                    )}
                  </div>
                  <ul className="space-y-1">
                    {conceptos.map((c) => {
                      const ed = conceptosEditados[c.numero];
                      const satMostrado = ed?.satGroup?.code ?? c.satGroup;
                      return (
                        <li
                          key={c.numero}
                          className="flex items-center justify-between gap-2 rounded-lg border border-outline-variant px-2 py-1.5 font-body-sm"
                        >
                          <span className="min-w-0 truncate font-mono text-[11px]">
                            {c.numero}. {c.code}
                          </span>
                          <span className="flex shrink-0 items-center gap-2">
                            <span className="font-mono text-[11px] text-on-surface-variant">
                              {satMostrado ?? "sin grupo"}
                            </span>
                            <Badge variant={c.status === "suggested" ? "success" : "warning"}>
                              {Math.round(c.confidence * 100)}%
                            </Badge>
                            {esMixto && estadoGuardado === "idle" && (
                              <button
                                type="button"
                                onClick={() => {
                                  setConceptoEnEdicion(c.numero);
                                  setModo("cambiar");
                                }}
                                className="rounded border border-outline-variant px-1.5 py-0.5 font-label-xs text-primary hover:bg-surface-container"
                              >
                                Elegir
                              </button>
                            )}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
            </>
          )}

          {!cargando && tab === "clasificacion" && modo === "cambiar" && (
            <SatGroupPicker
              grupos={gruposFiltrados}
              cargando={cargandoCatalogo}
              busqueda={busquedaPicker}
              onBusqueda={setBusquedaPicker}
              onElegir={pickGroup}
              onCancelar={() => {
                setConceptoEnEdicion(null);
                setModo("ver");
                setBusquedaPicker("");
              }}
            />
          )}

          {!cargando && tab === "detalle" && <DetalleCfdi cfdi={cfdi} />}
        </div>

        {/* Footer sticky */}
        {tab === "clasificacion" && estadoGuardado === "idle" && modo === "ver" && (
          <footer className="flex items-center justify-between gap-2 border-t border-outline-variant bg-surface px-5 py-3">
            <Button
              variant="secondary"
              onClick={onReject}
              disabled={guardando}
              title="Marcar como rechazado para revisión manual"
            >
              <RotateCcw className="mr-1 h-4 w-4" /> Rechazar
            </Button>
            <div className="flex gap-2">
              <Button variant="secondary" onClick={() => setModo("cambiar")} disabled={guardando}>
                Cambiar
              </Button>
              <Button variant="primary" onClick={onConfirm} disabled={!puedeConfirmar || guardando}>
                {guardando ? (
                  <Loader2 className="mr-1 h-4 w-4 animate-spin" />
                ) : (
                  <Check className="mr-1 h-4 w-4" />
                )}
                Aceptar
              </Button>
            </div>
          </footer>
        )}

        {tab === "clasificacion" && estadoGuardado !== "idle" && (
          <footer className="flex flex-col gap-2 border-t border-outline-variant bg-surface px-5 py-3">
            <div className="flex items-center justify-between gap-2">
              <Badge variant={estadoGuardado === "confirmed" ? "success" : "warning"}>
                {estadoGuardado === "confirmed"
                  ? "Clasificación confirmada"
                  : "Clasificación rechazada"}
              </Badge>
              <Button variant="secondary" onClick={onClose}>
                Cerrar
              </Button>
            </div>
            {/* B4: aviso del aprendizaje de la regla. */}
            {estadoGuardado === "confirmed" && avisoRegla && (
              <p
                role="status"
                className={`font-body-sm ${avisoRegla.tipo === "ok" ? "text-success" : "text-on-surface-variant"}`}
              >
                {avisoRegla.texto}
              </p>
            )}
          </footer>
        )}
      </aside>
    </div>,
    document.body,
  );
}

/* ------------------------------------------------------------------ */

function ClassificationView({
  sugerencia,
  grupoActual,
  elegidoManual,
  estadoGuardado,
  onPickCandidate,
  rama,
  submodulo,
  onRama,
  onSubmodulo,
  direccion,
}: {
  sugerencia: ClassificationSuggestion;
  grupoActual: SatGroup | null;
  elegidoManual: SatGroup | null;
  estadoGuardado: "idle" | "confirmed" | "rejected";
  onPickCandidate: (g: SatGroup) => void;
  rama: BusinessContext | "";
  submodulo: TargetSubmodule | "";
  onRama: (v: BusinessContext | "") => void;
  onSubmodulo: (v: TargetSubmodule | "") => void;
  direccion?: "emitida" | "recibida";
}) {
  const statusVariant =
    estadoGuardado === "confirmed"
      ? "success"
      : estadoGuardado === "rejected"
        ? "warning"
        : sugerencia.status === "suggested"
          ? "success"
          : sugerencia.status === "ambiguous"
            ? "warning"
            : "warning";

  const statusLabel =
    estadoGuardado === "confirmed"
      ? "Confirmada"
      : estadoGuardado === "rejected"
        ? "Rechazada"
        : sugerencia.status === "suggested"
          ? "Sugerencia lista"
          : sugerencia.status === "ambiguous"
            ? "Ambigua — elige una"
            : sugerencia.isShadow
              ? "Modo sombra · Arranque en frío"
              : "Requiere revisión";

  const confianza = sugerencia.confidence;
  const confianzaTone =
    confianza >= 0.85 ? "text-success" : confianza >= 0.65 ? "text-warning" : "text-error";

  return (
    <div className="space-y-4">
      {/* Status card */}
      <div className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4">
        <div className="flex items-center justify-between gap-2">
          <Badge variant={statusVariant}>{statusLabel}</Badge>
          <span className={`font-label-sm ${confianzaTone}`}>Confianza {pct(confianza)}</span>
        </div>

        {grupoActual ? (
          <div className="mt-3">
            <p className="font-label-xs uppercase tracking-wide text-on-surface-variant">
              {elegidoManual
                ? "Cuenta SAT elegida manualmente"
                : sugerencia.suggestionOrigin === "supplier_rule"
                  ? "Cuenta SAT · Regla de proveedor"
                  : sugerencia.suggestionOrigin === "supplier_history"
                    ? "Cuenta SAT · Memoria del proveedor"
                    : sugerencia.isShadow
                      ? "Referencia en modo sombra · Catálogo semilla SAT (arranque en frío)"
                      : sugerencia.suggestionOrigin === "seed_catalog"
                        ? "Cuenta SAT · Catálogo semilla SAT"
                        : sugerencia.suggestionOrigin === "assisted_description"
                          ? "Cuenta SAT · Sugerencia asistida por descripción"
                          : "Cuenta SAT sugerida"}
            </p>
            {/* Encargo A: la dirección va con la sugerencia. */}
            {direccion && (
              <p className="mt-1 font-body-sm text-on-surface-variant">
                CFDI{" "}
                {direccion === "emitida"
                  ? "emitido por el contribuyente"
                  : "recibido por el contribuyente"}
                {direccion === "emitida" &&
                  sugerencia.businessContext &&
                  sugerencia.businessContext !== "ingreso" && (
                    <span className="ml-1 text-error">
                      — la regla es de gasto, revisa la coherencia
                    </span>
                  )}
              </p>
            )}
            <p className="mt-1 font-mono text-lg font-semibold text-on-surface">
              {grupoActual.code}
            </p>
            <p className="font-body-md text-on-surface">{grupoActual.name}</p>
            {sugerencia.isShadow && !elegidoManual && (
              <p className="mt-1.5 font-body-sm text-on-surface-variant">
                Sugerencia de arranque en frío no vinculante: revísala y aplícala explícitamente
                para enseñar la regla de este cliente.
              </p>
            )}
            {estadoGuardado === "idle" &&
              (sugerencia.status === "review" || sugerencia.status === "ambiguous") &&
              sugerencia.satGroup &&
              !elegidoManual && (
                <div className="mt-2">
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => onPickCandidate(sugerencia.satGroup!)}
                  >
                    {sugerencia.isShadow ? "Aplicar sugerencia sombra" : "Usar sugerencia asistida"}
                  </Button>
                </div>
              )}
          </div>
        ) : (
          <p className="mt-3 font-body-sm text-on-surface-variant">
            No hay cuenta SAT resuelta. Usa “Cambiar” para elegir una manualmente.
          </p>
        )}

        {/* B4.1: rama y submódulo editables. Sin ellos B4 no aprende en el
            flujo manual, porque el motor no los sugiere cuando no hay regla. */}
        <div className="mt-4 grid gap-2 border-t border-outline-variant pt-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1 font-label-xs">
            Rama contable
            <select
              className="h-9 w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-2 font-body-sm"
              value={rama}
              onChange={(e) => onRama(e.target.value as BusinessContext | "")}
            >
              <option value="">Sin rama (no se aprende regla)</option>
              {(Object.keys(CONTEXT_LABEL) as BusinessContext[]).map((v) => (
                <option key={v} value={v}>
                  {CONTEXT_LABEL[v]}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 font-label-xs">
            Submódulo
            <select
              className="h-9 w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-2 font-body-sm"
              value={submodulo}
              onChange={(e) => onSubmodulo(e.target.value as TargetSubmodule | "")}
            >
              <option value="">Sin submódulo (no se aprende regla)</option>
              {(Object.keys(SUBMODULE_LABEL) as TargetSubmodule[]).map((v) => (
                <option key={v} value={v}>
                  {SUBMODULE_LABEL[v]}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="mt-3 flex flex-wrap gap-1.5">
          {sugerencia.hierarchy.segment && (
            <span className="rounded-full bg-surface-container px-2 py-0.5 font-mono text-[11px] text-on-surface-variant">
              {sugerencia.hierarchy.segment}.{sugerencia.hierarchy.family}.
              {sugerencia.hierarchy.class}
            </span>
          )}
        </div>
      </div>

      {/* Ambigüedad: elegir candidato */}
      {sugerencia.status === "ambiguous" && sugerencia.ambiguousCandidates && !elegidoManual && (
        <div>
          <p className="mb-2 font-label-sm font-semibold text-on-surface">
            Reglas en conflicto — elige la que aplica:
          </p>
          <ul className="space-y-1.5">
            {sugerencia.ambiguousCandidates.map(({ rule, satGroup }) => (
              <li key={rule.id}>
                <button
                  type="button"
                  onClick={() => onPickCandidate(satGroup)}
                  className="w-full rounded-lg border border-outline-variant p-2.5 text-left hover:bg-surface-container-lowest"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-sm font-semibold">{satGroup.code}</span>
                    <ChevronRight className="h-4 w-4 text-on-surface-variant" />
                  </div>
                  <p className="font-body-sm">{satGroup.name}</p>
                  <p className="font-mono text-[11px] text-on-surface-variant">
                    Regla {rule.matchLevel} · prefijo {rule.productServicePrefix}
                  </p>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Razones */}
      {sugerencia.reasons.length > 0 && (
        <div>
          <p className="mb-1 font-label-xs uppercase tracking-wide text-on-surface-variant">
            Por qué
          </p>
          <ul className="space-y-1 font-body-sm text-on-surface">
            {sugerencia.reasons.map((r, i) => (
              <li key={i} className="flex gap-2">
                <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-on-surface-variant" />
                <span>{r}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Reglas aplicadas */}
      {sugerencia.rulesApplied.length > 0 && (
        <div>
          <p className="mb-1 font-label-xs uppercase tracking-wide text-on-surface-variant">
            Señales usadas
          </p>
          <div className="flex flex-wrap gap-1">
            {sugerencia.rulesApplied.map((r) => (
              <span
                key={r}
                className="rounded bg-surface-container px-2 py-0.5 font-mono text-[10px] text-on-surface-variant"
              >
                {r}
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */

function SatGroupPicker({
  grupos,
  cargando,
  busqueda,
  onBusqueda,
  onElegir,
  onCancelar,
}: {
  grupos: SatGroup[];
  cargando: boolean;
  busqueda: string;
  onBusqueda: (s: string) => void;
  onElegir: (g: SatGroup) => void;
  onCancelar: () => void;
}) {
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <p className="font-label-sm font-semibold">Elegir cuenta SAT</p>
        <Button variant="secondary" onClick={onCancelar}>
          Cancelar
        </Button>
      </div>
      <label className="relative block">
        <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-on-surface-variant" />
        <input
          autoFocus
          value={busqueda}
          onChange={(e) => onBusqueda(e.target.value)}
          placeholder="601.50, teléfono, internet…"
          className="h-9 w-full rounded-lg border border-outline-variant bg-surface-container-lowest pl-8 pr-3 font-body-sm"
        />
      </label>
      {cargando && (
        <p className="flex items-center gap-2 font-body-sm text-on-surface-variant">
          <Loader2 className="h-4 w-4 animate-spin" /> Cargando catálogo SAT…
        </p>
      )}
      <ul className="max-h-[55vh] space-y-1 overflow-y-auto">
        {grupos.map((g) => (
          <li key={g.code}>
            <button
              type="button"
              onClick={() => onElegir(g)}
              className="flex w-full items-center justify-between gap-2 rounded-lg border border-outline-variant p-2.5 text-left hover:bg-surface-container-lowest"
            >
              <span className="min-w-0">
                <span className="block font-mono text-sm font-semibold">{g.code}</span>
                <span className="block truncate font-body-sm">{g.name}</span>
              </span>
              <ArrowRight className="h-4 w-4 text-on-surface-variant" />
            </button>
          </li>
        ))}
        {!cargando && grupos.length === 0 && (
          <li className="py-4 text-center font-body-sm text-on-surface-variant">Sin resultados.</li>
        )}
      </ul>
    </div>
  );
}

/* ------------------------------------------------------------------ */

function DetalleCfdi({ cfdi }: { cfdi: CfdiUnificado }) {
  return (
    <dl className="grid grid-cols-3 gap-x-3 gap-y-2 font-body-sm">
      <dt className="col-span-1 text-on-surface-variant">UUID</dt>
      <dd className="col-span-2 break-all font-mono text-[12px]">{cfdi.uuid}</dd>
      <dt className="text-on-surface-variant">Emisor</dt>
      <dd className="col-span-2">
        {cfdi.emisor.nombre ?? "—"} · <span className="font-mono">{cfdi.emisor.rfc}</span>
      </dd>
      <dt className="text-on-surface-variant">Receptor</dt>
      <dd className="col-span-2">
        {cfdi.receptor.nombre ?? "—"} · <span className="font-mono">{cfdi.receptor.rfc}</span>
      </dd>
      <dt className="text-on-surface-variant">Fecha</dt>
      <dd className="col-span-2">{fmtFecha(cfdi.fecha)}</dd>
      <dt className="text-on-surface-variant">Total</dt>
      <dd className="col-span-2 font-semibold">
        {fmtDinero(cfdi.total, cfdi.moneda)} {cfdi.moneda}
      </dd>
      <dt className="text-on-surface-variant">Tipo</dt>
      <dd className="col-span-2">{cfdi.cfdiType}</dd>
    </dl>
  );
}
