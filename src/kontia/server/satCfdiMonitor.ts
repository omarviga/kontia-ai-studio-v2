/**
 * KONTIA — Monitor automático de CFDIs recibidos en el SAT (Despachos Contables)
 * ---------------------------------------------------------------------------
 * Verifica en lote y de forma programada los comprobantes recibidos (gastos/compras)
 * de cada empresa cliente contra:
 *   1. Servicio SOAP ConsultaCFDIService.svc del SAT (detecta cancelaciones
 *      post-emisión e indicador oficial `ValidacionEFOS`).
 *   2. Listado Completo del Art. 69-B del SAT (en vivo o respaldo local).
 *   3. Reglas críticas de acreditamiento/deducibilidad para reporte al cliente:
 *      efectivo > $2,000 MXN (Art. 27 fracc. III LISR) e inconsistencias PUE/99.
 *
 * Modos de ejecución:
 *   - Temporizador en segundo plano (`setInterval().unref()`).
 *   - Endpoint autenticado para cron externo (`POST /api/sat/cfdi-monitor/cron`).
 *   - Disparo manual por período o lote (`POST /api/sat/cfdi-monitor/run`).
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

export type IntervaloMonitorCfdiHoras = 6 | 12 | 24 | 168;
export type OrigenEjecucionMonitor = "automatico" | "cron" | "manual";
export type SeveridadHallazgoCfdi = "critico" | "advertencia" | "ok";

export interface CfdiRecibidoInput {
  id: string;
  uuid: string;
  cfdiType?: string | undefined;
  series?: string | null | undefined;
  folio?: string | null | undefined;
  issueDate: string;
  issuerRfc: string;
  issuerName: string;
  receiverRfc: string;
  subtotalAmount: number;
  ivaAmount: number;
  totalAmount: number;
  currency?: string | undefined;
  paymentMethod?: string | null | undefined;
  paymentForm?: string | null | undefined;
  satStatus?: string | null | undefined;
}

export interface HallazgoCfdiRecibido {
  codigo:
    | "CANCELADO_EN_SAT"
    | "PROVEEDOR_69B_DEFINITIVO"
    | "PROVEEDOR_69B_PRESUNTO"
    | "EFOS_SOAP_SAT"
    | "EFECTIVO_MAYOR_2000"
    | "PUE_SIN_FORMA_PAGO";
  severidad: Exclude<SeveridadHallazgoCfdi, "ok">;
  titulo: string;
  accionCliente: string;
}

export interface CfdiRecibidoEvaluado {
  id: string;
  uuid: string;
  serieFolio: string;
  issueDate: string;
  issuerRfc: string;
  issuerName: string;
  receiverRfc: string;
  subtotalAmount: number;
  ivaAmount: number;
  totalAmount: number;
  currency: string;
  paymentMethod: string | null;
  paymentForm: string | null;
  satStatusLocal: string | null;
  cfdiSat: CfdiSatConsultaResultado | null;
  canceladoEnSat: boolean;
  canceladoPostEmision: boolean;
  estado69b: Resultado69B;
  estatus69b: EstatusValidacion69B;
  efectivoMayor2000: boolean;
  severidad: SeveridadHallazgoCfdi;
  deducibleFiscalmente: boolean;
  ivaEnRiesgo: number;
  subtotalEnRiesgo: number;
  hallazgos: HallazgoCfdiRecibido[];
  accionRecomendada: string;
  verificadoEn: string;
}

export interface ResumenMonitorCfdi {
  ejecutadoEn: string;
  origen: OrigenEjecucionMonitor;
  periodo: string | null;
  duracionMs: number;
  fuenteListado69b: FuenteVerificacionSat;
  fechaActualizacionSat: string | null;
  totalEvaluados: number;
  vigentesSinHallazgos: number;
  canceladosEnSat: number;
  canceladosPostEmision: number;
  proveedores69bDefinitivos: number;
  proveedores69bPresuntos: number;
  efectivoNoDeducible: number;
  conHallazgos: number;
  ivaEnRiesgoTotal: number;
  subtotalEnRiesgoTotal: number;
  alertasGeneradas: number;
  hallazgos: CfdiRecibidoEvaluado[];
  resultados: CfdiRecibidoEvaluado[];
  advertencia?: string | undefined;
}

export interface HistorialMonitorCfdi {
  id: string;
  ejecutadoEn: string;
  origen: OrigenEjecucionMonitor;
  periodo: string | null;
  duracionMs: number;
  totalEvaluados: number;
  canceladosEnSat: number;
  proveedores69b: number;
  efectivoNoDeducible: number;
  ivaEnRiesgoTotal: number;
  alertasGeneradas: number;
  advertencia?: string | undefined;
}

export interface ConfigMonitorCfdi {
  organizationId: string;
  legalEntityId: string;
  habilitado: boolean;
  intervaloHoras: IntervaloMonitorCfdiHoras;
  verificarSoapSat: boolean;
  actualizarEstadoSatDb: boolean;
  actualizadoEn: string;
}

export interface EstadoMonitorCfdi {
  ok: boolean;
  configuracion: ConfigMonitorCfdi;
  enEjecucion: boolean;
  ultimaEjecucionEn: string | null;
  proximaEjecucionEn: string | null;
  ultimoResumen: ResumenMonitorCfdi | null;
  historial: HistorialMonitorCfdi[];
}

interface RegistroMonitorInterno {
  configuracion: ConfigMonitorCfdi;
  ultimaEjecucionEn: string | null;
  proximaEjecucionEn: string | null;
  ultimoResumen: ResumenMonitorCfdi | null;
  historial: HistorialMonitorCfdi[];
  cfdisFallback: CfdiRecibidoInput[];
  periodoPreferido: string | null;
}

const INTERVALOS_PERMITIDOS: ReadonlySet<number> = new Set([6, 12, 24, 168]);
const MAX_CFDIS_POR_BARRIDO = 40;
const MAX_HISTORIAL = 12;
const TICK_MONITOR_MS = 60_000;

const registrosMonitor = new Map<string, RegistroMonitorInterno>();
const ejecucionesMonitorEnCurso = new Set<string>();
let timerMonitorGlobal: ReturnType<typeof setInterval> | null = null;

function claveEntidad(organizationId: string, legalEntityId: string): string {
  return `${organizationId.trim()}::${legalEntityId.trim()}`;
}

export function normalizarIntervaloMonitorHoras(raw: unknown): IntervaloMonitorCfdiHoras {
  const num = typeof raw === "number" ? raw : Number(raw);
  if (INTERVALOS_PERMITIDOS.has(num)) {
    return num as IntervaloMonitorCfdiHoras;
  }
  return 24;
}

function calcularProximaEjecucion(
  desdeMs: number,
  intervaloHoras: IntervaloMonitorCfdiHoras,
): string {
  return new Date(desdeMs + intervaloHoras * 60 * 60 * 1000).toISOString();
}

function crearRegistroInicial(
  organizationId: string,
  legalEntityId: string,
): RegistroMonitorInterno {
  return {
    configuracion: {
      organizationId,
      legalEntityId,
      habilitado: false,
      intervaloHoras: 24,
      verificarSoapSat: true,
      actualizarEstadoSatDb: false,
      actualizadoEn: new Date().toISOString(),
    },
    ultimaEjecucionEn: null,
    proximaEjecucionEn: null,
    ultimoResumen: null,
    historial: [],
    cfdisFallback: [],
    periodoPreferido: null,
  };
}

function obtenerOCrearRegistro(
  organizationId: string,
  legalEntityId: string,
): RegistroMonitorInterno {
  const key = claveEntidad(organizationId, legalEntityId);
  const existente = registrosMonitor.get(key);
  if (existente) return existente;
  const creado = crearRegistroInicial(organizationId, legalEntityId);
  registrosMonitor.set(key, creado);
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

function sanitizarPeriodo(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const limpio = raw.trim();
  return /^\d{4}-\d{2}$/.test(limpio) ? limpio : null;
}

function sanitizarCfdisFallback(raw: unknown): CfdiRecibidoInput[] {
  if (!Array.isArray(raw)) return [];
  const salida: CfdiRecibidoInput[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const uuid = String(obj["uuid"] ?? "")
      .trim()
      .toUpperCase();
    const issuerRfc = String(obj["issuerRfc"] ?? "")
      .trim()
      .toUpperCase();
    const receiverRfc = String(obj["receiverRfc"] ?? "")
      .trim()
      .toUpperCase();
    if (!uuid || !issuerRfc) continue;

    const id = String(obj["id"] ?? uuid).trim() || uuid;
    const cfdiType = typeof obj["cfdiType"] === "string" ? obj["cfdiType"].trim() : undefined;
    const series = typeof obj["series"] === "string" ? obj["series"].trim() : null;
    const folio = typeof obj["folio"] === "string" ? obj["folio"].trim() : null;
    const issueDate = String(obj["issueDate"] ?? "").slice(0, 10);
    const issuerName = String(obj["issuerName"] ?? issuerRfc).trim() || issuerRfc;
    const subtotalAmount = Number(obj["subtotalAmount"] ?? 0);
    const ivaAmount = Number(obj["ivaAmount"] ?? 0);
    const totalAmount = Number(obj["totalAmount"] ?? 0);
    const currency = typeof obj["currency"] === "string" ? obj["currency"].trim() : "MXN";
    const paymentMethod =
      typeof obj["paymentMethod"] === "string" ? obj["paymentMethod"].trim() : null;
    const paymentForm = typeof obj["paymentForm"] === "string" ? obj["paymentForm"].trim() : null;
    const satStatus = typeof obj["satStatus"] === "string" ? obj["satStatus"].trim() : null;

    salida.push({
      id,
      uuid,
      ...(cfdiType ? { cfdiType } : {}),
      series,
      folio,
      issueDate,
      issuerRfc,
      issuerName,
      receiverRfc,
      subtotalAmount: Number.isFinite(subtotalAmount) ? subtotalAmount : 0,
      ivaAmount: Number.isFinite(ivaAmount) ? ivaAmount : 0,
      totalAmount: Number.isFinite(totalAmount) ? totalAmount : 0,
      currency: currency || "MXN",
      paymentMethod,
      paymentForm,
      satStatus,
    });
  }
  return salida.slice(0, MAX_CFDIS_POR_BARRIDO);
}

/**
 * Recolecta los CFDIs recibidos (ingresos/egresos de proveedores) desde Supabase
 * o desde el lote enviado por la UI cuando la entidad se está inspeccionando localmente.
 */
