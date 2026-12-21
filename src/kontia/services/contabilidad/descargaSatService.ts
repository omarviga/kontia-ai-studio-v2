/**
 * KONTIA — Descarga de CFDI del SAT por período y seguimiento de progreso
 * ---------------------------------------------------------------------------
 * El plan define el HORIZONTE (desde cuándo hay historia); el contador elige el PERÍODO a descargar
 * dentro de ese horizonte. Default incremental: desde la última descarga exitosa hasta hoy.
 * También consulta `sat_initial_download_requests` para mostrar el progreso en vivo.
 */
import { getSupabase } from '@/kontia/lib/supabase';

export interface HorizonteDescarga {
  desde: string; // YYYY-MM-DD (límite del plan)
  hasta: string; // hoy
  planNombre: string;
}

export interface ResultadoDescarga {
  desde: string;
  hasta: string;
  requests: Array<{ id: string; direction: string; status: string }>;
}

export type EstadoSolicitudSat =
  | 'awaiting_worker'
  | 'awaiting_captcha'
  | 'running'
  | 'completed'
  | 'failed'
  | 'sat_portal_changed';

export interface SolicitudDescargaSat {
  id: string;
  direction: 'issued' | 'received';
  dateFrom: string;
  dateTo: string;
  status: EstadoSolicitudSat;
  planCode: string;
  createdAt: string;
}

export interface ResumenProgresoDescarga {
  total: number;
  completadas: number;
  enCola: number;
  descargando: number;
  esperandoCaptcha: number;
  conError: number;
  activas: number;
  porcentaje: number;
  estadoGeneral: 'sin_solicitudes' | 'esperando_captcha' | 'en_proceso' | 'completada' | 'con_errores';
  mensajeResumen: string;
}

export const ETIQUETA_ESTADO_SAT: Record<
  EstadoSolicitudSat,
  { etiqueta: string; tono: 'neutral' | 'info' | 'warning' | 'success' | 'danger' }
> = {
  awaiting_worker: { etiqueta: 'En cola del worker', tono: 'info' },
  awaiting_captcha: { etiqueta: 'Esperando captcha CIEC', tono: 'warning' },
  running: { etiqueta: 'Descargando del SAT…', tono: 'info' },
  completed: { etiqueta: 'Completada', tono: 'success' },
  failed: { etiqueta: 'Error al descargar', tono: 'danger' },
  sat_portal_changed: { etiqueta: 'Requiere atención SAT', tono: 'danger' },
};

/** Horizonte de historia permitido por el plan del contrato. */
export async function cargarHorizonte(organizationId: string): Promise<HorizonteDescarga> {
  const sb = getSupabase();
  const { data, error } = await sb.rpc('sat_download_window', { p_org: organizationId });
  if (error) throw new Error(`No se pudo leer el horizonte del plan: ${error.message}`);
  const w = (data ?? {}) as Record<string, unknown>;
  if (w['configured'] !== true) {
    throw new Error('El contrato no tiene un plan de descarga configurado.');
  }
  return {
    desde: String(w['date_from']),
    hasta: String(w['date_to']),
    planNombre: String(w['plan_name'] ?? w['plan_code'] ?? 'Plan'),
  };
}

/** Última fecha descargada con éxito (para el default incremental). */
export async function cargarUltimaDescarga(organizationId: string, legalEntityId: string): Promise<string | null> {
  const sb = getSupabase();
  const { data, error } = await sb.rpc('sat_ultima_descarga', { p_org: organizationId, p_entity: legalEntityId });
  if (error) return null;
  return data === null ? null : String(data);
}

/** Lista las solicitudes recientes de descarga SAT con su período y estado actual. */
export async function listarDescargasSat(
  organizationId: string,
  legalEntityId: string,
  limite = 10,
): Promise<SolicitudDescargaSat[]> {
  const sb = getSupabase();
  const { data, error } = await sb
    .from('sat_initial_download_requests')
    .select('id,direction,date_from,date_to,status,plan_code,created_at')
    .eq('organization_id', organizationId)
    .eq('legal_entity_id', legalEntityId)
    .order('created_at', { ascending: false })
    .limit(limite);
  if (error) throw new Error(`No se pudo consultar el progreso SAT: ${error.message}`);
  return (data ?? []).map((r) => ({
    id: String(r.id),
    direction: String(r.direction) === 'issued' ? 'issued' : 'received',
    dateFrom: String(r.date_from),
    dateTo: String(r.date_to),
    status: String(r.status) as EstadoSolicitudSat,
    planCode: String(r.plan_code ?? ''),
    createdAt: String(r.created_at),
  }));
}

