/**
 * KONTIA — Monitor Programado de Vencimiento de CSD y e.firma Multiempresa
 * ---------------------------------------------------------------------------
 * Vigila de forma manual, programada o vía cron externo el vencimiento de los
 * certificados públicos (.cer de CSD y e.firma) de TODAS las empresas activas
 * (`legal_entities`) de un despacho contable.
 *
 * Seguridad:
 *   - Solo consulta metadatos públicos de vigencia (`valid_from`, `valid_to`,
 *     `no_certificado`, `fiel_expires_at`). Nunca expone llaves privadas (.key)
 *     ni contraseñas cifradas.
 *   - Emite alertas en `record_monitoring_alert` y bitácora en
 *     `monitoring_job_runs` para actuar antes de que venza el timbrado (CSD)
 *     o la autenticación ante el SAT (e.firma).
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { authenticateCronRequest } from "@/integrations/supabase/cron-auth";
import { leerVigenciaCer } from "@/kontia/lib/vigenciaCer";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnySupabaseClient = SupabaseClient<any, "public", any>;

export type TipoCertificadoSat = "csd" | "efirma" | "sello_sat";
export type SemaforoCertificado = "vencido" | "critico" | "por_vencer" | "vigente" | "sin_registro";
export type IntervaloCertificadosHoras = 12 | 24 | 72 | 168;
export type OrigenBarridoCertificados = "automatico" | "cron" | "manual";

export interface CertificadoMultiempresaInput {
  id: string;
  legalEntityId: string;
  rfc: string;
  empresaNombre: string;
  tipo: TipoCertificadoSat;
  noCertificado: string;
  validFrom: string | null; // YYYY-MM-DD
  validTo: string | null; // YYYY-MM-DD
  fuente: "sat_credentials" | "registro_cer" | "sat_certificates";
}

export interface CertificadoMultiempresaEvaluado extends CertificadoMultiempresaInput {
  diasRestantes: number | null;
  semaforo: SemaforoCertificado;
  accionSugerida: string;
}

export interface ResumenCertificadosMultiempresa {
  ejecutadoEn: string;
  origen: OrigenBarridoCertificados;
  duracionMs: number;
  fechaCorte: string;
  diasAnticipacion: number;
  diasCriticos: number;
  totalEmpresas: number;
  totalCertificados: number;
  vencidos: number;
  criticos: number;
  porVencer: number;
  vigentes: number;
  empresasSinRegistro: number;
  alertasGeneradas: number;
  certificados: CertificadoMultiempresaEvaluado[];
  empresasSinCertificado: Array<{ legalEntityId: string; rfc: string; nombre: string }>;
}

export interface HistorialMonitorCertificados {
  id: string;
  ejecutadoEn: string;
  origen: OrigenBarridoCertificados;
  duracionMs: number;
  totalCertificados: number;
  vencidos: number;
  criticos: number;
  porVencer: number;
  alertasGeneradas: number;
}

export interface ConfigMonitorCertificados {
  organizationId: string;
  habilitado: boolean;
  intervaloHoras: IntervaloCertificadosHoras;
  diasAnticipacion: number;
  diasCriticos: number;
  actualizadoEn: string;
}

export interface EstadoMonitorCertificados {
  ok: boolean;
  configuracion: ConfigMonitorCertificados;
  enEjecucion: boolean;
  ultimaEjecucionEn: string | null;
  proximaEjecucionEn: string | null;
  ultimoResumen: ResumenCertificadosMultiempresa | null;
  historial: HistorialMonitorCertificados[];
}

interface RegistroMonitorInterno {
  configuracion: ConfigMonitorCertificados;
  ultimaEjecucionEn: string | null;
  proximaEjecucionEn: string | null;
  ultimoResumen: ResumenCertificadosMultiempresa | null;
  historial: HistorialMonitorCertificados[];
  certificadosRegistrados: CertificadoMultiempresaInput[];
  empresasFallback: Array<{ legalEntityId: string; rfc: string; nombre: string }>;
}

const INTERVALOS_PERMITIDOS: ReadonlySet<number> = new Set([12, 24, 72, 168]);
const MAX_CERTIFICADOS = 300;
const MAX_HISTORIAL = 12;
const TICK_MONITOR_MS = 60_000;

const registrosMonitor = new Map<string, RegistroMonitorInterno>();
const ejecucionesEnCurso = new Set<string>();
let timerGlobal: ReturnType<typeof setInterval> | null = null;

function leerSupabaseEnv(): { url: string; anonKey: string; serviceKey: string } {
  const url = process.env["VITE_SUPABASE_URL"] ?? process.env["SUPABASE_URL"] ?? "";
  const anonKey =
    process.env["VITE_SUPABASE_PUBLISHABLE_KEY"] ??
    process.env["VITE_SUPABASE_ANON_KEY"] ??
    process.env["SUPABASE_ANON_KEY"] ??
    "";
  const serviceKey = process.env["SUPABASE_SERVICE_ROLE_KEY"] ?? "";
  return { url, anonKey, serviceKey };
}

function crearClienteUserSupabase(
  url: string,
  key: string,
  accessToken: string,
): AnySupabaseClient {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return createClient<any>(url, key, {
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

async function obtenerSupabaseAdminOpcional(): Promise<AnySupabaseClient | null> {
  const { url, serviceKey } = leerSupabaseEnv();
  if (!url || !serviceKey) return null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return createClient<any>(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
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

export function normalizarIntervaloCertificadosHoras(raw: unknown): IntervaloCertificadosHoras {
  const n = typeof raw === "number" ? raw : Number(raw);
  return INTERVALOS_PERMITIDOS.has(n) ? (n as IntervaloCertificadosHoras) : 24;
}

function calcularProximaEjecucion(
  desdeMs: number,
  intervaloHoras: IntervaloCertificadosHoras,
): string {
  return new Date(desdeMs + intervaloHoras * 60 * 60 * 1000).toISOString();
}

function crearRegistroInicial(organizationId: string): RegistroMonitorInterno {
  return {
    configuracion: {
      organizationId,
      habilitado: false,
      intervaloHoras: 24,
      diasAnticipacion: 60,
      diasCriticos: 15,
      actualizadoEn: new Date().toISOString(),
    },
    ultimaEjecucionEn: null,
    proximaEjecucionEn: null,
    ultimoResumen: null,
    historial: [],
    certificadosRegistrados: [],
    empresasFallback: [],
  };
}

function obtenerOCrearRegistro(organizationId: string): RegistroMonitorInterno {
  const clave = organizationId.trim();
  const existente = registrosMonitor.get(clave);
  if (existente) return existente;
  const nuevo = crearRegistroInicial(clave);
  registrosMonitor.set(clave, nuevo);
  return nuevo;
}

function normalizarFechaIsoDia(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const limpia = raw.trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(limpia)) return null;
  return limpia;
}

export function calcularDiasRestantesFecha(
  validToIso: string | null,
  hoyIso?: string,
): number | null {
  if (!validToIso || !/^\d{4}-\d{2}-\d{2}$/.test(validToIso)) return null;
  const corteStr =
    hoyIso && /^\d{4}-\d{2}-\d{2}/.test(hoyIso)
      ? hoyIso.slice(0, 10)
      : new Date().toISOString().slice(0, 10);
  const targetMs = Date.parse(`${validToIso}T00:00:00Z`);
  const corteMs = Date.parse(`${corteStr}T00:00:00Z`);
  if (Number.isNaN(targetMs) || Number.isNaN(corteMs)) return null;
  return Math.round((targetMs - corteMs) / 86_400_000);
}

export function evaluarCertificadoVigencia(
  cert: CertificadoMultiempresaInput,
  opciones?: { diasAnticipacion?: number; diasCriticos?: number; hoyIso?: string },
): CertificadoMultiempresaEvaluado {
  const diasAnticipacion = Math.max(7, Math.min(180, opciones?.diasAnticipacion ?? 60));
  const diasCriticos = Math.max(1, Math.min(diasAnticipacion, opciones?.diasCriticos ?? 15));
  const diasRestantes = calcularDiasRestantesFecha(cert.validTo, opciones?.hoyIso);

  const etiquetaTipo =
    cert.tipo === "csd"
      ? "CSD (timbrado CFDI)"
      : cert.tipo === "efirma"
        ? "e.firma (FIEL SAT)"
        : "Certificado SAT";

  if (diasRestantes === null) {
    return {
      ...cert,
      diasRestantes: null,
      semaforo: "sin_registro",
      accionSugerida: `Cargar archivo .cer público de ${etiquetaTipo} para calcular fecha exacta de vencimiento.`,
    };
  }

  if (diasRestantes < 0) {
    return {
      ...cert,
      diasRestantes,
      semaforo: "vencido",
      accionSugerida:
        cert.tipo === "csd"
          ? `CSD VENCIDO hace ${Math.abs(diasRestantes)} día(s): el cliente NO puede facturar. Renovar en CertiSAT de inmediato.`
          : `e.firma VENCIDA hace ${Math.abs(diasRestantes)} día(s): requiere renovación presencial en el SAT (o SAT ID si aplica).`,
    };
  }

  if (diasRestantes <= diasCriticos) {
    return {
      ...cert,
      diasRestantes,
      semaforo: "critico",
      accionSugerida:
        cert.tipo === "csd"
          ? `Vence en ${diasRestantes} día(s): tramitar nuevo CSD en CertiSAT usando e.firma vigente antes de bloqueo de timbrado.`
          : `Vence en ${diasRestantes} día(s): renovar e.firma en portal SAT antes de perder acceso a descargas y buzón.`,
    };
  }

  if (diasRestantes <= diasAnticipacion) {
    return {
      ...cert,
      diasRestantes,
      semaforo: "por_vencer",
      accionSugerida: `Programar renovación con el cliente (${diasRestantes} días restantes) para evitar contratiempos de fin de mes.`,
    };
  }

  return {
    ...cert,
    diasRestantes,
    semaforo: "vigente",
    accionSugerida: `Vigente (${diasRestantes} días restantes). Sin acción requerida.`,
  };
}

/**
 * Extrae número de serie ASCII o hexadecimal desde los primeros bytes de un certificado X.509 DER.
 * En certificados SAT (CSD / e.firma), el SerialNumber suele codificarse como entero de 20 dígitos ASCII.
 */
