// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Obligaciones fiscales (calendario de cumplimiento SAT)
 * ---------------------------------------------------------------------------
 * Tablero mensual por entidad: qué obliga el período, cuándo vence y en qué estado va.
 * El flujo es explícito y auditable:
 *
 *   pendiente → calculada → revisada → presentada (con acuse) → pagada (con comprobante)
 *   cualquiera → no aplica (con motivo) · no aplica → pendiente (reabrir)
 *
 * La pantalla NO presenta declaraciones: registra el estado y exige evidencia. Es el tablero
 * operativo que evita llegar al día 17 sin saber qué falta.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useAuth } from "@/kontia/contexts/AuthContext";
import { getSupabase } from "@/kontia/lib/supabase";
import { cargarEmpresasYActiva } from "@/kontia/hooks/useActiveEntity";
import { Badge } from "@/kontia/components/ui/badge";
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
  cambiarEstadoObligacion,
  construirObligacionAnual,
  contarMesesCerradosDelEjercicio,
  dineroObligacion,
  estadoVencimiento,
  ETIQUETAS_ESTADO,
  generarObligacionAnual,
  generarObligacionesPeriodo,
  listarObligacionAnual,
  listarObligaciones,
  resumenObligaciones,
  type EstadoObligacion,
  type ObligacionRow,
} from "@/kontia/services/obligacionesService";
import { evaluarDependencias, type Regimen } from "@/kontia/services/calendarioFiscalService";
import {
  esMigracionEvidenciaPendiente,
  listarEvidenciasPeriodo,
  type ObligacionEvidencia,
} from "@/kontia/services/obligacionEvidenciaService";
import { ExpedienteObligacionModal } from "@/kontia/components/obligaciones/ExpedienteObligacionModal";
import {
  aCentavos,
  acumularIngresosYDeducciones,
  calcularCoeficienteUtilidad,
  calcularIvaSugerido,
  calcularIsrSugerido,
  calculoDesactualizado,
  deCentavos,
  dineroCalculo,
  obtenerSaldoAFavorIvaAnterior,
  persistirCalculoSugerido,
  type CalculoIva,
  type CalculoIsr,
  type CuentaFiscal,
} from "@/kontia/services/calculoImpuestosService";
import { calcularBalanza } from "@/kontia/services/contabilidad/calcularBalanza";
import { cargarDatosContables } from "@/kontia/services/contabilidad/cargarDatosContables";
import {
  cargarAnalisisRetenciones,
  persistirRetencionesSugeridas,
  type AnalisisRetencionesPeriodo,
  type EstadoConciliacionRetencion,
  type ImpuestoRetencion,
} from "@/kontia/services/retencionesService";
import { PreCierreMultiempresaPanel } from "@/kontia/components/cierre/PreCierreMultiempresaPanel";
import { CsfImporterPanel } from "@/kontia/components/csf/CsfImporterPanel";
import { ComparacionCruzadaIvaIsrPanel } from "@/kontia/components/obligaciones/ComparacionCruzadaIvaIsrPanel";

const INPUT =
  "w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-2 py-1.5 font-body-sm text-on-surface focus:outline-none focus:ring-1 focus:ring-primary";

type AccionTipo = "calculada" | "revisada" | "presentada" | "pagada" | "no_aplica" | "pendiente";

const ETIQUETA_ACCION: Record<AccionTipo, string> = {
  calculada: "Registrar cálculo",
  revisada: "Marcar revisada",
  presentada: "Presentar (acuse)",
  pagada: "Registrar pago",
  no_aplica: "No aplica",
  pendiente: "Reabrir",
};

const SIGUIENTE: Partial<Record<EstadoObligacion, AccionTipo>> = {
  pendiente: "calculada",
  calculada: "revisada",
  revisada: "presentada",
  presentada: "pagada",
};

const VARIANTE_ESTADO: Record<
  EstadoObligacion,
  "success" | "warning" | "danger" | "info" | "neutral"
> = {
  pendiente: "neutral",
  calculada: "info",
  revisada: "warning",
  presentada: "success",
  pagada: "success",
  no_aplica: "neutral",
};

const VARIANTE_VENCIMIENTO: Record<string, "danger" | "warning" | "danger" | "neutral"> = {
  vencida: "danger",
  vence_hoy: "danger",
  proxima: "warning",
  en_plazo: "neutral",
};

const TEXTO_VENCIMIENTO: Record<string, string> = {
  vencida: "Vencida",
  vence_hoy: "Vence hoy",
  proxima: "Próxima",
  en_plazo: "En plazo",
};

const ETIQUETA_RETENCION: Record<EstadoConciliacionRetencion, string> = {
  consistente: "Consistente",
  faltante: "Faltante",
  exceso: "Exceso",
  indeterminado: "Revisar",
  no_aplica: "No aplica",
};

const VARIANTE_RETENCION: Record<
  EstadoConciliacionRetencion,
  "success" | "warning" | "danger" | "info" | "neutral"
> = {
  consistente: "success",
  faltante: "danger",
  exceso: "warning",
  indeterminado: "warning",
  no_aplica: "neutral",
};

const esCumplida = (s: EstadoObligacion): boolean =>
  s === "presentada" || s === "pagada" || s === "no_aplica";

