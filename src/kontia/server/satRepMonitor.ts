/**
 * KONTIA — Monitor automático de Complementos de Pago (REP 2.0) ante el SAT
 * ---------------------------------------------------------------------------
 * Audita de forma manual, programada o vía cron externo los CFDIs PPD
 * (recibidos y emitidos) de cada empresa cliente del despacho para detectar:
 *   1. CFDIs PPD pagados/cobrados sin REP vinculado, calculando el plazo
 *      límite de RMF (día 5 natural del mes siguiente al pago).
 *   2. Vigencia real en el SAT (`ConsultaCFDIService.svc`): evita perseguir
 *      REPs de facturas que ya fueron canceladas ante el SAT.
 *   3. Impacto exacto en IVA pendiente de acreditar (recibidas) o IVA por
 *      causar (emitidas), más validación Art. 69-B de la contraparte.
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { authenticateCronRequest } from "@/integrations/supabase/cron-auth";
import {
  evaluar69B,
  normalizarSituacion,
  type Fila69B,
  type Resultado69B,
} from "@/kontia/shared69b/listas69b";
import { obtenerEstatus69B, type EstatusValidacion69B } from "@/kontia/services/cobrosPpdMasivo";
import {
  consultarCfdiEnSatSoap,
  obtenerIndice69bSat,
  validarEstructuraRfcSat,
  type CfdiSatConsultaResultado,
  type FuenteVerificacionSat,
  type Indice69bSat,
} from "@/kontia/server/satContribuyenteApi";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnySupabaseClient = SupabaseClient<any, "public", any>;

export type IntervaloMonitorRepHoras = 6 | 12 | 24 | 168;
export type OrigenEjecucionMonitorRep = "automatico" | "cron" | "manual";
export type DireccionRepCfdi = "recibida" | "emitida" | "otra";
export type EstadoRepEvaluado =
  | "pagado_sin_rep_vencido"
  | "pagado_sin_rep_en_plazo"
  | "cancelado_en_sat"
  | "con_rep"
  | "sin_pago";

export interface CfdiPpdMonitorInput {
  uuid: string;
  fecha: string;
  direccion: DireccionRepCfdi;
  emisorRfc: string;
  emisorNombre?: string | undefined;
  receptorRfc: string;
  receptorNombre?: string | undefined;
  total: number;
  iva?: number | undefined;
  estadoBase: "con_rep" | "pagado_sin_rep" | "sin_pago" | "pue_no_aplica";
  fechaPago: string | null;
}

export interface CfdiPpdRepEvaluado {
  uuid: string;
  fechaEmision: string;
  fechaPago: string | null;
  fechaLimiteRep: string | null;
  plazoVencido: boolean;
  diasDesdePago: number;
  direccion: DireccionRepCfdi;
  emisorRfc: string;
  emisorNombre: string;
  receptorRfc: string;
  receptorNombre: string;
  contraparteRfc: string;
  contraparteNombre: string;
  total: number;
  ivaEstimado: number;
  estadoEvaluado: EstadoRepEvaluado;
  cfdiSat: CfdiSatConsultaResultado | null;
  canceladoEnSat: boolean;
  estado69b: Resultado69B;
  estatus69b: EstatusValidacion69B;
  accionRecomendada: string;
  verificadoEn: string;
}

export interface ResumenMonitorRep {
  ejecutadoEn: string;
  origen: OrigenEjecucionMonitorRep;
  duracionMs: number;
  fuenteListado69b: FuenteVerificacionSat;
  totalEvaluados: number;
  pagadosSinRepTotal: number;
  vencidosDia5: number;
  enPlazo: number;
  canceladosEnSat: number;
  recibidosPorSolicitar: number;
  emitidosPorEmitir: number;
  ivaPorAcreditarPendiente: number;
  ivaTrasladadoPorCausar: number;
  contrapartes69bRiesgo: number;
  alertasGeneradas: number;
  pendientes: CfdiPpdRepEvaluado[];
  resultados: CfdiPpdRepEvaluado[];
  advertencia?: string | undefined;
}

export interface HistorialMonitorRep {
  id: string;
  ejecutadoEn: string;
  origen: OrigenEjecucionMonitorRep;
  duracionMs: number;
  totalEvaluados: number;
  vencidosDia5: number;
  enPlazo: number;
  canceladosEnSat: number;
  ivaPorAcreditarPendiente: number;
  alertasGeneradas: number;
  advertencia?: string | undefined;
}

export interface ConfigMonitorRep {
  organizationId: string;
  legalEntityId: string;
  habilitado: boolean;
  intervaloHoras: IntervaloMonitorRepHoras;
  verificarSoapSat: boolean;
  actualizadoEn: string;
}

export interface EstadoMonitorRep {
  ok: boolean;
  configuracion: ConfigMonitorRep;
  enEjecucion: boolean;
  ultimaEjecucionEn: string | null;
  proximaEjecucionEn: string | null;
  ultimoResumen: ResumenMonitorRep | null;
  historial: HistorialMonitorRep[];
}

interface RegistroMonitorRepInterno {
  configuracion: ConfigMonitorRep;
  ultimaEjecucionEn: string | null;
  proximaEjecucionEn: string | null;
  ultimoResumen: ResumenMonitorRep | null;
  historial: HistorialMonitorRep[];
  ppdFallback: CfdiPpdMonitorInput[];
}

const INTERVALOS_PERMITIDOS: ReadonlySet<number> = new Set([6, 12, 24, 168]);
const MAX_PPD_POR_BARRIDO = 50;
const MAX_HISTORIAL = 12;
const TICK_MONITOR_MS = 60_000;

const registrosMonitorRep = new Map<string, RegistroMonitorRepInterno>();
const ejecucionesRepEnCurso = new Set<string>();
let timerMonitorRepGlobal: ReturnType<typeof setInterval> | null = null;

function claveEntidad(organizationId: string, legalEntityId: string): string {
  return `${organizationId.trim()}::${legalEntityId.trim()}`;
}

export function normalizarIntervaloRepHoras(raw: unknown): IntervaloMonitorRepHoras {
  const num = typeof raw === "number" ? raw : Number(raw);
  if (INTERVALOS_PERMITIDOS.has(num)) {
    return num as IntervaloMonitorRepHoras;
  }
  return 24;
}

function calcularProximaEjecucion(
  desdeMs: number,
  intervaloHoras: IntervaloMonitorRepHoras,
): string {
  return new Date(desdeMs + intervaloHoras * 60 * 60 * 1000).toISOString();
}

function crearRegistroInicial(
  organizationId: string,
  legalEntityId: string,
): RegistroMonitorRepInterno {
  return {
    configuracion: {
      organizationId,
      legalEntityId,
      habilitado: false,
      intervaloHoras: 24,
      verificarSoapSat: true,
      actualizadoEn: new Date().toISOString(),
    },
    ultimaEjecucionEn: null,
    proximaEjecucionEn: null,
    ultimoResumen: null,
    historial: [],
    ppdFallback: [],
  };
}

function obtenerOCrearRegistro(
  organizationId: string,
  legalEntityId: string,
): RegistroMonitorRepInterno {
  const key = claveEntidad(organizationId, legalEntityId);
  const existente = registrosMonitorRep.get(key);
  if (existente) return existente;
  const creado = crearRegistroInicial(organizationId, legalEntityId);
  registrosMonitorRep.set(key, creado);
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
 * Calcula la fecha límite legal (día 5 natural del mes siguiente al pago, RMF 2.7.1.32).
 */
