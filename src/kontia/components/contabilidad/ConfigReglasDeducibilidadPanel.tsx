import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Check,
  Edit3,
  FlaskConical,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Save,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";
import { Button } from "@/kontia/components/ui/button";
import { Badge } from "@/kontia/components/ui/badge";
import {
  PLANTILLAS_REGLAS_DESPACHO,
  POLITICA_DEDUCIBILIDAD_DEFAULT,
  normalizarCriterioValor,
  validarReglaPersonalizada,
  type AccionReglaPersonalizada,
  type ConfigReglasDeducibilidadCliente,
  type CriterioReglaPersonalizada,
  type ModoFlujoEfectivoCliente,
  type PoliticaDeducibilidadCliente,
  type ReglaPersonalizadaDeducibilidad,
} from "@/kontia/services/contabilidad/reglasDeducibilidadCliente";
import {
  cargarConfigDeducibilidadCliente,
  guardarConfigDeducibilidadCliente,
} from "@/kontia/services/contabilidad/reglasDeducibilidadService";
import { evaluarDeducibilidadFiscalCfdi } from "@/kontia/services/contabilidad/motorDeducibilidad";

interface Props {
  organizationId: string;
  legalEntityId: string;
  entityRfc: string;
  entityName: string;
  taxRegime?: string | null;
  puedeEditar: boolean;
}

const INPUT =
  "h-9 w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-3 font-body-sm text-on-surface focus:outline-none focus:ring-1 focus:ring-primary";

const ETIQUETA_CRITERIO: Record<CriterioReglaPersonalizada, string> = {
  rfc_emisor: "RFC emisor",
  clave_prodserv: "ClaveProdServ",
  uso_cfdi: "UsoCFDI",
  forma_pago: "Forma de pago",
  concepto_texto: "Texto en concepto",
};

const PLACEHOLDER_CRITERIO: Record<CriterioReglaPersonalizada, string> = {
  rfc_emisor: "Ej. PROV010101AAA",
  clave_prodserv: "Ej. 8010 o 90101500",
  uso_cfdi: "Ej. G03, I04, D01",
  forma_pago: "Ej. 01, 03, 04, 28",
  concepto_texto: "Ej. mantenimiento, membresía",
};

const ETIQUETA_ACCION: Record<
  AccionReglaPersonalizada,
  { texto: string; variant: "success" | "warning" | "danger" | "info" }
> = {
  DEDUCTIBLE_100: { texto: "Deducible 100%", variant: "success" },
  PARCIALMENTE_DEDUCIBLE: { texto: "Parcialmente deducible", variant: "warning" },
  OBSERVADO: { texto: "Observado (revisión)", variant: "warning" },
  NO_DEDUCTIBLE: { texto: "No deducible", variant: "danger" },
};

const ETIQUETA_DICTAMEN: Record<
  string,
  { texto: string; variant: "success" | "warning" | "danger" | "neutral" }
> = {
  DEDUCTIBLE: { texto: "Deducible 100%", variant: "success" },
  PARCIALMENTE_DEDUCIBLE: { texto: "Parcialmente deducible", variant: "warning" },
  OBSERVADO: { texto: "Observado", variant: "warning" },
  NO_DEDUCTIBLE: { texto: "No deducible", variant: "danger" },
  NOT_APPLICABLE: { texto: "No aplica", variant: "neutral" },
};

interface DraftRegla {
  id: string | null;
  nombre: string;
  criterioTipo: CriterioReglaPersonalizada;
  criterioValor: string;
  accion: AccionReglaPersonalizada;
  porcentajeDeducible: number;
  aplicaIvaProporcional: boolean;
  bloquearLoteMasivo: boolean;
  fundamentoONota: string;
  activa: boolean;
}

function crearDraftVacio(): DraftRegla {
  return {
    id: null,
    nombre: "",
    criterioTipo: "rfc_emisor",
    criterioValor: "",
    accion: "NO_DEDUCTIBLE",
    porcentajeDeducible: 50,
    aplicaIvaProporcional: true,
    bloquearLoteMasivo: true,
    fundamentoONota: "",
    activa: true,
  };
}

const fmtMxn = (n: number) =>
  n.toLocaleString("es-MX", { style: "currency", currency: "MXN", maximumFractionDigits: 2 });

