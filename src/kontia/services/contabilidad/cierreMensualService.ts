// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Cierre mensual guiado
 * ---------------------------------------------------------------------------
 * Conecta el contrato de las 3 dimensiones (contratoCierre.ts) con la evidencia del período de
 * UNA empresa: CFDI, clasificación, pólizas, banco y obligaciones. El avance se deriva de estados
 * (evidencia), nunca de pantallas visitadas.
 */
import { getSupabase } from "@/kontia/lib/supabase";
import { avanceCierre, type EstadoCierreDocumento } from "./contratoCierre";

export interface MetricasCierrePeriodo {
  cfdiTotal: number;
  cfdiSinClasificar: number;
  polizasBorrador: number;
  polizasContabilizadas: number;
  bancoPendiente: number;
  obligacionesPendientes: number;
  /** Documentos DFN pendientes de clasificación, observación o aprobación. */
  dfnPendientes: number;
  /** Facturas PPD emitidas/recibidas del período sin complemento REP completo. */
  ppdSinRep: number;
}

export interface EstadoCierrePeriodo {
  operativo: EstadoCierreDocumento["operativo"];
  contable: EstadoCierreDocumento["contable"];
  fiscal: EstadoCierreDocumento["fiscal"];
}

/** Deriva el estado de cada dimensión a partir de la evidencia del período. */
export function derivarEstadoPeriodo(m: MetricasCierrePeriodo): EstadoCierrePeriodo {
  let operativo: EstadoCierrePeriodo["operativo"];
  if (m.cfdiTotal === 0) operativo = "no_descargado";
  else if (m.cfdiSinClasificar > 0 || m.dfnPendientes > 0 || m.ppdSinRep > 0)
    operativo = "importado";
  else if (m.bancoPendiente > 0) operativo = "clasificado";
  else operativo = "conciliado";

  let contable: EstadoCierrePeriodo["contable"];
  if (m.polizasContabilizadas === 0 && m.polizasBorrador === 0) contable = "sin_poliza";
  else if (m.polizasBorrador > 0) contable = "poliza_propuesta";
  else contable = "contabilizada";

  const fiscal: EstadoCierrePeriodo["fiscal"] =
    m.obligacionesPendientes > 0 ? "pendiente_validacion" : "determinado";

  return { operativo, contable, fiscal };
}

/** Porcentaje de avance 0–100 (mismo peso del contrato). */
export function avancePeriodo(estado: EstadoCierrePeriodo): number {
  return avanceCierre({ uuid: "", ...estado });
}

export interface CierreMensual {
  metricas: MetricasCierrePeriodo;
  estado: EstadoCierrePeriodo;
  avance: number;
  periodId: string | null;
  periodStatus: "open" | "review" | "closed" | "reopened";
}

async function contarPendientesCierreCruzado(opts: {
  organizationId: string;
  legalEntityId: string;
  year: number;
  month: number;
}): Promise<{
  dfnPendientes: number;
  ppdSinRep: number;
  periodId: string | null;
  periodStatus: "open" | "review" | "closed" | "reopened";
}> {
  const sb = getSupabase();
  const desde = `${opts.year}-${String(opts.month).padStart(2, "0")}-01`;
  const nextYear = opts.month === 12 ? opts.year + 1 : opts.year;
  const nextMonth = opts.month === 12 ? 1 : opts.month + 1;
  const hasta = `${nextYear}-${String(nextMonth).padStart(2, "0")}-01`;

  let dfnPendientes = 0;
  let ppdSinRep = 0;
  let periodId: string | null = null;
  let periodStatus: "open" | "review" | "closed" | "reopened" = "open";

  try {
    const { count } = await sb
      .from("fiscal_documents")
      .select("id", { count: "exact", head: true })
      .eq("tenant_id", opts.organizationId)
      .eq("legal_entity_id", opts.legalEntityId)
      .in("workflow_status", ["NEW", "CLASSIFIED", "DEDUCTIBILITY_EVALUATED", "POLICY_DRAFTED"])
      .gte("issue_date", desde)
      .lt("issue_date", hasta);
    dfnPendientes = Number(count ?? 0);
  } catch {
    dfnPendientes = 0;
  }

  try {
    const { count } = await sb
      .from("cfdi_documents")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", opts.organizationId)
      .eq("legal_entity_id", opts.legalEntityId)
      .eq("payment_method", "PPD")
      .neq("sat_status", "cancelado")
      .neq("rep_status", "complete")
      .gte("issue_date", desde)
      .lt("issue_date", hasta);
    ppdSinRep = Number(count ?? 0);
  } catch {
    ppdSinRep = 0;
  }

  try {
    const { data: periodo } = await sb
      .from("fiscal_periods")
      .select("id,status")
      .eq("organization_id", opts.organizationId)
      .eq("legal_entity_id", opts.legalEntityId)
      .eq("fiscal_year", opts.year)
      .eq("month", opts.month)
      .maybeSingle();
    if (periodo?.id) {
      periodId = String(periodo.id);
      const st = String(periodo.status ?? "open");
      if (st === "open" || st === "review" || st === "closed" || st === "reopened") {
        periodStatus = st;
      }
    }
  } catch {
    periodId = null;
    periodStatus = "open";
  }

  return { dfnPendientes, ppdSinRep, periodId, periodStatus };
}