export function extraerNoCertificadoDeCer(bytes: Uint8Array, nombreFallback?: string): string {
  const texto = Array.from(bytes.subarray(0, Math.min(bytes.length, 320)))
    .map((b) => String.fromCharCode(b))
    .join("");
  const matchSat = texto.match(/\d{20}/);
  if (matchSat) return matchSat[0];
  const base = (nombreFallback ?? "")
    .replace(/\.cer$/i, "")
    .replace(/[^A-Za-z0-9_-]/g, "")
    .slice(0, 24);
  return base || `CER-${Date.now().toString().slice(-8)}`;
}

async function recolectarCertificadosMultiempresa(params: {
  organizationId: string;
  registro: RegistroMonitorInterno;
  supabaseClient?: AnySupabaseClient | null;
}): Promise<{
  empresas: Array<{ legalEntityId: string; rfc: string; nombre: string }>;
  certificados: CertificadoMultiempresaInput[];
}> {
  const empresasMap = new Map<string, { legalEntityId: string; rfc: string; nombre: string }>();
  const certsMap = new Map<string, CertificadoMultiempresaInput>();

  for (const emp of params.registro.empresasFallback) {
    empresasMap.set(emp.legalEntityId, emp);
  }
  for (const reg of params.registro.certificadosRegistrados) {
    certsMap.set(reg.id, reg);
    if (!empresasMap.has(reg.legalEntityId)) {
      empresasMap.set(reg.legalEntityId, {
        legalEntityId: reg.legalEntityId,
        rfc: reg.rfc,
        nombre: reg.empresaNombre,
      });
    }
  }

  if (params.supabaseClient) {
    try {
      const [{ data: entidades }, { data: credenciales }] = await Promise.all([
        params.supabaseClient
          .from("legal_entities")
          .select("id, rfc, legal_name")
          .eq("organization_id", params.organizationId)
          .order("rfc")
          .limit(MAX_CERTIFICADOS),
        params.supabaseClient
          .from("sat_credentials")
          .select("id, legal_entity_id, rfc, credential_type, fiel_expires_at, status")
          .eq("organization_id", params.organizationId)
          .eq("status", "active")
          .limit(MAX_CERTIFICADOS),
      ]);

      for (const ent of entidades ?? []) {
        const id = String(ent.id ?? "");
        const rfc = String(ent.rfc ?? "")
          .trim()
          .toUpperCase();
        const nombre = String(ent.legal_name ?? rfc).trim() || rfc;
        if (id && rfc) {
          empresasMap.set(id, { legalEntityId: id, rfc, nombre });
        }
      }

      for (const cred of credenciales ?? []) {
        if (String(cred.credential_type ?? "").toLowerCase() !== "fiel") continue;
        const legalEntityId = String(cred.legal_entity_id ?? "");
        const rfc = String(cred.rfc ?? empresasMap.get(legalEntityId)?.rfc ?? "")
          .trim()
          .toUpperCase();
        const empresaNombre = empresasMap.get(legalEntityId)?.nombre ?? rfc;
        const validTo = normalizarFechaIsoDia(cred.fiel_expires_at);
        const certId = `fiel:${String(cred.id)}`;
        certsMap.set(certId, {
          id: certId,
          legalEntityId,
          rfc,
          empresaNombre,
          tipo: "efirma",
          noCertificado: `FIEL-${rfc}`,
          validFrom: null,
          validTo,
          fuente: "sat_credentials",
        });
      }
    } catch {
      // Mantiene registros cacheados o fallback.
    }
  }

  return {
    empresas: Array.from(empresasMap.values()),
    certificados: Array.from(certsMap.values()).slice(0, MAX_CERTIFICADOS),
  };
}