export function calcularFechaLimiteRep(fechaPagoIso: string | null): string | null {
  if (!fechaPagoIso || !/^\d{4}-\d{2}-\d{2}/.test(fechaPagoIso)) return null;
  const anio = Number(fechaPagoIso.slice(0, 4));
  const mes = Number(fechaPagoIso.slice(5, 7)); // 1..12
  if (!anio || mes < 1 || mes > 12) return null;
  const siguienteAnio = mes === 12 ? anio + 1 : anio;
  const siguienteMes = mes === 12 ? 1 : mes + 1;
  return `${siguienteAnio}-${String(siguienteMes).padStart(2, "0")}-05`;
}

function diasEntreIso(desde: string, hasta: string): number {
  const t1 = Date.parse(`${desde.slice(0, 10)}T00:00:00Z`);
  const t2 = Date.parse(`${hasta.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(t1) || Number.isNaN(t2)) return 0;
  return Math.max(0, Math.round((t2 - t1) / 86_400_000));
}

function sanitizarPpdFallback(raw: unknown): CfdiPpdMonitorInput[] {
  if (!Array.isArray(raw)) return [];
  const salida: CfdiPpdMonitorInput[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const uuid = String(obj["uuid"] ?? "")
      .trim()
      .toUpperCase();
    const emisorRfc = String(obj["emisorRfc"] ?? "")
      .trim()
      .toUpperCase();
    const receptorRfc = String(obj["receptorRfc"] ?? "")
      .trim()
      .toUpperCase();
    if (!uuid || !emisorRfc) continue;
    const dirRaw = String(obj["direccion"] ?? "otra");
    const direccion: DireccionRepCfdi =
      dirRaw === "recibida" || dirRaw === "emitida" ? dirRaw : "otra";
    const ebRaw = String(obj["estadoBase"] ?? "pagado_sin_rep");
    const estadoBase =
      ebRaw === "con_rep" ||
      ebRaw === "pagado_sin_rep" ||
      ebRaw === "sin_pago" ||
      ebRaw === "pue_no_aplica"
        ? ebRaw
        : "pagado_sin_rep";
    const total = Number(obj["total"] ?? 0);
    const ivaRaw = obj["iva"];
    const iva = ivaRaw !== undefined ? Number(ivaRaw) : undefined;
    const emisorNombre =
      typeof obj["emisorNombre"] === "string" && obj["emisorNombre"].trim()
        ? obj["emisorNombre"].trim()
        : undefined;
    const receptorNombre =
      typeof obj["receptorNombre"] === "string" && obj["receptorNombre"].trim()
        ? obj["receptorNombre"].trim()
        : undefined;

    salida.push({
      uuid,
      fecha: String(obj["fecha"] ?? "").slice(0, 10),
      direccion,
      emisorRfc,
      ...(emisorNombre ? { emisorNombre } : {}),
      receptorRfc,
      ...(receptorNombre ? { receptorNombre } : {}),
      total: Number.isFinite(total) ? total : 0,
      ...(iva !== undefined && Number.isFinite(iva) ? { iva } : {}),
      estadoBase,
      fechaPago:
        typeof obj["fechaPago"] === "string" && obj["fechaPago"].trim()
          ? obj["fechaPago"].slice(0, 10)
          : null,
    });
  }
  return salida.slice(0, MAX_PPD_POR_BARRIDO);
}

/**
 * Recolecta CFDIs PPD pendientes o pagados desde Supabase (`cfdi_documents` + `match_cfdi_links` + `payment_complement_documents`)
 * o desde el fallback enviado por el monitor de UI.
 */
export async function recolectarCfdisPpdParaMonitor(params: {
  organizationId: string;
  legalEntityId: string;
  supabaseClient?: AnySupabaseClient | null;
  ppdFallback?: CfdiPpdMonitorInput[];
}): Promise<CfdiPpdMonitorInput[]> {
  const mapa = new Map<string, CfdiPpdMonitorInput>();

  if (params.supabaseClient && params.organizationId && params.legalEntityId) {
    try {
      const [{ data: entidad }, { data: docsPpd }, { data: docsRep }] = await Promise.all([
        params.supabaseClient
          .from("legal_entities")
          .select("rfc")
          .eq("id", params.legalEntityId)
          .eq("organization_id", params.organizationId)
          .maybeSingle(),
        params.supabaseClient
          .from("cfdi_documents")
          .select(
            "id, uuid, issue_date, issuer_rfc, issuer_name, receiver_rfc, receiver_name, iva_amount, total_amount, payment_method, sat_status",
          )
          .eq("organization_id", params.organizationId)
          .eq("legal_entity_id", params.legalEntityId)
          .eq("cfdi_type", "I")
          .eq("payment_method", "PPD")
          .neq("sat_status", "cancelled")
          .order("issue_date", { ascending: false })
          .limit(300),
        params.supabaseClient
          .from("payment_complement_documents")
          .select("related_cfdi_uuid")
          .eq("organization_id", params.organizationId),
      ]);

      const rfcPropio = String(entidad?.rfc ?? "")
        .trim()
        .toUpperCase();
      const conRepUuids = new Set(
        (docsRep ?? [])
          .map((r) =>
            String(r.related_cfdi_uuid ?? "")
              .trim()
              .toUpperCase(),
          )
          .filter(Boolean),
      );

      const { data: matches } = await params.supabaseClient
        .from("reconciliation_matches")
        .select("id, bank_transaction_id")
        .eq("organization_id", params.organizationId)
        .eq("legal_entity_id", params.legalEntityId);

      const fechaPagoPorCfdiId = new Map<string, string>();
      const matchIds = (matches ?? []).map((m) => String(m.id ?? "")).filter(Boolean);
      const txIds = (matches ?? []).map((m) => String(m.bank_transaction_id ?? "")).filter(Boolean);

      if (matchIds.length > 0 && txIds.length > 0) {
        const [{ data: links }, { data: txs }] = await Promise.all([
          params.supabaseClient
            .from("match_cfdi_links")
            .select("match_id, cfdi_document_id")
            .in("match_id", matchIds),
          params.supabaseClient
            .from("bank_transactions")
            .select("id, transaction_date")
            .in("id", txIds),
        ]);
        const fechaTx = new Map(
          (txs ?? []).map((t) => [String(t.id), String(t.transaction_date ?? "").slice(0, 10)]),
        );
        const matchToTx = new Map(
          (matches ?? []).map((m) => [String(m.id), String(m.bank_transaction_id ?? "")]),
        );
        for (const l of links ?? []) {
          const cfdiId = String(l.cfdi_document_id ?? "");
          const fecha = fechaTx.get(matchToTx.get(String(l.match_id ?? "")) ?? "");
          if (cfdiId && fecha && !fechaPagoPorCfdiId.has(cfdiId)) {
            fechaPagoPorCfdiId.set(cfdiId, fecha);
          }
        }
      }

      for (const row of docsPpd ?? []) {
        const uuid = String(row.uuid ?? "")
          .trim()
          .toUpperCase();
        if (!uuid) continue;
        const emisorRfc = String(row.issuer_rfc ?? "")
          .trim()
          .toUpperCase();
        const receptorRfc = String(row.receiver_rfc ?? "")
          .trim()
          .toUpperCase();
        const direccion: DireccionRepCfdi =
          emisorRfc === rfcPropio ? "emitida" : receptorRfc === rfcPropio ? "recibida" : "otra";
        const fechaPago = fechaPagoPorCfdiId.get(String(row.id ?? "")) ?? null;
        const estadoBase: CfdiPpdMonitorInput["estadoBase"] = conRepUuids.has(uuid)
          ? "con_rep"
          : fechaPago
            ? "pagado_sin_rep"
            : "sin_pago";

        mapa.set(uuid, {
          uuid,
          fecha: String(row.issue_date ?? "").slice(0, 10),
          direccion,
          emisorRfc,
          emisorNombre: String(row.issuer_name ?? emisorRfc).trim() || emisorRfc,
          receptorRfc,
          receptorNombre: String(row.receiver_name ?? receptorRfc).trim() || receptorRfc,
          total: Number(row.total_amount ?? 0),
          iva: Number(row.iva_amount ?? 0),
          estadoBase,
          fechaPago,
        });
      }
    } catch {
      // Mejor esfuerzo: si alguna tabla no está poblada aún, usamos el fallback del cliente.
    }
  }

  for (const fb of params.ppdFallback ?? []) {
    const uuid = fb.uuid.trim().toUpperCase();
    if (!uuid || mapa.has(uuid)) continue;
    mapa.set(uuid, { ...fb, uuid });
  }

  // Priorizamos los pagados sin REP sobre sin_pago y con_rep para respetar el tope por corrida.
  const lista = Array.from(mapa.values());
  const prioridad = (item: CfdiPpdMonitorInput): number => {
    if (item.estadoBase === "pagado_sin_rep") return 0;
    if (item.estadoBase === "sin_pago") return 1;
    return 2;
  };
  lista.sort((a, b) => prioridad(a) - prioridad(b));
  return lista.slice(0, MAX_PPD_POR_BARRIDO);
}

async function consultar69bRespaldoSupabase(
  sb: AnySupabaseClient,
  rfcs: string[],
): Promise<Map<string, { nombre: string; filas: Fila69B[] }>> {
  const mapa = new Map<string, { nombre: string; filas: Fila69B[] }>();
  if (rfcs.length === 0) return mapa;
  try {
    const { data, error } = await sb
      .from("sat_listas_69b")
      .select("rfc, nombre_contribuyente, lista_type, fecha_publicacion, oficio_global")
      .in("rfc", rfcs);
    if (error || !data) return mapa;
    for (const row of data) {
      const rfc = String(row.rfc ?? "")
        .trim()
        .toUpperCase();
      const sit = normalizarSituacion(String(row.lista_type ?? ""));
      if (!rfc || !sit) continue;
      const nombre = String(row.nombre_contribuyente ?? "");
      const entry = mapa.get(rfc) ?? { nombre, filas: [] };
      entry.filas.push({
        rfc,
        nombre,
        situacion: sit,
        situacionOriginal: String(row.lista_type ?? ""),
        fechaPublicacion: (row.fecha_publicacion as string | null) ?? null,
        oficio: (row.oficio_global as string | null) ?? null,
      });
      mapa.set(rfc, entry);
    }
  } catch {
    return mapa;
  }
  return mapa;
}

/**
 * Evalúa un CFDI PPD respecto a su complemento REP, plazo legal RMF día 5, vigencia SAT y Art. 69-B.
 */
export function evaluarCfdiPpdContraSatRep(params: {
  cfdi: CfdiPpdMonitorInput;
  cfdiSat: CfdiSatConsultaResultado | null;
  filas69b: Fila69B[];
  fechaCorte: string;
  verificadoEn: string;
}): CfdiPpdRepEvaluado {
  const { cfdi, cfdiSat, filas69b, fechaCorte, verificadoEn } = params;
  const contraparteRfc = cfdi.direccion === "recibida" ? cfdi.emisorRfc : cfdi.receptorRfc;
  const contraparteNombre =
    (cfdi.direccion === "recibida" ? cfdi.emisorNombre : cfdi.receptorNombre) || contraparteRfc;

  const estado69b = evaluar69B(contraparteRfc, filas69b);
  const estatus69b = obtenerEstatus69B(estado69b);
  const canceladoEnSat = Boolean(cfdiSat?.estado && /cancel/i.test(cfdiSat.estado));

  const fechaLimiteRep = calcularFechaLimiteRep(cfdi.fechaPago ?? cfdi.fecha);
  const plazoVencido = Boolean(
    cfdi.estadoBase === "pagado_sin_rep" &&
    !canceladoEnSat &&
    fechaLimiteRep &&
    fechaCorte.slice(0, 10) > fechaLimiteRep,
  );
  const diasDesdePago = cfdi.fechaPago
    ? diasEntreIso(cfdi.fechaPago, fechaCorte)
    : diasEntreIso(cfdi.fecha, fechaCorte);

  const ivaEstimado =
    cfdi.iva !== undefined
      ? Math.max(0, cfdi.iva)
      : Math.round((Math.max(0, cfdi.total) / 1.16) * 0.16 * 100) / 100;

  let estadoEvaluado: EstadoRepEvaluado;
  let accionRecomendada: string;

  if (canceladoEnSat) {
    estadoEvaluado = "cancelado_en_sat";
    accionRecomendada =
      "El CFDI PPD aparece CANCELADO en el SAT; no requiere REP ni debe acreditarse su IVA.";
  } else if (cfdi.estadoBase === "con_rep") {
    estadoEvaluado = "con_rep";
    accionRecomendada = estatus69b.bloqueaLote
      ? `Complemento vinculado, pero contraparte figura en ${estatus69b.etiqueta}; revisar materialidad.`
      : "CFDI PPD con complemento de pago vinculado y vigente en SAT.";
  } else if (cfdi.estadoBase === "pagado_sin_rep") {
    estadoEvaluado = plazoVencido ? "pagado_sin_rep_vencido" : "pagado_sin_rep_en_plazo";
    if (cfdi.direccion === "recibida") {
      accionRecomendada = plazoVencido
        ? `Plazo RMF vencido (${fechaLimiteRep}). Solicitar de inmediato el REP al proveedor para acreditar IVA ($${ivaEstimado.toFixed(2)}).`
        : `Solicitar REP al proveedor antes del ${fechaLimiteRep ?? "día 5 del mes siguiente"} para acreditar IVA.`;
    } else {
      accionRecomendada = plazoVencido
        ? `Plazo RMF vencido (${fechaLimiteRep}). Emitir REP 2.0 y acumular IVA trasladado ($${ivaEstimado.toFixed(2)}).`
        : `Emitir REP 2.0 pendiente a más tardar el ${fechaLimiteRep ?? "día 5 del mes siguiente"}.`;
    }
  } else {
    estadoEvaluado = "sin_pago";
    accionRecomendada = "Factura PPD sin pago conciliado aún; monitorear en cierre de flujo.";
  }

  return {
    uuid: cfdi.uuid,
    fechaEmision: cfdi.fecha,
    fechaPago: cfdi.fechaPago,
    fechaLimiteRep,
    plazoVencido,
    diasDesdePago,
    direccion: cfdi.direccion,
    emisorRfc: cfdi.emisorRfc,
    emisorNombre: cfdi.emisorNombre || cfdi.emisorRfc,
    receptorRfc: cfdi.receptorRfc,
    receptorNombre: cfdi.receptorNombre || cfdi.receptorRfc,
    contraparteRfc,
    contraparteNombre,
    total: cfdi.total,
    ivaEstimado,
    estadoEvaluado,
    cfdiSat,
    canceladoEnSat,
    estado69b,
    estatus69b,
    accionRecomendada,
    verificadoEn,
  };
}

async function persistirMonitorRepEnCache(
  sb: AnySupabaseClient | null,
  registro: RegistroMonitorRepInterno,
): Promise<void> {
  if (!sb) return;
  try {
    const queryKey = `monitor_rep_sat:${registro.configuracion.organizationId}:${registro.configuracion.legalEntityId}`;
    const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
    await sb.from("sat_consulta_cache").upsert(
      {
        consulta_type: "cfdi_uuid",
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

async function cargarMonitorRepDesdeCache(
  sb: AnySupabaseClient | null,
  organizationId: string,
  legalEntityId: string,
): Promise<RegistroMonitorRepInterno | null> {
  if (!sb) return null;
  try {
    const queryKey = `monitor_rep_sat:${organizationId}:${legalEntityId}`;
    const { data, error } = await sb
      .from("sat_consulta_cache")
      .select("result")
      .eq("consulta_type", "cfdi_uuid")
      .eq("query_key", queryKey)
      .maybeSingle();
    if (error || !data?.result || typeof data.result !== "object") return null;
    const raw = data.result as Record<string, unknown>;
    const cfg = raw["configuracion"] as ConfigMonitorRep | undefined;
    if (!cfg?.organizationId || !cfg?.legalEntityId) return null;
    return {
      configuracion: {
        organizationId: cfg.organizationId,
        legalEntityId: cfg.legalEntityId,
        habilitado: Boolean(cfg.habilitado),
        intervaloHoras: normalizarIntervaloRepHoras(cfg.intervaloHoras),
        verificarSoapSat: cfg.verificarSoapSat !== false,
        actualizadoEn: String(cfg.actualizadoEn ?? new Date().toISOString()),
      },
      ultimaEjecucionEn:
        typeof raw["ultimaEjecucionEn"] === "string" ? raw["ultimaEjecucionEn"] : null,
      proximaEjecucionEn:
        typeof raw["proximaEjecucionEn"] === "string" ? raw["proximaEjecucionEn"] : null,
      ultimoResumen: (raw["ultimoResumen"] as ResumenMonitorRep | null) ?? null,
      historial: Array.isArray(raw["historial"])
        ? (raw["historial"] as HistorialMonitorRep[]).slice(0, MAX_HISTORIAL)
        : [],
      ppdFallback: [],
    };
  } catch {
    return null;
  }
}

async function registrarBitacoraYAlertasRep(params: {
  sbAdmin: AnySupabaseClient | null;
  organizationId: string;
  legalEntityId: string;
  origen: OrigenEjecucionMonitorRep;
  iniciadoEn: string;
  finalizadoEn: string;
  evaluados: CfdiPpdRepEvaluado[];
  advertencia?: string | undefined;
}): Promise<number> {
  if (!params.sbAdmin) return 0;

  const pendientes = params.evaluados.filter(
    (e) =>
      e.estadoEvaluado === "pagado_sin_rep_vencido" ||
      e.estadoEvaluado === "pagado_sin_rep_en_plazo" ||
      e.estadoEvaluado === "cancelado_en_sat",
  );

  try {
    await params.sbAdmin.from("monitoring_job_runs").insert({
      organization_id: params.organizationId,
      legal_entity_id: params.legalEntityId,
      job_name: "monitor_rep_ppd_sat",
      status: params.advertencia ? "partial" : "ok",
      summary: {
        origen: params.origen,
        total_evaluados: params.evaluados.length,
        vencidos_dia5: pendientes.filter((p) => p.estadoEvaluado === "pagado_sin_rep_vencido")
          .length,
        cancelados_en_sat: pendientes.filter((p) => p.canceladoEnSat).length,
      },
      started_at: params.iniciadoEn,
      finished_at: params.finalizadoEn,
    });
  } catch {
    // No bloqueamos respuesta.
  }

  let alertasEmitidas = 0;
  for (const item of pendientes) {
    const kind = item.canceladoEnSat
      ? "sat_rep_cfdi_cancelado"
      : item.plazoVencido
        ? "sat_rep_faltante_vencido"
        : "sat_rep_faltante_vigente";
    const severity = item.plazoVencido ? "critical" : "warning";
    const fingerprint = `rep_sat:${params.legalEntityId}:${item.uuid}:${kind}`;
    const title = item.canceladoEnSat
      ? `CFDI PPD cancelado en SAT: ${item.contraparteRfc}`
      : item.plazoVencido
        ? `REP vencido (plazo día 5 RMF) · ${item.contraparteRfc}`
        : `REP pendiente de ${item.direccion === "recibida" ? "solicitar" : "emitir"} · ${item.contraparteRfc}`;

    try {
      const { data } = await params.sbAdmin.rpc("record_monitoring_alert", {
        p_org: params.organizationId,
        p_entity: params.legalEntityId,
        p_fingerprint: fingerprint,
        p_kind: kind,
        p_severity: severity,
        p_title: title,
        p_detail: `UUID ${item.uuid} por $${item.total.toFixed(2)}. ${item.accionRecomendada}`,
      });
      if (data) alertasEmitidas += 1;
    } catch {
      // Continuamos.
    }
  }

  return alertasEmitidas;
}

function construirEstadoPublico(registro: RegistroMonitorRepInterno): EstadoMonitorRep {
  const key = claveEntidad(
    registro.configuracion.organizationId,
    registro.configuracion.legalEntityId,
  );
  return {
    ok: true,
    configuracion: { ...registro.configuracion },
    enEjecucion: ejecucionesRepEnCurso.has(key),
    ultimaEjecucionEn: registro.ultimaEjecucionEn,
    proximaEjecucionEn: registro.proximaEjecucionEn,
    ultimoResumen: registro.ultimoResumen,
    historial: [...registro.historial],
  };
}

/**
 * Ejecuta el barrido de CFDIs PPD/REP contra SAT ConsultaCFDI + RMF día 5 + Art. 69-B.
 */
export async function ejecutarBarridoMonitorRep(params: {
  organizationId: string;
  legalEntityId: string;
  origen: OrigenEjecucionMonitorRep;
  verificarSoapSat?: boolean;
  forzarDescargaSat?: boolean;
  fechaCorte?: string;
  supabaseClient?: AnySupabaseClient | null;
  supabaseAdminClient?: AnySupabaseClient | null;
  ppdFallback?: CfdiPpdMonitorInput[];
  fetchImpl?: typeof fetch;
}): Promise<EstadoMonitorRep> {
  const organizationId = params.organizationId.trim();
  const legalEntityId = params.legalEntityId.trim();
  const key = claveEntidad(organizationId, legalEntityId);
  const registro = obtenerOCrearRegistro(organizationId, legalEntityId);

  if (params.ppdFallback && params.ppdFallback.length > 0) {
    registro.ppdFallback = params.ppdFallback;
  }

  if (ejecucionesRepEnCurso.has(key)) {
    return construirEstadoPublico(registro);
  }

  ejecucionesRepEnCurso.add(key);
  const inicioMs = Date.now();
  const iniciadoEn = new Date(inicioMs).toISOString();
  const fechaCorte = (params.fechaCorte ?? iniciadoEn).slice(0, 10);

  try {
    const sbConsulta = params.supabaseClient ?? params.supabaseAdminClient ?? null;
    const cfdisPpd = await recolectarCfdisPpdParaMonitor({
      organizationId,
      legalEntityId,
      supabaseClient: sbConsulta,
      ppdFallback: registro.ppdFallback,
    });

    let indiceSat: Indice69bSat | null = null;
    let fuenteListado69b: FuenteVerificacionSat = "sat_api_en_vivo";
    let advertencia: string | undefined;

    try {
      const res = await obtenerIndice69bSat({
        forzarActualizacion: params.forzarDescargaSat === true,
        ...(params.fetchImpl ? { fetchImpl: params.fetchImpl } : {}),
      });
      indiceSat = res.indice;
      fuenteListado69b = res.fuente;
    } catch (err) {
      fuenteListado69b = "base_local_69b";
      advertencia =
        err instanceof Error
          ? `Listado 69-B SAT en vivo no disponible (${err.message}); se usó respaldo local.`
          : "Listado 69-B SAT en vivo no disponible; se usó respaldo local.";
    }

    const rfcsContraparte = [
      ...new Set(
        cfdisPpd.map((c) =>
          (c.direccion === "recibida" ? c.emisorRfc : c.receptorRfc).toUpperCase(),
        ),
      ),
    ];
    const respaldoLocal =
      !indiceSat && sbConsulta
        ? await consultar69bRespaldoSupabase(sbConsulta, rfcsContraparte)
        : new Map<string, { nombre: string; filas: Fila69B[] }>();

    const verificarSoap = params.verificarSoapSat ?? registro.configuracion.verificarSoapSat;

    const resultados: CfdiPpdRepEvaluado[] = await Promise.all(
      cfdisPpd.map(async (cfdi) => {
        const emisorValido = validarEstructuraRfcSat(cfdi.emisorRfc).valida;
        const receptorValido = validarEstructuraRfcSat(cfdi.receptorRfc).valida;
        let cfdiSat: CfdiSatConsultaResultado | null = null;

        // Consultamos SOAP en los casos prioritarios (pagados sin REP o con alerta) para validar vigencia real en SAT.
        if (
          verificarSoap &&
          emisorValido &&
          receptorValido &&
          cfdi.uuid &&
          cfdi.estadoBase !== "con_rep"
        ) {
          cfdiSat = await consultarCfdiEnSatSoap(
            {
              emisorRfc: cfdi.emisorRfc,
              receptorRfc: cfdi.receptorRfc,
              total: Number(cfdi.total || 0).toFixed(2),
              uuid: cfdi.uuid,
            },
            params.fetchImpl,
          );
        }

        const contraparteRfc = (
          cfdi.direccion === "recibida" ? cfdi.emisorRfc : cfdi.receptorRfc
        ).toUpperCase();
        const reg69b = indiceSat?.porRfc.get(contraparteRfc) ?? respaldoLocal.get(contraparteRfc);

        return evaluarCfdiPpdContraSatRep({
          cfdi,
          cfdiSat,
          filas69b: reg69b?.filas ?? [],
          fechaCorte,
          verificadoEn: iniciadoEn,
        });
      }),
    );

    const ordenEstado: Record<EstadoRepEvaluado, number> = {
      pagado_sin_rep_vencido: 0,
      pagado_sin_rep_en_plazo: 1,
      cancelado_en_sat: 2,
      sin_pago: 3,
      con_rep: 4,
    };
    resultados.sort(
      (a, b) =>
        ordenEstado[a.estadoEvaluado] - ordenEstado[b.estadoEvaluado] ||
        b.diasDesdePago - a.diasDesdePago,
    );

    const pendientes = resultados.filter(
      (r) =>
        r.estadoEvaluado === "pagado_sin_rep_vencido" ||
        r.estadoEvaluado === "pagado_sin_rep_en_plazo" ||
        r.estadoEvaluado === "cancelado_en_sat",
    );
    const pagadosSinRep = resultados.filter(
      (r) =>
        r.estadoEvaluado === "pagado_sin_rep_vencido" ||
        r.estadoEvaluado === "pagado_sin_rep_en_plazo",
    );
    const vencidosDia5 = resultados.filter(
      (r) => r.estadoEvaluado === "pagado_sin_rep_vencido",
    ).length;
    const enPlazo = resultados.filter((r) => r.estadoEvaluado === "pagado_sin_rep_en_plazo").length;
    const canceladosEnSat = resultados.filter((r) => r.canceladoEnSat).length;
    const recibidosSinRep = pagadosSinRep.filter((r) => r.direccion === "recibida");
    const emitidosSinRep = pagadosSinRep.filter((r) => r.direccion === "emitida");
    const ivaPorAcreditarPendiente =
      Math.round(recibidosSinRep.reduce((acc, r) => acc + r.ivaEstimado, 0) * 100) / 100;
    const ivaTrasladadoPorCausar =
      Math.round(emitidosSinRep.reduce((acc, r) => acc + r.ivaEstimado, 0) * 100) / 100;
    const contrapartes69bRiesgo = resultados.filter((r) => r.estatus69b.bloqueaLote).length;

    const finMs = Date.now();
    const finalizadoEn = new Date(finMs).toISOString();
    const duracionMs = Math.max(1, finMs - inicioMs);

    const sbAdmin = params.supabaseAdminClient ?? (await obtenerSupabaseAdminOpcional());
    const alertasDb = await registrarBitacoraYAlertasRep({
      sbAdmin,
      organizationId,
      legalEntityId,
      origen: params.origen,
      iniciadoEn,
      finalizadoEn,
      evaluados: resultados,
      advertencia,
    });
    const alertasGeneradas = alertasDb > 0 ? alertasDb : pendientes.length;

    const resumen: ResumenMonitorRep = {
      ejecutadoEn: finalizadoEn,
      origen: params.origen,
      duracionMs,
      fuenteListado69b,
      totalEvaluados: resultados.length,
      pagadosSinRepTotal: pagadosSinRep.length,
      vencidosDia5,
      enPlazo,
      canceladosEnSat,
      recibidosPorSolicitar: recibidosSinRep.length,
      emitidosPorEmitir: emitidosSinRep.length,
      ivaPorAcreditarPendiente,
      ivaTrasladadoPorCausar,
      contrapartes69bRiesgo,
      alertasGeneradas,
      pendientes,
      resultados,
      ...(advertencia ? { advertencia } : {}),
    };

    const entradaHistorial: HistorialMonitorRep = {
      id: `${finMs}-${Math.random().toString(36).slice(2, 8)}`,
      ejecutadoEn: finalizadoEn,
      origen: params.origen,
      duracionMs,
      totalEvaluados: resultados.length,
      vencidosDia5,
      enPlazo,
      canceladosEnSat,
      ivaPorAcreditarPendiente,
      alertasGeneradas,
      ...(advertencia ? { advertencia } : {}),
    };

    registro.ultimaEjecucionEn = finalizadoEn;
    registro.proximaEjecucionEn = registro.configuracion.habilitado
      ? calcularProximaEjecucion(finMs, registro.configuracion.intervaloHoras)
      : null;
    registro.ultimoResumen = resumen;
    registro.historial = [entradaHistorial, ...registro.historial].slice(0, MAX_HISTORIAL);

    await persistirMonitorRepEnCache(sbAdmin, registro);

    return construirEstadoPublico(registro);
  } finally {
    ejecucionesRepEnCurso.delete(key);
  }
}

export async function configurarMonitorRep(params: {
  organizationId: string;
  legalEntityId: string;
  habilitado: boolean;
  intervaloHoras?: IntervaloMonitorRepHoras;
  verificarSoapSat?: boolean;
  ppdFallback?: CfdiPpdMonitorInput[];
  supabaseAdminClient?: AnySupabaseClient | null;
}): Promise<EstadoMonitorRep> {
  const organizationId = params.organizationId.trim();
  const legalEntityId = params.legalEntityId.trim();
  const registro = obtenerOCrearRegistro(organizationId, legalEntityId);

  if (params.ppdFallback && params.ppdFallback.length > 0) {
    registro.ppdFallback = params.ppdFallback;
  }

  const ahoraMs = Date.now();
  const intervalo =
    params.intervaloHoras !== undefined
      ? normalizarIntervaloRepHoras(params.intervaloHoras)
      : registro.configuracion.intervaloHoras;

  registro.configuracion = {
    organizationId,
    legalEntityId,
    habilitado: params.habilitado,
    intervaloHoras: intervalo,
    verificarSoapSat:
      params.verificarSoapSat !== undefined
        ? params.verificarSoapSat
        : registro.configuracion.verificarSoapSat,
    actualizadoEn: new Date(ahoraMs).toISOString(),
  };

  registro.proximaEjecucionEn = params.habilitado
    ? calcularProximaEjecucion(ahoraMs, intervalo)
    : null;

  const sbAdmin = params.supabaseAdminClient ?? (await obtenerSupabaseAdminOpcional());
  await persistirMonitorRepEnCache(sbAdmin, registro);
  asegurarTemporizadorMonitorRep();

  return construirEstadoPublico(registro);
}

export async function ejecutarTareasVencidasMonitorRep(params?: {
  forzarTodasActivas?: boolean;
  supabaseAdminClient?: AnySupabaseClient | null;
  fetchImpl?: typeof fetch;
}): Promise<{ ejecutadas: number; resultados: EstadoMonitorRep[] }> {
  const ahoraMs = Date.now();
  const resultados: EstadoMonitorRep[] = [];
  const claves = new Set<string>();

  for (const [key, registro] of registrosMonitorRep.entries()) {
    if (!registro.configuracion.habilitado) continue;
    const venceMs = registro.proximaEjecucionEn ? Date.parse(registro.proximaEjecucionEn) : 0;
    const vencida = !registro.proximaEjecucionEn || Number.isNaN(venceMs) || venceMs <= ahoraMs;
    if (!params?.forzarTodasActivas && !vencida) continue;

    claves.add(key);
    const res = await ejecutarBarridoMonitorRep({
      organizationId: registro.configuracion.organizationId,
      legalEntityId: registro.configuracion.legalEntityId,
      origen: params?.forzarTodasActivas ? "cron" : "automatico",
      ...(params?.supabaseAdminClient ? { supabaseAdminClient: params.supabaseAdminClient } : {}),
      ...(params?.fetchImpl ? { fetchImpl: params.fetchImpl } : {}),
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
          .eq("consulta_type", "cfdi_uuid")
          .like("query_key", "monitor_rep_sat:%");

        for (const item of caches ?? []) {
          const raw = item.result as Record<string, unknown> | null;
          const cfg = raw?.["configuracion"] as ConfigMonitorRep | undefined;
          if (!cfg?.organizationId || !cfg?.legalEntityId || !cfg.habilitado) continue;
          const key = claveEntidad(cfg.organizationId, cfg.legalEntityId);
          if (claves.has(key)) continue;
          claves.add(key);
          const res = await ejecutarBarridoMonitorRep({
            organizationId: cfg.organizationId,
            legalEntityId: cfg.legalEntityId,
            origen: "cron",
            supabaseAdminClient: sbAdmin,
            ...(params.fetchImpl ? { fetchImpl: params.fetchImpl } : {}),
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

export function asegurarTemporizadorMonitorRep(): void {
  if (process.env["NODE_ENV"] === "test" || timerMonitorRepGlobal) return;
  timerMonitorRepGlobal = setInterval(() => {
    void ejecutarTareasVencidasMonitorRep().catch((err) => {
      console.error("[SAT REP Monitor] Error en ciclo automático:", err);
    });
  }, TICK_MONITOR_MS);
  if (typeof timerMonitorRepGlobal.unref === "function") {
    timerMonitorRepGlobal.unref();
  }
}

export function detenerTemporizadorMonitorRep(): void {
  if (timerMonitorRepGlobal) {
    clearInterval(timerMonitorRepGlobal);
    timerMonitorRepGlobal = null;
  }
}

export function reiniciarMonitorRepParaTests(): void {
  detenerTemporizadorMonitorRep();
  registrosMonitorRep.clear();
  ejecucionesRepEnCurso.clear();
}

async function autenticarUsuarioYEntidad(params: {
  request: Request;
  organizationId: string;
  legalEntityId: string;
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
        error: "Se requiere iniciar sesión para consultar o programar el monitor REP.",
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
          error: "Tu rol no tiene permisos para modificar el monitor REP.",
        }),
      };
    }
  }

  const { data: entidad, error: errEntidad } = await clienteAuthed
    .from("legal_entities")
    .select("id")
    .eq("id", params.legalEntityId)
    .eq("organization_id", params.organizationId)
    .maybeSingle();

  if (errEntidad || !entidad) {
    return {
      ok: false,
      response: responderJson(403, {
        error: "La entidad legal no pertenece a la organización autenticada.",
      }),
    };
  }

  return { ok: true, sbUser: clienteAuthed };
}

export async function manejarPeticionMonitorRep(request: Request): Promise<Response> {
  asegurarTemporizadorMonitorRep();
  const url = new URL(request.url);
  const subruta = url.pathname.replace(/^\/api\/sat\/rep-monitor\/?/, "").replace(/\/+$/, "");

  if (subruta === "cron") {
    if (request.method !== "POST") {
      return responderJson(405, { error: "Método no permitido. Usa POST." });
    }
    const cronError = await authenticateCronRequest(request);
    if (cronError) return cronError;

    try {
      const resultado = await ejecutarTareasVencidasMonitorRep({ forzarTodasActivas: true });
      return responderJson(200, {
        ok: true,
        ejecutadas: resultado.ejecutadas,
        ejecutadoEn: new Date().toISOString(),
        resumenes: resultado.resultados.map((r) => ({
          organizationId: r.configuracion.organizationId,
          legalEntityId: r.configuracion.legalEntityId,
          totalEvaluados: r.ultimoResumen?.totalEvaluados ?? 0,
          vencidosDia5: r.ultimoResumen?.vencidosDia5 ?? 0,
          ivaPorAcreditarPendiente: r.ultimoResumen?.ivaPorAcreditarPendiente ?? 0,
        })),
      });
    } catch (err) {
      return responderJson(500, {
        error:
          err instanceof Error
            ? err.message
            : "Error ejecutando la tarea programada del monitor REP.",
      });
    }
  }

  if (subruta === "status") {
    if (request.method !== "GET") {
      return responderJson(405, { error: "Método no permitido. Usa GET." });
    }
    const organizationId = url.searchParams.get("organizationId")?.trim() ?? "";
    const legalEntityId = url.searchParams.get("legalEntityId")?.trim() ?? "";
    if (!organizationId || !legalEntityId) {
      return responderJson(400, {
        error: "Los parámetros organizationId y legalEntityId son obligatorios.",
      });
    }

    const auth = await autenticarUsuarioYEntidad({
      request,
      organizationId,
      legalEntityId,
      requerirRolGestion: false,
    });
    if (!auth.ok) return auth.response;

    const key = claveEntidad(organizationId, legalEntityId);
    if (!registrosMonitorRep.has(key)) {
      const sbAdmin = await obtenerSupabaseAdminOpcional();
      const cacheado = await cargarMonitorRepDesdeCache(sbAdmin, organizationId, legalEntityId);
      if (cacheado) {
        registrosMonitorRep.set(key, cacheado);
      }
    }
    const registro = obtenerOCrearRegistro(organizationId, legalEntityId);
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
    const legalEntityId =
      typeof body["legalEntityId"] === "string" ? body["legalEntityId"].trim() : "";
    if (!organizationId || !legalEntityId) {
      return responderJson(400, { error: "Se requieren organizationId y legalEntityId." });
    }

    const auth = await autenticarUsuarioYEntidad({
      request,
      organizationId,
      legalEntityId,
      requerirRolGestion: true,
    });
    if (!auth.ok) return auth.response;

    const ppdFallback = sanitizarPpdFallback(body["ppdFallback"]);

    if (subruta === "config") {
      const habilitado = Boolean(body["habilitado"]);
      const intervaloHoras = normalizarIntervaloRepHoras(body["intervaloHoras"]);
      const verificarSoapSat = body["verificarSoapSat"] !== false;

      const estado = await configurarMonitorRep({
        organizationId,
        legalEntityId,
        habilitado,
        intervaloHoras,
        verificarSoapSat,
        ppdFallback,
      });
      return responderJson(200, estado);
    }

    try {
      const verificarSoapSat =
        typeof body["verificarSoapSat"] === "boolean" ? body["verificarSoapSat"] : undefined;
      const forzarDescargaSat = body["forzarDescargaSat"] === true;

      const estado = await ejecutarBarridoMonitorRep({
        organizationId,
        legalEntityId,
        origen: "manual",
        ...(verificarSoapSat !== undefined ? { verificarSoapSat } : {}),
        forzarDescargaSat,
        supabaseClient: auth.sbUser,
        ppdFallback,
      });
      return responderJson(200, estado);
    } catch (err) {
      return responderJson(500, {
        error:
          err instanceof Error
            ? err.message
            : "No se pudo ejecutar la verificación de Complementos de Pago (REP).",
      });
    }
  }

  return responderJson(404, { error: "Ruta del monitor REP no encontrada." });
}