/** Calcula el resumen de progreso sobre un conjunto de solicitudes recientes. */
export function resumirProgresoDescarga(solicitudes: SolicitudDescargaSat[]): ResumenProgresoDescarga {
  if (solicitudes.length === 0) {
    return {
      total: 0,
      completadas: 0,
      enCola: 0,
      descargando: 0,
      esperandoCaptcha: 0,
      conError: 0,
      activas: 0,
      porcentaje: 0,
      estadoGeneral: 'sin_solicitudes',
      mensajeResumen: 'Sin descargas SAT registradas aún.',
    };
  }

  let completadas = 0;
  let enCola = 0;
  let descargando = 0;
  let esperandoCaptcha = 0;
  let conError = 0;

  for (const s of solicitudes) {
    if (s.status === 'completed') completadas++;
    else if (s.status === 'awaiting_worker') enCola++;
    else if (s.status === 'running') descargando++;
    else if (s.status === 'awaiting_captcha') esperandoCaptcha++;
    else conError++;
  }

  const total = solicitudes.length;
  const activas = enCola + descargando + esperandoCaptcha;
  // Avance ponderado: running cuenta 50% para que la barra muestre movimiento real
  const pesoAvance = completadas + descargando * 0.5 + enCola * 0.15;
  const porcentaje = Math.min(100, Math.round((pesoAvance / total) * 100));

  let estadoGeneral: ResumenProgresoDescarga['estadoGeneral'] = 'completada';
  let mensajeResumen = `${completadas} de ${total} solicitud(es) completada(s).`;

  if (esperandoCaptcha > 0 && activas === esperandoCaptcha) {
    estadoGeneral = 'esperando_captcha';
    mensajeResumen = `${esperandoCaptcha} solicitud(es) requieren resolver el captcha CIEC.`;
  } else if (activas > 0) {
    estadoGeneral = 'en_proceso';
    mensajeResumen = `${descargando > 0 ? 'Descargando del SAT' : 'En cola del worker'} (${completadas}/${total} listas).`;
  } else if (conError > 0) {
    estadoGeneral = 'con_errores';
    mensajeResumen = `${completadas} completada(s) y ${conError} con error o atención requerida.`;
  }

  return {
    total,
    completadas,
    enCola,
    descargando,
    esperandoCaptcha,
    conError,
    activas,
    porcentaje,
    estadoGeneral,
    mensajeResumen,
  };
}

/** Solicita la descarga de un período (validado contra el horizonte del plan). */
export async function prepararDescarga(opts: {
  organizationId: string;
  legalEntityId: string;
  credentialId: string;
  desde: string;
  hasta: string;
}): Promise<ResultadoDescarga> {
  const sb = getSupabase();
  const { data, error } = await sb.rpc('preparar_descarga', {
    p_org: opts.organizationId,
    p_entity: opts.legalEntityId,
    p_credential: opts.credentialId,
    p_desde: opts.desde,
    p_hasta: opts.hasta,
    p_direccion: null,
  });
  if (error) throw new Error(error.message);
  const r = (data ?? {}) as Record<string, unknown>;
  return {
    desde: String(r['desde'] ?? opts.desde),
    hasta: String(r['hasta'] ?? opts.hasta),
    requests: Array.isArray(r['requests']) ? (r['requests'] as ResultadoDescarga['requests']) : [],
  };
}

/** Período sugerido "lo nuevo": desde el día siguiente a la última descarga (o el horizonte). */
export function periodoIncremental(horizonte: HorizonteDescarga, ultimaDescarga: string | null): { desde: string; hasta: string } {
  if (!ultimaDescarga) return { desde: horizonte.desde, hasta: horizonte.hasta };
  const siguiente = new Date(`${ultimaDescarga}T00:00:00Z`);
  siguiente.setUTCDate(siguiente.getUTCDate() + 1);
  const desde = siguiente.toISOString().slice(0, 10);
  return { desde: desde > horizonte.hasta ? horizonte.hasta : desde, hasta: horizonte.hasta };
}