export async function recolectarCfdisRecibidos(params: {
  organizationId: string;
  legalEntityId: string;
  periodo?: string | null | undefined;
  supabaseClient?: AnySupabaseClient | null;
  cfdisFallback?: CfdiRecibidoInput[];
}): Promise<CfdiRecibidoInput[]> {
  const mapa = new Map<string, CfdiRecibidoInput>();

  if (params.supabaseClient && params.organizationId && params.legalEntityId) {
    try {
      const { data: entidad } = await params.supabaseClient
        .from("legal_entities")
        .select("rfc")
        .eq("id", params.legalEntityId)
        .eq("organization_id", params.organizationId)
        .maybeSingle();

      const entityRfc = String(entidad?.rfc ?? "")
        .trim()
        .toUpperCase();

      if (entityRfc) {
        let query = params.supabaseClient
          .from("cfdi_documents")
          .select(
            "id, uuid, cfdi_type, series, folio, issue_date, issuer_rfc, issuer_name, receiver_rfc, subtotal_amount, iva_amount, total_amount, currency, payment_method, payment_form, sat_status",
          )
          .eq("organization_id", params.organizationId)
          .eq("legal_entity_id", params.legalEntityId)
          .eq("receiver_rfc", entityRfc)
          .in("cfdi_type", ["I", "E"])
          .order("issue_date", { ascending: false })
          .limit(MAX_CFDIS_POR_BARRIDO);

        if (params.periodo) {
          const [anioStr, mesStr] = params.periodo.split("-");
          const anio = Number(anioStr);
          const mes = Number(mesStr);
          if (anio > 2000 && mes >= 1 && mes <= 12) {
            const ultimoDia = new Date(Date.UTC(anio, mes, 0)).getUTCDate();
            const desde = `${params.periodo}-01`;
            const hasta = `${params.periodo}-${String(ultimoDia).padStart(2, "0")}T23:59:59`;
            query = query.gte("issue_date", desde).lte("issue_date", hasta);
          }
        }

        const { data } = await query;
        for (const row of data ?? []) {
          const uuid = String(row.uuid ?? "")
            .trim()
            .toUpperCase();
          if (!uuid) continue;
          mapa.set(uuid, {
            id: String(row.id ?? uuid),
            uuid,
            cfdiType: String(row.cfdi_type ?? "I"),
            series: (row.series as string | null) ?? null,
            folio: (row.folio as string | null) ?? null,
            issueDate: String(row.issue_date ?? "").slice(0, 10),
            issuerRfc: String(row.issuer_rfc ?? "")
              .trim()
              .toUpperCase(),
            issuerName: String(row.issuer_name ?? row.issuer_rfc ?? "").trim(),
            receiverRfc: String(row.receiver_rfc ?? entityRfc)
              .trim()
              .toUpperCase(),
            subtotalAmount: Number(row.subtotal_amount ?? 0),
            ivaAmount: Number(row.iva_amount ?? 0),
            totalAmount: Number(row.total_amount ?? 0),
            currency: String(row.currency ?? "MXN"),
            paymentMethod: (row.payment_method as string | null) ?? null,
            paymentForm: (row.payment_form as string | null) ?? null,
            satStatus: (row.sat_status as string | null) ?? null,
          });
        }
      }
    } catch {
      // Mejor esfuerzo: si las tablas no están inicializadas, se continúa con fallback.
    }
  }

  for (const fb of params.cfdisFallback ?? []) {
    const uuid = fb.uuid.trim().toUpperCase();
    if (!uuid || mapa.has(uuid)) continue;
    if (params.periodo && fb.issueDate && !fb.issueDate.startsWith(params.periodo)) continue;
    mapa.set(uuid, { ...fb, uuid });
  }

  return Array.from(mapa.values()).slice(0, MAX_CFDIS_POR_BARRIDO);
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
 * Evalúa un comprobante recibido combinando SOAP ConsultaCFDIService, Art. 69-B y reglas
 * críticas de deducibilidad (efectivo > $2,000 MXN y PUE sin forma de pago).
 */
export function evaluarCfdiRecibidoContraSat(params: {
  cfdi: CfdiRecibidoInput;
  cfdiSat: CfdiSatConsultaResultado | null;
  filas69b: Fila69B[];
  verificadoEn: string;
}): CfdiRecibidoEvaluado {
  const { cfdi, cfdiSat, filas69b, verificadoEn } = params;
  const issuerRfc = cfdi.issuerRfc.trim().toUpperCase();
  const receiverRfc = cfdi.receiverRfc.trim().toUpperCase();
  const estado69b = evaluar69B(issuerRfc, filas69b);
  const estatus69b = obtenerEstatus69B(estado69b);

  const eraCanceladoLocal = /cancel/i.test(String(cfdi.satStatus ?? ""));
  const canceladoEnSat =
    Boolean(cfdiSat?.estado && /cancel/i.test(cfdiSat.estado)) || eraCanceladoLocal;
  const canceladoPostEmision = Boolean(
    cfdiSat?.estado && /cancel/i.test(cfdiSat.estado) && !eraCanceladoLocal,
  );

  const forma = String(cfdi.paymentForm ?? "").trim();
  const metodo = String(cfdi.paymentMethod ?? "")
    .trim()
    .toUpperCase();
  const moneda = String(cfdi.currency ?? "MXN")
    .trim()
    .toUpperCase();

  const efectivoMayor2000 =
    forma === "01" && (moneda === "MXN" || !moneda) && cfdi.totalAmount > 2000;
  const pueSinFormaPago = metodo === "PUE" && (forma === "99" || forma === "");

  const hallazgos: HallazgoCfdiRecibido[] = [];

  if (canceladoEnSat) {
    hallazgos.push({
      codigo: "CANCELADO_EN_SAT",
      severidad: "critico",
      titulo: canceladoPostEmision
        ? "Cancelado en el SAT después de su emisión"
        : "Comprobante cancelado ante el SAT",
      accionCliente:
        "No deducir ni acreditar IVA; solicitar al proveedor comprobante sustituto vigente o aclaración.",
    });
  }

  if (estatus69b.codigo === "definitivo") {
    hallazgos.push({
      codigo: "PROVEEDOR_69B_DEFINITIVO",
      severidad: "critico",
      titulo: "Proveedor en lista DEFINITIVA Art. 69-B SAT",
      accionCliente:
        "No deducible ni acreditable (EFOS definitivo); informar al cliente y recabar materialidad o presentar complementaria.",
    });
  } else if (estatus69b.codigo === "presunto") {
    hallazgos.push({
      codigo: "PROVEEDOR_69B_PRESUNTO",
      severidad: "advertencia",
      titulo: "Proveedor en lista PRESUNTA Art. 69-B SAT",
      accionCliente:
        "Solicitar evidencia de materialidad del servicio/bien y monitorear resolución del proveedor.",
    });
  }

  if (cfdiSat?.efosDetectado) {
    hallazgos.push({
      codigo: "EFOS_SOAP_SAT",
      severidad: "critico",
      titulo: "ConsultaCFDI del SAT marca restricción EFOS (100)",
      accionCliente:
        "Bloquear acreditamiento de IVA y revisar expediente del proveedor antes del cálculo fiscal.",
    });
  }

  if (efectivoMayor2000) {
    hallazgos.push({
      codigo: "EFECTIVO_MAYOR_2000",
      severidad: "advertencia",
      titulo: "Pagado en efectivo > $2,000.00 MXN (Art. 27 fracc. III LISR)",
      accionCliente:
        "Registrar como no deducible y sin IVA acreditable; recordar al cliente pagar importes > $2,000 por medio bancarizado.",
    });
  }

  if (pueSinFormaPago) {
    hallazgos.push({
      codigo: "PUE_SIN_FORMA_PAGO",
      severidad: "advertencia",
      titulo: `Método PUE con forma de pago ${forma || "vacía"}`,
      accionCliente:
        "Confirmar si fue liquidado en el mes; de lo contrario solicitar refacturación con PPD y emisión de REP.",
    });
  }

  const tieneCritico = hallazgos.some((h) => h.severidad === "critico");
  const tieneAdvertencia = hallazgos.some((h) => h.severidad === "advertencia");
  const severidad: SeveridadHallazgoCfdi = tieneCritico
    ? "critico"
    : tieneAdvertencia
      ? "advertencia"
      : "ok";

  const deducibleFiscalmente =
    !canceladoEnSat &&
    estatus69b.codigo !== "definitivo" &&
    !cfdiSat?.efosDetectado &&
    !efectivoMayor2000;

  const ivaEnRiesgo = deducibleFiscalmente ? 0 : Math.max(0, cfdi.ivaAmount);
  const subtotalEnRiesgo = deducibleFiscalmente ? 0 : Math.max(0, cfdi.subtotalAmount);

  const serieFolio = [cfdi.series, cfdi.folio].filter(Boolean).join("-") || cfdi.uuid.slice(0, 8);
  const accionRecomendada =
    hallazgos[0]?.accionCliente ?? "Comprobante vigente y sin alertas fiscales ante el SAT.";

  return {
    id: cfdi.id,
    uuid: cfdi.uuid,
    serieFolio,
    issueDate: cfdi.issueDate,
    issuerRfc,
    issuerName: cfdi.issuerName,
    receiverRfc,
    subtotalAmount: cfdi.subtotalAmount,
    ivaAmount: cfdi.ivaAmount,
    totalAmount: cfdi.totalAmount,
    currency: moneda || "MXN",
    paymentMethod: cfdi.paymentMethod ?? null,
    paymentForm: cfdi.paymentForm ?? null,
    satStatusLocal: cfdi.satStatus ?? null,
    cfdiSat,
    canceladoEnSat,
    canceladoPostEmision,
    estado69b,
    estatus69b,
    efectivoMayor2000,
    severidad,
    deducibleFiscalmente,
    ivaEnRiesgo,
    subtotalEnRiesgo,
    hallazgos,
    accionRecomendada,
    verificadoEn,
  };
}

async function persistirMonitorEnCache(
  sb: AnySupabaseClient | null,
  registro: RegistroMonitorInterno,
): Promise<void> {
  if (!sb) return;
  try {
    const queryKey = `monitor_cfdi_recibidos:${registro.configuracion.organizationId}:${registro.configuracion.legalEntityId}`;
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
          periodoPreferido: registro.periodoPreferido,
        },
        expires_at: expiresAt,
      },
      { onConflict: "consulta_type,query_key" },
    );
  } catch {
    // Mejor esfuerzo.
  }
}

