/**
 * KONTIA — Pre-cierre automático multiempresa antes del día 17
 * ---------------------------------------------------------------------------
 * Audita de forma manual, programada o vía cron externo TODAS las empresas
 * activas (`legal_entities`) de un despacho/organización rumbo a la fecha
 * límite mensual del día 17 (CFF art. 12, LISR art. 14, LIVA art. 5-D).
 *
 * Para cada empresa cliente y período verifica con evidencia real:
 *   1. CFDIs sin clasificar (`cfdi_conceptos.cuenta_id IS NULL`) y alertas de
 *      CFDIs cancelados o efectivo > $2,000.
 *   2. Movimientos bancarios pendientes de conciliar (`bank_transactions`).
 *   3. Pólizas en borrador o falta de contabilización (`journal_entries`).
 *   4. Facturas PPD cobradas/pagadas sin Complemento de Pago (REP).
 *   5. Obligaciones fiscales del período pendientes o sin generar (`tax_obligations`).
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { authenticateCronRequest } from "@/integrations/supabase/cron-auth";
import { fechaVencimientoMensual } from "@/kontia/services/calendarioFiscalService";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnySupabaseClient = SupabaseClient<any, "public", any>;

export type IntervaloPreCierreHoras = 6 | 12 | 24 | 168;
export type OrigenEjecucionPreCierre = "automatico" | "cron" | "manual";
export type SemaforoPreCierre = "critico" | "atencion" | "en_camino" | "listo";

export interface EmpresaPreCierreInput {
  legalEntityId: string;
  rfc: string;
  nombre: string;
  regimen?: string | undefined;
  cfdiTotal: number;
  cfdiSinClasificar: number;
  cfdisCancelados?: number | undefined;
  efectivoMayor2000?: number | undefined;
  bancoPendiente: number;
  polizasBorrador: number;
  polizasContabilizadas: number;
  ppdSinRep?: number | undefined;
  obligacionesPendientes: number;
  obligacionesTotales?: number | undefined;
}

export interface EmpresaPreCierreEvaluada {
  legalEntityId: string;
  rfc: string;
  nombre: string;
  regimen: string;
  cfdiTotal: number;
  cfdiSinClasificar: number;
  cfdisCancelados: number;
  efectivoMayor2000: number;
  bancoPendiente: number;
  polizasBorrador: number;
  polizasContabilizadas: number;
  ppdSinRep: number;
  obligacionesPendientes: number;
  obligacionesTotales: number;
  semaforo: SemaforoPreCierre;
  puntajeListo: number;
  bloqueos: string[];
  accionPrioritaria: string;
  rutaAccion: string;
}

export interface ResumenPreCierreMultiempresa {
  ejecutadoEn: string;
  origen: OrigenEjecucionPreCierre;
  duracionMs: number;
  periodo: string; // YYYY-MM
  fechaLimiteDia17: string; // YYYY-MM-DD (recorrido a día hábil)
  diasRestantesDia17: number;
  ventanaAlertaActiva: boolean;
  totalEmpresas: number;
  empresasListas: number;
  empresasEnCamino: number;
  empresasAtencion: number;
  empresasCriticas: number;
  avanceGlobalPorcentaje: number;
  totalCfdiSinClasificar: number;
  totalBancoPendiente: number;
  totalPolizasBorrador: number;
  totalPpdSinRep: number;
  totalObligacionesPendientes: number;
  alertasGeneradas: number;
  empresas: EmpresaPreCierreEvaluada[];
  advertencia?: string | undefined;
}

export interface HistorialPreCierre {
  id: string;
  ejecutadoEn: string;
  origen: OrigenEjecucionPreCierre;
  periodo: string;
  duracionMs: number;
  totalEmpresas: number;
  empresasListas: number;
  empresasCriticas: number;
  avanceGlobalPorcentaje: number;
  alertasGeneradas: number;
}

export interface ConfigPreCierre {
  organizationId: string;
  habilitado: boolean;
  intervaloHoras: IntervaloPreCierreHoras;
  diasAnticipacionDia17: number;
  soloAlertarEnVentanaDia17: boolean;
  actualizadoEn: string;
}

export interface EstadoPreCierre {
  ok: boolean;
  configuracion: ConfigPreCierre;
  enEjecucion: boolean;
  ultimaEjecucionEn: string | null;
  proximaEjecucionEn: string | null;
  ultimoResumen: ResumenPreCierreMultiempresa | null;
  historial: HistorialPreCierre[];
}

interface RegistroPreCierreInterno {
  configuracion: ConfigPreCierre;
  ultimaEjecucionEn: string | null;
  proximaEjecucionEn: string | null;
  ultimoResumen: ResumenPreCierreMultiempresa | null;
  historial: HistorialPreCierre[];
  empresasFallback: EmpresaPreCierreInput[];
}

const INTERVALOS_PERMITIDOS: ReadonlySet<number> = new Set([6, 12, 24, 168]);
const MAX_EMPRESAS = 120;
const MAX_HISTORIAL = 12;
const TICK_PRECIERRE_MS = 60_000;

const registrosPreCierre = new Map<string, RegistroPreCierreInterno>();
const ejecucionesPreCierreEnCurso = new Set<string>();
let timerPreCierreGlobal: ReturnType<typeof setInterval> | null = null;

function claveOrg(organizationId: string): string {
  return organizationId.trim();
}

export function normalizarIntervaloPreCierreHoras(raw: unknown): IntervaloPreCierreHoras {
  const num = typeof raw === "number" ? raw : Number(raw);
  if (INTERVALOS_PERMITIDOS.has(num)) {
    return num as IntervaloPreCierreHoras;
  }
  return 24;
}

function calcularProximaEjecucion(
  desdeMs: number,
  intervaloHoras: IntervaloPreCierreHoras,
): string {
  return new Date(desdeMs + intervaloHoras * 60 * 60 * 1000).toISOString();
}

function crearRegistroInicial(organizationId: string): RegistroPreCierreInterno {
  return {
    configuracion: {
      organizationId,
      habilitado: false,
      intervaloHoras: 24,
      diasAnticipacionDia17: 7,
      soloAlertarEnVentanaDia17: false,
      actualizadoEn: new Date().toISOString(),
    },
    ultimaEjecucionEn: null,
    proximaEjecucionEn: null,
    ultimoResumen: null,
    historial: [],
    empresasFallback: [],
  };
}

function obtenerOCrearRegistro(organizationId: string): RegistroPreCierreInterno {
  const key = claveOrg(organizationId);
  const existente = registrosPreCierre.get(key);
  if (existente) return existente;
  const creado = crearRegistroInicial(key);
  registrosPreCierre.set(key, creado);
  return creado;
}

function responderJson(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function leerSupabaseEnv() {
  const url = process.env["SUPABASE_URL"] ?? process.env["VITE_SUPABASE_URL"] ?? "";
  const anonKey =
    process.env["SUPABASE_PUBLISHABLE_KEY"] ??
    process.env["VITE_SUPABASE_PUBLISHABLE_KEY"] ??
    process.env["VITE_SUPABASE_ANON_KEY"] ??
    "";
  const serviceKey = process.env["SUPABASE_SERVICE_ROLE_KEY"] ?? "";
  return { url: url.trim(), anonKey: anonKey.trim(), serviceKey: serviceKey.trim() };
}

function crearClienteUserSupabase(url: string, key: string, token: string): AnySupabaseClient {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return createClient<any>(url, key, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

async function obtenerSupabaseAdminOpcional(): Promise<AnySupabaseClient | null> {
  const { url, serviceKey } = leerSupabaseEnv();
  if (!url || !serviceKey) return null;
  try {
    const mod = await import("@/integrations/supabase/client.server");
    return mod.supabaseAdmin as unknown as AnySupabaseClient;
  } catch {
    return null;
  }
}

/**
 * Resuelve el período fiscal (YYYY-MM) cuya declaración vence el día 17 más próximo.
 * Si hoy está entre el día 1 y el 22 del mes, el período a vigilar es el mes inmediato anterior
 * (ej. el 16 de diciembre se vigila noviembre para el 17 de diciembre).
 */