async function persistirEnCache(
  sb: AnySupabaseClient | null,
  registro: RegistroMonitorInterno,
): Promise<void> {
  if (!sb) return;
  try {
    const queryKey = `certificados_multiempresa:${registro.configuracion.organizationId}`;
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
          certificadosRegistrados: registro.certificadosRegistrados,
        },
        expires_at: new Date(Date.now() + 60 * 24 * 60 * 60 * 1000).toISOString(),
      },
      { onConflict: "consulta_type,query_key" },
    );
  } catch {
    // Mejor esfuerzo.
  }
}

async function cargarDesdeCache(
  sb: AnySupabaseClient | null,
  organizationId: string,
): Promise<RegistroMonitorInterno | null> {
  if (!sb) return null;
  try {
    const queryKey = `certificados_multiempresa:${organizationId}`;
    const { data, error } = await sb
      .from("sat_consulta_cache")
      .select("result")
      .eq("consulta_type", "rfc")
      .eq("query_key", queryKey)
      .maybeSingle();
    if (error || !data?.result || typeof data.result !== "object") return null;
    const raw = data.result as Record<string, unknown>;
    const cfg = raw["configuracion"] as ConfigMonitorCertificados | undefined;
    if (!cfg?.organizationId) return null;

    return {
      configuracion: {
        organizationId: cfg.organizationId,
        habilitado: Boolean(cfg.habilitado),
        intervaloHoras: normalizarIntervaloCertificadosHoras(cfg.intervaloHoras),
        diasAnticipacion: Math.max(7, Math.min(180, Number(cfg.diasAnticipacion ?? 60))),
        diasCriticos: Math.max(1, Math.min(90, Number(cfg.diasCriticos ?? 15))),
        actualizadoEn: String(cfg.actualizadoEn ?? new Date().toISOString()),
      },
      ultimaEjecucionEn:
        typeof raw["ultimaEjecucionEn"] === "string" ? raw["ultimaEjecucionEn"] : null,
      proximaEjecucionEn:
        typeof raw["proximaEjecucionEn"] === "string" ? raw["proximaEjecucionEn"] : null,
      ultimoResumen: (raw["ultimoResumen"] as ResumenCertificadosMultiempresa | null) ?? null,
      historial: Array.isArray(raw["historial"])
        ? (raw["historial"] as HistorialMonitorCertificados[]).slice(0, MAX_HISTORIAL)
        : [],
      certificadosRegistrados: Array.isArray(raw["certificadosRegistrados"])
        ? (raw["certificadosRegistrados"] as CertificadoMultiempresaInput[]).slice(
            0,
            MAX_CERTIFICADOS,
          )
        : [],
      empresasFallback: [],
    };
  } catch {
    return null;
  }
}

