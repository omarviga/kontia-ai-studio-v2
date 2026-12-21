/**
 * KONTIA — Confirmación masiva de cobros PPD sin REP con filtros automáticos
 * ---------------------------------------------------------------------------
 * Evalúa cobros PPD en borrador (sin Complemento de Pago / REP vinculado) y
 * aplica filtros automáticos obligatorios antes de permitir confirmación masiva:
 *   1. Efectivo > $2,000.00 MXN (FormaPago = '01', Art. 27 fracc. III LISR).
 *   2. Listas negras del Art. 69-B del SAT (Definitivo y Presunto vigente;
 *      excluye Desvirtuado y Sentencia Favorable para evitar falsos positivos).
 *   3. Evidencia de REP ya vinculado o estado distinto de borrador.
 *   4. Evidencia bancaria (o excepción `bank_missing` autorizada explícitamente).
 */
import { getSupabase } from "@/kontia/lib/supabase";
import {
  autorizarExcepcion,
  confirmarCobro,
  solicitarExcepcion,
  type EstadoAplicacion,
  type EstadoConciliacion,
  type EstadoFiscal,
} from "@/kontia/services/paymentCollectionsService";
import { generarPolizaAnticipo } from "@/kontia/services/advanceAccountingService";
import { cargarRiesgo69B, FUNDAMENTO_69B, type Resultado69B } from "@/kontia/services/sat69b";
import { LIMITE_EFECTIVO_LISR } from "@/kontia/services/fiscal/escudoFiscalDrawer";

export const LIMITE_EFECTIVO_PPD_MXN = LIMITE_EFECTIVO_LISR;
export const LIMITE_EFECTIVO_PPD_CENTS = LIMITE_EFECTIVO_LISR * 100;

export type CodigoFiltroPpdMasivo =
  | "EFECTIVO_MAYOR_2000"
  | "LISTA_69B_DEFINITIVO"
  | "LISTA_69B_PRESUNTO"
  | "CON_REP"
  | "NO_BORRADOR"
  | "SIN_BANCO"
  | "MONTO_INVALIDO";

export interface CobroPpdMasivoInput {
  id: string;
  collectionNumber: string;
  customerRfc: string;
  customerName: string;
  collectionDate: string;
  amountCents: number;
  currency: string;
  paymentForm: string | null;
  reference: string | null;
  applicationStatus: EstadoAplicacion;
  fiscalStatus: EstadoFiscal;
  conciliationStatus: EstadoConciliacion;
  tieneRep: boolean;
  tieneBanco: boolean;
  tieneExcepcionBanco: boolean;
  estado69b?: Resultado69B | null;
  facturasCount: number;
}

export interface HallazgoFiltroPpd {
  codigo: CodigoFiltroPpdMasivo;
  severidad: "critico" | "advertencia" | "info";
  titulo: string;
  fundamento?: string;
  anidableConExcepcionBanco?: boolean;
}

export interface EstatusValidacion69B {
  codigo: "sin_registro" | "definitivo" | "presunto" | "desvirtuado" | "sentencia_favorable";
  etiqueta: string;
  bloqueaLote: boolean;
  fechaPublicacion: string | null;
  oficio: string | null;
  detalle: string;
}

export interface CobroPpdEvaluado {
  cobro: CobroPpdMasivoInput;
  /** Elegible directo (sin bloqueos fiscales y con banco o excepción aprobada). */
  elegible: boolean;
  /** Elegible si el usuario autoriza excepción `bank_missing` durante el lote. */
  elegibleConExcepcionBanco: boolean;
  /** Bloqueado por filtro fiscal obligatorio (efectivo > $2,000 o 69-B). */
  bloqueadoFiscal: boolean;
  bloqueadoEfectivo: boolean;
  bloqueado69b: boolean;
  estatus69b: EstatusValidacion69B;
  motivosBloqueo: HallazgoFiltroPpd[];
}

export interface ResumenLoteCobrosPpd {
  todos: CobroPpdEvaluado[];
  elegibles: CobroPpdEvaluado[];
  elegiblesConBanco: CobroPpdEvaluado[];
  requierenExcepcionBanco: CobroPpdEvaluado[];
  bloqueadosEfectivo: CobroPpdEvaluado[];
  bloqueados69b: CobroPpdEvaluado[];
  otrosExcluidos: CobroPpdEvaluado[];
  montoElegibleCents: number;
  montoBloqueadoCents: number;
}