export function resolverPeriodoPreCierre(
  hoyIso?: string,
  periodoSolicitado?: string | null,
): { anio: number; mes: number; periodo: string; fechaLimiteDia17: string } {
  const corte = (
    hoyIso && /^\d{4}-\d{2}-\d{2}/.test(hoyIso) ? hoyIso : new Date().toISOString()
  ).slice(0, 10);

  let anio: number;
  let mes: number;

  if (periodoSolicitado && /^\d{4}-(0[1-9]|1[0-2])$/.test(periodoSolicitado.trim())) {
    const [aStr, mStr] = periodoSolicitado.trim().split("-");
    anio = Number(aStr);
    mes = Number(mStr);
  } else {
    const anioHoy = Number(corte.slice(0, 4));
    const mesHoy = Number(corte.slice(5, 7));
    const diaHoy = Number(corte.slice(8, 10));
    if (diaHoy <= 22) {
      anio = mesHoy === 1 ? anioHoy - 1 : anioHoy;
      mes = mesHoy === 1 ? 12 : mesHoy - 1;
    } else {
      anio = anioHoy;
      mes = mesHoy;
    }
  }

  const periodo = `${anio}-${String(mes).padStart(2, "0")}`;
  const fechaLimiteDia17 = fechaVencimientoMensual({
    anio,
    mes,
    dia: 17,
    mesesDespues: 1,
  });

  return { anio, mes, periodo, fechaLimiteDia17 };
}

