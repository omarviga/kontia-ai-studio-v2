/**
 * KONTIA — Expediente de evidencia por obligación fiscal
 * ---------------------------------------------------------------------------
 * Una obligación no se cumple cambiando un estado: necesita el archivo que la respalda. Este
 * servicio guarda cálculo, acuse, comprobante de pago, declaración u otro documento en un bucket
 * privado y conserva SHA-256, tamaño, tipo y autor.
 *
 * DECISIONES
 *  · Bucket privado + enlaces firmados de 1 hora. Un acuse contiene RFC, folio y datos fiscales.
 *  · La ruta codifica organización / entidad / obligación; la RLS de Storage exige membresía.
 *  · El hash permite detectar si alguien sustituyó el archivo. Si el mismo archivo se vuelve a
 *    subir para la misma obligación y tipo, se devuelve el existente (idempotente).
 *  · La migración 0107 puede no estar aplicada. En ese caso la UI debe explicar cómo habilitarla,
 *    no romper el tablero de obligaciones.
 */
import { getSupabase } from '@/kontia/lib/supabase';

export const TIPOS_EVIDENCIA_OBLIGACION = [
  'calculo',
  'acuse',
  'comprobante_pago',
  'declaracion',
  'otro',
] as const;

export type TipoEvidenciaObligacion = (typeof TIPOS_EVIDENCIA_OBLIGACION)[number];

export const ETIQUETAS_EVIDENCIA: Record<TipoEvidenciaObligacion, string> = {
  calculo: 'Cálculo / papel de trabajo',
  acuse: 'Acuse SAT',
  comprobante_pago: 'Comprobante de pago',
  declaracion: 'Declaración presentada',
  otro: 'Otro documento',
};

export interface ObligacionEvidencia {
  id: string;
  obligationId: string;
  organizationId: string;
  legalEntityId: string;
  kind: TipoEvidenciaObligacion;
  fileName: string;
  filePath: string;
  fileHash: string;
  mimeType: string;
  sizeBytes: number;
  note: string | null;
  uploadedBy: string;
  createdAt: string;
}

export const TAMANO_MAXIMO_EVIDENCIA = 10 * 1024 * 1024;

const MIME_PERMITIDOS = new Set([
  'application/pdf',
  'application/xml',
  'text/xml',
  'image/png',
  'image/jpeg',
  'image/webp',
]);

const EXTENSION_POR_MIME: Record<string, string> = {
  'application/pdf': 'pdf',
  'application/xml': 'xml',
  'text/xml': 'xml',
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
};

/** Error de instalación: la tabla o el bucket todavía no existen. */
export class EvidenciaNoDisponibleError extends Error {
  constructor(
    message = 'El expediente de archivos aún no está habilitado en esta instalación. Aplica la migración 0107.'
  ) {
    super(message);
    this.name = 'EvidenciaNoDisponibleError';
  }
}

export function esMigracionEvidenciaPendiente(error: unknown): boolean {
  if (error instanceof EvidenciaNoDisponibleError) return true;
  const e = error as {
    name?: string;
    code?: string;
    message?: string;
    details?: string;
    error?: string;
  } | null;
  if (e?.name === 'EvidenciaNoDisponibleError') return true;
  const texto = `${e?.code ?? ''} ${e?.message ?? ''} ${e?.details ?? ''} ${e?.error ?? ''}`;
  return /42P01|PGRST205|Bucket not found|bucket.*not found|Could not find the table.*tax_obligation_evidence|tax_obligation_evidence.*does not exist/i.test(
    texto
  );
}

type FilaEvidencia = {
  id: string;
  obligation_id: string;
  organization_id: string;
  legal_entity_id: string;
  kind: string;
  file_name: string;
  file_path: string;
  file_hash: string;
  mime_type: string;
  size_bytes: number | string;
  note: string | null;
  uploaded_by: string;
  created_at: string;
};

const COLUMNAS =
  'id, obligation_id, organization_id, legal_entity_id, kind, file_name, file_path, file_hash, mime_type, size_bytes, note, uploaded_by, created_at';