export function obtenerEstatus69B(r69b?: Resultado69B | null): EstatusValidacion69B {
  if (!r69b || !r69b.situacionVigente) {
    return {
      codigo: "sin_registro",
      etiqueta: "Sin registro 69-B (Limpio)",
      bloqueaLote: false,
      fechaPublicacion: null,
      oficio: null,
      detalle: "Sin coincidencia vigente en los listados públicos del Art. 69-B CFF.",
    };
  }
  const oficio = r69b.historial[0]?.oficio ?? null;
  if (r69b.definitivo) {
    return {
      codigo: "definitivo",
      etiqueta: "69-B Definitivo (Bloqueado)",
      bloqueaLote: true,
      fechaPublicacion: r69b.fechaVigente ?? null,
      oficio,
      detalle: r69b.explicacion,
    };
  }
  if (r69b.presunto) {
    return {
      codigo: "presunto",
      etiqueta: "69-B Presunto (Bloqueado)",
      bloqueaLote: true,
      fechaPublicacion: r69b.fechaVigente ?? null,
      oficio,
      detalle: r69b.explicacion,
    };
  }
  if (r69b.situacionVigente === "desvirtuado") {
    return {
      codigo: "desvirtuado",
      etiqueta: "69-B Desvirtuado (Limpio)",
      bloqueaLote: false,
      fechaPublicacion: r69b.fechaVigente ?? null,
      oficio,
      detalle: r69b.explicacion,
    };
  }
  return {
    codigo: "sentencia_favorable",
    etiqueta: "69-B Sentencia favorable (Limpio)",
    bloqueaLote: false,
    fechaPublicacion: r69b.fechaVigente ?? null,
    oficio,
    detalle: r69b.explicacion,
  };
}

/**
 * Evalúa de forma pura los filtros automáticos sobre un cobro PPD sin REP.
 */
export function evaluarCobroPpdSinRep(cobro: CobroPpdMasivoInput): CobroPpdEvaluado {
  const motivos: HallazgoFiltroPpd[] = [];
  let bloqueadoEfectivo = false;
  let bloqueado69b = false;
  let otroBloqueoHard = false;
  const estatus69b = obtenerEstatus69B(cobro.estado69b);

  if (cobro.applicationStatus !== "draft") {
    otroBloqueoHard = true;
    motivos.push({
      codigo: "NO_BORRADOR",
      severidad: "info",
      titulo: `El cobro ya está en estado "${cobro.applicationStatus}".`,
    });
  }

  if (cobro.tieneRep || cobro.fiscalStatus === "validated" || cobro.fiscalStatus === "imported") {
    otroBloqueoHard = true;
    motivos.push({
      codigo: "CON_REP",
      severidad: "info",
      titulo: "Ya cuenta con REP asociado o validado; no corresponde a la cola sin REP.",
    });
  }

  if (!Number.isFinite(cobro.amountCents) || cobro.amountCents <= 0) {
    otroBloqueoHard = true;
    motivos.push({
      codigo: "MONTO_INVALIDO",
      severidad: "advertencia",
      titulo: "El importe del cobro debe ser mayor a $0.00 MXN.",
    });
  }

  const formaPago = String(cobro.paymentForm ?? "").trim();
  if (formaPago === "01" && cobro.amountCents > LIMITE_EFECTIVO_PPD_CENTS) {
    bloqueadoEfectivo = true;
    const montoTexto = (cobro.amountCents / 100).toLocaleString("es-MX", {
      style: "currency",
      currency: cobro.currency || "MXN",
      maximumFractionDigits: 2,
    });
    motivos.push({
      codigo: "EFECTIVO_MAYOR_2000",
      severidad: "advertencia",
      titulo: `Cobro en efectivo mayor a $${LIMITE_EFECTIVO_PPD_MXN.toLocaleString("es-MX")} (${montoTexto}, FormaPago 01)`,
      fundamento:
        "Art. 27, fracc. III de la LISR y Art. 5, fracc. I de la LIVA — operaciones mayores a $2,000 MXN deben cobrarse/pagarse por medios bancarizados.",
    });
  }

  const r69b = cobro.estado69b ?? null;
  if (r69b?.definitivo) {
    bloqueado69b = true;
    motivos.push({
      codigo: "LISTA_69B_DEFINITIVO",
      severidad: "critico",
      titulo: `RFC ${r69b.rfc} en lista negra 69-B DEFINITIVO del SAT`,
      fundamento: FUNDAMENTO_69B["69B-DEFINITIVO"],
    });
  } else if (r69b?.presunto) {
    bloqueado69b = true;
    motivos.push({
      codigo: "LISTA_69B_PRESUNTO",
      severidad: "advertencia",
      titulo: `RFC ${r69b.rfc} en lista negra 69-B PRESUNTO del SAT`,
      fundamento: FUNDAMENTO_69B["69B-PRESUNTO"],
    });
  }

  const sinBanco = !cobro.tieneBanco && !cobro.tieneExcepcionBanco;
  if (sinBanco) {
    motivos.push({
      codigo: "SIN_BANCO",
      severidad: "info",
      titulo: "Sin movimiento bancario vinculado (requiere banco o autorizar excepción sin banco).",
      anidableConExcepcionBanco: true,
    });
  }

  const bloqueadoFiscal = bloqueadoEfectivo || bloqueado69b;
  const sinBloqueoHard = !bloqueadoFiscal && !otroBloqueoHard;

  return {
    cobro,
    elegible: sinBloqueoHard && !sinBanco,
    elegibleConExcepcionBanco: sinBloqueoHard,
    bloqueadoFiscal,
    bloqueadoEfectivo,
    bloqueado69b,
    estatus69b,
    motivosBloqueo: motivos,
  };
}

