// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
import { getSupabase } from '@/kontia/lib/supabase';
import { generarUuid } from '@/kontia/lib/uuid';

export type EstadoExpediente = 'abierto' | 'en_proceso' | 'corregido' | 'descartado';
export type PrioridadExpediente = 'alta' | 'media' | 'baja';

export interface ExpedienteCorreccion {
  id: string;
  organizationId: string;
  legalEntityId: string;
  cfdiDocumentId: string;
  estado: EstadoExpediente;
  prioridad: PrioridadExpediente;
  responsableUserId: string | null;
  responsableNombre: string | null;
  fechaCompromiso: string | null;
  nota: string;
  creadoEn: string;
  actualizadoEn: string;
  cerradoEn: string | null;
}

export interface EventoExpediente {
  id: string;
  tipo: string;
  detalle: string;
  creadoEn: string;
  creadoPor: string;
}

export interface ExpedienteResumen extends ExpedienteCorreccion {
  uuid: string;
  receptor: string | null;
  total: number;
  fechaCfdi: string;
  metodoPago: string | null;
  formaPago: string | null;
  entidadRfc: string;
  entidadNombre: string;
}

export interface MiembroExpediente {
  userId: string;
  fullName: string;
}

export interface EvidenciaExpediente {
  id: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  storagePath: string;
  tipoEvidencia: string;
  creadoEn: string;
}

function mapExpediente(row: Record<string, unknown>): ExpedienteCorreccion {
  return {
    id: String(row.id),
    organizationId: String(row.organization_id),
    legalEntityId: String(row.legal_entity_id),
    cfdiDocumentId: String(row.cfdi_document_id),
    estado: String(row.estado) as EstadoExpediente,
    prioridad: String(row.prioridad) as PrioridadExpediente,
    responsableUserId: row.responsable_user_id ? String(row.responsable_user_id) : null,
    responsableNombre: null,
    fechaCompromiso: row.fecha_compromiso ? String(row.fecha_compromiso) : null,
    nota: String(row.nota ?? ''),
    creadoEn: String(row.creado_en ?? ''),
    actualizadoEn: String(row.actualizado_en ?? ''),
    cerradoEn: row.cerrado_en ? String(row.cerrado_en) : null,
  };
}