export function ObligacionesPage() {
  const { activeOrganization, user } = useAuth();
  const orgId = activeOrganization?.id ?? null;
  // Deep link: /obligaciones?periodo=2026-03
  const [searchParams] = useSearchParams();
  const [periodo, setPeriodo] = useState(() => {
    const param = searchParams.get("periodo");
    return param && /^\d{4}-\d{2}$/.test(param)
      ? param
      : new Intl.DateTimeFormat("en-CA", {
          timeZone: "America/Mexico_City",
          year: "numeric",
          month: "2-digit",
        })
          .format(new Date())
          .slice(0, 7);
  });
  const [entidad, setEntidad] = useState<{ id: string; rfc: string } | null>(null);
  /** Estado del domicilio fiscal (client_profiles): ajusta el vencimiento del ISN. */
  const [estado, setEstado] = useState<string | null>(null);
  const [regimen, setRegimen] = useState<Regimen>("601");
  const [incluirNomina, setIncluirNomina] = useState(false);
  const [rows, setRows] = useState<ObligacionRow[]>([]);
  /** Declaración anual del ejercicio: no depende del mes seleccionado. */
  const [anual, setAnual] = useState<ObligacionRow | null>(null);
  const [mesesCerrados, setMesesCerrados] = useState<number | null>(null);
  const [generandoAnual, setGenerandoAnual] = useState(false);
  const [evidencias, setEvidencias] = useState<ObligacionEvidencia[]>([]);
  const [migracionEvidenciaPendiente, setMigracionEvidenciaPendiente] = useState(false);
  const [expediente, setExpediente] = useState<ObligacionRow | null>(null);
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [accion, setAccion] = useState<{
    id: string;
    tipo: AccionTipo;
    valor: string;
    monto: string;
  } | null>(null);
  /** Cálculo sugerido desde la balanza (IVA Opción C; ISR Opción A con coeficiente anterior). */
  const [calculo, setCalculo] = useState<{
    obligacion: ObligacionRow;
    tipo: "iva" | "isr";
    iva?: CalculoIva;
    isr?: CalculoIsr;
    sugerido: string;
    importe: string;
    stale: boolean;
    cargando: boolean;
    /** Captura manual de retención de IVA (además de las cuentas iva_retenido). */
    retencionManual: string;
    ivaFilas?: CuentaFiscal[];
    saldoFavorCentavos?: number;
  } | null>(null);
  /** Motor de retenciones: ISR/IVA esperado vs lo retenido en los CFDI del período. */
  const [retencion, setRetencion] = useState<{
    obligacion: ObligacionRow;
    impuesto: ImpuestoRetencion;
    analisis: AnalisisRetencionesPeriodo | null;
    sugerido: string;
    importe: string;
    stale: boolean;
    cargando: boolean;
  } | null>(null);

  const hoy = useMemo(
    () =>
      new Intl.DateTimeFormat("en-CA", {
        timeZone: "America/Mexico_City",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(new Date()),
    [],
  );
  const [anio, mes] = useMemo(() => periodo.split("-").map(Number), [periodo]);

  const cargar = useCallback(async () => {
    if (!orgId) return;
    setCargando(true);
    setError(null);
    try {
      const sb = getSupabase();
      const { entities, activa } = await cargarEmpresasYActiva(orgId);
      const ent = entities.find((e) => e.id === activa) ?? null;
      if (!ent) {
        setEntidad(null);
        setEstado(null);
        setRows([]);
        return;
      }
      setEntidad({ id: ent.id, rfc: ent.rfc });
      const { data: perfil } = await sb
        .from("client_profiles")
        .select("state")
        .eq("organization_id", orgId)
        .eq("legal_entity_id", String(ent.id))
        .maybeSingle();
      setEstado(perfil?.state ? String(perfil.state) : null);

      // Régimen vigente del contribuyente en el período. La fuente de verdad es
      // `tax_registrations`; `legal_entities.tax_regime` quedó como referencia histórica.
      const inicioPeriodo = `${anio}-${String(mes).padStart(2, "0")}-01`;
      const finPeriodo = new Date(Date.UTC(anio, mes, 0)).toISOString().slice(0, 10);
      const { data: registros, error: errRegistros } = await sb
        .from("tax_registrations")
        .select("regime_code, review_status, valid_from, valid_to")
        .eq("organization_id", orgId)
        .eq("legal_entity_id", String(ent.id))
        .order("valid_from", { ascending: false });
      if (!errRegistros && registros) {
        const vigentes = registros.filter(
          (r) =>
            String(r.valid_from) <= finPeriodo &&
            (!r.valid_to || String(r.valid_to) >= inicioPeriodo) &&
            r.review_status !== "rechazada",
        );
        const candidato =
          vigentes.find((r) => r.review_status === "confirmada") ??
          vigentes[0] ??
          registros.find((r) => r.review_status === "confirmada") ??
          registros[0];
        const codigo = String(candidato?.regime_code ?? "601");
        setRegimen(codigo === "601" || codigo === "612" || codigo === "626" ? codigo : "601");
      }

      const filas = await listarObligaciones({
        organizationId: orgId,
        legalEntityId: String(ent.id),
        anio,
        mes,
      });
      setRows(filas);

      try {
        const [obligacionAnual, cerrados] = await Promise.all([
          listarObligacionAnual({
            organizationId: orgId,
            legalEntityId: String(ent.id),
            anio,
          }),
          contarMesesCerradosDelEjercicio({
            organizationId: orgId,
            legalEntityId: String(ent.id),
            anio,
          }),
        ]);
        setAnual(obligacionAnual);
        setMesesCerrados(cerrados);
      } catch {
        // El tablero mensual no debe caerse porque la anual no cargue.
        setAnual(null);
        setMesesCerrados(null);
      }

      try {
        const archivos = await listarEvidenciasPeriodo({
          organizationId: orgId,
          legalEntityId: String(ent.id),
          obligationIds: filas.map((f) => f.id),
        });
        setEvidencias(archivos);
        setMigracionEvidenciaPendiente(false);
      } catch (e) {
        if (esMigracionEvidenciaPendiente(e)) {
          setEvidencias([]);
          setMigracionEvidenciaPendiente(true);
        } else {
          setError((e as Error).message);
        }
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCargando(false);
    }
  }, [orgId, anio, mes]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  const resumen = useMemo(() => resumenObligaciones(rows, hoy), [rows, hoy]);
  const anualDef = useMemo(() => construirObligacionAnual({ anio, regimen }), [anio, regimen]);
  const bloqueosAnual = useMemo(
    () =>
      evaluarDependencias({
        key: "declaracion_anual",
        estados: {},
        mesesCerrados: mesesCerrados ?? 0,
      }),
    [mesesCerrados],
  );
  const evidenciasPorObligacion = useMemo(() => {
    const mapa: Record<string, ObligacionEvidencia[]> = {};
    for (const e of evidencias) (mapa[e.obligationId] ??= []).push(e);
    return mapa;
  }, [evidencias]);

  const generarAnual = async () => {
    if (!orgId || !entidad || !user) return;
    setGenerandoAnual(true);
    setError(null);
    setAviso(null);
    try {
      const r = await generarObligacionAnual({
        organizationId: orgId,
        legalEntityId: entidad.id,
        anio,
        regimen,
        creadoPor: user.id,
      });
      setAnual(r.row);
      setAviso(
        r.creada
          ? `Declaración anual ${anio} creada. Se gestiona en el tablero de diciembre.`
          : "La declaración anual de este ejercicio ya estaba generada.",
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setGenerandoAnual(false);
    }
  };

  const generar = async () => {
    if (!orgId || !entidad || !user) return;
    setError(null);
    try {
      const r = await generarObligacionesPeriodo({
        organizationId: orgId,
        legalEntityId: entidad.id,
        anio,
        mes,
        creadoPor: user.id,
        regimen,
        incluirNomina,
        estado,
      });
      setAviso(
        r.creadas === 0
          ? "Las obligaciones del período ya estaban generadas."
          : `${r.creadas} obligación(es) creadas para ${periodo} · régimen ${regimen}.`,
      );
      await cargar();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const confirmar = async () => {
    if (!orgId || !accion) return;
    setError(null);
    try {
      const monto = accion.monto.trim() === "" ? null : Number(accion.monto);
      if (monto !== null && (Number.isNaN(monto) || monto < 0)) {
        setError("El importe debe ser un número mayor o igual a cero.");
        return;
      }
      await cambiarEstadoObligacion({
        id: accion.id,
        organizationId: orgId,
        estado: accion.tipo,
        calculatedAmount: accion.tipo === "calculada" ? monto : undefined,
        presentedAmount: accion.tipo === "presentada" ? monto : undefined,
        paidAmount: accion.tipo === "pagada" ? monto : undefined,
        acuseRef: accion.tipo === "presentada" ? accion.valor : undefined,
        comprobanteRef: accion.tipo === "pagada" ? accion.valor : undefined,
        noAplicaMotivo: accion.tipo === "no_aplica" ? accion.valor : undefined,
      });
      setAviso(`Obligación actualizada a «${ETIQUETAS_ESTADO[accion.tipo]}».`);
      setAccion(null);
      await cargar();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const abrirCalculoSugerido = async (o: ObligacionRow) => {
    if (!orgId || !entidad) return;
    const tipo: "iva" | "isr" | null =
      o.obligationKey === "iva_mensual"
        ? "iva"
        : o.obligationKey === "isr_provisional"
          ? "isr"
          : null;
    if (!tipo) return;
    setError(null);
    setRetencion(null);
    setCalculo({
      obligacion: o,
      tipo,
      sugerido: "",
      importe: "",
      stale: false,
      cargando: true,
      retencionManual: "0.00",
    });
    try {
      const datos = await cargarDatosContables(entidad.id);
      const desde = `${anio}-${String(mes).padStart(2, "0")}-01`;
      const hasta = new Date(Date.UTC(anio, mes, 0)).toISOString().slice(0, 10);
      const filasMes = calcularBalanza(datos, { desde, hasta }).filas;
      if (tipo === "iva") {
        const saldoFavorAnterior = await obtenerSaldoAFavorIvaAnterior({
          organizationId: orgId,
          legalEntityId: entidad.id,
          anio,
          mes,
        });
        const iva = calcularIvaSugerido({
          filas: filasMes,
          saldoAFavorAnteriorCentavos: saldoFavorAnterior,
        });
        const sugeridoCentavos = iva.aCargoCentavos > 0 ? iva.aCargoCentavos : 0;
        const sugeridoTexto = deCentavos(sugeridoCentavos).toFixed(2);
        setCalculo({
          obligacion: o,
          tipo,
          iva,
          sugerido: sugeridoTexto,
          importe: sugeridoTexto,
          stale: calculoDesactualizado(o.calculationHash, iva.hash),
          cargando: false,
          retencionManual: "0.00",
          ivaFilas: filasMes,
          saldoFavorCentavos: saldoFavorAnterior,
        });
      } else {
        const filasAnterior = calcularBalanza(datos, {
          desde: `${anio - 1}-01-01`,
          hasta: `${anio - 1}-12-31`,
        }).filas;
        const acumuladoAnterior = acumularIngresosYDeducciones(filasAnterior);
        const anioAnterior = calcularCoeficienteUtilidad(acumuladoAnterior);
        const ingresosMes = acumularIngresosYDeducciones(filasMes).ingresosCentavos;
        const isr = calcularIsrSugerido({ anioAnterior, ingresosMesCentavos: ingresosMes });
        const sugeridoTexto = deCentavos(Math.max(0, isr.isrCentavos)).toFixed(2);
        setCalculo({
          obligacion: o,
          tipo,
          isr,
          sugerido: sugeridoTexto,
          importe: sugeridoTexto,
          stale: calculoDesactualizado(o.calculationHash, isr.hash),
          cargando: false,
          retencionManual: "0.00",
        });
      }
    } catch (e) {
      setError((e as Error).message);
      setCalculo(null);
    }
  };

  const abrirRetenciones = async (o: ObligacionRow) => {
    if (!orgId || !entidad) return;
    const impuesto: ImpuestoRetencion | null =
      o.obligationKey === "retenciones_iva"
        ? "IVA"
        : o.obligationKey === "retenciones_isr"
          ? "ISR"
          : null;
    if (!impuesto) return;
    setError(null);
    setCalculo(null);
    setRetencion({
      obligacion: o,
      impuesto,
      analisis: null,
      sugerido: "",
      importe: "",
      stale: false,
      cargando: true,
    });
    try {
      const analisis = await cargarAnalisisRetenciones({
        organizationId: orgId,
        legalEntityId: entidad.id,
        anio,
        mes,
      });
      const esperadoCentavos =
        impuesto === "IVA"
          ? analisis.resumen.esperadoIvaCentavos
          : analisis.resumen.esperadoIsrCentavos;
      const sugerido = deCentavos(esperadoCentavos).toFixed(2);
      setRetencion({
        obligacion: o,
        impuesto,
        analisis,
        sugerido,
        importe: sugerido,
        stale: Boolean(o.calculationHash && o.calculationHash !== analisis.hash),
        cargando: false,
      });
    } catch (e) {
      setError((e as Error).message);
      setRetencion(null);
    }
  };

  const confirmarRetenciones = async () => {
    if (!retencion?.analisis || !orgId || !entidad || !user) return;
    setError(null);
    try {
      if (!["pendiente", "calculada"].includes(retencion.obligacion.status)) {
        throw new Error(
          "La obligación no está abierta: reábrela desde la tabla antes de registrar el importe.",
        );
      }
      const centavos = aCentavos(retencion.importe);
      if (centavos < 0) throw new Error("El importe debe ser mayor o igual a cero.");
      const ajustado = centavos !== aCentavos(retencion.sugerido);
      await persistirRetencionesSugeridas({
        organizationId: orgId,
        legalEntityId: entidad.id,
        obligationId: retencion.obligacion.id,
        actorId: user.id,
        impuesto: retencion.impuesto,
        analisis: retencion.analisis,
        importeCentavos: centavos,
        ajustadoPorContador: ajustado,
      });
      setAviso(
        ajustado
          ? "Retenciones ajustadas y registradas con evidencia en auditoría."
          : "Retenciones sugeridas registradas con evidencia en auditoría.",
      );
      setRetencion(null);
      await cargar();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const actualizarRetencionIva = (valor: string) => {
    if (!calculo || calculo.tipo !== "iva" || !calculo.ivaFilas) return;
    try {
      const centavos = aCentavos(valor === "" ? "0" : valor);
      const iva = calcularIvaSugerido({
        filas: calculo.ivaFilas,
        saldoAFavorAnteriorCentavos: calculo.saldoFavorCentavos ?? 0,
        retenidoCentavos: centavos,
      });
      const sugerido = deCentavos(Math.max(0, iva.aCargoCentavos)).toFixed(2);
      setCalculo({
        ...calculo,
        iva,
        sugerido,
        importe: sugerido,
        retencionManual: valor,
        stale: calculoDesactualizado(calculo.obligacion.calculationHash, iva.hash),
      });
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const confirmarCalculoSugerido = async () => {
    if (!calculo || !orgId || !entidad || !user) return;
    setError(null);
    try {
      const centavos = aCentavos(calculo.importe);
      const base = calculo.tipo === "iva" ? calculo.iva : calculo.isr;
      if (!base) throw new Error("No hay cálculo que registrar.");
      const ajustado =
        Math.abs(centavos - aCentavos(calculo.sugerido)) > 0 ||
        (calculo.tipo === "iva" && aCentavos(calculo.retencionManual) > 0);
      await persistirCalculoSugerido({
        organizationId: orgId,
        legalEntityId: entidad.id,
        obligationId: calculo.obligacion.id,
        actorId: user.id,
        tipo: calculo.tipo,
        calculo: base,
        importeCentavos: centavos,
        ajustadoPorContador: ajustado,
      });
      setAviso(
        ajustado
          ? "Importe ajustado y registrado con evidencia en auditoría."
          : "Importe sugerido registrado con evidencia en auditoría.",
      );
      setCalculo(null);
      await cargar();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const campoRequerido = (tipo: AccionTipo): boolean =>
    tipo === "presentada" || tipo === "pagada" || tipo === "no_aplica";
  const campoMonto = (tipo: AccionTipo): boolean =>
    tipo === "calculada" || tipo === "presentada" || tipo === "pagada";
  const etiquetaValor = (tipo: AccionTipo): string =>
    tipo === "presentada"
      ? "Referencia del acuse del SAT"
      : tipo === "pagada"
        ? "Referencia del comprobante de pago"
        : "Motivo por el que no aplica";

  if (!orgId) {
    return (
      <div className="space-y-5">
        <h1 className="font-headline-md font-bold">Obligaciones fiscales</h1>
        <p className="mt-2 font-body-sm text-on-surface-variant">
          Selecciona una empresa para ver su calendario de cumplimiento.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="font-headline-md font-bold">Obligaciones fiscales</h1>
          <p className="mt-1 font-body-sm text-on-surface-variant">
            Calendario del período para {entidad?.rfc ?? "la empresa"}. Cada obligación conserva su
            expediente: cálculo, acuse y comprobante. KONTIA no presenta declaraciones ante el SAT.
          </p>
        </div>
        <Badge variant="info" size="sm">
          Régimen {regimen}
        </Badge>
      </header>

      <section className="mt-4 flex flex-wrap items-end gap-3 rounded-xl border border-outline-variant p-space-md">
        <label className="font-label-xs uppercase tracking-wider text-on-surface-variant">
          Período
          <input
            type="month"
            value={periodo}
            onChange={(e) =>
              setPeriodo(
                e.target.value ||
                  new Intl.DateTimeFormat("en-CA", {
                    timeZone: "America/Mexico_City",
                    year: "numeric",
                    month: "2-digit",
                  })
                    .format(new Date())
                    .slice(0, 7),
              )
            }
            className="mt-1 block rounded-lg border border-outline-variant bg-surface-container-lowest px-2 py-1.5 font-body-sm text-on-surface"
          />
        </label>
        <label className="flex items-center gap-2 font-label-xs uppercase tracking-wider text-on-surface-variant">
          <input
            type="checkbox"
            checked={incluirNomina}
            onChange={(e) => setIncluirNomina(e.target.checked)}
          />
          Incluir nómina (IMSS/INFONAVIT/ISN)
        </label>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={() => void cargar()} disabled={cargando}>
            Actualizar
          </Button>
          <Button size="sm" onClick={() => void generar()} disabled={cargando || !entidad}>
            Generar obligaciones del período
          </Button>
        </div>
        <p className="font-label-xs text-on-surface-variant">
          {cargando ? "Cargando…" : `${resumen.total} obligación(es) en el período.`}
        </p>
      </section>

      {orgId && (
        <CsfImporterPanel
          organizationId={orgId}
          legalEntityId={entidad?.id ?? null}
          destinoInicial="empresa"
          defaultPeriodo={periodo}
          titulo="Sincronizar obligaciones desde Constancia de Situación Fiscal (CSF)"
          onSynced={() => void cargar()}
        />
      )}

      {(error || aviso) && (
        <p
          className={`mt-3 font-body-sm ${error ? "text-rose-800" : "text-emerald-800"}`}
          role={error ? "alert" : "status"}
        >
          {error ?? aviso}
        </p>
      )}

      {migracionEvidenciaPendiente && (
        <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-space-sm">
          <p className="font-label-sm font-semibold text-amber-800">
            Expediente de archivos pendiente de habilitar
          </p>
          <p className="mt-1 font-body-sm text-amber-800">
            El tablero funciona, pero la evidencia aún no está disponible en esta instalación. Si el
            problema persiste, contacta a soporte con el código K-0107. Mientras tanto puedes
            descargar el papel de trabajo de cada obligación.
          </p>
        </div>
      )}

      <section className="mt-4 rounded-xl border border-outline-variant p-space-md">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
              Ejercicio {anio}
            </p>
            <p className="font-label-md font-semibold">{anualDef.nombre}</p>
            <p className="mt-1 font-body-sm text-on-surface-variant">
              Vence el {anualDef.dueDate} · {anualDef.fundamento}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {anual ? (
              <Badge variant={VARIANTE_ESTADO[anual.status]} size="sm">
                {ETIQUETAS_ESTADO[anual.status]}
              </Badge>
            ) : (
              <Badge variant="neutral" size="sm">
                Sin generar
              </Badge>
            )}
            {!anual && (
              <Button
                size="sm"
                onClick={() => void generarAnual()}
                disabled={generandoAnual || !entidad}
              >
                {generandoAnual ? "Generando…" : "Generar declaración anual"}
              </Button>
            )}
            {anual && (
              <Button size="sm" variant="outline" onClick={() => setPeriodo(`${anio}-12`)}>
                Abrir tablero de diciembre
              </Button>
            )}
          </div>
        </div>
        {mesesCerrados !== null && (
          <div className="mt-3">
            {bloqueosAnual.length > 0 ? (
              <p className="rounded-lg border border-amber-200 bg-amber-50 p-space-sm font-body-sm text-amber-800">
                {bloqueosAnual[0]}
              </p>
            ) : (
              <p className="font-body-sm text-emerald-800">
                Los 12 meses del ejercicio están cerrados.
              </p>
            )}
            <p className="mt-1 font-label-xs text-on-surface-variant">
              Cierres contables del ejercicio: {mesesCerrados} de 12. La obligación se guarda en el
              período 12 para conservar estado, expediente y evidencias como cualquier otra.
            </p>
          </div>
        )}
      </section>

      <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-xl border border-outline-variant p-space-md">
          <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
            Cumplidas
          </p>
          <p className="font-headline-md font-bold tabular-nums">
            {resumen.cumplidas}
            <span className="font-body-sm text-on-surface-variant"> / {resumen.total}</span>
          </p>
        </div>
        <div className="rounded-xl border border-outline-variant p-space-md">
          <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
            Pendientes
          </p>
          <p className="font-headline-md font-bold tabular-nums">{resumen.pendientes}</p>
        </div>
        <div className="rounded-xl border border-outline-variant p-space-md">
          <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">Vencidas</p>
          <p
            className={`font-headline-md font-bold tabular-nums ${resumen.vencidas > 0 ? "text-rose-800" : ""}`}
          >
            {resumen.vencidas}
          </p>
        </div>
        <div className="rounded-xl border border-outline-variant p-space-md">
          <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">Avance</p>
          <p className="font-headline-md font-bold tabular-nums">{resumen.avance}%</p>
          {resumen.proximaFecha && (
            <p className="font-label-xs text-on-surface-variant">
              Próximo vencimiento: {resumen.proximaFecha}
            </p>
          )}
        </div>
      </div>

      {calculo && (
        <section className="mt-4 rounded-xl border border-primary/60 p-space-md">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-label-sm font-semibold uppercase tracking-wider">
              Cálculo sugerido — {calculo.obligacion.obligationName}
            </p>
            <Badge variant={calculo.tipo === "iva" ? "info" : "warning"} size="sm">
              {calculo.tipo === "iva" ? "IVA · Opción C (desglose)" : "ISR · Opción A (sugerencia)"}
            </Badge>
          </div>
          <p className="mt-1 font-body-sm text-on-surface-variant">
            El importe es una <strong>sugerencia</strong>, no el importe a pagar. Revisa los
            componentes, ajústalo si hace falta y confirma: se registra en la obligación y en la
            cadena de auditoría.
          </p>

          {calculo.cargando ? (
            <p className="mt-2 font-body-sm text-on-surface-variant">
              Calculando desde la balanza…
            </p>
          ) : (
            <div className="mt-2 grid gap-3 lg:grid-cols-2">
              <div className="rounded-lg border border-outline-variant p-space-sm">
                <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
                  Componentes
                </p>
                <ul className="mt-1 space-y-1 font-body-sm tabular-nums">
                  {calculo.tipo === "iva" && calculo.iva && (
                    <>
                      <li className="flex justify-between gap-2">
                        <span>IVA trasladado del período</span>
                        <span>{dineroCalculo(calculo.iva.trasladadoCentavos)}</span>
                      </li>
                      <li className="flex justify-between gap-2">
                        <span>IVA acreditable del período</span>
                        <span>{dineroCalculo(calculo.iva.acreditableCentavos)}</span>
                      </li>
                      <li className="flex justify-between gap-2">
                        <span>IVA retenido (cuentas + captura)</span>
                        <span>{dineroCalculo(calculo.iva.retenidoCentavos)}</span>
                      </li>
                      <li className="flex justify-between gap-2">
                        <span>Saldo a favor del mes anterior</span>
                        <span>{dineroCalculo(calculo.iva.saldoAFavorAnteriorCentavos)}</span>
                      </li>
                      <li className="flex justify-between gap-2 border-t border-outline-variant pt-1 font-semibold">
                        <span>
                          {calculo.iva.aCargoCentavos >= 0 ? "IVA a cargo" : "IVA a favor"}
                        </span>
                        <span>{dineroCalculo(Math.abs(calculo.iva.aCargoCentavos))}</span>
                      </li>
                      {calculo.iva.detalles.map((d) => (
                        <li key={`${d.code}-${d.rol}`} className="text-on-surface-variant">
                          {d.code} · {d.rol} · {dineroCalculo(d.aplicadoCentavos)}
                        </li>
                      ))}
                    </>
                  )}
                  {calculo.tipo === "isr" && calculo.isr && (
                    <>
                      <li className="flex justify-between gap-2">
                        <span>Ingresos del ejercicio anterior</span>
                        <span>{dineroCalculo(calculo.isr.anioAnterior.ingresosCentavos)}</span>
                      </li>
                      <li className="flex justify-between gap-2">
                        <span>Deducciones autorizadas anteriores</span>
                        <span>{dineroCalculo(calculo.isr.anioAnterior.deduccionesCentavos)}</span>
                      </li>
                      <li className="flex justify-between gap-2">
                        <span>Coeficiente de utilidad (año anterior)</span>
                        <span>{calculo.isr.coeficiente.toFixed(6)}</span>
                      </li>
                      <li className="flex justify-between gap-2">
                        <span>Ingresos del mes</span>
                        <span>{dineroCalculo(calculo.isr.ingresosMesCentavos)}</span>
                      </li>
                      <li className="flex justify-between gap-2">
                        <span>Utilidad estimada</span>
                        <span>{dineroCalculo(calculo.isr.utilidadEstimadaCentavos)}</span>
                      </li>
                      <li className="flex justify-between gap-2 border-t border-outline-variant pt-1 font-semibold">
                        <span>ISR sugerido ({Math.round(calculo.isr.tasa * 100)} %)</span>
                        <span>{dineroCalculo(calculo.isr.isrCentavos)}</span>
                      </li>
                    </>
                  )}
                </ul>
              </div>

              <div className="rounded-lg border border-outline-variant p-space-sm">
                {calculo.tipo === "iva" && (
                  <label className="mb-2 block font-label-xs uppercase tracking-wider text-on-surface-variant">
                    Retención de IVA capturada (además de cuentas iva_retenido)
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={calculo.retencionManual}
                      onChange={(e) => actualizarRetencionIva(e.target.value)}
                      className={`${INPUT} mt-1`}
                    />
                  </label>
                )}
                <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
                  Importe a registrar
                </p>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={calculo.importe}
                  onChange={(e) => setCalculo({ ...calculo, importe: e.target.value })}
                  className={`${INPUT} mt-1`}
                />
                <p className="mt-1 font-label-xs text-on-surface-variant">
                  Sugerido: {dineroObligacion(Number(calculo.sugerido))}
                  {calculo.importe !== calculo.sugerido && " · ajustado por ti"}
                </p>
                {calculo.stale && (
                  <p className="mt-1 font-label-xs text-amber-800">
                    La balanza cambió desde el cálculo guardado: este cálculo lo reemplaza.
                  </p>
                )}
                {(calculo.iva?.advertencias ?? calculo.isr?.advertencias ?? []).length > 0 && (
                  <ul className="mt-1 space-y-0.5 font-label-xs text-amber-800">
                    {(calculo.iva?.advertencias ?? calculo.isr?.advertencias ?? []).map((a) => (
                      <li key={a}>• {a}</li>
                    ))}
                  </ul>
                )}
                <div className="mt-2 flex flex-wrap gap-2">
                  <Button size="sm" onClick={() => void confirmarCalculoSugerido()}>
                    Confirmar importe
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setCalculo(null)}>
                    Cancelar
                  </Button>
                </div>
              </div>
            </div>
          )}
        </section>
      )}

      {retencion && (
        <section className="mt-4 rounded-xl border border-primary/60 p-space-md">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-label-sm font-semibold uppercase tracking-wider">
              Retenciones sugeridas — {retencion.obligacion.obligationName}
            </p>
            <Badge variant={retencion.impuesto === "IVA" ? "info" : "warning"} size="sm">
              {retencion.impuesto === "IVA"
                ? "IVA · 2/3 sobre servicios"
                : "ISR · tasa por régimen del emisor"}
            </Badge>
          </div>
          <p className="mt-1 font-body-sm text-on-surface-variant">
            El cálculo parte de los conceptos de cada CFDI y de las reglas aprobadas y vigentes. En
            PPD la retención se calcula en cada pago (REP), no sobre la factura completa. Compara lo
            esperado con lo que el emisor ya retuvo. Es una <strong>sugerencia</strong>: revisa el
            detalle antes de confirmar.
          </p>

          {retencion.cargando ? (
            <p className="mt-2 font-body-sm text-on-surface-variant">
              Calculando retenciones desde los CFDI del período…
            </p>
          ) : !retencion.analisis ? (
            <p className="mt-2 font-body-sm text-amber-800">
              No se pudo cargar el análisis de retenciones.
            </p>
          ) : (
            <>
              <div className="mt-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                <div className="rounded-lg border border-outline-variant p-space-sm">
                  <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
                    Esperado
                  </p>
                  <p className="mt-0.5 font-body-sm font-semibold tabular-nums">
                    {dineroCalculo(
                      retencion.impuesto === "IVA"
                        ? retencion.analisis.resumen.esperadoIvaCentavos
                        : retencion.analisis.resumen.esperadoIsrCentavos,
                    )}
                  </p>
                </div>
                <div className="rounded-lg border border-outline-variant p-space-sm">
                  <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
                    Retenido (CFDI/REP)
                  </p>
                  <p className="mt-0.5 font-body-sm font-semibold tabular-nums">
                    {dineroCalculo(
                      retencion.impuesto === "IVA"
                        ? retencion.analisis.resumen.declaradoIvaCentavos
                        : retencion.analisis.resumen.declaradoIsrCentavos,
                    )}
                  </p>
                </div>
                <div className="rounded-lg border border-outline-variant p-space-sm">
                  <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
                    Faltante
                  </p>
                  <p className="mt-0.5 font-body-sm font-semibold tabular-nums">
                    {dineroCalculo(
                      retencion.impuesto === "IVA"
                        ? retencion.analisis.resumen.faltanteIvaCentavos
                        : retencion.analisis.resumen.faltanteIsrCentavos,
                    )}
                  </p>
                </div>
                <div className="rounded-lg border border-outline-variant p-space-sm">
                  <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
                    Con retención
                  </p>
                  <p className="mt-0.5 font-body-sm font-semibold tabular-nums">
                    {retencion.analisis.resumen.documentosConRetencion} CFDI
                  </p>
                  <p className="font-label-xs text-on-surface-variant tabular-nums">
                    {retencion.analisis.resumen.pagosPpdConRetencion} pago(s) PPD ·{" "}
                    {retencion.analisis.resumen.pagosPpdAnalizados} analizados
                  </p>
                </div>
              </div>

              <div className="mt-3 grid gap-3 lg:grid-cols-2">
                <div className="rounded-lg border border-outline-variant p-space-sm">
                  <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
                    Detalle por CFDI
                  </p>
                  <ul className="mt-2 max-h-80 space-y-2 overflow-y-auto pr-1">
                    {retencion.analisis.documentos
                      .filter(
                        (d) =>
                          d.incluido &&
                          (d.baseServiciosCentavos > 0 ||
                            d.retIvaCentavos > 0 ||
                            d.retIsrCentavos > 0 ||
                            d.esperadoIvaCentavos > 0 ||
                            d.esperadoIsrCentavos > 0),
                      )
                      .map((d) => {
                        const estado = retencion.impuesto === "IVA" ? d.estadoIva : d.estadoIsr;
                        return (
                          <li
                            key={d.uuid}
                            className="rounded-lg border border-outline-variant/70 p-2"
                          >
                            <div className="flex flex-wrap items-start justify-between gap-2">
                              <div className="min-w-0">
                                <p
                                  className="truncate font-body-sm font-semibold"
                                  title={d.emisorNombre}
                                >
                                  {d.emisorNombre}
                                </p>
                                <p className="font-mono font-label-xs text-on-surface-variant">
                                  {d.emisorRfc} · {d.uuid.slice(0, 8)}…
                                </p>
                              </div>
                              <Badge variant={VARIANTE_RETENCION[estado]} size="sm">
                                {ETIQUETA_RETENCION[estado]}
                              </Badge>
                            </div>
                            <div className="mt-1 grid grid-cols-2 gap-x-3 gap-y-0.5 font-label-xs tabular-nums text-on-surface-variant">
                              <span>Base servicio: {dineroCalculo(d.baseServiciosCentavos)}</span>
                              <span>
                                Esperado:{" "}
                                {dineroCalculo(
                                  retencion.impuesto === "IVA"
                                    ? d.esperadoIvaCentavos
                                    : d.esperadoIsrCentavos,
                                )}
                              </span>
                              <span>
                                Retenido:{" "}
                                {dineroCalculo(
                                  retencion.impuesto === "IVA"
                                    ? d.retIvaCentavos
                                    : d.retIsrCentavos,
                                )}
                              </span>
                              <span>
                                Diferencia:{" "}
                                {dineroCalculo(
                                  retencion.impuesto === "IVA"
                                    ? d.diferenciaIvaCentavos
                                    : d.diferenciaIsrCentavos,
                                )}
                              </span>
                            </div>
                            {d.advertencias.length > 0 && (
                              <p className="mt-1 font-label-xs text-amber-800">
                                {d.advertencias.slice(0, 2).join(" · ")}
                              </p>
                            )}
                          </li>
                        );
                      })}
                  </ul>
                  {retencion.analisis.documentos.filter(
                    (d) =>
                      d.incluido &&
                      (d.baseServiciosCentavos > 0 ||
                        d.retIvaCentavos > 0 ||
                        d.retIsrCentavos > 0 ||
                        d.esperadoIvaCentavos > 0 ||
                        d.esperadoIsrCentavos > 0),
                  ).length === 0 &&
                    retencion.analisis.pagosPpd.length === 0 && (
                      <p className="mt-2 font-label-xs text-on-surface-variant">
                        {retencion.analisis.documentos.filter((d) => d.incluido).length === 0
                          ? "No hay CFDI de ingreso vigentes en el período."
                          : "No hay conceptos de servicio sujetos a retención en el período."}
                      </p>
                    )}
                  {(retencion.analisis.resumen.requierenRevision > 0 ||
                    retencion.analisis.resumen.pagosPpdRequierenRevision > 0) && (
                    <p className="mt-2 font-label-xs text-amber-800">
                      {retencion.analisis.resumen.requierenRevision} CFDI y{" "}
                      {retencion.analisis.resumen.pagosPpdRequierenRevision} pago(s) PPD requieren
                      clasificación, regla aprobada o reimportar el REP antes de afirmar la
                      retención.
                    </p>
                  )}
                </div>

                <div className="rounded-lg border border-outline-variant p-space-sm">
                  <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
                    Importe a registrar
                  </p>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={retencion.importe}
                    onChange={(e) => setRetencion({ ...retencion, importe: e.target.value })}
                    className={`${INPUT} mt-1`}
                  />
                  <p className="mt-1 font-label-xs text-on-surface-variant">
                    Sugerido: {dineroObligacion(Number(retencion.sugerido))}
                    {retencion.importe !== retencion.sugerido && " · ajustado por ti"}
                  </p>
                  {retencion.obligacion.status === "no_aplica" && (
                    <p className="mt-1 rounded-lg border border-amber-700 bg-amber-500/5 p-2 font-label-xs text-amber-800">
                      La obligación está en «no aplica»: este panel es informativo. Si el período sí
                      tiene retenciones, reábrela desde la tabla antes de registrar un importe.
                    </p>
                  )}
                  {retencion.stale && (
                    <p className="mt-1 font-label-xs text-amber-800">
                      Los CFDI o las reglas cambiaron desde el cálculo guardado: este análisis lo
                      reemplaza.
                    </p>
                  )}
                  {retencion.analisis.resumen.observadoIvaCentavos > 0 && (
                    <p className="mt-1 font-label-xs text-amber-800">
                      IVA observado por reglas no aprobadas:{" "}
                      {dineroCalculo(retencion.analisis.resumen.observadoIvaCentavos)}. No se exige.
                    </p>
                  )}
                  {retencion.analisis.resumen.observadoIsrCentavos > 0 && (
                    <p className="mt-1 font-label-xs text-amber-800">
                      ISR observado por reglas no aprobadas:{" "}
                      {dineroCalculo(retencion.analisis.resumen.observadoIsrCentavos)}. No se exige.
                    </p>
                  )}
                  {retencion.analisis.resumen.advertencias.length > 0 && (
                    <ul className="mt-1 max-h-32 space-y-0.5 overflow-y-auto font-label-xs text-amber-800">
                      {retencion.analisis.resumen.advertencias.slice(0, 6).map((a) => (
                        <li key={a}>• {a}</li>
                      ))}
                    </ul>
                  )}
                  <div className="mt-2 flex flex-wrap gap-2">
                    {["pendiente", "calculada"].includes(retencion.obligacion.status) && (
                      <Button size="sm" onClick={() => void confirmarRetenciones()}>
                        Confirmar importe
                      </Button>
                    )}
                    <Button size="sm" variant="ghost" onClick={() => setRetencion(null)}>
                      Cancelar
                    </Button>
                  </div>
                </div>
              </div>

              <div className="mt-3 rounded-lg border border-outline-variant p-space-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
                    Pagos PPD — retención al pago
                  </p>
                  <Badge variant="neutral" size="sm">
                    {retencion.analisis.resumen.pagosPpdAnalizados} pago(s)
                  </Badge>
                </div>
                {retencion.analisis.pagosPpd.length === 0 ? (
                  <p className="mt-2 font-label-xs text-on-surface-variant">
                    Sin complementos de pago PPD vigentes en el período. Una factura PPD sin pago no
                    exige retención todavía.
                  </p>
                ) : (
                  <ul className="mt-2 max-h-72 space-y-2 overflow-y-auto pr-1">
                    {retencion.analisis.pagosPpd.map((p) => {
                      const estado = retencion.impuesto === "IVA" ? p.estadoIva : p.estadoIsr;
                      return (
                        <li key={p.id} className="rounded-lg border border-outline-variant/70 p-2">
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="min-w-0">
                              <p
                                className="truncate font-body-sm font-semibold"
                                title={p.emisorNombre}
                              >
                                {p.emisorNombre}
                              </p>
                              <p className="font-mono font-label-xs text-on-surface-variant">
                                {p.emisorRfc} · REP {p.uuid.slice(0, 8)}… · parcialidad{" "}
                                {p.numeroParcialidad || "—"} · {p.fechaPago.slice(0, 10)}
                              </p>
                            </div>
                            <Badge variant={VARIANTE_RETENCION[estado]} size="sm">
                              {ETIQUETA_RETENCION[estado]}
                            </Badge>
                          </div>
                          <div className="mt-1 grid grid-cols-2 gap-x-3 gap-y-0.5 font-label-xs tabular-nums text-on-surface-variant">
                            <span>Base del pago: {dineroCalculo(p.baseServiciosCentavos)}</span>
                            <span>
                              Esperado:{" "}
                              {dineroCalculo(
                                retencion.impuesto === "IVA"
                                  ? p.esperadoIvaCentavos
                                  : p.esperadoIsrCentavos,
                              )}
                            </span>
                            <span>
                              Retenido:{" "}
                              {dineroCalculo(
                                retencion.impuesto === "IVA" ? p.retIvaCentavos : p.retIsrCentavos,
                              )}
                            </span>
                            <span>
                              Diferencia:{" "}
                              {dineroCalculo(
                                retencion.impuesto === "IVA"
                                  ? p.diferenciaIvaCentavos
                                  : p.diferenciaIsrCentavos,
                              )}
                            </span>
                          </div>
                          {p.advertencias.length > 0 && (
                            <p className="mt-1 font-label-xs text-amber-800">
                              {p.advertencias.slice(0, 2).join(" · ")}
                            </p>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </>
          )}
        </section>
      )}

      <section className="mt-4 rounded-xl border border-outline-variant p-space-md">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="font-label-sm font-semibold uppercase tracking-wider">
            Obligaciones del período
          </p>
          <p className="font-label-xs text-on-surface-variant">
            Día 17 del mes siguiente (RMF 4.5.1 permite DIOT hasta el último día del mes);
            contabilidad electrónica de PM: primeros 3 días del segundo mes posterior. Si cae
            inhábil, se recorre.
          </p>
        </div>

        {rows.length === 0 && !cargando ? (
          <p className="mt-2 font-body-sm text-on-surface-variant">
            Aún no hay obligaciones generadas para {periodo}. Usa «Generar obligaciones del
            período».
          </p>
        ) : (
          <div className="mt-2 overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-[28%]">Obligación</TableHead>
                  <TableHead className="w-[12%]">Vence</TableHead>
                  <TableHead className="w-[13%]">Estado</TableHead>
                  <TableHead className="w-[13%]">Importe</TableHead>
                  <TableHead className="w-[16%]">Evidencia</TableHead>
                  <TableHead className="w-[18%]">Acciones</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((o) => {
                  const vencimiento = estadoVencimiento(o.dueDate, hoy);
                  const abierta = !esCumplida(o.status);
                  const siguiente = SIGUIENTE[o.status];
                  const evs = evidenciasPorObligacion[o.id] ?? [];
                  const esRetencion =
                    o.obligationKey === "retenciones_iva" || o.obligationKey === "retenciones_isr";
                  const sugerible =
                    ((o.obligationKey === "iva_mensual" || o.obligationKey === "isr_provisional") &&
                      (o.status === "pendiente" || o.status === "calculada")) ||
                    (esRetencion &&
                      (o.status === "pendiente" ||
                        o.status === "calculada" ||
                        o.status === "no_aplica"));
                  const opciones: AccionTipo[] = abierta
                    ? [
                        ...(siguiente ? [siguiente] : []),
                        ...(o.status === "no_aplica" ? [] : (["no_aplica"] as AccionTipo[])),
                      ]
                    : o.status === "no_aplica"
                      ? ["pendiente"]
                      : [];
                  return (
                    <TableRow key={o.id}>
                      <TableCell>
                        <p className="font-body-sm font-semibold">{o.obligationName}</p>
                        {o.fundamento && (
                          <p className="font-label-xs text-on-surface-variant">{o.fundamento}</p>
                        )}
                      </TableCell>
                      <TableCell>
                        <p className="font-body-sm tabular-nums">{o.dueDate}</p>
                        {abierta && (
                          <Badge variant={VARIANTE_VENCIMIENTO[vencimiento]} size="sm">
                            {TEXTO_VENCIMIENTO[vencimiento]}
                          </Badge>
                        )}
                      </TableCell>
                      <TableCell>
                        <Badge variant={VARIANTE_ESTADO[o.status]} size="sm">
                          {ETIQUETAS_ESTADO[o.status]}
                        </Badge>
                        {o.calculationStale && (
                          <Badge variant="warning" size="sm" className="ml-1">
                            Recalcular
                          </Badge>
                        )}
                      </TableCell>
                      <TableCell className="tabular-nums">
                        {dineroObligacion(o.paidAmount ?? o.presentedAmount ?? o.calculatedAmount)}
                      </TableCell>
                      <TableCell>
                        <p className="font-label-xs font-semibold text-on-surface-variant">
                          {evs.length === 0 ? "Sin archivos" : `${evs.length} archivo(s)`}
                        </p>
                        <p className="font-label-xs text-on-surface-variant">
                          {o.acuseRef
                            ? `Acuse: ${o.acuseRef.slice(0, 18)}`
                            : o.comprobanteRef
                              ? `Pago: ${o.comprobanteRef.slice(0, 18)}`
                              : o.noAplicaMotivo
                                ? `Motivo: ${o.noAplicaMotivo.slice(0, 22)}`
                                : evs.length === 0
                                  ? "—"
                                  : `Último: ${evs[0].fileName.slice(0, 20)}`}
                        </p>
                      </TableCell>
                      <TableCell>
                        <div className="space-y-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <Button size="sm" variant="ghost" onClick={() => setExpediente(o)}>
                              Expediente
                            </Button>
                            {opciones.length === 0 && accion?.id !== o.id && (
                              <span className="font-label-xs text-on-surface-variant">Cerrada</span>
                            )}
                          </div>
                          {accion?.id === o.id ? (
                            <div className="space-y-2">
                              {campoMonto(accion.tipo) && (
                                <input
                                  type="number"
                                  min="0"
                                  step="0.01"
                                  placeholder="Importe (opcional)"
                                  value={accion.monto}
                                  onChange={(e) => setAccion({ ...accion, monto: e.target.value })}
                                  className={INPUT}
                                />
                              )}
                              {campoRequerido(accion.tipo) && (
                                <input
                                  type="text"
                                  placeholder={etiquetaValor(accion.tipo)}
                                  value={accion.valor}
                                  onChange={(e) => setAccion({ ...accion, valor: e.target.value })}
                                  className={INPUT}
                                />
                              )}
                              <div className="flex flex-wrap gap-2">
                                <Button size="sm" onClick={() => void confirmar()}>
                                  Confirmar
                                </Button>
                                <Button size="sm" variant="ghost" onClick={() => setAccion(null)}>
                                  Cancelar
                                </Button>
                              </div>
                            </div>
                          ) : sugerible || opciones.length > 0 ? (
                            <div className="flex flex-wrap gap-2">
                              {sugerible && (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={() =>
                                    void (esRetencion
                                      ? abrirRetenciones(o)
                                      : abrirCalculoSugerido(o))
                                  }
                                >
                                  {esRetencion
                                    ? o.status === "no_aplica"
                                      ? "Revisar retenciones"
                                      : "Sugerir retenciones"
                                    : "Sugerir cálculo"}
                                </Button>
                              )}
                              {opciones.map((tipo) => (
                                <Button
                                  key={tipo}
                                  size="sm"
                                  variant={tipo === "no_aplica" ? "ghost" : "outline"}
                                  onClick={() =>
                                    setAccion({ id: o.id, tipo, valor: "", monto: "" })
                                  }
                                >
                                  {ETIQUETA_ACCION[tipo]}
                                </Button>
                              ))}
                            </div>
                          ) : null}
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </section>

      <p className="mt-3 font-label-xs text-on-surface-variant">
        Referencia operativa del régimen {regimen}. Las fechas y facilidades deben verificarse
        contra las disposiciones vigentes del SAT. El tablero incluye las obligaciones mensuales del
        régimen (ISR, IVA, retenciones, DIOT y contabilidad electrónica cuando aplican); la
        declaración anual se consulta en el calendario fiscal. KONTIA no presenta declaraciones.
      </p>

      <ComparacionCruzadaIvaIsrPanel
        organizationId={orgId}
        legalEntityId={entidad?.id ?? null}
        rfcEntidad={entidad?.rfc ?? null}
        periodo={periodo}
        obligaciones={rows}
      />

      <PreCierreMultiempresaPanel
        organizationId={orgId}
        despachoNombre={activeOrganization?.name}
        periodoInicial={periodo}
      />

      {expediente && (
        <ExpedienteObligacionModal
          obligacion={expediente}
          evidenciasIniciales={evidenciasPorObligacion[expediente.id] ?? []}
          migracionPendiente={migracionEvidenciaPendiente}
          onClose={() => setExpediente(null)}
          onCambio={() => void cargar()}
        />
      )}
    </div>
  );
}