/**
 * Agrupa y resume la evaluación automática de una lista de cobros PPD sin REP.
 */
export function evaluarLoteCobrosPpdSinRep(cobros: CobroPpdMasivoInput[]): ResumenLoteCobrosPpd {
  const todos = cobros.map(evaluarCobroPpdSinRep);
  const elegiblesConBanco = todos.filter((e) => e.elegible);
  const requierenExcepcionBanco = todos.filter((e) => !e.elegible && e.elegibleConExcepcionBanco);
  const elegibles = todos.filter((e) => e.elegibleConExcepcionBanco);
  const bloqueadosEfectivo = todos.filter((e) => e.bloqueadoEfectivo);
  const bloqueados69b = todos.filter((e) => e.bloqueado69b);
  const otrosExcluidos = todos.filter(
    (e) => !e.elegibleConExcepcionBanco && !e.bloqueadoEfectivo && !e.bloqueado69b,
  );

  const montoElegibleCents = elegibles.reduce((acc, e) => acc + e.cobro.amountCents, 0);
  const montoBloqueadoCents = todos
    .filter((e) => e.bloqueadoFiscal)
    .reduce((acc, e) => acc + e.cobro.amountCents, 0);

  return {
    todos,
    elegibles,
    elegiblesConBanco,
    requierenExcepcionBanco,
    bloqueadosEfectivo,
    bloqueados69b,
    otrosExcluidos,
    montoElegibleCents,
    montoBloqueadoCents,
  };
}

/**
 * Carga todos los cobros PPD en borrador sin REP de la entidad y ejecuta
 * en paralelo los filtros automáticos (69-B SAT, efectivo > $2,000, banco y REP).
 */