function mapear(fila: FilaEvidencia): ObligacionEvidencia {
  return {
    id: String(fila.id),
    obligationId: String(fila.obligation_id),
    organizationId: String(fila.organization_id),
    legalEntityId: String(fila.legal_entity_id),
    kind: fila.kind as TipoEvidenciaObligacion,
    fileName: String(fila.file_name),
    filePath: String(fila.file_path),
    fileHash: String(fila.file_hash),
    mimeType: String(fila.mime_type),
    sizeBytes: Number(fila.size_bytes),
    note: fila.note,
    uploadedBy: String(fila.uploaded_by),
    createdAt: String(fila.created_at),
  };
}

function lanzarSiFaltaInstalacion(error: { code?: string; message?: string; details?: string }): never {
  if (esMigracionEvidenciaPendiente(error)) throw new EvidenciaNoDisponibleError();
  throw new Error(`No se pudo acceder al expediente: ${error.message ?? 'error desconocido'}`);
}

export async function listarEvidenciasObligacion(
  obligationId: string
): Promise<ObligacionEvidencia[]> {
  const sb = getSupabase();
  const { data, error } = await sb
    .from('tax_obligation_evidence')
    .select(COLUMNAS)
    .eq('obligation_id', obligationId)
    .order('created_at', { ascending: false });
  if (error) lanzarSiFaltaInstalacion(error);
  return ((data ?? []) as FilaEvidencia[]).map(mapear);
}

export async function listarEvidenciasPeriodo(entrada: {
  organizationId: string;
  legalEntityId: string;
  obligationIds: string[];
}): Promise<ObligacionEvidencia[]> {
  if (entrada.obligationIds.length === 0) return [];
  const sb = getSupabase();
  const { data, error } = await sb
    .from('tax_obligation_evidence')
    .select(COLUMNAS)
    .eq('organization_id', entrada.organizationId)
    .eq('legal_entity_id', entrada.legalEntityId)
    .in('obligation_id', entrada.obligationIds)
    .order('created_at', { ascending: false });
  if (error) lanzarSiFaltaInstalacion(error);
  return ((data ?? []) as FilaEvidencia[]).map(mapear);
}