function construirEstadoPublico(registro: RegistroMonitorInterno): EstadoMonitorCertificados {
  return {
    ok: true,
    configuracion: { ...registro.configuracion },
    enEjecucion: ejecucionesEnCurso.has(registro.configuracion.organizationId),
    ultimaEjecucionEn: registro.ultimaEjecucionEn,
    proximaEjecucionEn: registro.proximaEjecucionEn,
    ultimoResumen: registro.ultimoResumen,
    historial: [...registro.historial],
  };
}

export async function ejecutarBarridoCertificados(params: {
  organizationId: string;
  origen: OrigenBarridoCertificados;
  hoyIso?: string | undefined;
  certificadosFallback?: CertificadoMultiempresaInput[] | undefined;
  empresasFallback?: Array<{ legalEntityId: string; rfc: string; nombre: string }> | undefined;
  supabaseClient?: AnySupabaseClient | null | undefined;
  supabaseAdminClient?: AnySupabaseClient | null | undefined;
}): Promise<EstadoMonitorCertificados> {
  const organizationId = params.organizationId.trim();
  const sbAdmin = params.supabaseAdminClient ?? (await obtenerSupabaseAdminOpcional());

  if (!registrosMonitor.has(organizationId)) {
    const cache = await cargarDesdeCache(sbAdmin, organizationId);
    if (cache) registrosMonitor.set(organizationId, cache);
  }

  const registro = obtenerOCrearRegistro(organizationId);
  if (params.empresasFallback && params.empresasFallback.length > 0) {
    registro.empresasFallback = params.empresasFallback;
  }
  if (params.certificadosFallback && params.certificadosFallback.length > 0) {
    for (const c of params.certificadosFallback) {
      const idx = registro.certificadosRegistrados.findIndex((x) => x.id === c.id);
      if (idx >= 0) registro.certificadosRegistrados[idx] = c;
      else registro.certificadosRegistrados.push(c);
    }
  }

  if (ejecucionesEnCurso.has(organizationId)) {
    return construirEstadoPublico(registro);
  }

  ejecucionesEnCurso.add(organizationId);
  const inicioMs = Date.now();
  const iniciadoEn = new Date(inicioMs).toISOString();

  try {
    const { empresas, certificados } = await recolectarCertificadosMultiempresa({
      organizationId,
      registro,
      supabaseClient: params.supabaseClient ?? sbAdmin,
    });

    const evaluados = certificados
      .map((c) =>
        evaluarCertificadoVigencia(c, {
          diasAnticipacion: registro.configuracion.diasAnticipacion,
          diasCriticos: registro.configuracion.diasCriticos,
          ...(params.hoyIso ? { hoyIso: params.hoyIso } : {}),
        }),
      )
      .sort((a, b) => {
        const da = a.diasRestantes ?? 99999;
        const db = b.diasRestantes ?? 99999;
        return da - db;
      });

    const entidadesConCert = new Set(evaluados.map((c) => c.legalEntityId));
    const empresasSinCertificado = empresas.filter((e) => !entidadesConCert.has(e.legalEntityId));

    const vencidos = evaluados.filter((c) => c.semaforo === "vencido").length;
    const criticos = evaluados.filter((c) => c.semaforo === "critico").length;
    const porVencer = evaluados.filter((c) => c.semaforo === "por_vencer").length;
    const vigentes = evaluados.filter((c) => c.semaforo === "vigente").length;

    let alertasGeneradas = 0;
    const finMs = Date.now();
    const finalizadoEn = new Date(finMs).toISOString();

    if (sbAdmin) {
      try {
        const primeraEntidad = empresas[0]?.legalEntityId ?? evaluados[0]?.legalEntityId;
        if (primeraEntidad) {
          await sbAdmin.from("monitoring_job_runs").insert({
            organization_id: organizationId,
            legal_entity_id: primeraEntidad,
            job_name: "certificados_csd_efirma_multiempresa",
            status: vencidos > 0 || criticos > 0 ? "warning" : "ok",
            summary: {
              origen: params.origen,
              total_empresas: empresas.length,
              total_certificados: evaluados.length,
              vencidos,
              criticos,
              por_vencer: porVencer,
            },
            started_at: iniciadoEn,
            finished_at: finalizadoEn,
          });
        }

        for (const c of evaluados) {
          if (c.semaforo !== "vencido" && c.semaforo !== "critico" && c.semaforo !== "por_vencer") {
            continue;
          }
          const severity = c.semaforo === "por_vencer" ? "warning" : "critical";
          const tipoLabel = c.tipo === "csd" ? "CSD" : c.tipo === "efirma" ? "e.firma" : "SAT";
          const { data } = await sbAdmin.rpc("record_monitoring_alert", {
            p_org: organizationId,
            p_entity: c.legalEntityId,
            p_fingerprint: `cert_vigencia:${c.legalEntityId}:${c.tipo}:${c.noCertificado}:${c.semaforo}`,
            p_kind: "vencimiento_csd_efirma",
            p_severity: severity,
            p_title: `${tipoLabel} ${c.semaforo === "vencido" ? "VENCIDO" : "por vencer"} · ${c.empresaNombre} (${c.rfc})`,
            p_detail: `Serie ${c.noCertificado} · vence ${c.validTo ?? "N/D"} (${c.diasRestantes ?? 0} días). ${c.accionSugerida}`,
          });
          if (data) alertasGeneradas += 1;
        }
      } catch {
        // Bitácora opcional.
      }
    }

    const resumen: ResumenCertificadosMultiempresa = {
      ejecutadoEn: finalizadoEn,
      origen: params.origen,
      duracionMs: Math.max(1, finMs - inicioMs),
      fechaCorte: (params.hoyIso ?? finalizadoEn).slice(0, 10),
      diasAnticipacion: registro.configuracion.diasAnticipacion,
      diasCriticos: registro.configuracion.diasCriticos,
      totalEmpresas: empresas.length,
      totalCertificados: evaluados.length,
      vencidos,
      criticos,
      porVencer,
      vigentes,
      empresasSinRegistro: empresasSinCertificado.length,
      alertasGeneradas,
      certificados: evaluados,
      empresasSinCertificado,
    };

    const entradaHistorial: HistorialMonitorCertificados = {
      id: `${finMs}-${Math.random().toString(36).slice(2, 8)}`,
      ejecutadoEn: finalizadoEn,
      origen: params.origen,
      duracionMs: resumen.duracionMs,
      totalCertificados: evaluados.length,
      vencidos,
      criticos,
      porVencer,
      alertasGeneradas,
    };

    registro.ultimaEjecucionEn = finalizadoEn;
    registro.proximaEjecucionEn = registro.configuracion.habilitado
      ? calcularProximaEjecucion(finMs, registro.configuracion.intervaloHoras)
      : null;
    registro.ultimoResumen = resumen;
    registro.historial = [entradaHistorial, ...registro.historial].slice(0, MAX_HISTORIAL);

    await persistirEnCache(sbAdmin, registro);
    return construirEstadoPublico(registro);
  } finally {
    ejecucionesEnCurso.delete(organizationId);
  }
}