/** Expediente más reciente del CFDI: abierto si existe, o el último cerrado. */
export async function cargarExpediente(cfdiId: string): Promise<ExpedienteCorreccion | null> {
  const { data, error } = await getSupabase()
    .from('cfdi_correccion_expedientes')
    .select('*')
    .eq('cfdi_document_id', cfdiId)
    .order('creado_en', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error('Leyendo el expediente: ' + error.message);
  return data ? mapExpediente(data as Record<string, unknown>) : null;
}

export async function listarEventos(expedienteId: string): Promise<EventoExpediente[]> {
  const { data, error } = await getSupabase()
    .from('cfdi_correccion_eventos')
    .select('id, tipo, detalle, creado_en, creado_por')
    .eq('expediente_id', expedienteId)
    .order('creado_en', { ascending: false });
  if (error) throw new Error('Leyendo la bitácora: ' + error.message);
  return (data ?? []).map((e) => ({
    id: String(e.id),
    tipo: String(e.tipo),
    detalle: String(e.detalle),
    creadoEn: String(e.creado_en ?? ''),
    creadoPor: String(e.creado_por ?? ''),
  }));
}

export async function listarEvidencias(expedienteId: string): Promise<EvidenciaExpediente[]> {
  const { data, error } = await getSupabase()
    .from('cfdi_correccion_evidencias')
    .select('id, file_name, mime_type, size_bytes, sha256, storage_path, tipo_evidencia, creado_en')
    .eq('expediente_id', expedienteId)
    .order('creado_en', { ascending: false });
  if (error) throw new Error('Leyendo la evidencia: ' + error.message);
  return (data ?? []).map((e) => ({
    id: String(e.id),
    fileName: String(e.file_name),
    mimeType: String(e.mime_type),
    sizeBytes: Number(e.size_bytes ?? 0),
    sha256: String(e.sha256 ?? ''),
    storagePath: String(e.storage_path ?? ''),
    tipoEvidencia: String(e.tipo_evidencia ?? 'otro'),
    creadoEn: String(e.creado_en ?? ''),
  }));
}

export async function crearExpediente(entrada: {
  cfdiId: string;
  organizationId: string;
  legalEntityId: string;
  prioridad?: PrioridadExpediente;
  fechaCompromiso?: string | null;
  nota?: string;
}): Promise<ExpedienteCorreccion> {
  const sb = getSupabase();
  const { data: auth } = await sb.auth.getUser();
  if (!auth.user) throw new Error('La sesión expiró.');
  const { data, error } = await sb
    .from('cfdi_correccion_expedientes')
    .insert({
      cfdi_document_id: entrada.cfdiId,
      organization_id: entrada.organizationId,
      legal_entity_id: entrada.legalEntityId,
      prioridad: entrada.prioridad ?? 'media',
      fecha_compromiso: entrada.fechaCompromiso || null,
      nota: (entrada.nota ?? '').trim(),
      creado_por: auth.user.id,
      responsable_user_id: auth.user.id,
    })
    .select('*')
    .single();
  if (error) {
    if (error.code === '23505') {
      const existente = await cargarExpediente(entrada.cfdiId);
      if (existente) return existente;
    }
    throw new Error('Creando el expediente: ' + error.message);
  }
  return mapExpediente(data as Record<string, unknown>);
}

export async function actualizarExpediente(
  id: string,
  cambios: Partial<Pick<ExpedienteCorreccion, 'estado' | 'prioridad' | 'fechaCompromiso' | 'nota' | 'responsableUserId'>>
): Promise<ExpedienteCorreccion> {
  const payload: Record<string, unknown> = {};
  if (cambios.estado !== undefined) payload.estado = cambios.estado;
  if (cambios.prioridad !== undefined) payload.prioridad = cambios.prioridad;
  if (cambios.fechaCompromiso !== undefined) payload.fecha_compromiso = cambios.fechaCompromiso || null;
  if (cambios.nota !== undefined) payload.nota = cambios.nota.trim();
  if (cambios.responsableUserId !== undefined) payload.responsable_user_id = cambios.responsableUserId || null;
  const { data, error } = await getSupabase()
    .from('cfdi_correccion_expedientes')
    .update(payload)
    .eq('id', id)
    .select('*')
    .single();
  if (error) throw new Error('Actualizando el expediente: ' + error.message);
  return mapExpediente(data as Record<string, unknown>);
}

export async function agregarNota(id: string, nota: string): Promise<ExpedienteCorreccion> {
  return actualizarExpediente(id, { nota });
}

const MIME_PERMITIDOS = ['application/pdf', 'application/xml', 'text/xml', 'image/png', 'image/jpeg'];
const MAX_BYTES = 10 * 1024 * 1024;

function nombreSeguro(nombre: string): string {
  return nombre.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9._-]/g, '_').slice(-120);
}