export function ConfigReglasDeducibilidadPanel({
  organizationId,
  legalEntityId,
  entityRfc,
  entityName,
  taxRegime,
  puedeEditar,
}: Props) {
  const [cargando, setCargando] = useState(true);
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [hayCambiosSinGuardar, setHayCambiosSinGuardar] = useState(false);

  const [politica, setPolitica] = useState<PoliticaDeducibilidadCliente>({
    ...POLITICA_DEDUCIBILIDAD_DEFAULT,
  });
  const [reglas, setReglas] = useState<ReglaPersonalizadaDeducibilidad[]>([]);
  const [actualizadoEn, setActualizadoEn] = useState<string | null>(null);

  // Editor de regla
  const [editorAbierto, setEditorAbierto] = useState(false);
  const [draft, setDraft] = useState<DraftRegla>(() => crearDraftVacio());
  const [errorRegla, setErrorRegla] = useState<string | null>(null);

  // Simulador rápido
  const [simAbierto, setSimAbierto] = useState(false);
  const [simInput, setSimInput] = useState({
    rfcEmisor: "PROV900101AB1",
    claveProdServ: "80101500",
    descripcion: "Servicios de consultoría estratégica",
    usoCfdi: "G03",
    paymentMethod: "PUE",
    paymentForm: "03",
    subtotal: 10000,
    iva: 1600,
    retIsr: 0,
  });

  const cargar = useCallback(async () => {
    if (!organizationId || !legalEntityId) return;
    setCargando(true);
    setError(null);
    try {
      const cfg = await cargarConfigDeducibilidadCliente(organizationId, legalEntityId);
      setPolitica(cfg.politica);
      setReglas(cfg.reglas);
      setActualizadoEn(cfg.actualizadoEn);
      setHayCambiosSinGuardar(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudieron cargar las reglas del cliente.");
    } finally {
      setCargando(false);
    }
  }, [organizationId, legalEntityId]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  const guardarCambios = async () => {
    if (!puedeEditar) return;
    setGuardando(true);
    setError(null);
    setAviso(null);
    try {
      const saved = await guardarConfigDeducibilidadCliente({
        organizationId,
        legalEntityId,
        politica,
        reglas,
      });
      setPolitica(saved.politica);
      setReglas(saved.reglas);
      setActualizadoEn(saved.actualizadoEn);
      setHayCambiosSinGuardar(false);
      setAviso(
        `Reglas y políticas guardadas para ${entityName}. Aplican de inmediato en Facturas, Escudo Fiscal y Lotes similares.`,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo guardar la configuración.");
    } finally {
      setGuardando(false);
    }
  };

  const aplicarPlantilla = (tplId: string) => {
    const tpl = PLANTILLAS_REGLAS_DESPACHO.find((t) => t.id === tplId);
    if (!tpl) return;
    setDraft({
      id: null,
      nombre: tpl.regla.nombre,
      criterioTipo: tpl.regla.criterioTipo,
      criterioValor: tpl.regla.criterioValor,
      accion: tpl.regla.accion,
      porcentajeDeducible: tpl.regla.porcentajeDeducible,
      aplicaIvaProporcional: tpl.regla.aplicaIvaProporcional,
      bloquearLoteMasivo: tpl.regla.bloquearLoteMasivo,
      fundamentoONota: tpl.regla.fundamentoONota,
      activa: tpl.regla.activa,
    });
    setErrorRegla(null);
    setEditorAbierto(true);
  };

  const abrirEdicion = (r: ReglaPersonalizadaDeducibilidad) => {
    setDraft({
      id: r.id,
      nombre: r.nombre,
      criterioTipo: r.criterioTipo,
      criterioValor: r.criterioValor,
      accion: r.accion,
      porcentajeDeducible: r.porcentajeDeducible,
      aplicaIvaProporcional: r.aplicaIvaProporcional,
      bloquearLoteMasivo: r.bloquearLoteMasivo,
      fundamentoONota: r.fundamentoONota,
      activa: r.activa,
    });
    setErrorRegla(null);
    setEditorAbierto(true);
  };

  const confirmarReglaEnLista = () => {
    const { id: _draftId, ...reglaSinId } = draft;
    const err = validarReglaPersonalizada(reglaSinId);
    if (err) {
      setErrorRegla(err);
      return;
    }

    const ahora = new Date().toISOString();
    const valorNormalizado = normalizarCriterioValor(draft.criterioTipo, draft.criterioValor);
    const pct =
      draft.accion === "DEDUCTIBLE_100"
        ? 100
        : draft.accion === "PARCIALMENTE_DEDUCIBLE"
          ? Number(draft.porcentajeDeducible)
          : 0;

    if (draft.id) {
      setReglas((prev) =>
        prev.map((item) =>
          item.id === draft.id
            ? {
                ...item,
                nombre: draft.nombre.trim(),
                criterioTipo: draft.criterioTipo,
                criterioValor: valorNormalizado,
                accion: draft.accion,
                porcentajeDeducible: pct,
                aplicaIvaProporcional: draft.aplicaIvaProporcional,
                bloquearLoteMasivo: draft.bloquearLoteMasivo,
                fundamentoONota: draft.fundamentoONota.trim(),
                activa: draft.activa,
                actualizadoEn: ahora,
              }
            : item,
        ),
      );
    } else {
      const nueva: ReglaPersonalizadaDeducibilidad = {
        id: `reg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        nombre: draft.nombre.trim(),
        criterioTipo: draft.criterioTipo,
        criterioValor: valorNormalizado,
        accion: draft.accion,
        porcentajeDeducible: pct,
        aplicaIvaProporcional: draft.aplicaIvaProporcional,
        bloquearLoteMasivo: draft.bloquearLoteMasivo,
        fundamentoONota: draft.fundamentoONota.trim(),
        activa: draft.activa,
        creadoEn: ahora,
        actualizadoEn: ahora,
      };
      setReglas((prev) => [nueva, ...prev]);
    }

    setHayCambiosSinGuardar(true);
    setEditorAbierto(false);
    setDraft(crearDraftVacio());
    setErrorRegla(null);
    setAviso(null);
  };

  const alternarActiva = (id: string) => {
    setReglas((prev) =>
      prev.map((r) =>
        r.id === id ? { ...r, activa: !r.activa, actualizadoEn: new Date().toISOString() } : r,
      ),
    );
    setHayCambiosSinGuardar(true);
    setAviso(null);
  };

  const eliminarRegla = (id: string) => {
    setReglas((prev) => prev.filter((r) => r.id !== id));
    setHayCambiosSinGuardar(true);
    setAviso(null);
  };

  const configBorrador: ConfigReglasDeducibilidadCliente = useMemo(
    () => ({
      organizationId,
      legalEntityId,
      politica,
      reglas,
      actualizadoEn: actualizadoEn ?? new Date().toISOString(),
      actualizadoPor: null,
    }),
    [organizationId, legalEntityId, politica, reglas, actualizadoEn],
  );

  const simulacionResultado = useMemo(() => {
    if (!simAbierto) return null;
    const sub = Number(simInput.subtotal) || 0;
    const iva = Number(simInput.iva) || 0;
    return evaluarDeducibilidadFiscalCfdi({
      cfdiType: "I",
      direccion: "recibida",
      uuid: "11111111-1111-4111-8111-111111111111",
      rfcEmisor: simInput.rfcEmisor || "XAXX010101000",
      rfcReceptor: entityRfc || "EMP010101AAA",
      regimenReceptor: taxRegime ?? "601",
      usoCfdi: simInput.usoCfdi,
      subtotal: sub,
      ivaTrasladado: iva,
      total: sub + iva,
      retIsr: Number(simInput.retIsr) || 0,
      paymentMethod: simInput.paymentMethod,
      paymentForm: simInput.paymentForm,
      repCount: simInput.paymentMethod === "PPD" ? 0 : null,
      configCliente: configBorrador,
      conceptos: [
        {
          claveProdServ: simInput.claveProdServ,
          descripcion: simInput.descripcion,
          importe: sub,
          iva,
        },
      ],
    });
  }, [simAbierto, simInput, entityRfc, taxRegime, configBorrador]);

  const reglasActivasCount = reglas.filter((r) => r.activa).length;

  if (cargando) {
    return (
      <div className="py-8 text-center font-body-sm text-on-surface-variant" role="status">
        Cargando políticas y reglas personalizadas de deducibilidad…
      </div>
    );
  }

  return (
    <div className="space-y-space-md">
      {/* Encabezado del panel */}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-outline-variant pb-space-sm">
        <div>
          <div className="flex items-center gap-2">
            <SlidersHorizontal size={16} className="text-primary" aria-hidden="true" />
            <h2 className="font-label-md font-semibold text-on-surface">
              Reglas de deducibilidad del cliente
            </h2>
          </div>
          <p className="mt-1 font-body-sm text-on-surface-variant">
            {entityRfc} · {reglasActivasCount} regla{reglasActivasCount === 1 ? "" : "s"} activa
            {reglasActivasCount === 1 ? "" : "s"} · IVA acreditable{" "}
            <span className="font-mono-data text-on-surface">
              {politica.porcentajeAcreditamientoIva}%
            </span>
            {actualizadoEn
              ? ` · Última actualización ${new Date(actualizadoEn).toLocaleDateString("es-MX", { day: "2-digit", month: "short", year: "numeric" })}`
              : ""}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="whitespace-nowrap shrink-0"
            onClick={() => setSimAbierto((v) => !v)}
          >
            <FlaskConical size={14} /> {simAbierto ? "Ocultar probador" : "Probar criterio"}
          </Button>
          <Button
            type="button"
            size="sm"
            className="whitespace-nowrap shrink-0"
            disabled={!puedeEditar || guardando}
            onClick={() => void guardarCambios()}
          >
            <Save size={14} />{" "}
            {guardando
              ? "Guardando…"
              : hayCambiosSinGuardar
                ? "Guardar cambios *"
                : "Guardar reglas"}
          </Button>
        </div>
      </div>

      {error && (
        <p
          role="alert"
          className="rounded-lg border border-error/40 bg-error-container/25 p-3 font-body-sm text-error"
        >
          {error}
        </p>
      )}
      {aviso && (
        <p
          role="status"
          className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 font-body-sm text-emerald-900"
        >
          <Check size={15} className="shrink-0" aria-hidden="true" />
          <span>{aviso}</span>
        </p>
      )}

      {/* Aviso de jerarquía legal */}
      <div className="flex items-start gap-2.5 rounded-lg border border-outline-variant bg-surface-container-low px-3.5 py-2.5">
        <ShieldCheck size={16} className="mt-0.5 shrink-0 text-primary" aria-hidden="true" />
        <p className="font-body-sm text-on-surface-variant">
          Las reglas personalizadas ajustan el criterio operativo del cliente sin desactivar
          candados legales obligatorios del SAT (CFDI cancelado, lista 69-B definitivo, efectivo
          mayor a $2,000, combustible en efectivo o UsoCFDI S01).
        </p>
      </div>

      {/* 1. Parámetros y política fiscal del cliente */}
      <section aria-labelledby="politica-cliente-heading" className="space-y-space-sm">
        <div className="flex items-center justify-between gap-2">
          <h3 id="politica-cliente-heading" className="font-label-sm font-semibold text-on-surface">
            Política fiscal base del cliente
          </h3>
          {puedeEditar && (
            <button
              type="button"
              onClick={() => {
                setPolitica({ ...POLITICA_DEDUCIBILIDAD_DEFAULT });
                setHayCambiosSinGuardar(true);
                setAviso(null);
              }}
              className="inline-flex items-center gap-1 font-label-xs text-on-surface-variant hover:text-on-surface"
            >
              <RotateCcw size={12} /> Restablecer estándar SAT
            </button>
          )}
        </div>

        <div className="grid gap-space-sm sm:grid-cols-3">
          <label className="block font-label-xs text-on-surface-variant">
            Criterio de flujo en PPD sin REP (ISR)
            <select
              disabled={!puedeEditar}
              value={politica.modoFlujoEfectivo}
              onChange={(e) => {
                setPolitica((p) => ({
                  ...p,
                  modoFlujoEfectivo: e.target.value as ModoFlujoEfectivoCliente,
                }));
                setHayCambiosSinGuardar(true);
                setAviso(null);
              }}
              className={INPUT + " mt-1"}
            >
              <option value="automatico">
                Automático según régimen SAT ({taxRegime || "601"})
              </option>
              <option value="flujo_efectivo">Flujo de efectivo (diferir ISR sin REP)</option>
              <option value="general_devengado">General devengado (solo difiere IVA)</option>
            </select>
          </label>

          <label className="block font-label-xs text-on-surface-variant">
            Acreditamiento de IVA (Art. 5 V LIVA, %)
            <input
              type="number"
              min={0}
              max={100}
              step="0.01"
              disabled={!puedeEditar}
              value={politica.porcentajeAcreditamientoIva}
              onChange={(e) => {
                const v = Math.max(0, Math.min(100, Number(e.target.value) || 0));
                setPolitica((p) => ({ ...p, porcentajeAcreditamientoIva: v }));
                setHayCambiosSinGuardar(true);
                setAviso(null);
              }}
              className={INPUT + " mt-1 font-mono-data"}
            />
          </label>

          <label className="block font-label-xs text-on-surface-variant">
            Tope interno de caja chica (MXN)
            <input
              type="number"
              min={0}
              step="50"
              disabled={!puedeEditar}
              placeholder="Sin tope interno"
              value={politica.topeCajaChicaMxn ?? ""}
              onChange={(e) => {
                const raw = e.target.value.trim();
                const parsed = raw === "" ? null : Math.max(0, Number(raw) || 0);
                setPolitica((p) => ({ ...p, topeCajaChicaMxn: parsed }));
                setHayCambiosSinGuardar(true);
                setAviso(null);
              }}
              className={INPUT + " mt-1 font-mono-data"}
            />
          </label>
        </div>

        <div className="grid gap-2 pt-1 sm:grid-cols-3">
          <label className="flex items-start gap-2 rounded-lg border border-outline-variant p-2.5 font-body-sm text-on-surface">
            <input
              type="checkbox"
              disabled={!puedeEditar}
              checked={politica.vehiculoElectricoOHibridoPorDefecto}
              onChange={(e) => {
                setPolitica((p) => ({
                  ...p,
                  vehiculoElectricoOHibridoPorDefecto: e.target.checked,
                }));
                setHayCambiosSinGuardar(true);
                setAviso(null);
              }}
              className="mt-0.5"
            />
            <span>
              <span className="block font-label-sm font-medium">Vehículos eléctricos/híbridos</span>
              <span className="font-label-xs text-on-surface-variant">
                Aplica tope de $250,000 compra y $285/día en renta.
              </span>
            </span>
          </label>

          <label className="flex items-start gap-2 rounded-lg border border-outline-variant p-2.5 font-body-sm text-on-surface">
            <input
              type="checkbox"
              disabled={!puedeEditar}
              checked={politica.tratarRestaurantesComoViaticoPorDefecto}
              onChange={(e) => {
                setPolitica((p) => ({
                  ...p,
                  tratarRestaurantesComoViaticoPorDefecto: e.target.checked,
                }));
                setHayCambiosSinGuardar(true);
                setAviso(null);
              }}
              className="mt-0.5"
            />
            <span>
              <span className="block font-label-sm font-medium">
                Alimentos en viaje (&gt;50 km)
              </span>
              <span className="font-label-xs text-on-surface-variant">
                Evita recorte automático al 8.5% cuando el giro opera en campo.
              </span>
            </span>
          </label>

          <label className="flex items-start gap-2 rounded-lg border border-outline-variant p-2.5 font-body-sm text-on-surface">
            <input
              type="checkbox"
              disabled={!puedeEditar}
              checked={politica.bloquearSinRetencionPfPm}
              onChange={(e) => {
                setPolitica((p) => ({ ...p, bloquearSinRetencionPfPm: e.target.checked }));
                setHayCambiosSinGuardar(true);
                setAviso(null);
              }}
              className="mt-0.5"
            />
            <span>
              <span className="block font-label-sm font-medium">Bloquear PF→PM sin retención</span>
              <span className="font-label-xs text-on-surface-variant">
                Marca No Deducible (no solo advertencia) si falta retener ISR/IVA.
              </span>
            </span>
          </label>
        </div>
      </section>

      {/* 2. Reglas personalizadas */}
      <section
        aria-labelledby="reglas-pers-heading"
        className="space-y-space-sm border-t border-outline-variant pt-space-md"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 id="reglas-pers-heading" className="font-label-sm font-semibold text-on-surface">
              Reglas por proveedor, ClaveProdServ o concepto
            </h3>
            <p className="font-label-xs text-on-surface-variant">
              Prioriza excepciones recurrentes del cliente para que el despacho no reclasifique cada
              mes.
            </p>
          </div>
          {puedeEditar && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="whitespace-nowrap shrink-0"
              onClick={() => {
                setDraft(crearDraftVacio());
                setErrorRegla(null);
                setEditorAbierto(true);
              }}
            >
              <Plus size={14} /> Nueva regla
            </Button>
          )}
        </div>

        {/* Plantillas sugeridas */}
        {puedeEditar && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-label-xs text-on-surface-variant">Plantillas rápidas:</span>
            {PLANTILLAS_REGLAS_DESPACHO.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                onClick={() => aplicarPlantilla(tpl.id)}
                title={tpl.descripcion}
                className="rounded-lg border border-outline-variant bg-surface px-2.5 py-1 font-label-xs text-on-surface hover:bg-surface-container-low"
              >
                + {tpl.etiqueta}
              </button>
            ))}
          </div>
        )}

        {/* Formulario inline de creación / edición */}
        {editorAbierto && (
          <div
            aria-label="Editor de regla personalizada"
            className="space-y-space-sm rounded-xl border border-primary/40 bg-surface-container-low p-space-sm"
          >
            <div className="flex items-center justify-between gap-2">
              <p className="font-label-sm font-semibold text-on-surface">
                {draft.id ? "Editar regla personalizada" : "Nueva regla personalizada"}
              </p>
              <button
                type="button"
                onClick={() => {
                  setEditorAbierto(false);
                  setErrorRegla(null);
                }}
                className="font-label-xs text-on-surface-variant hover:text-on-surface"
              >
                Cancelar
              </button>
            </div>

            {errorRegla && (
              <p
                role="alert"
                className="rounded-lg bg-error-container/30 px-3 py-2 font-body-sm text-error"
              >
                {errorRegla}
              </p>
            )}

            <div className="grid gap-space-sm sm:grid-cols-2">
              <label className="block font-label-xs text-on-surface-variant">
                Nombre de la regla
                <input
                  value={draft.nombre}
                  onChange={(e) => setDraft((d) => ({ ...d, nombre: e.target.value }))}
                  placeholder="Ej. Seguros médicos no deducibles"
                  className={INPUT + " mt-1"}
                />
              </label>

              <div className="grid grid-cols-2 gap-2">
                <label className="block font-label-xs text-on-surface-variant">
                  Criterio
                  <select
                    value={draft.criterioTipo}
                    onChange={(e) =>
                      setDraft((d) => ({
                        ...d,
                        criterioTipo: e.target.value as CriterioReglaPersonalizada,
                      }))
                    }
                    className={INPUT + " mt-1"}
                  >
                    <option value="rfc_emisor">RFC emisor</option>
                    <option value="clave_prodserv">ClaveProdServ (prefijo)</option>
                    <option value="uso_cfdi">UsoCFDI</option>
                    <option value="forma_pago">Forma de pago</option>
                    <option value="concepto_texto">Palabra en concepto</option>
                  </select>
                </label>

                <label className="block font-label-xs text-on-surface-variant">
                  Valor a coincidir
                  <input
                    value={draft.criterioValor}
                    onChange={(e) => setDraft((d) => ({ ...d, criterioValor: e.target.value }))}
                    placeholder={PLACEHOLDER_CRITERIO[draft.criterioTipo]}
                    className={INPUT + " mt-1 font-mono-data"}
                  />
                </label>
              </div>
            </div>

            <div className="grid gap-space-sm sm:grid-cols-3">
              <label className="block font-label-xs text-on-surface-variant">
                Dictamen a aplicar
                <select
                  value={draft.accion}
                  onChange={(e) => {
                    const acc = e.target.value as AccionReglaPersonalizada;
                    setDraft((d) => ({
                      ...d,
                      accion: acc,
                      bloquearLoteMasivo: acc !== "DEDUCTIBLE_100",
                    }));
                  }}
                  className={INPUT + " mt-1"}
                >
                  <option value="NO_DEDUCTIBLE">No deducible (0%)</option>
                  <option value="PARCIALMENTE_DEDUCIBLE">Parcialmente deducible (%)</option>
                  <option value="OBSERVADO">Observado (revisión obligatoria)</option>
                  <option value="DEDUCTIBLE_100">Deducible 100% (validado)</option>
                </select>
              </label>

              {draft.accion === "PARCIALMENTE_DEDUCIBLE" ? (
                <label className="block font-label-xs text-on-surface-variant">
                  Porcentaje deducible ISR (%)
                  <input
                    type="number"
                    min={1}
                    max={99}
                    step="0.5"
                    value={draft.porcentajeDeducible}
                    onChange={(e) =>
                      setDraft((d) => ({ ...d, porcentajeDeducible: Number(e.target.value) || 0 }))
                    }
                    className={INPUT + " mt-1 font-mono-data"}
                  />
                </label>
              ) : (
                <div className="hidden sm:block" />
              )}

              <label className="block font-label-xs text-on-surface-variant">
                Fundamento o nota del despacho
                <input
                  value={draft.fundamentoONota}
                  onChange={(e) => setDraft((d) => ({ ...d, fundamentoONota: e.target.value }))}
                  placeholder="Ej. Art. 27 I LISR · Fuera del giro"
                  className={INPUT + " mt-1"}
                />
              </label>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="flex flex-wrap gap-4">
                {draft.accion === "PARCIALMENTE_DEDUCIBLE" && (
                  <label className="flex items-center gap-2 font-body-sm text-on-surface">
                    <input
                      type="checkbox"
                      checked={draft.aplicaIvaProporcional}
                      onChange={(e) =>
                        setDraft((d) => ({ ...d, aplicaIvaProporcional: e.target.checked }))
                      }
                    />
                    Prorratear IVA acreditable al mismo %
                  </label>
                )}
                <label className="flex items-center gap-2 font-body-sm text-on-surface">
                  <input
                    type="checkbox"
                    checked={draft.bloquearLoteMasivo}
                    onChange={(e) =>
                      setDraft((d) => ({ ...d, bloquearLoteMasivo: e.target.checked }))
                    }
                  />
                  Bloquear confirmación masiva en lote
                </label>
              </div>

              <Button
                type="button"
                size="sm"
                className="whitespace-nowrap shrink-0"
                onClick={confirmarReglaEnLista}
              >
                <Check size={14} /> {draft.id ? "Actualizar regla" : "Agregar a la lista"}
              </Button>
            </div>
          </div>
        )}

        {/* Tabla / estado vacío */}
        {reglas.length === 0 ? (
          <div className="rounded-xl border border-dashed border-outline-variant p-6 text-center">
            <p className="font-label-sm font-semibold text-on-surface">
              Sin reglas personalizadas registradas para {entityName}
            </p>
            <p className="mt-1 font-body-sm text-on-surface-variant">
              El cliente opera con las reglas generales de LISR/LIVA y la política base configurada
              arriba. Agrega una regla si deseas marcar un proveedor, ClaveProdServ o concepto.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-outline-variant">
            <table className="w-full min-w-[660px] text-left">
              <thead>
                <tr className="border-b border-outline-variant bg-surface-container-low font-label-xs uppercase tracking-wider text-on-surface-variant">
                  <th className="px-3 py-2">Regla</th>
                  <th className="px-3 py-2">Criterio</th>
                  <th className="px-3 py-2">Dictamen</th>
                  <th className="px-3 py-2">Estado</th>
                  <th className="px-3 py-2 text-right">Acciones</th>
                </tr>
              </thead>
              <tbody>
                {reglas.map((r) => {
                  const metaAccion = ETIQUETA_ACCION[r.accion];
                  return (
                    <tr
                      key={r.id}
                      className="border-b border-outline-variant/60 last:border-0 hover:bg-surface-container-low/50"
                    >
                      <td className="px-3 py-2.5">
                        <p className="font-label-sm font-semibold text-on-surface">{r.nombre}</p>
                        {r.fundamentoONota && (
                          <p className="mt-0.5 font-label-xs text-on-surface-variant">
                            {r.fundamentoONota}
                          </p>
                        )}
                      </td>
                      <td className="px-3 py-2.5">
                        <span className="block font-label-xs text-on-surface-variant">
                          {ETIQUETA_CRITERIO[r.criterioTipo]}
                        </span>
                        <span className="font-mono-data text-[13px] font-medium text-on-surface">
                          {r.criterioValor}
                        </span>
                      </td>
                      <td className="px-3 py-2.5">
                        <Badge variant={metaAccion.variant}>
                          {r.accion === "PARCIALMENTE_DEDUCIBLE"
                            ? `${r.porcentajeDeducible}% deducible`
                            : metaAccion.texto}
                        </Badge>
                        {r.bloquearLoteMasivo && (
                          <span className="mt-1 block font-label-xs text-on-surface-variant">
                            Bloquea lote masivo
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2.5 font-label-xs text-on-surface-variant">
                        {r.activa ? "Activa" : "Pausada"}
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="flex justify-end gap-1.5">
                          <button
                            type="button"
                            disabled={!puedeEditar}
                            onClick={() => alternarActiva(r.id)}
                            title={r.activa ? "Pausar regla" : "Activar regla"}
                            className="inline-flex h-8 items-center gap-1 rounded-lg border border-outline-variant px-2 font-label-xs text-on-surface-variant hover:bg-surface-container-low disabled:opacity-50"
                          >
                            {r.activa ? <Pause size={12} /> : <Play size={12} />}
                            {r.activa ? "Pausar" : "Activar"}
                          </button>
                          <button
                            type="button"
                            disabled={!puedeEditar}
                            onClick={() => abrirEdicion(r)}
                            title="Editar regla"
                            className="inline-flex h-8 items-center gap-1 rounded-lg border border-outline-variant px-2 font-label-xs text-on-surface-variant hover:bg-surface-container-low disabled:opacity-50"
                          >
                            <Edit3 size={12} /> Editar
                          </button>
                          <button
                            type="button"
                            disabled={!puedeEditar}
                            onClick={() => eliminarRegla(r.id)}
                            title="Eliminar regla"
                            className="inline-flex h-8 items-center gap-1 rounded-lg border border-outline-variant px-2 font-label-xs text-error hover:bg-error-container/20 disabled:opacity-50"
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* 3. Probador rápido en vivo */}
      {simAbierto && (
        <section
          aria-label="Simulador de dictamen con las reglas del cliente"
          className="space-y-space-sm rounded-xl border border-outline-variant bg-surface-container-low p-space-sm"
        >
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-label-sm font-semibold text-on-surface">
              Probador rápido de criterio (borrador actual)
            </h3>
            <span className="font-label-xs text-on-surface-variant">
              Evalúa en vivo sin modificar XMLs ni pólizas reales
            </span>
          </div>

          <div className="grid gap-2 sm:grid-cols-4">
            <label className="block font-label-xs text-on-surface-variant">
              RFC emisor
              <input
                value={simInput.rfcEmisor}
                onChange={(e) => setSimInput((s) => ({ ...s, rfcEmisor: e.target.value }))}
                className={INPUT + " mt-1 font-mono-data"}
              />
            </label>
            <label className="block font-label-xs text-on-surface-variant">
              ClaveProdServ
              <input
                value={simInput.claveProdServ}
                onChange={(e) => setSimInput((s) => ({ ...s, claveProdServ: e.target.value }))}
                className={INPUT + " mt-1 font-mono-data"}
              />
            </label>
            <label className="block font-label-xs text-on-surface-variant">
              UsoCFDI
              <input
                value={simInput.usoCfdi}
                onChange={(e) => setSimInput((s) => ({ ...s, usoCfdi: e.target.value }))}
                className={INPUT + " mt-1 font-mono-data"}
              />
            </label>
            <label className="block font-label-xs text-on-surface-variant">
              Método / Forma
              <div className="mt-1 flex gap-1.5">
                <select
                  value={simInput.paymentMethod}
                  onChange={(e) => setSimInput((s) => ({ ...s, paymentMethod: e.target.value }))}
                  className={INPUT}
                >
                  <option value="PUE">PUE</option>
                  <option value="PPD">PPD</option>
                </select>
                <input
                  value={simInput.paymentForm}
                  maxLength={2}
                  onChange={(e) => setSimInput((s) => ({ ...s, paymentForm: e.target.value }))}
                  className={INPUT + " w-16 font-mono-data"}
                />
              </div>
            </label>
          </div>

          <div className="grid gap-2 sm:grid-cols-3">
            <label className="block font-label-xs text-on-surface-variant">
              Descripción de concepto
              <input
                value={simInput.descripcion}
                onChange={(e) => setSimInput((s) => ({ ...s, descripcion: e.target.value }))}
                className={INPUT + " mt-1"}
              />
            </label>
            <label className="block font-label-xs text-on-surface-variant">
              Subtotal (MXN)
              <input
                type="number"
                min={0}
                value={simInput.subtotal}
                onChange={(e) => {
                  const sub = Math.max(0, Number(e.target.value) || 0);
                  setSimInput((s) => ({ ...s, subtotal: sub, iva: Math.round(sub * 16) / 100 }));
                }}
                className={INPUT + " mt-1 font-mono-data"}
              />
            </label>
            <label className="block font-label-xs text-on-surface-variant">
              IVA trasladado (MXN)
              <input
                type="number"
                min={0}
                value={simInput.iva}
                onChange={(e) =>
                  setSimInput((s) => ({ ...s, iva: Math.max(0, Number(e.target.value) || 0) }))
                }
                className={INPUT + " mt-1 font-mono-data"}
              />
            </label>
          </div>

          {simulacionResultado && (
            <div className="rounded-lg border border-outline-variant bg-surface p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-label-sm font-semibold text-on-surface">
                  Resultado del motor automático
                </span>
                <Badge
                  variant={ETIQUETA_DICTAMEN[simulacionResultado.status]?.variant ?? "neutral"}
                >
                  {ETIQUETA_DICTAMEN[simulacionResultado.status]?.texto ??
                    simulacionResultado.status}
                  {simulacionResultado.status === "PARCIALMENTE_DEDUCIBLE" &&
                  simulacionResultado.porcentajeDeducible !== undefined
                    ? ` (${simulacionResultado.porcentajeDeducible}%)`
                    : ""}
                </Badge>
              </div>
              <dl className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
                <div>
                  <dt className="font-label-xs text-on-surface-variant">Deducible ISR</dt>
                  <dd className="font-mono-data font-label-sm font-semibold text-on-surface">
                    {fmtMxn(simulacionResultado.deductibleAmount)}
                  </dd>
                </div>
                <div>
                  <dt className="font-label-xs text-on-surface-variant">No deducible</dt>
                  <dd className="font-mono-data font-label-sm font-semibold text-on-surface">
                    {fmtMxn(simulacionResultado.nonDeductibleAmount)}
                  </dd>
                </div>
                <div>
                  <dt className="font-label-xs text-on-surface-variant">IVA acreditable</dt>
                  <dd className="font-mono-data font-label-sm font-semibold text-on-surface">
                    {fmtMxn(simulacionResultado.ivaAccreditable)}
                  </dd>
                </div>
                <div>
                  <dt className="font-label-xs text-on-surface-variant">
                    IVA pendiente / no acred.
                  </dt>
                  <dd className="font-mono-data font-label-sm font-semibold text-on-surface">
                    {fmtMxn(
                      (simulacionResultado.ivaDiferidoPpd ?? 0) > 0
                        ? (simulacionResultado.ivaDiferidoPpd ?? 0)
                        : simulacionResultado.ivaNonAccreditable,
                    )}
                  </dd>
                </div>
              </dl>
              {simulacionResultado.observations.length > 0 && (
                <ul className="mt-2 list-disc space-y-0.5 pl-4 font-label-xs text-on-surface-variant">
                  {simulacionResultado.observations.slice(0, 4).map((obs, idx) => (
                    <li key={idx}>{obs}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