async function sha256Hex(archivo: File): Promise<string> {
  const bytes = await archivo.arrayBuffer();
  if (!globalThis.crypto?.subtle) {
    throw new Error('Este navegador no puede calcular SHA-256; usa un navegador actualizado.');
  }
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function inferirMime(archivo: File): string {
  if (archivo.type && MIME_PERMITIDOS.has(archivo.type)) return archivo.type;
  const ext = archivo.name.split('.').pop()?.toLowerCase();
  if (ext === 'pdf') return 'application/pdf';
  if (ext === 'xml') return 'application/xml';
  if (ext === 'png') return 'image/png';
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
  if (ext === 'webp') return 'image/webp';
  return archivo.type || 'application/octet-stream';
}

function nombreSeguro(nombre: string): string {
  const limpio = nombre
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return limpio || 'evidencia';
}

async function validarArchivo(archivo: File, mime: string): Promise<void> {
  if (!archivo.name.trim()) throw new Error('El archivo no tiene nombre.');
  if (archivo.size <= 0) throw new Error('El archivo está vacío.');
  if (archivo.size > TAMANO_MAXIMO_EVIDENCIA) {
    throw new Error('El archivo supera el límite de 10 MB.');
  }
  if (!MIME_PERMITIDOS.has(mime)) {
    throw new Error('Formato no permitido. Usa PDF, XML, PNG, JPG o WEBP.');
  }
  if (mime === 'application/pdf') {
    const cabecera = await archivo.slice(0, 5).text();
    if (cabecera !== '%PDF-') throw new Error('El archivo no parece un PDF válido.');
  }
  if (mime === 'application/xml' || mime === 'text/xml') {
    const texto = await archivo.slice(0, 8192).text();
    if (/<!DOCTYPE|<!ENTITY/i.test(texto)) {
      throw new Error('El XML contiene DTD/entidades externas; por seguridad no se acepta.');
    }
    if (!/^\s*</.test(texto)) throw new Error('El archivo no parece un XML válido.');
  }
}

export async function subirEvidenciaObligacion(entrada: {
  obligationId: string;
  kind: TipoEvidenciaObligacion;
  archivo: File;
  note?: string;
}): Promise<ObligacionEvidencia> {
  if (!TIPOS_EVIDENCIA_OBLIGACION.includes(entrada.kind)) {
    throw new Error('Tipo de evidencia no válido.');
  }
  const sb = getSupabase();
  const { data: obligacion, error: errObligacion } = await sb
    .from('tax_obligations')
    .select('id, organization_id, legal_entity_id')
    .eq('id', entrada.obligationId)
    .maybeSingle();
  if (errObligacion) throw new Error(`No se pudo leer la obligación: ${errObligacion.message}`);
  if (!obligacion) throw new Error('La obligación no existe o no pertenece a la empresa activa.');

  const mime = inferirMime(entrada.archivo);
  await validarArchivo(entrada.archivo, mime);
  const hash = await sha256Hex(entrada.archivo);

  // Idempotencia: mismo archivo, misma obligación, mismo tipo → ya está en el expediente.
  const { data: existente, error: errExistente } = await sb
    .from('tax_obligation_evidence')
    .select(COLUMNAS)
    .eq('obligation_id', entrada.obligationId)
    .eq('file_hash', hash)
    .eq('kind', entrada.kind)
    .maybeSingle();
  if (errExistente) lanzarSiFaltaInstalacion(errExistente);
  if (existente) return mapear(existente as FilaEvidencia);

  const { data: usuario, error: errUsuario } = await sb.auth.getUser();
  if (errUsuario || !usuario.user) throw new Error('Sesión no disponible para registrar la evidencia.');

  const org = String(obligacion.organization_id);
  const entidad = String(obligacion.legal_entity_id);
  const ext = EXTENSION_POR_MIME[mime] ?? 'bin';
  const archivoPath = `${org}/${entidad}/${entrada.obligationId}/${entrada.kind}-${Date.now()}-${hash.slice(0, 12)}-${nombreSeguro(entrada.archivo.name)}.${ext}`;

  const { error: errSubida } = await sb.storage
    .from('tax-evidence')
    .upload(archivoPath, entrada.archivo, { contentType: mime, upsert: false });
  if (errSubida) {
    if (esMigracionEvidenciaPendiente(errSubida)) throw new EvidenciaNoDisponibleError();
    throw new Error(`No se pudo subir el archivo: ${errSubida.message}`);
  }

  const { data, error: errInsert } = await sb
    .from('tax_obligation_evidence')
    .insert({
      obligation_id: entrada.obligationId,
      organization_id: org,
      legal_entity_id: entidad,
      kind: entrada.kind,
      file_name: entrada.archivo.name,
      file_path: archivoPath,
      file_hash: hash,
      mime_type: mime,
      size_bytes: entrada.archivo.size,
      note: entrada.note?.trim() || null,
      uploaded_by: usuario.user.id,
    })
    .select(COLUMNAS)
    .single();

  if (errInsert) {
    // Si otra pestaña insertó el mismo archivo, devolvemos el existente; si no, limpiamos el objeto.
    const { data: carrera } = await sb
      .from('tax_obligation_evidence')
      .select(COLUMNAS)
      .eq('obligation_id', entrada.obligationId)
      .eq('file_hash', hash)
      .eq('kind', entrada.kind)
      .maybeSingle();
    if (carrera) return mapear(carrera as FilaEvidencia);
    await sb.storage.from('tax-evidence').remove([archivoPath]);
    lanzarSiFaltaInstalacion(errInsert);
  }
  return mapear(data as FilaEvidencia);
}

export async function urlFirmadaEvidencia(evidencia: ObligacionEvidencia): Promise<string> {
  const sb = getSupabase();
  const { data, error } = await sb.storage
    .from('tax-evidence')
    .createSignedUrl(evidencia.filePath, 3600);
  if (error || !data?.signedUrl) {
    throw new Error(`No se pudo abrir el archivo: ${error?.message ?? 'sin URL firmada'}`);
  }
  return data.signedUrl;
}

export async function eliminarEvidenciaObligacion(evidencia: ObligacionEvidencia): Promise<void> {
  const sb = getSupabase();
  const { error } = await sb.from('tax_obligation_evidence').delete().eq('id', evidencia.id);
  if (error) lanzarSiFaltaInstalacion(error);
  // El objeto se elimina después de la fila; si falla, queda un huérfano invisible para la UI.
  await sb.storage.from('tax-evidence').remove([evidencia.filePath]);
}