function diasEntreIsoConSigno(desdeIso: string, hastaIso: string): number {
  const t1 = Date.parse(`${desdeIso.slice(0, 10)}T00:00:00Z`);
  const t2 = Date.parse(`${hastaIso.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(t1) || Number.isNaN(t2)) return 0;
  return Math.round((t2 - t1) / 86_400_000);
}

function rangoMesIso(anio: number, mes: number): { desde: string; hasta: string } {
  const mm = String(mes).padStart(2, "0");
  const ultimoDia = new Date(Date.UTC(anio, mes, 0)).getUTCDate();
  return {
    desde: `${anio}-${mm}-01`,
    hasta: `${anio}-${mm}-${String(ultimoDia).padStart(2, "0")}`,
  };
}

function sanitizarEmpresasFallback(raw: unknown): EmpresaPreCierreInput[] {
  if (!Array.isArray(raw)) return [];
  const salida: EmpresaPreCierreInput[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const legalEntityId = String(obj["legalEntityId"] ?? "").trim();
    const rfc = String(obj["rfc"] ?? "")
      .trim()
      .toUpperCase();
    if (!legalEntityId || !rfc) continue;
    const nombre = String(obj["nombre"] ?? rfc).trim() || rfc;
    const regimen =
      typeof obj["regimen"] === "string" && obj["regimen"].trim()
        ? obj["regimen"].trim()
        : undefined;
    const n = (k: string) => {
      const v = Number(obj[k] ?? 0);
      return Number.isFinite(v) && v >= 0 ? Math.round(v) : 0;
    };
    salida.push({
      legalEntityId,
      rfc,
      nombre,
      ...(regimen ? { regimen } : {}),
      cfdiTotal: n("cfdiTotal"),
      cfdiSinClasificar: n("cfdiSinClasificar"),
      cfdisCancelados: n("cfdisCancelados"),
      efectivoMayor2000: n("efectivoMayor2000"),
      bancoPendiente: n("bancoPendiente"),
      polizasBorrador: n("polizasBorrador"),
      polizasContabilizadas: n("polizasContabilizadas"),
      ppdSinRep: n("ppdSinRep"),
      obligacionesPendientes: n("obligacionesPendientes"),
      obligacionesTotales: n("obligacionesTotales"),
    });
  }
  return salida.slice(0, MAX_EMPRESAS);
}

/**
 * Evalúa una empresa cliente respecto al cierre mensual y la fecha límite del día 17.
 */
export function evaluarEmpresaPreCierre(
  input: EmpresaPreCierreInput,
  diasRestantesDia17: number,
): EmpresaPreCierreEvaluada {
  const cfdisCancelados = input.cfdisCancelados ?? 0;
  const efectivoMayor2000 = input.efectivoMayor2000 ?? 0;
  const ppdSinRep = input.ppdSinRep ?? 0;
  const obligacionesTotales = input.obligacionesTotales ?? 0;

  const bloqueos: string[] = [];
  if (input.cfdiSinClasificar > 0) {
    bloqueos.push(`${input.cfdiSinClasificar} CFDI(s) sin clasificar`);
  }
  if (input.bancoPendiente > 0) {
    bloqueos.push(`${input.bancoPendiente} mov. bancario(s) por conciliar`);
  }
  if (input.polizasBorrador > 0) {
    bloqueos.push(`${input.polizasBorrador} póliza(s) en borrador`);
  }
  if (input.cfdiTotal > 0 && input.polizasContabilizadas === 0 && input.polizasBorrador === 0) {
    bloqueos.push("Sin pólizas contabilizadas en el período");
  }
  if (ppdSinRep > 0) {
    bloqueos.push(`${ppdSinRep} PPD pagado(s) sin REP`);
  }
  if (cfdisCancelados > 0) {
    bloqueos.push(`${cfdisCancelados} CFDI cancelado(s) en SAT`);
  }
  if (efectivoMayor2000 > 0) {
    bloqueos.push(`${efectivoMayor2000} gasto(s) en efectivo > $2,000`);
  }
  if (input.obligacionesPendientes > 0) {
    bloqueos.push(`${input.obligacionesPendientes} obligación(es) sin presentar`);
  } else if (obligacionesTotales === 0 && input.cfdiTotal > 0) {
    bloqueos.push("Tablero de obligaciones del período sin generar");
  }

  // Puntaje 0-100 en 5 pilares reales (20 pts cada uno).
  let puntaje = 0;
  if (input.cfdiSinClasificar === 0 && efectivoMayor2000 === 0) puntaje += 20;
  if (input.bancoPendiente === 0) puntaje += 20;
  if (input.polizasBorrador === 0 && (input.cfdiTotal === 0 || input.polizasContabilizadas > 0)) {
    puntaje += 20;
  }
  if (ppdSinRep === 0 && cfdisCancelados === 0) puntaje += 20;
  if (input.obligacionesPendientes === 0 && (obligacionesTotales > 0 || input.cfdiTotal === 0)) {
    puntaje += 20;
  }

  let semaforo: SemaforoPreCierre;
  const sinOperacion =
    input.cfdiTotal === 0 && obligacionesTotales === 0 && input.bancoPendiente === 0;
  const urgenciaFecha = diasRestantesDia17 <= 3;

  if (puntaje === 100 && bloqueos.length === 0) {
    semaforo = "listo";
  } else if (
    (urgenciaFecha &&
      (input.obligacionesPendientes > 0 ||
        input.bancoPendiente > 0 ||
        input.cfdiSinClasificar > 0 ||
        ppdSinRep > 0)) ||
    cfdisCancelados > 0 ||
    efectivoMayor2000 > 0 ||
    puntaje <= 40
  ) {
    semaforo = "critico";
  } else if (puntaje <= 60 || input.obligacionesPendientes > 0 || ppdSinRep > 0) {
    semaforo = "atencion";
  } else if (sinOperacion) {
    semaforo = "en_camino";
  } else {
    semaforo = "en_camino";
  }

  let accionPrioritaria = "Listo para presentar / cerrar período.";
  let rutaAccion = `/contabilidad/cierre?tab=guiado&entidad=${encodeURIComponent(input.legalEntityId)}`;

  if (input.cfdiSinClasificar > 0) {
    accionPrioritaria = `Clasificar ${input.cfdiSinClasificar} concepto(s) CFDI antes de calcular impuestos.`;
    rutaAccion = `/facturas?entidad=${encodeURIComponent(input.legalEntityId)}`;
  } else if (input.bancoPendiente > 0) {
    accionPrioritaria = `Conciliar ${input.bancoPendiente} movimiento(s) bancario(s) pendiente(s) para flujo de IVA.`;
    rutaAccion = `/conciliacion?entidad=${encodeURIComponent(input.legalEntityId)}`;
  } else if (ppdSinRep > 0) {
    accionPrioritaria = `Dar seguimiento a ${ppdSinRep} CFDI(s) PPD pagado(s) sin REP antes del cierre de IVA.`;
    rutaAccion = `/rep?entidad=${encodeURIComponent(input.legalEntityId)}`;
  } else if (
    input.polizasBorrador > 0 ||
    (input.cfdiTotal > 0 && input.polizasContabilizadas === 0)
  ) {
    accionPrioritaria =
      input.polizasBorrador > 0
        ? `Contabilizar ${input.polizasBorrador} póliza(s) en borrador para cerrar balanza.`
        : "Generar y contabilizar pólizas del período.";
    rutaAccion = `/contabilidad/electronica?entidad=${encodeURIComponent(input.legalEntityId)}`;
  } else if (
    input.obligacionesPendientes > 0 ||
    (obligacionesTotales === 0 && input.cfdiTotal > 0)
  ) {
    accionPrioritaria =
      input.obligacionesPendientes > 0
        ? `Calcular, revisar y presentar ${input.obligacionesPendientes} obligación(es) antes del día 17.`
        : "Generar obligaciones fiscales del período rumbo al día 17.";
    rutaAccion = `/obligaciones?entidad=${encodeURIComponent(input.legalEntityId)}`;
  } else if (cfdisCancelados > 0 || efectivoMayor2000 > 0) {
    accionPrioritaria = "Revisar CFDIs cancelados o efectivo > $2,000 en comprobantes recibidos.";
    rutaAccion = `/facturas/recibidos?entidad=${encodeURIComponent(input.legalEntityId)}`;
  }

  return {
    legalEntityId: input.legalEntityId,
    rfc: input.rfc,
    nombre: input.nombre,
    regimen: input.regimen ?? "601",
    cfdiTotal: input.cfdiTotal,
    cfdiSinClasificar: input.cfdiSinClasificar,
    cfdisCancelados,
    efectivoMayor2000,
    bancoPendiente: input.bancoPendiente,
    polizasBorrador: input.polizasBorrador,
    polizasContabilizadas: input.polizasContabilizadas,
    ppdSinRep,
    obligacionesPendientes: input.obligacionesPendientes,
    obligacionesTotales,
    semaforo,
    puntajeListo: puntaje,
    bloqueos,
    accionPrioritaria,
    rutaAccion,
  };
}

/**
 * Recolecta en lote las métricas del período para TODAS las empresas de la organización.
 */
export async function recolectarEmpresasPreCierre(params: {
  organizationId: string;
  anio: number;
  mes: number;
  supabaseClient?: AnySupabaseClient | null;
  empresasFallback?: EmpresaPreCierreInput[];
}): Promise<EmpresaPreCierreInput[]> {
  const { organizationId, anio, mes, supabaseClient } = params;
  const mapa = new Map<string, EmpresaPreCierreInput>();

  if (supabaseClient && organizationId) {
    try {
      const { desde, hasta } = rangoMesIso(anio, mes);
      const { data: entidades } = await supabaseClient
        .from("legal_entities")
        .select("id, rfc, legal_name, tax_regime")
        .eq("organization_id", organizationId)
        .order("legal_name", { ascending: true })
        .limit(MAX_EMPRESAS);

      if (entidades && entidades.length > 0) {
        const [
          { data: cfdis },
          { data: conceptosSinCuenta },
          { data: polizas },
          { data: bancosPendientes },
          { data: obligaciones },
          { data: reps },
          { data: matches },
        ] = await Promise.all([
          supabaseClient
            .from("cfdi_documents")
            .select(
              "id, uuid, legal_entity_id, issuer_rfc, receiver_rfc, payment_method, payment_form, sat_status, total_amount",
            )
            .eq("organization_id", organizationId)
            .gte("issue_date", desde)
            .lte("issue_date", `${hasta}T23:59:59`),
          supabaseClient
            .from("cfdi_conceptos")
            .select("legal_entity_id, cfdi_document_id")
            .eq("organization_id", organizationId)
            .is("cuenta_id", null),
          supabaseClient
            .from("journal_entries")
            .select("legal_entity_id, status")
            .eq("organization_id", organizationId)
            .gte("entry_date", desde)
            .lte("entry_date", hasta),
          supabaseClient
            .from("bank_transactions")
            .select("legal_entity_id")
            .eq("organization_id", organizationId)
            .eq("status", "pending")
            .gte("transaction_date", desde)
            .lte("transaction_date", hasta),
          supabaseClient
            .from("tax_obligations")
            .select("legal_entity_id, status")
            .eq("organization_id", organizationId)
            .eq("period_year", anio)
            .eq("period_month", mes),
          supabaseClient
            .from("payment_complement_documents")
            .select("related_cfdi_uuid")
            .eq("organization_id", organizationId),
          supabaseClient
            .from("reconciliation_matches")
            .select("id")
            .eq("organization_id", organizationId),
        ]);

        const conRepUuids = new Set(
          (reps ?? [])
            .map((r) =>
              String(r.related_cfdi_uuid ?? "")
                .trim()
                .toUpperCase(),
            )
            .filter(Boolean),
        );

        const matchIds = (matches ?? []).map((m) => String(m.id ?? "")).filter(Boolean);
        const cfdisConPagoIds = new Set<string>();
        if (matchIds.length > 0) {
          const { data: links } = await supabaseClient
            .from("match_cfdi_links")
            .select("cfdi_document_id")
            .in("match_id", matchIds);
          for (const l of links ?? []) {
            if (l.cfdi_document_id) cfdisConPagoIds.add(String(l.cfdi_document_id));
          }
        }

        const cfdiIdsPeriodo = new Set((cfdis ?? []).map((c) => String(c.id ?? "")));

        for (const ent of entidades) {
          const id = String(ent.id ?? "");
          const rfc = String(ent.rfc ?? "")
            .trim()
            .toUpperCase();
          if (!id || !rfc) continue;
          const nombre = String(ent.legal_name ?? rfc).trim() || rfc;

          const cfdisEnt = (cfdis ?? []).filter((c) => String(c.legal_entity_id) === id);
          const sinClasificarEnt = (conceptosSinCuenta ?? []).filter(
            (c) =>
              String(c.legal_entity_id) === id &&
              (!c.cfdi_document_id || cfdiIdsPeriodo.has(String(c.cfdi_document_id))),
          ).length;

          const canceladosEnt = cfdisEnt.filter((c) =>
            /cancel/i.test(String(c.sat_status ?? "")),
          ).length;

          const efectivoEnt = cfdisEnt.filter((c) => {
            const receptor = String(c.receiver_rfc ?? "")
              .trim()
              .toUpperCase();
            const forma = String(c.payment_form ?? "").trim();
            const total = Number(c.total_amount ?? 0);
            return receptor === rfc && forma === "01" && total > 2000;
          }).length;

          const ppdSinRepEnt = cfdisEnt.filter((c) => {
            const mp = String(c.payment_method ?? "")
              .trim()
              .toUpperCase();
            const uuid = String(c.uuid ?? "")
              .trim()
              .toUpperCase();
            const cancelado = /cancel/i.test(String(c.sat_status ?? ""));
            return (
              mp === "PPD" &&
              !cancelado &&
              cfdisConPagoIds.has(String(c.id)) &&
              !conRepUuids.has(uuid)
            );
          }).length;

          const polizasEnt = (polizas ?? []).filter((p) => String(p.legal_entity_id) === id);
          const borradorEnt = polizasEnt.filter((p) => String(p.status) === "draft").length;
          const contabEnt = polizasEnt.filter((p) => String(p.status) === "posted").length;

          const bancoEnt = (bancosPendientes ?? []).filter(
            (b) => String(b.legal_entity_id) === id,
          ).length;

          const obligEnt = (obligaciones ?? []).filter((o) => String(o.legal_entity_id) === id);
          const obligPendEnt = obligEnt.filter((o) =>
            ["pendiente", "calculada", "revisada"].includes(String(o.status)),
          ).length;

          mapa.set(id, {
            legalEntityId: id,
            rfc,
            nombre,
            regimen: ent.tax_regime ? String(ent.tax_regime) : "601",
            cfdiTotal: cfdisEnt.length,
            cfdiSinClasificar: sinClasificarEnt,
            cfdisCancelados: canceladosEnt,
            efectivoMayor2000: efectivoEnt,
            bancoPendiente: bancoEnt,
            polizasBorrador: borradorEnt,
            polizasContabilizadas: contabEnt,
            ppdSinRep: ppdSinRepEnt,
            obligacionesPendientes: obligPendEnt,
            obligacionesTotales: obligEnt.length,
          });
        }
      }
    } catch {
      // Si alguna tabla aún no tiene registros, usamos fallback.
    }
  }

  for (const fb of params.empresasFallback ?? []) {
    if (!mapa.has(fb.legalEntityId)) {
      mapa.set(fb.legalEntityId, fb);
    }
  }

  return Array.from(mapa.values()).slice(0, MAX_EMPRESAS);
}

async function persistirPreCierreEnCache(
  sb: AnySupabaseClient | null,
  registro: RegistroPreCierreInterno,
): Promise<void> {
  if (!sb) return;
  try {
    const queryKey = `pre_cierre_multiempresa:${registro.configuracion.organizationId}`;
    const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
    await sb.from("sat_consulta_cache").upsert(
      {
        consulta_type: "rfc",
        query_key: queryKey,
        result: {
          configuracion: registro.configuracion,
          ultimaEjecucionEn: registro.ultimaEjecucionEn,
          proximaEjecucionEn: registro.proximaEjecucionEn,
          ultimoResumen: registro.ultimoResumen,
          historial: registro.historial,
        },
        expires_at: expiresAt,
      },
      { onConflict: "consulta_type,query_key" },
    );
  } catch {
    // Mejor esfuerzo.
  }
}

async function cargarPreCierreDesdeCache(
  sb: AnySupabaseClient | null,
  organizationId: string,
): Promise<RegistroPreCierreInterno | null> {
  if (!sb) return null;
  try {
    const queryKey = `pre_cierre_multiempresa:${organizationId}`;
    const { data, error } = await sb
      .from("sat_consulta_cache")
      .select("result")
      .eq("consulta_type", "rfc")
      .eq("query_key", queryKey)
      .maybeSingle();
    if (error || !data?.result || typeof data.result !== "object") return null;
    const raw = data.result as Record<string, unknown>;
    const cfg = raw["configuracion"] as ConfigPreCierre | undefined;
    if (!cfg?.organizationId) return null;
    return {
      configuracion: {
        organizationId: cfg.organizationId,
        habilitado: Boolean(cfg.habilitado),
        intervaloHoras: normalizarIntervaloPreCierreHoras(cfg.intervaloHoras),
        diasAnticipacionDia17: Math.max(1, Math.min(15, Number(cfg.diasAnticipacionDia17 ?? 7))),
        soloAlertarEnVentanaDia17: Boolean(cfg.soloAlertarEnVentanaDia17),
        actualizadoEn: String(cfg.actualizadoEn ?? new Date().toISOString()),
      },
      ultimaEjecucionEn:
        typeof raw["ultimaEjecucionEn"] === "string" ? raw["ultimaEjecucionEn"] : null,
      proximaEjecucionEn:
        typeof raw["proximaEjecucionEn"] === "string" ? raw["proximaEjecucionEn"] : null,
      ultimoResumen: (raw["ultimoResumen"] as ResumenPreCierreMultiempresa | null) ?? null,
      historial: Array.isArray(raw["historial"])
        ? (raw["historial"] as HistorialPreCierre[]).slice(0, MAX_HISTORIAL)
        : [],
      empresasFallback: [],
    };
  } catch {
    return null;
  }
}

async function registrarBitacoraYAlertasPreCierre(params: {
  sbAdmin: AnySupabaseClient | null;
  organizationId: string;
  origen: OrigenEjecucionPreCierre;
  periodo: string;
  fechaLimiteDia17: string;
  diasRestantesDia17: number;
  iniciadoEn: string;
  finalizadoEn: string;
  evaluadas: EmpresaPreCierreEvaluada[];
  debeEmitirAlertas: boolean;
}): Promise<number> {
  if (!params.sbAdmin) return 0;

  try {
    const primera = params.evaluadas[0];
    if (primera) {
      await params.sbAdmin.from("monitoring_job_runs").insert({
        organization_id: params.organizationId,
        legal_entity_id: primera.legalEntityId,
        job_name: "pre_cierre_multiempresa_dia17",
        status: "ok",
        summary: {
          origen: params.origen,
          periodo: params.periodo,
          fecha_limite_dia17: params.fechaLimiteDia17,
          dias_restantes: params.diasRestantesDia17,
          total_empresas: params.evaluadas.length,
          criticas: params.evaluadas.filter((e) => e.semaforo === "critico").length,
          listas: params.evaluadas.filter((e) => e.semaforo === "listo").length,
        },
        started_at: params.iniciadoEn,
        finished_at: params.finalizadoEn,
      });
    }
  } catch {
    // No bloqueamos respuesta.
  }

  if (!params.debeEmitirAlertas) return 0;

  let alertas = 0;
  for (const emp of params.evaluadas) {
    if (emp.semaforo !== "critico" && emp.semaforo !== "atencion") continue;
    const severity = emp.semaforo === "critico" ? "critical" : "warning";
    const fingerprint = `pre_cierre_17:${params.periodo}:${emp.legalEntityId}:${emp.semaforo}`;
    const title = `Pre-cierre ${params.periodo} (límite ${params.fechaLimiteDia17}) · ${emp.nombre}`;
    const detail = `${emp.bloqueos.join(", ")}. Acción: ${emp.accionPrioritaria}`;

    try {
      const { data } = await params.sbAdmin.rpc("record_monitoring_alert", {
        p_org: params.organizationId,
        p_entity: emp.legalEntityId,
        p_fingerprint: fingerprint,
        p_kind: "pre_cierre_dia17",
        p_severity: severity,
        p_title: title,
        p_detail: detail,
      });
      if (data) alertas += 1;
    } catch {
      // Continuamos con las siguientes empresas.
    }
  }

  return alertas;
}

function construirEstadoPublico(registro: RegistroPreCierreInterno): EstadoPreCierre {
  return {
    ok: true,
    configuracion: { ...registro.configuracion },
    enEjecucion: ejecucionesPreCierreEnCurso.has(registro.configuracion.organizationId),
    ultimaEjecucionEn: registro.ultimaEjecucionEn,
    proximaEjecucionEn: registro.proximaEjecucionEn,
    ultimoResumen: registro.ultimoResumen,
    historial: [...registro.historial],
  };
}

/**
 * Ejecuta el barrido multiempresa de pre-cierre rumbo al día 17.
 */
export async function ejecutarBarridoPreCierre(params: {
  organizationId: string;
  origen: OrigenEjecucionPreCierre;
  periodo?: string | null;
  fechaCorte?: string;
  supabaseClient?: AnySupabaseClient | null;
  supabaseAdminClient?: AnySupabaseClient | null;
  empresasFallback?: EmpresaPreCierreInput[];
}): Promise<EstadoPreCierre> {
  const organizationId = claveOrg(params.organizationId);
  const registro = obtenerOCrearRegistro(organizationId);

  if (params.empresasFallback && params.empresasFallback.length > 0) {
    registro.empresasFallback = params.empresasFallback;
  }

  if (ejecucionesPreCierreEnCurso.has(organizationId)) {
    return construirEstadoPublico(registro);
  }

  ejecucionesPreCierreEnCurso.add(organizationId);
  const inicioMs = Date.now();
  const iniciadoEn = new Date(inicioMs).toISOString();
  const fechaCorte = (params.fechaCorte ?? iniciadoEn).slice(0, 10);

  try {
    const { anio, mes, periodo, fechaLimiteDia17 } = resolverPeriodoPreCierre(
      fechaCorte,
      params.periodo,
    );
    const diasRestantesDia17 = diasEntreIsoConSigno(fechaCorte, fechaLimiteDia17);
    const ventanaAlertaActiva = diasRestantesDia17 <= registro.configuracion.diasAnticipacionDia17;

    const sbConsulta = params.supabaseClient ?? params.supabaseAdminClient ?? null;
    const entradas = await recolectarEmpresasPreCierre({
      organizationId,
      anio,
      mes,
      supabaseClient: sbConsulta,
      empresasFallback: registro.empresasFallback,
    });

    const evaluadas = entradas.map((e) => evaluarEmpresaPreCierre(e, diasRestantesDia17));

    const pesoSemaforo: Record<SemaforoPreCierre, number> = {
      critico: 0,
      atencion: 1,
      en_camino: 2,
      listo: 3,
    };
    evaluadas.sort(
      (a, b) =>
        pesoSemaforo[a.semaforo] - pesoSemaforo[b.semaforo] ||
        a.puntajeListo - b.puntajeListo ||
        a.nombre.localeCompare(b.nombre),
    );

    const totalEmpresas = evaluadas.length;
    const empresasListas = evaluadas.filter((e) => e.semaforo === "listo").length;
    const empresasEnCamino = evaluadas.filter((e) => e.semaforo === "en_camino").length;
    const empresasAtencion = evaluadas.filter((e) => e.semaforo === "atencion").length;
    const empresasCriticas = evaluadas.filter((e) => e.semaforo === "critico").length;

    const avanceGlobalPorcentaje =
      totalEmpresas === 0
        ? 100
        : Math.round(evaluadas.reduce((acc, e) => acc + e.puntajeListo, 0) / totalEmpresas);

    const totalCfdiSinClasificar = evaluadas.reduce((a, e) => a + e.cfdiSinClasificar, 0);
    const totalBancoPendiente = evaluadas.reduce((a, e) => a + e.bancoPendiente, 0);
    const totalPolizasBorrador = evaluadas.reduce((a, e) => a + e.polizasBorrador, 0);
    const totalPpdSinRep = evaluadas.reduce((a, e) => a + e.ppdSinRep, 0);
    const totalObligacionesPendientes = evaluadas.reduce((a, e) => a + e.obligacionesPendientes, 0);

    const debeEmitirAlertas =
      !registro.configuracion.soloAlertarEnVentanaDia17 || ventanaAlertaActiva;

    const finMs = Date.now();
    const finalizadoEn = new Date(finMs).toISOString();
    const duracionMs = Math.max(1, finMs - inicioMs);

    const sbAdmin = params.supabaseAdminClient ?? (await obtenerSupabaseAdminOpcional());
    const alertasDb = await registrarBitacoraYAlertasPreCierre({
      sbAdmin,
      organizationId,
      origen: params.origen,
      periodo,
      fechaLimiteDia17,
      diasRestantesDia17,
      iniciadoEn,
      finalizadoEn,
      evaluadas,
      debeEmitirAlertas,
    });

    const alertasEsperadas = debeEmitirAlertas ? empresasCriticas + empresasAtencion : 0;
    const alertasGeneradas = alertasDb > 0 ? alertasDb : alertasEsperadas;

    const resumen: ResumenPreCierreMultiempresa = {
      ejecutadoEn: finalizadoEn,
      origen: params.origen,
      duracionMs,
      periodo,
      fechaLimiteDia17,
      diasRestantesDia17,
      ventanaAlertaActiva,
      totalEmpresas,
      empresasListas,
      empresasEnCamino,
      empresasAtencion,
      empresasCriticas,
      avanceGlobalPorcentaje,
      totalCfdiSinClasificar,
      totalBancoPendiente,
      totalPolizasBorrador,
      totalPpdSinRep,
      totalObligacionesPendientes,
      alertasGeneradas,
      empresas: evaluadas,
    };

    const entradaHistorial: HistorialPreCierre = {
      id: `${finMs}-${Math.random().toString(36).slice(2, 8)}`,
      ejecutadoEn: finalizadoEn,
      origen: params.origen,
      periodo,
      duracionMs,
      totalEmpresas,
      empresasListas,
      empresasCriticas,
      avanceGlobalPorcentaje,
      alertasGeneradas,
    };

    registro.ultimaEjecucionEn = finalizadoEn;
    registro.proximaEjecucionEn = registro.configuracion.habilitado
      ? calcularProximaEjecucion(finMs, registro.configuracion.intervaloHoras)
      : null;
    registro.ultimoResumen = resumen;
    registro.historial = [entradaHistorial, ...registro.historial].slice(0, MAX_HISTORIAL);

    await persistirPreCierreEnCache(sbAdmin, registro);

    return construirEstadoPublico(registro);
  } finally {
    ejecucionesPreCierreEnCurso.delete(organizationId);
  }
}

export async function configurarPreCierre(params: {
  organizationId: string;
  habilitado: boolean;
  intervaloHoras?: IntervaloPreCierreHoras;
  diasAnticipacionDia17?: number;
  soloAlertarEnVentanaDia17?: boolean;
  empresasFallback?: EmpresaPreCierreInput[];
  supabaseAdminClient?: AnySupabaseClient | null;
}): Promise<EstadoPreCierre> {
  const organizationId = claveOrg(params.organizationId);
  const registro = obtenerOCrearRegistro(organizationId);

  if (params.empresasFallback && params.empresasFallback.length > 0) {
    registro.empresasFallback = params.empresasFallback;
  }

  const ahoraMs = Date.now();
  const intervalo =
    params.intervaloHoras !== undefined
      ? normalizarIntervaloPreCierreHoras(params.intervaloHoras)
      : registro.configuracion.intervaloHoras;

  const diasAnticipacion =
    params.diasAnticipacionDia17 !== undefined
      ? Math.max(1, Math.min(15, Math.round(Number(params.diasAnticipacionDia17) || 7)))
      : registro.configuracion.diasAnticipacionDia17;

  registro.configuracion = {
    organizationId,
    habilitado: params.habilitado,
    intervaloHoras: intervalo,
    diasAnticipacionDia17: diasAnticipacion,
    soloAlertarEnVentanaDia17:
      params.soloAlertarEnVentanaDia17 !== undefined
        ? params.soloAlertarEnVentanaDia17
        : registro.configuracion.soloAlertarEnVentanaDia17,
    actualizadoEn: new Date(ahoraMs).toISOString(),
  };

  registro.proximaEjecucionEn = params.habilitado
    ? calcularProximaEjecucion(ahoraMs, intervalo)
    : null;

  const sbAdmin = params.supabaseAdminClient ?? (await obtenerSupabaseAdminOpcional());
  await persistirPreCierreEnCache(sbAdmin, registro);
  asegurarTemporizadorPreCierre();

  return construirEstadoPublico(registro);
}

export async function ejecutarTareasVencidasPreCierre(params?: {
  forzarTodasActivas?: boolean;
  supabaseAdminClient?: AnySupabaseClient | null;
}): Promise<{ ejecutadas: number; resultados: EstadoPreCierre[] }> {
  const ahoraMs = Date.now();
  const resultados: EstadoPreCierre[] = [];
  const orgs = new Set<string>();

  for (const [orgId, registro] of registrosPreCierre.entries()) {
    if (!registro.configuracion.habilitado) continue;
    const venceMs = registro.proximaEjecucionEn ? Date.parse(registro.proximaEjecucionEn) : 0;
    const vencida = !registro.proximaEjecucionEn || Number.isNaN(venceMs) || venceMs <= ahoraMs;
    if (!params?.forzarTodasActivas && !vencida) continue;

    orgs.add(orgId);
    const res = await ejecutarBarridoPreCierre({
      organizationId: orgId,
      origen: params?.forzarTodasActivas ? "cron" : "automatico",
      ...(params?.supabaseAdminClient ? { supabaseAdminClient: params.supabaseAdminClient } : {}),
    });
    resultados.push(res);
  }

  if (params?.forzarTodasActivas) {
    const sbAdmin = params.supabaseAdminClient ?? (await obtenerSupabaseAdminOpcional());
    if (sbAdmin) {
      try {
        const { data: caches } = await sbAdmin
          .from("sat_consulta_cache")
          .select("query_key, result")
          .eq("consulta_type", "rfc")
          .like("query_key", "pre_cierre_multiempresa:%");

        for (const item of caches ?? []) {
          const raw = item.result as Record<string, unknown> | null;
          const cfg = raw?.["configuracion"] as ConfigPreCierre | undefined;
          if (!cfg?.organizationId || !cfg.habilitado) continue;
          if (orgs.has(cfg.organizationId)) continue;
          orgs.add(cfg.organizationId);
          const res = await ejecutarBarridoPreCierre({
            organizationId: cfg.organizationId,
            origen: "cron",
            supabaseAdminClient: sbAdmin,
          });
          resultados.push(res);
        }
      } catch {
        // Mejor esfuerzo.
      }
    }
  }

  return { ejecutadas: resultados.length, resultados };
}

export function asegurarTemporizadorPreCierre(): void {
  if (process.env["NODE_ENV"] === "test" || timerPreCierreGlobal) return;
  timerPreCierreGlobal = setInterval(() => {
    void ejecutarTareasVencidasPreCierre().catch((err) => {
      console.error("[KONTIA Pre-cierre] Error en ciclo automático:", err);
    });
  }, TICK_PRECIERRE_MS);
  if (typeof timerPreCierreGlobal.unref === "function") {
    timerPreCierreGlobal.unref();
  }
}

export function detenerTemporizadorPreCierre(): void {
  if (timerPreCierreGlobal) {
    clearInterval(timerPreCierreGlobal);
    timerPreCierreGlobal = null;
  }
}

export function reiniciarPreCierreParaTests(): void {
  detenerTemporizadorPreCierre();
  registrosPreCierre.clear();
  ejecucionesPreCierreEnCurso.clear();
}

async function autenticarUsuarioOrganizacion(params: {
  request: Request;
  organizationId: string;
  requerirRolGestion: boolean;
}): Promise<{ ok: true; sbUser: AnySupabaseClient | null } | { ok: false; response: Response }> {
  const { url, anonKey, serviceKey } = leerSupabaseEnv();
  if (!url || (!anonKey && !serviceKey)) {
    return { ok: true, sbUser: null };
  }

  const authHeader = params.request.headers.get("authorization") ?? "";
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  if (!token) {
    return {
      ok: false,
      response: responderJson(401, {
        error: "Se requiere iniciar sesión para consultar o programar el pre-cierre multiempresa.",
      }),
    };
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const verifyClient = createClient<any>(url, anonKey || serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: userData, error: userErr } = await verifyClient.auth.getUser(token);
  if (userErr || !userData?.user) {
    return {
      ok: false,
      response: responderJson(401, { error: "Sesión expirada o token inválido." }),
    };
  }

  const clienteAuthed = crearClienteUserSupabase(url, anonKey || serviceKey, token);

  const { data: membresia, error: errMem } = await clienteAuthed
    .from("memberships")
    .select("id, role")
    .eq("organization_id", params.organizationId)
    .eq("user_id", userData.user.id)
    .eq("status", "active")
    .maybeSingle();

  if (errMem || !membresia) {
    return {
      ok: false,
      response: responderJson(403, { error: "Sin acceso activo a la organización solicitada." }),
    };
  }

  if (params.requerirRolGestion) {
    const rolesPermitidos = new Set(["owner", "admin", "accountant", "treasury"]);
    const rolActual = String(membresia.role ?? "")
      .trim()
      .toLowerCase();
    if (!rolActual || !rolesPermitidos.has(rolActual)) {
      return {
        ok: false,
        response: responderJson(403, {
          error: "Tu rol no tiene permisos para ejecutar o programar el pre-cierre.",
        }),
      };
    }
  }

  return { ok: true, sbUser: clienteAuthed };
}

export async function manejarPeticionPreCierre(request: Request): Promise<Response> {
  asegurarTemporizadorPreCierre();
  const url = new URL(request.url);
  const subruta = url.pathname.replace(/^\/api\/sat\/pre-cierre\/?/, "").replace(/\/+$/, "");

  if (subruta === "cron") {
    if (request.method !== "POST") {
      return responderJson(405, { error: "Método no permitido. Usa POST." });
    }
    const cronError = await authenticateCronRequest(request);
    if (cronError) return cronError;

    try {
      const resultado = await ejecutarTareasVencidasPreCierre({ forzarTodasActivas: true });
      return responderJson(200, {
        ok: true,
        ejecutadas: resultado.ejecutadas,
        ejecutadoEn: new Date().toISOString(),
        resumenes: resultado.resultados.map((r) => ({
          organizationId: r.configuracion.organizationId,
          periodo: r.ultimoResumen?.periodo ?? null,
          totalEmpresas: r.ultimoResumen?.totalEmpresas ?? 0,
          empresasCriticas: r.ultimoResumen?.empresasCriticas ?? 0,
          empresasListas: r.ultimoResumen?.empresasListas ?? 0,
        })),
      });
    } catch (err) {
      return responderJson(500, {
        error:
          err instanceof Error
            ? err.message
            : "Error ejecutando la tarea programada de pre-cierre.",
      });
    }
  }

  if (subruta === "status") {
    if (request.method !== "GET") {
      return responderJson(405, { error: "Método no permitido. Usa GET." });
    }
    const organizationId = url.searchParams.get("organizationId")?.trim() ?? "";
    if (!organizationId) {
      return responderJson(400, { error: "El parámetro organizationId es obligatorio." });
    }

    const auth = await autenticarUsuarioOrganizacion({
      request,
      organizationId,
      requerirRolGestion: false,
    });
    if (!auth.ok) return auth.response;

    if (!registrosPreCierre.has(organizationId)) {
      const sbAdmin = await obtenerSupabaseAdminOpcional();
      const cacheado = await cargarPreCierreDesdeCache(sbAdmin, organizationId);
      if (cacheado) {
        registrosPreCierre.set(organizationId, cacheado);
      }
    }

    const registro = obtenerOCrearRegistro(organizationId);
    return responderJson(200, construirEstadoPublico(registro));
  }

  if (subruta === "config" || subruta === "run") {
    if (request.method !== "POST") {
      return responderJson(405, { error: "Método no permitido. Usa POST." });
    }

    let body: Record<string, unknown>;
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      return responderJson(400, { error: "Cuerpo JSON inválido." });
    }

    const organizationId =
      typeof body["organizationId"] === "string" ? body["organizationId"].trim() : "";
    if (!organizationId) {
      return responderJson(400, { error: "Se requiere organizationId." });
    }

    const auth = await autenticarUsuarioOrganizacion({
      request,
      organizationId,
      requerirRolGestion: true,
    });
    if (!auth.ok) return auth.response;

    const empresasFallback = sanitizarEmpresasFallback(body["empresasFallback"]);

    if (subruta === "config") {
      const habilitado = Boolean(body["habilitado"]);
      const intervaloHoras = normalizarIntervaloPreCierreHoras(body["intervaloHoras"]);
      const diasAnticipacionDia17 =
        typeof body["diasAnticipacionDia17"] === "number"
          ? body["diasAnticipacionDia17"]
          : Number(body["diasAnticipacionDia17"] ?? 7);
      const soloAlertarEnVentanaDia17 = body["soloAlertarEnVentanaDia17"] === true;

      const estado = await configurarPreCierre({
        organizationId,
        habilitado,
        intervaloHoras,
        diasAnticipacionDia17,
        soloAlertarEnVentanaDia17,
        empresasFallback,
      });
      return responderJson(200, estado);
    }

    try {
      const periodo = typeof body["periodo"] === "string" ? body["periodo"].trim() : undefined;
      const estado = await ejecutarBarridoPreCierre({
        organizationId,
        origen: "manual",
        ...(periodo ? { periodo } : {}),
        supabaseClient: auth.sbUser,
        empresasFallback,
      });
      return responderJson(200, estado);
    } catch (err) {
      return responderJson(500, {
        error:
          err instanceof Error ? err.message : "No se pudo ejecutar el pre-cierre multiempresa.",
      });
    }
  }

  return responderJson(404, { error: "Ruta de pre-cierre multiempresa no encontrada." });
}