async function cargarMonitorDesdeCache(
  sb: AnySupabaseClient | null,
  organizationId: string,
  legalEntityId: string,
): Promise<RegistroMonitorInterno | null> {
  if (!sb) return null;
  try {
    const queryKey = `monitor_cfdi_recibidos:${organizationId}:${legalEntityId}`;
    const { data, error } = await sb
      .from("sat_consulta_cache")
      .select("result")
      .eq("consulta_type", "cfdi_uuid")
      .eq("query_key", queryKey)
      .maybeSingle();
    if (error || !data?.result || typeof data.result !== "object") return null;
    const raw = data.result as Record<string, unknown>;
    const cfg = raw["configuracion"] as ConfigMonitorCfdi | undefined;
    if (!cfg?.organizationId || !cfg?.legalEntityId) return null;
    return {
      configuracion: {
        organizationId: cfg.organizationId,
        legalEntityId: cfg.legalEntityId,
        habilitado: Boolean(cfg.habilitado),
        intervaloHoras: normalizarIntervaloMonitorHoras(cfg.intervaloHoras),
        verificarSoapSat: cfg.verificarSoapSat !== false,
        actualizarEstadoSatDb: Boolean(cfg.actualizarEstadoSatDb),
        actualizadoEn: String(cfg.actualizadoEn ?? new Date().toISOString()),
      },
      ultimaEjecucionEn:
        typeof raw["ultimaEjecucionEn"] === "string" ? raw["ultimaEjecucionEn"] : null,
      proximaEjecucionEn:
        typeof raw["proximaEjecucionEn"] === "string" ? raw["proximaEjecucionEn"] : null,
      ultimoResumen: (raw["ultimoResumen"] as ResumenMonitorCfdi | null) ?? null,
      historial: Array.isArray(raw["historial"])
        ? (raw["historial"] as HistorialMonitorCfdi[]).slice(0, MAX_HISTORIAL)
        : [],
      cfdisFallback: [],
      periodoPreferido: sanitizarPeriodo(raw["periodoPreferido"]),
    };
  } catch {
    return null;
  }
}