export async function cargarCobrosPpdSinRep(params: {
  organizationId: string;
  legalEntityId: string;
  limite?: number;
}): Promise<ResumenLoteCobrosPpd> {
  const sb = getSupabase();
  const { data: rows, error } = await sb
    .from("payment_collections")
    .select(
      "id, collection_number, customer_rfc, customer_name, collection_date, amount_cents, currency, payment_form, reference, application_status, fiscal_status, conciliation_status",
    )
    .eq("organization_id", params.organizationId)
    .eq("legal_entity_id", params.legalEntityId)
    .eq("collection_kind", "PPD")
    .eq("application_status", "draft")
    .order("collection_date", { ascending: false })
    .limit(params.limite ?? 100);

  if (error) {
    throw new Error(`Leyendo cobros PPD sin REP: ${error.message}`);
  }

  const cobros = rows ?? [];
  if (cobros.length === 0) {
    return evaluarLoteCobrosPpdSinRep([]);
  }

  const collectionIds = cobros.map((c) => String(c.id));
  const rfcs = [
    ...new Set(
      cobros
        .map((c) =>
          String(c.customer_rfc ?? "")
            .trim()
            .toUpperCase(),
        )
        .filter(Boolean),
    ),
  ];

  const [resBank, resExc, resApps, resRefs, mapa69b] = await Promise.all([
    sb
      .from("payment_collection_bank_links")
      .select("collection_id")
      .in("collection_id", collectionIds)
      .eq("status", "active")
      .eq("link_type", "primary"),
    sb
      .from("payment_exceptions")
      .select("collection_id")
      .in("collection_id", collectionIds)
      .eq("exception_type", "bank_missing")
      .eq("status", "approved"),
    sb
      .from("payment_applications")
      .select("collection_id, payment_complement_document_id")
      .in("collection_id", collectionIds),
    sb
      .from("payment_complement_references")
      .select("collection_id, status")
      .in("collection_id", collectionIds)
      .eq("status", "validated"),
    cargarRiesgo69B(rfcs).catch(() => new Map<string, Resultado69B>()),
  ]);

  const conBanco = new Set((resBank.data ?? []).map((b) => String(b.collection_id)));
  const conExcepcion = new Set((resExc.data ?? []).map((e) => String(e.collection_id)));
  const refsValidados = new Set((resRefs.data ?? []).map((r) => String(r.collection_id)));

  const appsPorCobro = new Map<string, { count: number; conRepDoc: boolean }>();
  for (const a of resApps.data ?? []) {
    const cid = String(a.collection_id);
    const prev = appsPorCobro.get(cid) ?? { count: 0, conRepDoc: false };
    appsPorCobro.set(cid, {
      count: prev.count + 1,
      conRepDoc: prev.conRepDoc || Boolean(a.payment_complement_document_id),
    });
  }

  const entradas: CobroPpdMasivoInput[] = cobros
    .map((c) => {
      const id = String(c.id);
      const rfc = String(c.customer_rfc ?? "")
        .trim()
        .toUpperCase();
      const fiscalStatus = String(c.fiscal_status ?? "draft") as EstadoFiscal;
      const appInfo = appsPorCobro.get(id) ?? { count: 0, conRepDoc: false };
      const tieneRep =
        appInfo.conRepDoc ||
        refsValidados.has(id) ||
        fiscalStatus === "validated" ||
        fiscalStatus === "imported";

      return {
        id,
        collectionNumber: String(c.collection_number ?? id.slice(0, 8)),
        customerRfc: rfc,
        customerName: String(c.customer_name ?? rfc),
        collectionDate: String(c.collection_date ?? "").slice(0, 10),
        amountCents: Number(c.amount_cents ?? 0),
        currency: String(c.currency ?? "MXN"),
        paymentForm:
          c.payment_form === null || c.payment_form === undefined ? null : String(c.payment_form),
        reference: c.reference === null || c.reference === undefined ? null : String(c.reference),
        applicationStatus: String(c.application_status ?? "draft") as EstadoAplicacion,
        fiscalStatus,
        conciliationStatus: String(c.conciliation_status ?? "pending") as EstadoConciliacion,
        tieneRep,
        tieneBanco: conBanco.has(id),
        tieneExcepcionBanco: conExcepcion.has(id),
        estado69b: rfc ? (mapa69b.get(rfc) ?? null) : null,
        facturasCount: appInfo.count,
      };
    })
    .filter((c) => !c.tieneRep);

  return evaluarLoteCobrosPpdSinRep(entradas);
}

export type EstadoEjecucionCobroPpd =
  "pendiente" | "confirmado" | "confirmado_sin_banco" | "omitido_filtro" | "error";

export interface ResultadoCobroPpdItem {
  evaluado: CobroPpdEvaluado;
  resultadoEjecucion: EstadoEjecucionCobroPpd;
  mensajeEjecucion: string;
}