export async function configurarMonitorCertificados(params: {
  organizationId: string;
  habilitado: boolean;
  intervaloHoras?: IntervaloCertificadosHoras;
  diasAnticipacion?: number;
  diasCriticos?: number;
  supabaseAdminClient?: AnySupabaseClient | null;
}): Promise<EstadoMonitorCertificados> {
  const organizationId = params.organizationId.trim();
  const registro = obtenerOCrearRegistro(organizationId);
  const ahoraMs = Date.now();
  const intervalo =
    params.intervaloHoras !== undefined
      ? normalizarIntervaloCertificadosHoras(params.intervaloHoras)
      : registro.configuracion.intervaloHoras;
  const diasAnticipacion =
    params.diasAnticipacion !== undefined
      ? Math.max(7, Math.min(180, Math.round(Number(params.diasAnticipacion) || 60)))
      : registro.configuracion.diasAnticipacion;
  const diasCriticos =
    params.diasCriticos !== undefined
      ? Math.max(1, Math.min(diasAnticipacion, Math.round(Number(params.diasCriticos) || 15)))
      : Math.min(diasAnticipacion, registro.configuracion.diasCriticos);

  registro.configuracion = {
    organizationId,
    habilitado: params.habilitado,
    intervaloHoras: intervalo,
    diasAnticipacion,
    diasCriticos,
    actualizadoEn: new Date(ahoraMs).toISOString(),
  };

  registro.proximaEjecucionEn = params.habilitado
    ? calcularProximaEjecucion(ahoraMs, intervalo)
    : null;

  const sbAdmin = params.supabaseAdminClient ?? (await obtenerSupabaseAdminOpcional());
  await persistirEnCache(sbAdmin, registro);
  asegurarTemporizadorMonitorCertificados();
  return construirEstadoPublico(registro);
}

