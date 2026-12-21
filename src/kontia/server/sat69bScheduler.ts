/**
 * KONTIA — Programador automático en segundo plano para Art. 69-B del SAT
 * ---------------------------------------------------------------------------
 * Verifica periódicamente a todos los clientes activos de una organización/entidad
 * (desde `customers`, `payment_collections` activos y `cfdi_documents` emitidos vigentes)
 * contra el Listado Completo del Art. 69-B del SAT (en vivo o respaldo local).
 *
 * Modos de ejecución:
 *   1. Temporizador en segundo plano dentro del servidor (`setInterval().unref()`).
 *   2. Endpoint autenticado para cron externo (`POST /api/sat/69b-scheduler/cron`).
 *   3. Disparo manual bajo demanda (`POST /api/sat/69b-scheduler/run`).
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
  obtenerIndice69bSat,
  validarEstructuraRfcSat,
  type FuenteVerificacionSat,
  type Indice69bSat,
} from "@/kontia/server/satContribuyenteApi";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnySupabaseClient = SupabaseClient<any, "public", any>;

export type IntervaloProgramadorHoras = 6 | 12 | 24 | 168;
export type OrigenEjecucionProgramador = "automatico" | "cron" | "manual";

export interface ClienteActivoInput {
  rfc: string;
  nombre?: string | undefined;
  fuente?: "customers" | "cobros_ppd" | "cfdi_emitidos" | "cola_actual" | undefined;
}

export interface ClienteActivoEvaluado {
  rfc: string;
  nombre: string;
  fuente: "customers" | "cobros_ppd" | "cfdi_emitidos" | "cola_actual";
  estructuraRfcValida: boolean;
  estado69b: Resultado69B;
  estatus69b: EstatusValidacion69B;
  riesgoAlto: boolean;
  alertaEmitida: boolean;
  verificadoEn: string;
}

export interface ResumenEjecucionProgramador69b {
  ejecutadoEn: string;
  origen: OrigenEjecucionProgramador;
  duracionMs: number;
  fuenteListado: FuenteVerificacionSat;
  fechaActualizacionSat: string | null;
  totalClientesEvaluados: number;
  limpios: number;
  definitivos: number;
  presuntos: number;
  desvirtuadosOSentencia: number;
  alertasGeneradas: number;
  clientesConRiesgo: ClienteActivoEvaluado[];
  clientesEvaluados: ClienteActivoEvaluado[];
  advertencia?: string | undefined;
}

export interface HistorialEjecucion69b {
  id: string;
  ejecutadoEn: string;
  origen: OrigenEjecucionProgramador;
  duracionMs: number;
  fuenteListado: FuenteVerificacionSat;
  totalClientesEvaluados: number;
  definitivos: number;
  presuntos: number;
  alertasGeneradas: number;
  advertencia?: string | undefined;
}

export interface ConfigProgramador69b {
  organizationId: string;
  legalEntityId: string;
  habilitado: boolean;
  intervaloHoras: IntervaloProgramadorHoras;
  forzarDescargaSat: boolean;
  actualizadoEn: string;
}

export interface EstadoProgramador69b {
  ok: boolean;
  configuracion: ConfigProgramador69b;
  enEjecucion: boolean;
  ultimaEjecucionEn: string | null;
  proximaEjecucionEn: string | null;
  ultimoResumen: ResumenEjecucionProgramador69b | null;
  historial: HistorialEjecucion69b[];
}

interface RegistroProgramadorInterno {
  configuracion: ConfigProgramador69b;
  ultimaEjecucionEn: string | null;
  proximaEjecucionEn: string | null;
  ultimoResumen: ResumenEjecucionProgramador69b | null;
  historial: HistorialEjecucion69b[];
  clientesFallback: ClienteActivoInput[];
}

const INTERVALOS_PERMITIDOS: ReadonlySet<number> = new Set([6, 12, 24, 168]);
const MAX_HISTORIAL = 12;
const MAX_CLIENTES_RESPUESTA = 200;
const TICK_PROGRAMADOR_MS = 60_000;

const registrosPorClave = new Map<string, RegistroProgramadorInterno>();
const ejecucionesEnCurso = new Set<string>();
let timerGlobal: ReturnType<typeof setInterval> | null = null;

function claveEntidad(organizationId: string, legalEntityId: string): string {
  return `${organizationId.trim()}::${legalEntityId.trim()}`;
}

export function normalizarIntervaloHoras(raw: unknown): IntervaloProgramadorHoras {
  const num = typeof raw === "number" ? raw : Number(raw);
  if (INTERVALOS_PERMITIDOS.has(num)) {
    return num as IntervaloProgramadorHoras;
  }
  return 24;
}

function calcularProximaEjecucion(
  desdeMs: number,
  intervaloHoras: IntervaloProgramadorHoras,
): string {
  return new Date(desdeMs + intervaloHoras * 60 * 60 * 1000).toISOString();
}

function crearRegistroInicial(
  organizationId: string,
  legalEntityId: string,
): RegistroProgramadorInterno {
  const ahora = new Date().toISOString();
  return {
    configuracion: {
      organizationId,
      legalEntityId,
      habilitado: false,
      intervaloHoras: 24,
      forzarDescargaSat: false,
      actualizadoEn: ahora,
    },
    ultimaEjecucionEn: null,
    proximaEjecucionEn: null,
    ultimoResumen: null,
    historial: [],
    clientesFallback: [],
  };
}

function obtenerOCrearRegistro(
  organizationId: string,
  legalEntityId: string,
): RegistroProgramadorInterno {
  const key = claveEntidad(organizationId, legalEntityId);
  const existente = registrosPorClave.get(key);
  if (existente) return existente;
  const creado = crearRegistroInicial(organizationId, legalEntityId);
  registrosPorClave.set(key, creado);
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

function sanitizarClientesFallback(raw: unknown): ClienteActivoInput[] {
  if (!Array.isArray(raw)) return [];
  const salida: ClienteActivoInput[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const rfc = String(obj["rfc"] ?? "")
      .trim()
      .toUpperCase();
    if (!rfc) continue;
    const nombre =
      typeof obj["nombre"] === "string" && obj["nombre"].trim() ? obj["nombre"].trim() : undefined;
    salida.push({
      rfc,
      ...(nombre ? { nombre } : {}),
      fuente: "cola_actual",
    });
  }
  return salida.slice(0, 500);
}

/**
 * Recolecta y deduplica por RFC todos los clientes activos de una organización/entidad
 * combinando catálogo de clientes, cobros activos y CFDIs de ingreso vigentes.
 */