export interface ResultadoConfirmacionMasivaPpd {
  confirmados: number;
  omitidos: number;
  fallidos: number;
  polizasPropuestas: number;
  errores: Array<{ collectionNumber: string; error: string }>;
  detalles: ResultadoCobroPpdItem[];
}

/**
 * Ejecuta confirmación masiva validando nuevamente todos los filtros de seguridad
 * (efectivo > $2,000, lista 69-B, sin REP y respaldo bancario o excepción autorizada).
 */
export async function confirmarCobrosPpdMasivo(params: {
  items: CobroPpdEvaluado[];
  organizationId: string;
  legalEntityId: string;
  autorizarSinBanco?: boolean;
  cuentasPoliza?: {
    bancoAccountId?: string | null;
    clienteAccountId?: string | null;
    anticipoAccountId?: string | null;
  };
}): Promise<ResultadoConfirmacionMasivaPpd> {
  let confirmados = 0;
  let omitidos = 0;
  let fallidos = 0;
  let polizasPropuestas = 0;
  const errores: Array<{ collectionNumber: string; error: string }> = [];
  const detalles: ResultadoCobroPpdItem[] = [];

  for (const item of params.items) {
    const reevaluado = evaluarCobroPpdSinRep(item.cobro);
    const permitido = params.autorizarSinBanco
      ? reevaluado.elegibleConExcepcionBanco
      : reevaluado.elegible;

    if (!permitido) {
      omitidos += 1;
      detalles.push({
        evaluado: reevaluado,
        resultadoEjecucion: "omitido_filtro",
        mensajeEjecucion:
          reevaluado.motivosBloqueo.map((m) => m.titulo).join(" · ") ||
          "Omitido por filtros automáticos.",
      });
      continue;
    }

    try {
      const usoExcepcionSinBanco =
        !reevaluado.cobro.tieneBanco && !reevaluado.cobro.tieneExcepcionBanco;
      if (usoExcepcionSinBanco) {
        const ex = await solicitarExcepcion({
          organizationId: params.organizationId,
          legalEntityId: params.legalEntityId,
          collectionId: reevaluado.cobro.id,
          exceptionType: "bank_missing",
          reason: "Confirmación masiva de cobros PPD sin REP: movimiento bancario pendiente.",
          evidence: {
            referencia: reevaluado.cobro.reference || "(sin referencia)",
            origen: "panel_confirmacion_masiva_ppd",
          },
        });
        await autorizarExcepcion(
          ex.id,
          true,
          "Excepción sin banco autorizada en confirmación masiva PPD",
        );
      }

      await confirmarCobro(reevaluado.cobro.id);
      confirmados += 1;

      let notaPoliza = "";
      if (params.cuentasPoliza) {
        try {
          const poliza = await generarPolizaAnticipo({
            organizationId: params.organizationId,
            collectionId: reevaluado.cobro.id,
            bancoAccountId: params.cuentasPoliza.bancoAccountId ?? null,
            clienteAccountId: params.cuentasPoliza.clienteAccountId ?? null,
            anticipoAccountId: params.cuentasPoliza.anticipoAccountId ?? null,
          });
          if (poliza.creada) {
            polizasPropuestas += 1;
            notaPoliza = " · Póliza propuesta generada";
          }
        } catch {
          // La póliza propuesta es best-effort y no revierte la confirmación del cobro.
        }
      }

      detalles.push({
        evaluado: reevaluado,
        resultadoEjecucion: usoExcepcionSinBanco ? "confirmado_sin_banco" : "confirmado",
        mensajeEjecucion:
          (usoExcepcionSinBanco
            ? "Confirmado con excepción sin banco"
            : "Confirmado con respaldo bancario") + notaPoliza,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Error al confirmar cobro PPD";
      fallidos += 1;
      errores.push({
        collectionNumber: reevaluado.cobro.collectionNumber,
        error: msg,
      });
      detalles.push({
        evaluado: reevaluado,
        resultadoEjecucion: "error",
        mensajeEjecucion: msg,
      });
    }
  }

  return {
    confirmados,
    omitidos,
    fallidos,
    polizasPropuestas,
    errores,
    detalles,
  };
}