export async function registrarCertificadoPublicoCer(params: {
  organizationId: string;
  legalEntityId: string;
  rfc: string;
  empresaNombre: string;
  tipo: TipoCertificadoSat;
  nombreArchivo: string;
  base64?: string | undefined;
  validToManual?: string | undefined;
  noCertificadoManual?: string | undefined;
  supabaseClient?: AnySupabaseClient | null;
  supabaseAdminClient?: AnySupabaseClient | null;
}): Promise<{ certificado: CertificadoMultiempresaEvaluado; estado: EstadoMonitorCertificados }> {
  const organizationId = params.organizationId.trim();
  const registro = obtenerOCrearRegistro(organizationId);

  let validFrom: string | null = null;
  let validTo: string | null = normalizarFechaIsoDia(params.validToManual);
  let noCertificado = (params.noCertificadoManual ?? "").trim().slice(0, 32);

  if (params.base64) {
    const clean = params.base64.replace(/^data:[^;]+;base64,/, "").trim();
    const bytes = Buffer.from(clean, "base64");
    if (bytes.length === 0 || bytes.length > 256 * 1024) {
      throw new Error("El archivo .cer debe pesar entre 1 byte y 256 KB.");
    }
    const vigencia = leerVigenciaCer(bytes);
    if (!vigencia) {
      throw new Error(
        "No se pudo leer la vigencia ASN.1 del certificado .cer. Verifica que sea un .cer X.509 válido del SAT.",
      );
    }
    validFrom = vigencia.notBefore.toISOString().slice(0, 10);
    validTo = vigencia.notAfter.toISOString().slice(0, 10);
    if (!noCertificado) {
      noCertificado = extraerNoCertificadoDeCer(bytes, params.nombreArchivo);
    }
  }

  if (!validTo) {
    throw new Error("Indica la fecha de vencimiento o adjunta el archivo .cer público.");
  }
  if (!noCertificado) {
    noCertificado = `${params.tipo.toUpperCase()}-${params.rfc.toUpperCase()}`;
  }

  const nuevo: CertificadoMultiempresaInput = {
    id: `cer:${params.legalEntityId}:${params.tipo}:${noCertificado}`,
    legalEntityId: params.legalEntityId,
    rfc: params.rfc.trim().toUpperCase(),
    empresaNombre: params.empresaNombre.trim() || params.rfc.trim().toUpperCase(),
    tipo: params.tipo,
    noCertificado,
    validFrom,
    validTo,
    fuente: "registro_cer",
  };

  const idx = registro.certificadosRegistrados.findIndex((x) => x.id === nuevo.id);
  if (idx >= 0) registro.certificadosRegistrados[idx] = nuevo;
  else registro.certificadosRegistrados.push(nuevo);

  const estado = await ejecutarBarridoCertificados({
    organizationId,
    origen: "manual",
    supabaseClient: params.supabaseClient,
    supabaseAdminClient: params.supabaseAdminClient,
  });

  const certificado =
    estado.ultimoResumen?.certificados.find((c) => c.id === nuevo.id) ??
    evaluarCertificadoVigencia(nuevo, {
      diasAnticipacion: registro.configuracion.diasAnticipacion,
      diasCriticos: registro.configuracion.diasCriticos,
    });

  return { certificado, estado };
}