async function registrarBitacoraYAlertasMonitor(params: {
  sbAdmin: AnySupabaseClient | null;
  organizationId: string;
  legalEntityId: string;
  origen: OrigenEjecucionMonitor;
  iniciadoEn: string;
  finalizadoEn: string;
  evaluados: CfdiRecibidoEvaluado[];
  actualizarEstadoSatDb: boolean;
  advertencia?: string | undefined;
}): Promise<number> {
  if (!params.sbAdmin) return 0;

  const hallazgos = params.evaluados.filter((e) => e.severidad !== "ok");

  if (params.actualizarEstadoSatDb) {
    for (const item of params.evaluados) {
      if (!item.canceladoPostEmision || !item.id) continue;
      try {
        await params.sbAdmin
          .from("cfdi_documents")
          .update({ sat_status: "cancelled" })
          .eq("id", item.id)
          .eq("organization_id", params.organizationId)
          .eq("legal_entity_id", params.legalEntityId);
      } catch {
        // Mejor esfuerzo.
      }
    }
  }

  try {
    await params.sbAdmin.from("monitoring_job_runs").insert({
      organization_id: params.organizationId,
      legal_entity_id: params.legalEntityId,
      job_name: "monitor_cfdi_recibidos_sat",
      status: params.advertencia ? "partial" : "ok",
      summary: {
        origen: params.origen,
        total_evaluados: params.evaluados.length,
        con_hallazgos: hallazgos.length,
        cancelados_post_emision: params.evaluados.filter((e) => e.canceladoPostEmision).length,
      },
      started_at: params.iniciadoEn,
      finished_at: params.finalizadoEn,
    });
  } catch {
    // Continuamos aunque no esté disponible monitoring_job_runs.
  }

  let alertasEmitidas = 0;
  for (const item of hallazgos) {
    const critico = item.severidad === "critico";
    const kind = item.canceladoEnSat
      ? "sat_cfdi_cancelado_post_emision"
      : item.estatus69b.codigo === "definitivo" || item.estatus69b.codigo === "presunto"
        ? "sat_cfdi_proveedor_69b"
        : "sat_cfdi_efectivo_no_deducible";
    const fingerprint = `cfdi_rec:${params.legalEntityId}:${item.uuid}:${kind}`;
    const title = `${item.hallazgos[0]?.titulo ?? "Hallazgo CFDI"} · ${item.issuerRfc}`;
    const detail = `UUID ${item.uuid} (${item.issuerName}) por ${item.currency} ${item.totalAmount.toFixed(2)}. ${item.accionRecomendada}`;

    try {
      const { data } = await params.sbAdmin.rpc("record_monitoring_alert", {
        p_org: params.organizationId,
        p_entity: params.legalEntityId,
        p_fingerprint: fingerprint,
        p_kind: kind,
        p_severity: critico ? "critical" : "warning",
        p_title: title,
        p_detail: detail,
      });
      if (data) alertasEmitidas += 1;
    } catch {
      // Continuamos con los siguientes hallazgos.
    }
  }

  return alertasEmitidas;
}