export async function cargarCierreMensual(opts: {
  organizationId: string;
  legalEntityId: string;
  year: number;
  month: number;
}): Promise<CierreMensual> {
  const sb = getSupabase();
  const [rpcRes, cruzado] = await Promise.all([
    sb.rpc("cierre_mensual_estado", {
      p_org: opts.organizationId,
      p_entity: opts.legalEntityId,
      p_year: opts.year,
      p_month: opts.month,
    }),
    contarPendientesCierreCruzado(opts),
  ]);
  if (rpcRes.error) throw new Error(`Cargando el cierre mensual: ${rpcRes.error.message}`);
  const r = (rpcRes.data ?? {}) as Record<string, unknown>;
  const metricas: MetricasCierrePeriodo = {
    cfdiTotal: Number(r.cfdi_total ?? 0),
    cfdiSinClasificar: Number(r.cfdi_sin_clasificar ?? 0),
    polizasBorrador: Number(r.polizas_borrador ?? 0),
    polizasContabilizadas: Number(r.polizas_contabilizadas ?? 0),
    bancoPendiente: Number(r.banco_pendiente ?? 0),
    obligacionesPendientes: Number(r.obligaciones_pendientes ?? 0),
    dfnPendientes: cruzado.dfnPendientes,
    ppdSinRep: cruzado.ppdSinRep,
  };
  const estado = derivarEstadoPeriodo(metricas);
  return {
    metricas,
    estado,
    avance: avancePeriodo(estado),
    periodId: cruzado.periodId,
    periodStatus: cruzado.periodStatus,
  };
}

/**
 * Marks the fiscal period as `closed` after explicit accountant confirmation
 * (warn-and-allow workflow). Creates the period row if missing.
 */
export async function cerrarPeriodoConConfirmacion(opts: {
  organizationId: string;
  legalEntityId: string;
  year: number;
  month: number;
  actorId: string;
}): Promise<{ periodId: string; status: "closed"; closedAt: string }> {
  const sb = getSupabase();
  const now = new Date().toISOString();

  const { data: existing, error: findErr } = await sb
    .from("fiscal_periods")
    .select("id,status")
    .eq("organization_id", opts.organizationId)
    .eq("legal_entity_id", opts.legalEntityId)
    .eq("fiscal_year", opts.year)
    .eq("month", opts.month)
    .maybeSingle();

  if (findErr) {
    throw new Error(`Consultando el período fiscal: ${findErr.message}`);
  }

  let periodId = existing?.id ? String(existing.id) : "";
  if (!periodId) {
    const { data: inserted, error: insErr } = await sb
      .from("fiscal_periods")
      .insert({
        organization_id: opts.organizationId,
        legal_entity_id: opts.legalEntityId,
        fiscal_year: opts.year,
        month: opts.month,
        status: "closed",
        closed_at: now,
        closed_by: opts.actorId,
      })
      .select("id")
      .single();
    if (insErr || !inserted?.id) {
      throw new Error(`Creando y cerrando el período fiscal: ${insErr?.message ?? "sin id"}`);
    }
    periodId = String(inserted.id);
    return { periodId, status: "closed", closedAt: now };
  }

  const { error: updErr } = await sb
    .from("fiscal_periods")
    .update({ status: "closed", closed_at: now, closed_by: opts.actorId })
    .eq("id", periodId)
    .eq("organization_id", opts.organizationId)
    .eq("legal_entity_id", opts.legalEntityId);

  if (updErr) {
    throw new Error(`Cerrando el período fiscal: ${updErr.message}`);
  }

  return { periodId, status: "closed", closedAt: now };
}