async function sha256Hex(file: File): Promise<string> {
  const buffer = await file.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function subirEvidencia(expediente: ExpedienteCorreccion, file: File, tipoEvidencia: string = 'otro'): Promise<EvidenciaExpediente> {
  if (!MIME_PERMITIDOS.includes(file.type)) throw new Error('La evidencia debe ser PDF, XML, PNG o JPG.');
  if (file.size <= 0 || file.size > MAX_BYTES) throw new Error('La evidencia debe pesar entre 1 byte y 10 MB.');
  const sb = getSupabase();
  const { data: auth } = await sb.auth.getUser();
  if (!auth.user) throw new Error('La sesión expiró.');
  const hash = await sha256Hex(file);
  const path = expediente.organizationId + '/' + expediente.legalEntityId + '/' + expediente.cfdiDocumentId + '/' + generarUuid() + '-' + nombreSeguro(file.name);
  const { error: uploadError } = await sb.storage.from('cfdi-correction-evidence').upload(path, file, { contentType: file.type, upsert: false });
  if (uploadError) throw new Error('Subiendo la evidencia: ' + uploadError.message);
  const { data, error } = await sb.from('cfdi_correccion_evidencias').insert({
    expediente_id: expediente.id,
    organization_id: expediente.organizationId,
    legal_entity_id: expediente.legalEntityId,
    cfdi_document_id: expediente.cfdiDocumentId,
    storage_path: path,
    file_name: file.name.slice(0, 200),
    mime_type: file.type,
    size_bytes: file.size,
    sha256: hash,
    tipo_evidencia: tipoEvidencia,
    creado_por: auth.user.id,
  }).select('id, file_name, mime_type, size_bytes, sha256, storage_path, tipo_evidencia, creado_en').single();
  if (error) {
    await sb.storage.from('cfdi-correction-evidence').remove([path]);
    throw new Error('Registrando la evidencia: ' + error.message);
  }
  return {
    id: String(data.id),
    fileName: String(data.file_name),
    mimeType: String(data.mime_type),
    sizeBytes: Number(data.size_bytes ?? 0),
    sha256: String(data.sha256),
    storagePath: String(data.storage_path),
    tipoEvidencia: String(data.tipo_evidencia ?? 'otro'),
    creadoEn: String(data.creado_en ?? ''),
  };
}

export async function urlEvidencia(storagePath: string): Promise<string> {
  const { data, error } = await getSupabase().storage.from('cfdi-correction-evidence').createSignedUrl(storagePath, 300);
  if (error || !data?.signedUrl) throw new Error('No se pudo generar el enlace privado.');
  return data.signedUrl;
}

export async function miembrosExpediente(entityId: string): Promise<MiembroExpediente[]> {
  const { data, error } = await getSupabase().rpc('cfdi_expediente_members', { p_entity: entityId });
  if (error) return [];
  return (data ?? []).map((m: { user_id: string; full_name: string }) => ({ userId: String(m.user_id), fullName: String(m.full_name) }));
}

/** Crea expedientes para varios CFDI; omite los que ya tienen uno vigente. */
export async function crearExpedientesMasivos(entrada: {
  organizationId: string;
  legalEntityId: string;
  cfdiIds: string[];
  prioridad?: PrioridadExpediente;
}): Promise<{ creados: number; existentes: number }> {
  const ids = [...new Set(entrada.cfdiIds.filter(Boolean))];
  if (ids.length === 0) return { creados: 0, existentes: 0 };
  const sb = getSupabase();
  const { data: auth } = await sb.auth.getUser();
  if (!auth.user) throw new Error('La sesión expiró.');
  const { data: actuales, error: errorActuales } = await sb
    .from('cfdi_correccion_expedientes')
    .select('cfdi_document_id')
    .in('cfdi_document_id', ids)
    .in('estado', ['abierto', 'en_proceso']);
  if (errorActuales) throw new Error('Revisando expedientes existentes: ' + errorActuales.message);
  const existentes = new Set((actuales ?? []).map((e) => String(e.cfdi_document_id)));
  const faltantes = ids.filter((id) => !existentes.has(id));
  let creados = 0;
  for (let i = 0; i < faltantes.length; i += 100) {
    const lote = faltantes.slice(i, i + 100);
    const { error } = await sb.from('cfdi_correccion_expedientes').insert(lote.map((cfdiId) => ({
      organization_id: entrada.organizationId,
      legal_entity_id: entrada.legalEntityId,
      cfdi_document_id: cfdiId,
      prioridad: entrada.prioridad ?? 'alta',
      creado_por: auth.user!.id,
      responsable_user_id: auth.user!.id,
    })));
    if (error) throw new Error('Creando expedientes: ' + error.message);
    creados += lote.length;
  }
  return { creados, existentes: existentes.size };
}

export async function listarResponsablesExpedientes(organizationId: string): Promise<Array<{ userId: string; fullName: string }>> {
  const { data, error } = await getSupabase().rpc('cfdi_expediente_responsables', { p_organization_id: organizationId });
  if (error) return [];
  return (data ?? []).map((m: { user_id: string; full_name: string }) => ({ userId: String(m.user_id), fullName: String(m.full_name) }));
}

/** Bandeja de expedientes abiertos/en proceso. */
async function listarExpedientesPorEstado(
  organizationId: string,
  entityId: string | null | undefined,
  estados: EstadoExpediente[],
): Promise<ExpedienteResumen[]> {
  const sb = getSupabase();
  let consulta = sb
    .from('cfdi_correccion_expedientes')
    .select('*')
    .eq('organization_id', organizationId)
    .in('estado', estados)
    .order('fecha_compromiso', { ascending: true, nullsFirst: false })
    .limit(500);
  if (entityId) consulta = consulta.eq('legal_entity_id', entityId);
  const { data: expedientes, error } = await consulta;
  if (error) throw new Error('Leyendo la bandeja: ' + error.message);
  if (!expedientes?.length) return [];
  const cfdiIds = [...new Set(expedientes.map((e) => String(e.cfdi_document_id)))];
  const entityIds = [...new Set(expedientes.map((e) => String(e.legal_entity_id)))];
  const [{ data: cfdis }, { data: entidades }, { data: responsables }] = await Promise.all([
    sb.from('cfdi_documents').select('id, uuid, receiver_name, total_amount, issue_date, payment_method, payment_form').in('id', cfdiIds),
    sb.from('legal_entities').select('id, rfc, legal_name').in('id', entityIds),
    sb.rpc('cfdi_expediente_responsables', { p_organization_id: organizationId }),
  ]);
  const porCfdi = new Map((cfdis ?? []).map((c) => [String(c.id), c]));
  const porEntidad = new Map((entidades ?? []).map((e) => [String(e.id), e]));
  const nombreResponsable = new Map((responsables ?? []).map((m: { user_id: string; full_name: string }) => [String(m.user_id), String(m.full_name)]));
  return expedientes.map((e) => {
    const c = porCfdi.get(String(e.cfdi_document_id));
    const ent = porEntidad.get(String(e.legal_entity_id));
    return {
      ...mapExpediente(e as Record<string, unknown>),
      uuid: String(c?.uuid ?? ''),
      receptor: c?.receiver_name ? String(c.receiver_name) : null,
      total: Number(c?.total_amount ?? 0),
      fechaCfdi: String(c?.issue_date ?? '').slice(0, 10),
      metodoPago: c?.payment_method ? String(c.payment_method) : null,
      formaPago: c?.payment_form ? String(c.payment_form) : null,
      entidadRfc: String(ent?.rfc ?? ''),
      entidadNombre: String(ent?.legal_name ?? ''),
    };
  });
}

export async function listarExpedientesAbiertos(organizationId: string, entityId?: string | null): Promise<ExpedienteResumen[]> {
  return listarExpedientesPorEstado(organizationId, entityId, ['abierto', 'en_proceso']);
}

export async function listarExpedientesCerrados(organizationId: string, entityId?: string | null): Promise<ExpedienteResumen[]> {
  return listarExpedientesPorEstado(organizationId, entityId, ['corregido', 'descartado']);
}

/** Agrupación para la cartera de riesgo por cliente. */
export function agruparExpedientesPorEntidad(rows: ExpedienteResumen[], hoy: string) {
  const grupos = new Map<string, { rfc: string; nombre: string; total: number; monto: number; vencidos: number; corregidos: number }>();
  for (const r of rows) {
    const key = r.entidadRfc || r.entidadNombre || 'sin-entidad';
    const actual = grupos.get(key) ?? { rfc: r.entidadRfc, nombre: r.entidadNombre, total: 0, monto: 0, vencidos: 0, corregidos: 0 };
    actual.total++;
    if (Number.isFinite(r.total)) actual.monto += r.total;
    if (estadoPlazo(r.fechaCompromiso, hoy) === 'vencido') actual.vencidos++;
    if (r.estado === 'corregido') actual.corregidos++;
    grupos.set(key, actual);
  }
  return [...grupos.values()].sort((a, b) => b.vencidos - a.vencidos || b.monto - a.monto);
}

/** Métricas de la bandeja, sin convertir el importe observado en deuda. */
export function resumirExpedientes(rows: ExpedienteResumen[], hoy: string) {
  const vencidos = rows.filter((r) => estadoPlazo(r.fechaCompromiso, hoy) === 'vencido').length;
  const proximos = rows.filter((r) => ['hoy', 'proximo'].includes(estadoPlazo(r.fechaCompromiso, hoy))).length;
  const alta = rows.filter((r) => r.prioridad === 'alta').length;
  const monto = rows.reduce((sum, r) => sum + (Number.isFinite(r.total) ? r.total : 0), 0);
  return { total: rows.length, vencidos, proximos, alta, monto };
}

/** Estado del plazo, sin inventar fechas. */
export function estadoPlazo(fechaCompromiso: string | null, hoy: string): 'sin_plazo' | 'vencido' | 'hoy' | 'proximo' | 'futuro' {
  if (!fechaCompromiso || !/^\d{4}-\d{2}-\d{2}$/.test(fechaCompromiso)) return 'sin_plazo';
  if (fechaCompromiso < hoy) return 'vencido';
  if (fechaCompromiso === hoy) return 'hoy';
  const dias = Math.round((new Date(fechaCompromiso + 'T00:00:00').getTime() - new Date(hoy + 'T00:00:00').getTime()) / 86400000);
  return dias <= 7 ? 'proximo' : 'futuro';
}