function construirEstadoPublico(registro: RegistroMonitorInterno): EstadoMonitorCfdi {
  const key = claveEntidad(
    registro.configuracion.organizationId,
    registro.configuracion.legalEntityId,
  );
  return {
    ok: true,
    configuracion: { ...registro.configuracion },
    enEjecucion: ejecucionesMonitorEnCurso.has(key),
    ultimaEjecucionEn: registro.ultimaEjecucionEn,
    proximaEjecucionEn: registro.proximaEjecucionEn,
    ultimoResumen: registro.ultimoResumen,
    historial: [...registro.historial],
  };
}

/**
 * Ejecuta el barrido de CFDIs recibidos contra SAT ConsultaCFDI + Art. 69-B + efectivo > $2,000.
 */
export async function ejecutarBarridoMonitorCfdiRecibidos(params: {
  organizationId: string;
  legalEntityId: string;
  origen: OrigenEjecucionMonitor;
  periodo?: string | null | undefined;
  verificarSoapSat?: boolean;
  actualizarEstadoSatDb?: boolean;
  forzarDescargaSat?: boolean;
  supabaseClient?: AnySupabaseClient | null;
  supabaseAdminClient?: AnySupabaseClient | null;
  cfdisFallback?: CfdiRecibidoInput[];
  fetchImpl?: typeof fetch;
}): Promise<EstadoMonitorCfdi> {
  const organizationId = params.organizationId.trim();
  const legalEntityId = params.legalEntityId.trim();
  const key = claveEntidad(organizationId, legalEntityId);
  const registro = obtenerOCrearRegistro(organizationId, legalEntityId);

  if (params.cfdisFallback && params.cfdisFallback.length > 0) {
    registro.cfdisFallback = params.cfdisFallback;
  }
  const periodoObjetivo = params.periodo !== undefined ? params.periodo : registro.periodoPreferido;
  if (params.periodo !== undefined) {
    registro.periodoPreferido = params.periodo;
  }

  if (ejecucionesMonitorEnCurso.has(key)) {
    return construirEstadoPublico(registro);
  }

  ejecucionesMonitorEnCurso.add(key);
  const inicioMs = Date.now();
  const iniciadoEn = new Date(inicioMs).toISOString();

  try {
    const sbConsulta = params.supabaseClient ?? params.supabaseAdminClient ?? null;
    const cfdis = await recolectarCfdisRecibidos({
      organizationId,
      legalEntityId,
      periodo: periodoObjetivo,
      supabaseClient: sbConsulta,
      cfdisFallback: registro.cfdisFallback,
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

    const rfcsProveedores = [...new Set(cfdis.map((c) => c.issuerRfc.trim().toUpperCase()))];
    const respaldoLocal =
      !indiceSat && sbConsulta
        ? await consultar69bRespaldoSupabase(sbConsulta, rfcsProveedores)
        : new Map<string, { nombre: string; filas: Fila69B[] }>();

    const verificarSoap = params.verificarSoapSat ?? registro.configuracion.verificarSoapSat;

    const resultados: CfdiRecibidoEvaluado[] = await Promise.all(
      cfdis.map(async (cfdi) => {
        const emisorValido = validarEstructuraRfcSat(cfdi.issuerRfc).valida;
        const receptorValido = validarEstructuraRfcSat(cfdi.receiverRfc).valida;
        let cfdiSat: CfdiSatConsultaResultado | null = null;

        if (verificarSoap && emisorValido && receptorValido && cfdi.uuid) {
          cfdiSat = await consultarCfdiEnSatSoap(
            {
              emisorRfc: cfdi.issuerRfc,
              receptorRfc: cfdi.receiverRfc,
              total: Number(cfdi.totalAmount || 0).toFixed(2),
              uuid: cfdi.uuid,
            },
            params.fetchImpl,
          );
        }

        const reg69b =
          indiceSat?.porRfc.get(cfdi.issuerRfc.toUpperCase()) ??
          respaldoLocal.get(cfdi.issuerRfc.toUpperCase());

        return evaluarCfdiRecibidoContraSat({
          cfdi,
          cfdiSat,
          filas69b: reg69b?.filas ?? [],
          verificadoEn: iniciadoEn,
        });
      }),
    );

    const ordenSeveridad: Record<SeveridadHallazgoCfdi, number> = {
      critico: 0,
      advertencia: 1,
      ok: 2,
    };
    resultados.sort((a, b) => ordenSeveridad[a.severidad] - ordenSeveridad[b.severidad]);

    const hallazgos = resultados.filter((r) => r.severidad !== "ok");
    const canceladosEnSat = resultados.filter((r) => r.canceladoEnSat).length;
    const canceladosPostEmision = resultados.filter((r) => r.canceladoPostEmision).length;
    const proveedores69bDefinitivos = resultados.filter(
      (r) => r.estatus69b.codigo === "definitivo",
    ).length;
    const proveedores69bPresuntos = resultados.filter(
      (r) => r.estatus69b.codigo === "presunto",
    ).length;
    const efectivoNoDeducible = resultados.filter((r) => r.efectivoMayor2000).length;
    const ivaEnRiesgoTotal = resultados.reduce((acc, r) => acc + r.ivaEnRiesgo, 0);
    const subtotalEnRiesgoTotal = resultados.reduce((acc, r) => acc + r.subtotalEnRiesgo, 0);

    const finMs = Date.now();
    const finalizadoEn = new Date(finMs).toISOString();
    const duracionMs = Math.max(1, finMs - inicioMs);

    const sbAdmin = params.supabaseAdminClient ?? (await obtenerSupabaseAdminOpcional());
    const alertasDb = await registrarBitacoraYAlertasMonitor({
      sbAdmin,
      organizationId,
      legalEntityId,
      origen: params.origen,
      iniciadoEn,
      finalizadoEn,
      evaluados: resultados,
      actualizarEstadoSatDb:
        params.actualizarEstadoSatDb ?? registro.configuracion.actualizarEstadoSatDb,
      advertencia,
    });
    const alertasGeneradas = alertasDb > 0 ? alertasDb : hallazgos.length;

    const resumen: ResumenMonitorCfdi = {
      ejecutadoEn: finalizadoEn,
      origen: params.origen,
      periodo: periodoObjetivo ?? null,
      duracionMs,
      fuenteListado69b,
      fechaActualizacionSat: indiceSat?.fechaActualizacionSat ?? null,
      totalEvaluados: resultados.length,
      vigentesSinHallazgos: resultados.length - hallazgos.length,
      canceladosEnSat,
      canceladosPostEmision,
      proveedores69bDefinitivos,
      proveedores69bPresuntos,
      efectivoNoDeducible,
      conHallazgos: hallazgos.length,
      ivaEnRiesgoTotal,
      subtotalEnRiesgoTotal,
      alertasGeneradas,
      hallazgos,
      resultados,
      ...(advertencia ? { advertencia } : {}),
    };

    const entradaHistorial: HistorialMonitorCfdi = {
      id: `${finMs}-${Math.random().toString(36).slice(2, 8)}`,
      ejecutadoEn: finalizadoEn,
      origen: params.origen,
      periodo: periodoObjetivo ?? null,
      duracionMs,
      totalEvaluados: resultados.length,
      canceladosEnSat,
      proveedores69b: proveedores69bDefinitivos + proveedores69bPresuntos,
      efectivoNoDeducible,
      ivaEnRiesgoTotal,
      alertasGeneradas,
      ...(advertencia ? { advertencia } : {}),
    };

    registro.ultimaEjecucionEn = finalizadoEn;
    registro.proximaEjecucionEn = registro.configuracion.habilitado
      ? calcularProximaEjecucion(finMs, registro.configuracion.intervaloHoras)
      : null;
    registro.ultimoResumen = resumen;
    registro.historial = [entradaHistorial, ...registro.historial].slice(0, MAX_HISTORIAL);

    await persistirMonitorEnCache(sbAdmin, registro);

    return construirEstadoPublico(registro);
  } finally {
    ejecucionesMonitorEnCurso.delete(key);
  }
}

export async function configurarMonitorCfdi(params: {
  organizationId: string;
  legalEntityId: string;
  habilitado: boolean;
  intervaloHoras?: IntervaloMonitorCfdiHoras;
  verificarSoapSat?: boolean;
  actualizarEstadoSatDb?: boolean;
  periodo?: string | null | undefined;
  cfdisFallback?: CfdiRecibidoInput[];
  supabaseAdminClient?: AnySupabaseClient | null;
}): Promise<EstadoMonitorCfdi> {
  const organizationId = params.organizationId.trim();
  const legalEntityId = params.legalEntityId.trim();
  const registro = obtenerOCrearRegistro(organizationId, legalEntityId);

  if (params.cfdisFallback && params.cfdisFallback.length > 0) {
    registro.cfdisFallback = params.cfdisFallback;
  }
  if (params.periodo !== undefined) {
    registro.periodoPreferido = params.periodo;
  }

  const ahoraMs = Date.now();
  const intervalo =
    params.intervaloHoras !== undefined
      ? normalizarIntervaloMonitorHoras(params.intervaloHoras)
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
    actualizarEstadoSatDb:
      params.actualizarEstadoSatDb !== undefined
        ? params.actualizarEstadoSatDb
        : registro.configuracion.actualizarEstadoSatDb,
    actualizadoEn: new Date(ahoraMs).toISOString(),
  };

  registro.proximaEjecucionEn = params.habilitado
    ? calcularProximaEjecucion(ahoraMs, intervalo)
    : null;

  const sbAdmin = params.supabaseAdminClient ?? (await obtenerSupabaseAdminOpcional());
  await persistirMonitorEnCache(sbAdmin, registro);
  asegurarTemporizadorMonitorCfdi();

  return construirEstadoPublico(registro);
}

export async function ejecutarTareasVencidasMonitorCfdi(params?: {
  forzarTodasActivas?: boolean;
  supabaseAdminClient?: AnySupabaseClient | null;
  fetchImpl?: typeof fetch;
}): Promise<{ ejecutadas: number; resultados: EstadoMonitorCfdi[] }> {
  const ahoraMs = Date.now();
  const resultados: EstadoMonitorCfdi[] = [];
  const claves = new Set<string>();

  for (const [key, registro] of registrosMonitor.entries()) {
    if (!registro.configuracion.habilitado) continue;
    const venceMs = registro.proximaEjecucionEn ? Date.parse(registro.proximaEjecucionEn) : 0;
    const vencida = !registro.proximaEjecucionEn || Number.isNaN(venceMs) || venceMs <= ahoraMs;
    if (!params?.forzarTodasActivas && !vencida) continue;

    claves.add(key);
    const res = await ejecutarBarridoMonitorCfdiRecibidos({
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
          .like("query_key", "monitor_cfdi_recibidos:%");

        for (const item of caches ?? []) {
          const raw = item.result as Record<string, unknown> | null;
          const cfg = raw?.["configuracion"] as ConfigMonitorCfdi | undefined;
          if (!cfg?.organizationId || !cfg?.legalEntityId || !cfg.habilitado) continue;
          const key = claveEntidad(cfg.organizationId, cfg.legalEntityId);
          if (claves.has(key)) continue;
          claves.add(key);
          const res = await ejecutarBarridoMonitorCfdiRecibidos({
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

export function asegurarTemporizadorMonitorCfdi(): void {
  if (process.env["NODE_ENV"] === "test" || timerMonitorGlobal) return;
  timerMonitorGlobal = setInterval(() => {
    void ejecutarTareasVencidasMonitorCfdi().catch((err) => {
      console.error("[SAT CFDI Monitor] Error en ciclo automático:", err);
    });
  }, TICK_MONITOR_MS);
  if (typeof timerMonitorGlobal.unref === "function") {
    timerMonitorGlobal.unref();
  }
}

export function detenerTemporizadorMonitorCfdi(): void {
  if (timerMonitorGlobal) {
    clearInterval(timerMonitorGlobal);
    timerMonitorGlobal = null;
  }
}

export function reiniciarMonitorCfdiParaTests(): void {
  detenerTemporizadorMonitorCfdi();
  registrosMonitor.clear();
  ejecucionesMonitorEnCurso.clear();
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
        error: "Se requiere iniciar sesión para consultar o programar el monitor CFDI SAT.",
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
          error: "Tu rol no tiene permisos para modificar el monitor CFDI SAT.",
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

export async function manejarPeticionMonitorCfdi(request: Request): Promise<Response> {
  asegurarTemporizadorMonitorCfdi();
  const url = new URL(request.url);
  const subruta = url.pathname.replace(/^\/api\/sat\/cfdi-monitor\/?/, "").replace(/\/+$/, "");

  if (subruta === "cron") {
    if (request.method !== "POST") {
      return responderJson(405, { error: "Método no permitido. Usa POST." });
    }
    const cronError = await authenticateCronRequest(request);
    if (cronError) return cronError;

    try {
      const resultado = await ejecutarTareasVencidasMonitorCfdi({ forzarTodasActivas: true });
      return responderJson(200, {
        ok: true,
        ejecutadas: resultado.ejecutadas,
        ejecutadoEn: new Date().toISOString(),
        resumenes: resultado.resultados.map((r) => ({
          organizationId: r.configuracion.organizationId,
          legalEntityId: r.configuracion.legalEntityId,
          totalEvaluados: r.ultimoResumen?.totalEvaluados ?? 0,
          canceladosPostEmision: r.ultimoResumen?.canceladosPostEmision ?? 0,
          conHallazgos: r.ultimoResumen?.conHallazgos ?? 0,
          ivaEnRiesgoTotal: r.ultimoResumen?.ivaEnRiesgoTotal ?? 0,
        })),
      });
    } catch (err) {
      return responderJson(500, {
        error:
          err instanceof Error
            ? err.message
            : "Error ejecutando la tarea programada del monitor CFDI SAT.",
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
    if (!registrosMonitor.has(key)) {
      const sbAdmin = await obtenerSupabaseAdminOpcional();
      const cacheado = await cargarMonitorDesdeCache(sbAdmin, organizationId, legalEntityId);
      if (cacheado) {
        registrosMonitor.set(key, cacheado);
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
      return responderJson(400, {
        error: "Se requieren organizationId y legalEntityId.",
      });
    }

    const auth = await autenticarUsuarioYEntidad({
      request,
      organizationId,
      legalEntityId,
      requerirRolGestion: true,
    });
    if (!auth.ok) return auth.response;

    const periodo = sanitizarPeriodo(body["periodo"]);
    const cfdisFallback = sanitizarCfdisFallback(body["cfdisFallback"]);

    if (subruta === "config") {
      const habilitado = Boolean(body["habilitado"]);
      const intervaloHoras = normalizarIntervaloMonitorHoras(body["intervaloHoras"]);
      const verificarSoapSat = body["verificarSoapSat"] !== false;
      const actualizarEstadoSatDb = Boolean(body["actualizarEstadoSatDb"]);

      const estado = await configurarMonitorCfdi({
        organizationId,
        legalEntityId,
        habilitado,
        intervaloHoras,
        verificarSoapSat,
        actualizarEstadoSatDb,
        periodo,
        cfdisFallback,
      });
      return responderJson(200, estado);
    }

    try {
      const verificarSoapSat =
        typeof body["verificarSoapSat"] === "boolean" ? body["verificarSoapSat"] : undefined;
      const actualizarEstadoSatDb =
        typeof body["actualizarEstadoSatDb"] === "boolean"
          ? body["actualizarEstadoSatDb"]
          : undefined;
      const forzarDescargaSat = body["forzarDescargaSat"] === true;

      const estado = await ejecutarBarridoMonitorCfdiRecibidos({
        organizationId,
        legalEntityId,
        origen: "manual",
        periodo,
        ...(verificarSoapSat !== undefined ? { verificarSoapSat } : {}),
        ...(actualizarEstadoSatDb !== undefined ? { actualizarEstadoSatDb } : {}),
        forzarDescargaSat,
        supabaseClient: auth.sbUser,
        cfdisFallback,
      });
      return responderJson(200, estado);
    } catch (err) {
      return responderJson(500, {
        error:
          err instanceof Error
            ? err.message
            : "No se pudo ejecutar el monitor de CFDIs recibidos en el SAT.",
      });
    }
  }

  return responderJson(404, { error: "Ruta del monitor CFDI SAT no encontrada." });
}