export async function ejecutarTareasVencidasCertificados(params?: {
  forzarTodasActivas?: boolean;
  supabaseAdminClient?: AnySupabaseClient | null;
}): Promise<{ ejecutadas: number; resultados: EstadoMonitorCertificados[] }> {
  const ahoraMs = Date.now();
  const resultados: EstadoMonitorCertificados[] = [];
  const orgs = new Set<string>();

  for (const [orgId, registro] of registrosMonitor.entries()) {
    if (!registro.configuracion.habilitado) continue;
    const venceMs = registro.proximaEjecucionEn ? Date.parse(registro.proximaEjecucionEn) : 0;
    const vencida = !registro.proximaEjecucionEn || Number.isNaN(venceMs) || venceMs <= ahoraMs;
    if (!params?.forzarTodasActivas && !vencida) continue;
    orgs.add(orgId);
    const res = await ejecutarBarridoCertificados({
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
          .like("query_key", "certificados_multiempresa:%");

        for (const item of caches ?? []) {
          const raw = item.result as Record<string, unknown> | null;
          const cfg = raw?.["configuracion"] as ConfigMonitorCertificados | undefined;
          if (!cfg?.organizationId || !cfg.habilitado || orgs.has(cfg.organizationId)) continue;
          orgs.add(cfg.organizationId);
          const res = await ejecutarBarridoCertificados({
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

export function asegurarTemporizadorMonitorCertificados(): void {
  if (process.env["NODE_ENV"] === "test" || timerGlobal) return;
  timerGlobal = setInterval(() => {
    void ejecutarTareasVencidasCertificados().catch((err) => {
      console.error("[KONTIA Certificados] Error en ciclo automático:", err);
    });
  }, TICK_MONITOR_MS);
  if (typeof timerGlobal.unref === "function") {
    timerGlobal.unref();
  }
}

export function detenerTemporizadorMonitorCertificados(): void {
  if (timerGlobal) {
    clearInterval(timerGlobal);
    timerGlobal = null;
  }
}

export function reiniciarMonitorCertificadosParaTests(): void {
  detenerTemporizadorMonitorCertificados();
  registrosMonitor.clear();
  ejecucionesEnCurso.clear();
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
        error: "Se requiere iniciar sesión para consultar alertas de certificados SAT.",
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
          error: "Tu rol no tiene permisos para administrar alertas de certificados.",
        }),
      };
    }
  }

  return { ok: true, sbUser: clienteAuthed };
}

export async function manejarPeticionMonitorCertificados(request: Request): Promise<Response> {
  asegurarTemporizadorMonitorCertificados();
  const url = new URL(request.url);
  const subruta = url.pathname
    .replace(/^\/api\/sat\/certificados-monitor\/?/, "")
    .replace(/\/+$/, "");

  if (subruta === "cron") {
    if (request.method !== "POST") {
      return responderJson(405, { error: "Método no permitido. Usa POST." });
    }
    const cronError = await authenticateCronRequest(request);
    if (cronError) return cronError;

    try {
      const resultado = await ejecutarTareasVencidasCertificados({ forzarTodasActivas: true });
      return responderJson(200, {
        ok: true,
        ejecutadas: resultado.ejecutadas,
        ejecutadoEn: new Date().toISOString(),
        resumenes: resultado.resultados.map((r) => ({
          organizationId: r.configuracion.organizationId,
          totalCertificados: r.ultimoResumen?.totalCertificados ?? 0,
          vencidos: r.ultimoResumen?.vencidos ?? 0,
          criticos: r.ultimoResumen?.criticos ?? 0,
          porVencer: r.ultimoResumen?.porVencer ?? 0,
        })),
      });
    } catch (err) {
      return responderJson(500, {
        error:
          err instanceof Error
            ? err.message
            : "Error ejecutando cron de vencimiento de certificados.",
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

    if (!registrosMonitor.has(organizationId)) {
      const sbAdmin = await obtenerSupabaseAdminOpcional();
      const cache = await cargarDesdeCache(sbAdmin, organizationId);
      if (cache) registrosMonitor.set(organizationId, cache);
    }

    const registro = obtenerOCrearRegistro(organizationId);
    return responderJson(200, construirEstadoPublico(registro));
  }

  if (subruta === "config" || subruta === "run" || subruta === "registrar-cer") {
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

    if (subruta === "config") {
      const estado = await configurarMonitorCertificados({
        organizationId,
        habilitado: Boolean(body["habilitado"]),
        intervaloHoras: normalizarIntervaloCertificadosHoras(body["intervaloHoras"]),
        diasAnticipacion: Number(body["diasAnticipacion"] ?? 60),
        diasCriticos: Number(body["diasCriticos"] ?? 15),
      });
      return responderJson(200, estado);
    }

    if (subruta === "registrar-cer") {
      const legalEntityId =
        typeof body["legalEntityId"] === "string" ? body["legalEntityId"].trim() : "";
      const rfc = typeof body["rfc"] === "string" ? body["rfc"].trim().toUpperCase() : "";
      const empresaNombre =
        typeof body["empresaNombre"] === "string" ? body["empresaNombre"].trim() : rfc;
      const tipo =
        body["tipo"] === "csd" || body["tipo"] === "efirma" || body["tipo"] === "sello_sat"
          ? body["tipo"]
          : "csd";
      const nombreArchivo =
        typeof body["nombreArchivo"] === "string"
          ? body["nombreArchivo"].trim()
          : "certificado.cer";
      const base64 = typeof body["base64"] === "string" ? body["base64"] : undefined;
      const validToManual =
        typeof body["validToManual"] === "string" ? body["validToManual"] : undefined;
      const noCertificadoManual =
        typeof body["noCertificadoManual"] === "string" ? body["noCertificadoManual"] : undefined;

      if (!legalEntityId || !rfc) {
        return responderJson(400, {
          error: "Se requieren legalEntityId y rfc para registrar el certificado.",
        });
      }

      if (auth.sbUser) {
        const { data: ent } = await auth.sbUser
          .from("legal_entities")
          .select("id")
          .eq("organization_id", organizationId)
          .eq("id", legalEntityId)
          .maybeSingle();
        if (!ent) {
          return responderJson(403, {
            error: "La entidad legal no pertenece a la organización activa.",
          });
        }
      }

      try {
        const res = await registrarCertificadoPublicoCer({
          organizationId,
          legalEntityId,
          rfc,
          empresaNombre,
          tipo,
          nombreArchivo,
          base64,
          validToManual,
          noCertificadoManual,
          supabaseClient: auth.sbUser,
        });
        return responderJson(200, { ok: true, ...res });
      } catch (err) {
        return responderJson(422, {
          error:
            err instanceof Error
              ? err.message
              : "No se pudo leer o registrar la vigencia del certificado.",
        });
      }
    }

    const hoyIso = typeof body["hoyIso"] === "string" ? body["hoyIso"] : undefined;
    const estado = await ejecutarBarridoCertificados({
      organizationId,
      origen: "manual",
      hoyIso,
      supabaseClient: auth.sbUser,
    });
    return responderJson(200, estado);
  }

  return responderJson(404, { error: "Ruta de monitor de certificados no encontrada." });
}