export async function recolectarClientesActivos(params: {
  organizationId: string;
  legalEntityId: string;
  supabaseClient?: AnySupabaseClient | null;
  clientesFallback?: ClienteActivoInput[];
}): Promise<
  Array<{
    rfc: string;
    nombre: string;
    fuente: "customers" | "cobros_ppd" | "cfdi_emitidos" | "cola_actual";
  }>
> {
  const mapa = new Map<
    string,
    {
      rfc: string;
      nombre: string;
      fuente: "customers" | "cobros_ppd" | "cfdi_emitidos" | "cola_actual";
    }
  >();

  const registrar = (
    rfcRaw: unknown,
    nombreRaw: unknown,
    fuente: "customers" | "cobros_ppd" | "cfdi_emitidos" | "cola_actual",
  ) => {
    const rfc = String(rfcRaw ?? "")
      .trim()
      .toUpperCase();
    if (!rfc) return;
    const nombre = String(nombreRaw ?? "").trim() || rfc;
    const previo = mapa.get(rfc);
    if (!previo) {
      mapa.set(rfc, { rfc, nombre, fuente });
    } else if (previo.nombre === previo.rfc && nombre !== rfc) {
      mapa.set(rfc, { ...previo, nombre });
    }
  };

  if (params.supabaseClient && params.organizationId && params.legalEntityId) {
    try {
      const [resClientes, resCobros, resCfdis] = await Promise.all([
        params.supabaseClient
          .from("customers")
          .select("rfc, legal_name")
          .eq("organization_id", params.organizationId)
          .eq("legal_entity_id", params.legalEntityId)
          .limit(1000),
        params.supabaseClient
          .from("payment_collections")
          .select("customer_rfc, customer_name, application_status")
          .eq("organization_id", params.organizationId)
          .eq("legal_entity_id", params.legalEntityId)
          .neq("application_status", "cancelled")
          .limit(1000),
        params.supabaseClient
          .from("cfdi_documents")
          .select("receiver_rfc, receiver_name, sat_status")
          .eq("organization_id", params.organizationId)
          .eq("legal_entity_id", params.legalEntityId)
          .eq("cfdi_type", "I")
          .neq("sat_status", "cancelled")
          .limit(1000),
      ]);

      for (const row of resClientes.data ?? []) {
        registrar(row.rfc, row.legal_name, "customers");
      }
      for (const row of resCobros.data ?? []) {
        registrar(row.customer_rfc, row.customer_name, "cobros_ppd");
      }
      for (const row of resCfdis.data ?? []) {
        registrar(row.receiver_rfc, row.receiver_name, "cfdi_emitidos");
      }
    } catch {
      // Si las tablas aún no están disponibles en el entorno, continuamos con los respaldos.
    }
  }

  for (const fb of params.clientesFallback ?? []) {
    registrar(fb.rfc, fb.nombre ?? fb.rfc, fb.fuente ?? "cola_actual");
  }

  return Array.from(mapa.values());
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

async function persistirEstadoProgramadorEnCache(
  sb: AnySupabaseClient | null,
  registro: RegistroProgramadorInterno,
): Promise<void> {
  if (!sb) return;
  try {
    const queryKey = `scheduler_69b:${registro.configuracion.organizationId}:${registro.configuracion.legalEntityId}`;
    const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
    await sb.from("sat_consulta_cache").upsert(
      {
        consulta_type: "listado_69b",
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
    // Mejor esfuerzo: no bloquea la ejecución en memoria si el caché aún no está accesible.
  }
}

async function cargarEstadoProgramadorDesdeCache(
  sb: AnySupabaseClient | null,
  organizationId: string,
  legalEntityId: string,
): Promise<RegistroProgramadorInterno | null> {
  if (!sb) return null;
  try {
    const queryKey = `scheduler_69b:${organizationId}:${legalEntityId}`;
    const { data, error } = await sb
      .from("sat_consulta_cache")
      .select("result")
      .eq("consulta_type", "listado_69b")
      .eq("query_key", queryKey)
      .maybeSingle();
    if (error || !data?.result || typeof data.result !== "object") return null;
    const raw = data.result as Record<string, unknown>;
    const cfg = raw["configuracion"] as ConfigProgramador69b | undefined;
    if (!cfg || !cfg.organizationId || !cfg.legalEntityId) return null;
    return {
      configuracion: {
        organizationId: cfg.organizationId,
        legalEntityId: cfg.legalEntityId,
        habilitado: Boolean(cfg.habilitado),
        intervaloHoras: normalizarIntervaloHoras(cfg.intervaloHoras),
        forzarDescargaSat: Boolean(cfg.forzarDescargaSat),
        actualizadoEn: String(cfg.actualizadoEn ?? new Date().toISOString()),
      },
      ultimaEjecucionEn:
        typeof raw["ultimaEjecucionEn"] === "string" ? raw["ultimaEjecucionEn"] : null,
      proximaEjecucionEn:
        typeof raw["proximaEjecucionEn"] === "string" ? raw["proximaEjecucionEn"] : null,
      ultimoResumen: (raw["ultimoResumen"] as ResumenEjecucionProgramador69b | null) ?? null,
      historial: Array.isArray(raw["historial"])
        ? (raw["historial"] as HistorialEjecucion69b[]).slice(0, MAX_HISTORIAL)
        : [],
      clientesFallback: [],
    };
  } catch {
    return null;
  }
}

async function registrarBitacoraYAlertasSupabase(params: {
  sbAdmin: AnySupabaseClient | null;
  organizationId: string;
  legalEntityId: string;
  origen: OrigenEjecucionProgramador;
  iniciadoEn: string;
  finalizadoEn: string;
  totalClientes: number;
  limpios: number;
  definitivos: ClienteActivoEvaluado[];
  presuntos: ClienteActivoEvaluado[];
  advertencia?: string | undefined;
}): Promise<number> {
  if (!params.sbAdmin) return 0;

  let alertasEmitidas = 0;
  try {
    await params.sbAdmin.from("monitoring_job_runs").insert({
      organization_id: params.organizationId,
      legal_entity_id: params.legalEntityId,
      job_name: "verificacion_69b_clientes_activos",
      status: params.advertencia ? "partial" : "ok",
      summary: {
        origen: params.origen,
        total_clientes: params.totalClientes,
        limpios: params.limpios,
        definitivos: params.definitivos.length,
        presuntos: params.presuntos.length,
        ...(params.advertencia ? { advertencia: params.advertencia } : {}),
      },
      started_at: params.iniciadoEn,
      finished_at: params.finalizadoEn,
    });
  } catch {
    // No detenemos la respuesta si la tabla de bitácora no es escribible en este entorno.
  }

  const riesgos = [...params.definitivos, ...params.presuntos];
  for (const cliente of riesgos) {
    const esDefinitivo = cliente.estatus69b.codigo === "definitivo";
    const severity = esDefinitivo ? "critical" : "warning";
    const alertKind = esDefinitivo ? "sat_69b_definitivo" : "sat_69b_presunto";
    const fingerprint = `sat69b:${params.legalEntityId}:${cliente.rfc}:${cliente.estatus69b.codigo}`;
    const title = esDefinitivo
      ? `Cliente activo en lista DEFINITIVA Art. 69-B SAT: ${cliente.rfc}`
      : `Cliente activo en lista PRESUNTA Art. 69-B SAT: ${cliente.rfc}`;
    const detail = `${cliente.nombre} (${cliente.rfc}) figura como ${cliente.estatus69b.etiqueta}.${
      cliente.estatus69b.oficio ? ` Oficio ${cliente.estatus69b.oficio}.` : ""
    }`;

    try {
      const { data } = await params.sbAdmin.rpc("record_monitoring_alert", {
        p_org: params.organizationId,
        p_entity: params.legalEntityId,
        p_fingerprint: fingerprint,
        p_kind: alertKind,
        p_severity: severity,
        p_title: title,
        p_detail: detail,
      });
      if (data) alertasEmitidas += 1;
    } catch {
      // Continuamos con el resto de clientes en riesgo.
    }
  }

  return alertasEmitidas;
}

function construirEstadoPublico(registro: RegistroProgramadorInterno): EstadoProgramador69b {
  const key = claveEntidad(
    registro.configuracion.organizationId,
    registro.configuracion.legalEntityId,
  );
  return {
    ok: true,
    configuracion: { ...registro.configuracion },
    enEjecucion: ejecucionesEnCurso.has(key),
    ultimaEjecucionEn: registro.ultimaEjecucionEn,
    proximaEjecucionEn: registro.proximaEjecucionEn,
    ultimoResumen: registro.ultimoResumen,
    historial: [...registro.historial],
  };
}

/**
 * Ejecuta un barrido completo del Art. 69-B SAT sobre todos los clientes activos de una entidad.
 */
export async function ejecutarBarridoClientes69b(params: {
  organizationId: string;
  legalEntityId: string;
  origen: OrigenEjecucionProgramador;
  forzarDescargaSat?: boolean;
  supabaseClient?: AnySupabaseClient | null;
  supabaseAdminClient?: AnySupabaseClient | null;
  clientesFallback?: ClienteActivoInput[];
  fetchImpl?: typeof fetch;
}): Promise<EstadoProgramador69b> {
  const organizationId = params.organizationId.trim();
  const legalEntityId = params.legalEntityId.trim();
  const key = claveEntidad(organizationId, legalEntityId);
  const registro = obtenerOCrearRegistro(organizationId, legalEntityId);

  if (params.clientesFallback && params.clientesFallback.length > 0) {
    registro.clientesFallback = params.clientesFallback;
  }

  if (ejecucionesEnCurso.has(key)) {
    return construirEstadoPublico(registro);
  }

  ejecucionesEnCurso.add(key);
  const inicioMs = Date.now();
  const iniciadoEn = new Date(inicioMs).toISOString();

  try {
    const sbConsulta = params.supabaseClient ?? params.supabaseAdminClient ?? null;
    const clientes = await recolectarClientesActivos({
      organizationId,
      legalEntityId,
      supabaseClient: sbConsulta,
      clientesFallback: registro.clientesFallback,
    });

    let indiceSat: Indice69bSat | null = null;
    let fuenteListado: FuenteVerificacionSat = "sat_api_en_vivo";
    let advertencia: string | undefined;

    try {
      const res = await obtenerIndice69bSat({
        forzarActualizacion: params.forzarDescargaSat ?? registro.configuracion.forzarDescargaSat,
        ...(params.fetchImpl ? { fetchImpl: params.fetchImpl } : {}),
      });
      indiceSat = res.indice;
      fuenteListado = res.fuente;
    } catch (err) {
      fuenteListado = "base_local_69b";
      advertencia =
        err instanceof Error
          ? `Listado SAT en vivo no disponible (${err.message}); se evaluó con respaldo local 69-B.`
          : "Listado SAT en vivo no disponible; se evaluó con respaldo local 69-B.";
    }

    const rfcs = clientes.map((c) => c.rfc);
    const respaldoLocal =
      !indiceSat && sbConsulta
        ? await consultar69bRespaldoSupabase(sbConsulta, rfcs)
        : new Map<string, { nombre: string; filas: Fila69B[] }>();

    const evaluados: ClienteActivoEvaluado[] = clientes.map((cliente) => {
      const estructura = validarEstructuraRfcSat(cliente.rfc);
      const registro69b = indiceSat?.porRfc.get(cliente.rfc) ?? respaldoLocal.get(cliente.rfc);
      const estado69b = evaluar69B(cliente.rfc, registro69b?.filas ?? []);
      const estatus69b = obtenerEstatus69B(estado69b);
      const riesgoAlto = estatus69b.codigo === "definitivo" || estatus69b.codigo === "presunto";

      return {
        rfc: cliente.rfc,
        nombre: cliente.nombre || registro69b?.nombre || cliente.rfc,
        fuente: cliente.fuente,
        estructuraRfcValida: estructura.valida,
        estado69b,
        estatus69b,
        riesgoAlto,
        alertaEmitida: riesgoAlto,
        verificadoEn: iniciadoEn,
      };
    });

    const prioridadEstado = (item: ClienteActivoEvaluado): number => {
      if (item.estatus69b.codigo === "definitivo") return 0;
      if (item.estatus69b.codigo === "presunto") return 1;
      if (!item.estructuraRfcValida) return 2;
      if (item.estatus69b.codigo !== "sin_registro") return 3;
      return 4;
    };
    evaluados.sort((a, b) => prioridadEstado(a) - prioridadEstado(b));

    const definitivosList = evaluados.filter((e) => e.estatus69b.codigo === "definitivo");
    const presuntosList = evaluados.filter((e) => e.estatus69b.codigo === "presunto");
    const desvirtuadosList = evaluados.filter(
      (e) => e.estatus69b.codigo === "desvirtuado" || e.estatus69b.codigo === "sentencia_favorable",
    );
    const limpios = evaluados.filter((e) => e.estatus69b.codigo === "sin_registro").length;
    const clientesConRiesgo = [...definitivosList, ...presuntosList];

    const finMs = Date.now();
    const finalizadoEn = new Date(finMs).toISOString();
    const duracionMs = Math.max(1, finMs - inicioMs);

    const sbAdmin = params.supabaseAdminClient ?? (await obtenerSupabaseAdminOpcional());
    const alertasDb = await registrarBitacoraYAlertasSupabase({
      sbAdmin,
      organizationId,
      legalEntityId,
      origen: params.origen,
      iniciadoEn,
      finalizadoEn,
      totalClientes: evaluados.length,
      limpios,
      definitivos: definitivosList,
      presuntos: presuntosList,
      advertencia,
    });
    const alertasGeneradas = alertasDb > 0 ? alertasDb : clientesConRiesgo.length;

    const resumen: ResumenEjecucionProgramador69b = {
      ejecutadoEn: finalizadoEn,
      origen: params.origen,
      duracionMs,
      fuenteListado,
      fechaActualizacionSat: indiceSat?.fechaActualizacionSat ?? null,
      totalClientesEvaluados: evaluados.length,
      limpios,
      definitivos: definitivosList.length,
      presuntos: presuntosList.length,
      desvirtuadosOSentencia: desvirtuadosList.length,
      alertasGeneradas,
      clientesConRiesgo,
      clientesEvaluados: evaluados.slice(0, MAX_CLIENTES_RESPUESTA),
      ...(advertencia ? { advertencia } : {}),
    };

    const entradaHistorial: HistorialEjecucion69b = {
      id: `${finMs}-${Math.random().toString(36).slice(2, 8)}`,
      ejecutadoEn: finalizadoEn,
      origen: params.origen,
      duracionMs,
      fuenteListado,
      totalClientesEvaluados: evaluados.length,
      definitivos: definitivosList.length,
      presuntos: presuntosList.length,
      alertasGeneradas,
      ...(advertencia ? { advertencia } : {}),
    };

    registro.ultimaEjecucionEn = finalizadoEn;
    registro.proximaEjecucionEn = registro.configuracion.habilitado
      ? calcularProximaEjecucion(finMs, registro.configuracion.intervaloHoras)
      : null;
    registro.ultimoResumen = resumen;
    registro.historial = [entradaHistorial, ...registro.historial].slice(0, MAX_HISTORIAL);

    await persistirEstadoProgramadorEnCache(sbAdmin, registro);

    return construirEstadoPublico(registro);
  } finally {
    ejecucionesEnCurso.delete(key);
  }
}

export async function configurarProgramador69b(params: {
  organizationId: string;
  legalEntityId: string;
  habilitado: boolean;
  intervaloHoras?: IntervaloProgramadorHoras;
  forzarDescargaSat?: boolean;
  clientesFallback?: ClienteActivoInput[];
  supabaseAdminClient?: AnySupabaseClient | null;
}): Promise<EstadoProgramador69b> {
  const organizationId = params.organizationId.trim();
  const legalEntityId = params.legalEntityId.trim();
  const registro = obtenerOCrearRegistro(organizationId, legalEntityId);

  if (params.clientesFallback && params.clientesFallback.length > 0) {
    registro.clientesFallback = params.clientesFallback;
  }

  const ahoraMs = Date.now();
  const intervalo =
    params.intervaloHoras !== undefined
      ? normalizarIntervaloHoras(params.intervaloHoras)
      : registro.configuracion.intervaloHoras;

  registro.configuracion = {
    organizationId,
    legalEntityId,
    habilitado: params.habilitado,
    intervaloHoras: intervalo,
    forzarDescargaSat:
      params.forzarDescargaSat !== undefined
        ? params.forzarDescargaSat
        : registro.configuracion.forzarDescargaSat,
    actualizadoEn: new Date(ahoraMs).toISOString(),
  };

  registro.proximaEjecucionEn = params.habilitado
    ? calcularProximaEjecucion(ahoraMs, intervalo)
    : null;

  const sbAdmin = params.supabaseAdminClient ?? (await obtenerSupabaseAdminOpcional());
  await persistirEstadoProgramadorEnCache(sbAdmin, registro);
  asegurarTemporizadorProgramador69b();

  return construirEstadoPublico(registro);
}

/**
 * Recorre todas las programaciones activas cuyo horario ya venció y ejecuta el barrido 69-B.
 */
export async function ejecutarTareasVencidas69b(params?: {
  forzarTodasActivas?: boolean;
  supabaseAdminClient?: AnySupabaseClient | null;
  fetchImpl?: typeof fetch;
}): Promise<{ ejecutadas: number; resultados: EstadoProgramador69b[] }> {
  const ahoraMs = Date.now();
  const resultados: EstadoProgramador69b[] = [];
  const clavesEjecutadas = new Set<string>();

  for (const [key, registro] of registrosPorClave.entries()) {
    if (!registro.configuracion.habilitado) continue;
    const venceMs = registro.proximaEjecucionEn ? Date.parse(registro.proximaEjecucionEn) : 0;
    const vencida = !registro.proximaEjecucionEn || Number.isNaN(venceMs) || venceMs <= ahoraMs;
    if (!params?.forzarTodasActivas && !vencida) continue;

    clavesEjecutadas.add(key);
    const res = await ejecutarBarridoClientes69b({
      organizationId: registro.configuracion.organizationId,
      legalEntityId: registro.configuracion.legalEntityId,
      origen: params?.forzarTodasActivas ? "cron" : "automatico",
      ...(params?.supabaseAdminClient ? { supabaseAdminClient: params.supabaseAdminClient } : {}),
      ...(params?.fetchImpl ? { fetchImpl: params.fetchImpl } : {}),
    });
    resultados.push(res);
  }

  // En ejecuciones cron externas, también revisa entidades con programaciones guardadas en caché o activas en BD.
  if (params?.forzarTodasActivas) {
    const sbAdmin = params.supabaseAdminClient ?? (await obtenerSupabaseAdminOpcional());
    if (sbAdmin) {
      try {
        const { data: caches } = await sbAdmin
          .from("sat_consulta_cache")
          .select("query_key, result")
          .eq("consulta_type", "listado_69b")
          .like("query_key", "scheduler_69b:%");

        for (const item of caches ?? []) {
          const raw = item.result as Record<string, unknown> | null;
          const cfg = raw?.["configuracion"] as ConfigProgramador69b | undefined;
          if (!cfg?.organizationId || !cfg?.legalEntityId || !cfg.habilitado) continue;
          const key = claveEntidad(cfg.organizationId, cfg.legalEntityId);
          if (clavesEjecutadas.has(key)) continue;
          clavesEjecutadas.add(key);
          const res = await ejecutarBarridoClientes69b({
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

export function asegurarTemporizadorProgramador69b(): void {
  if (process.env["NODE_ENV"] === "test" || timerGlobal) return;
  timerGlobal = setInterval(() => {
    void ejecutarTareasVencidas69b().catch((err) => {
      console.error("[SAT 69-B Scheduler] Error en ciclo automático:", err);
    });
  }, TICK_PROGRAMADOR_MS);
  if (typeof timerGlobal.unref === "function") {
    timerGlobal.unref();
  }
}

export function detenerTemporizadorProgramador69b(): void {
  if (timerGlobal) {
    clearInterval(timerGlobal);
    timerGlobal = null;
  }
}

export function reiniciarEstadoProgramador69bParaTests(): void {
  detenerTemporizadorProgramador69b();
  registrosPorClave.clear();
  ejecucionesEnCurso.clear();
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
        error: "Se requiere iniciar sesión para consultar o programar el monitor 69-B.",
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
          error: "Tu rol no tiene permisos para modificar el programador automático del SAT.",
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

/**
 * Dispatcher HTTP para las rutas `/api/sat/69b-scheduler/*`.
 */
export async function manejarPeticionProgramador69b(request: Request): Promise<Response> {
  asegurarTemporizadorProgramador69b();
  const url = new URL(request.url);
  const subruta = url.pathname.replace(/^\/api\/sat\/69b-scheduler\/?/, "").replace(/\/+$/, "");

  if (subruta === "cron") {
    if (request.method !== "POST") {
      return responderJson(405, { error: "Método no permitido. Usa POST." });
    }
    const cronError = await authenticateCronRequest(request);
    if (cronError) return cronError;

    try {
      const resultado = await ejecutarTareasVencidas69b({ forzarTodasActivas: true });
      return responderJson(200, {
        ok: true,
        ejecutadas: resultado.ejecutadas,
        ejecutadoEn: new Date().toISOString(),
        resumenes: resultado.resultados.map((r) => ({
          organizationId: r.configuracion.organizationId,
          legalEntityId: r.configuracion.legalEntityId,
          totalClientesEvaluados: r.ultimoResumen?.totalClientesEvaluados ?? 0,
          definitivos: r.ultimoResumen?.definitivos ?? 0,
          presuntos: r.ultimoResumen?.presuntos ?? 0,
          alertasGeneradas: r.ultimoResumen?.alertasGeneradas ?? 0,
        })),
      });
    } catch (err) {
      return responderJson(500, {
        error:
          err instanceof Error
            ? err.message
            : "Error ejecutando la tarea programada Art. 69-B del SAT.",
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
    if (!registrosPorClave.has(key)) {
      const sbAdmin = await obtenerSupabaseAdminOpcional();
      const cacheado = await cargarEstadoProgramadorDesdeCache(
        sbAdmin,
        organizationId,
        legalEntityId,
      );
      if (cacheado) {
        registrosPorClave.set(key, cacheado);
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

    const clientesFallback = sanitizarClientesFallback(body["clientesFallback"]);

    if (subruta === "config") {
      const habilitado = Boolean(body["habilitado"]);
      const intervaloHoras = normalizarIntervaloHoras(body["intervaloHoras"]);
      const forzarDescargaSat = Boolean(body["forzarDescargaSat"]);

      const estado = await configurarProgramador69b({
        organizationId,
        legalEntityId,
        habilitado,
        intervaloHoras,
        forzarDescargaSat,
        clientesFallback,
      });

      if (habilitado && body["ejecutarInmediatamente"] === true) {
        const ejecutado = await ejecutarBarridoClientes69b({
          organizationId,
          legalEntityId,
          origen: "automatico",
          forzarDescargaSat,
          supabaseClient: auth.sbUser,
          clientesFallback,
        });
        return responderJson(200, ejecutado);
      }

      return responderJson(200, estado);
    }

    // subruta === "run"
    try {
      const forzarDescargaSat =
        typeof body["forzarDescargaSat"] === "boolean" ? body["forzarDescargaSat"] : false;
      const estado = await ejecutarBarridoClientes69b({
        organizationId,
        legalEntityId,
        origen: "manual",
        forzarDescargaSat,
        supabaseClient: auth.sbUser,
        clientesFallback,
      });
      return responderJson(200, estado);
    } catch (err) {
      return responderJson(500, {
        error:
          err instanceof Error
            ? err.message
            : "No se pudo ejecutar la verificación 69-B para clientes activos.",
      });
    }
  }

  return responderJson(404, { error: "Ruta del programador 69-B no encontrada." });
}
