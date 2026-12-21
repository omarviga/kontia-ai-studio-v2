/**
 * KONTIA — Documentos de ayuda para ventas (Fase 1 del CRM del panel)
 * ---------------------------------------------------------------------------
 * Formatos admitidos: PDF, DOCX, PPTX, PNG/JPG/WEBP (máx. 25 MB) y enlaces
 * https. PDF e imágenes se previsualizan con URL firmada (5 min); DOCX/PPTX
 * se descargan (sin visor externo, para no filtrar el archivo a terceros).
 * El bucket `sales-docs` es privado; solo `admin_es_kontia()` accede.
 */
import { getSupabase } from '@/kontia/lib/supabase';
import { generarUuid } from '@/kontia/lib/uuid';

export const CATEGORIAS_DOCUMENTO = [
  'ficha_producto',
  'argumentario',
  'propuesta',
  'caso_exito',
  'faq',
  'precios',
  'otro',
] as const;
export type CategoriaDocumento = (typeof CATEGORIAS_DOCUMENTO)[number];
export const CATEGORIA_LABEL: Record<CategoriaDocumento, string> = {
  ficha_producto: 'Ficha de producto',
  argumentario: 'Argumentario',
  propuesta: 'Propuesta',
  caso_exito: 'Caso de éxito',
  faq: 'Preguntas frecuentes',
  precios: 'Precios',
  otro: 'Otro',
};

export const MAX_FILE_BYTES = 25 * 1024 * 1024;
export const BUCKET_DOCUMENTOS = 'sales-docs';

const MIME_POR_EXTENSION: Record<string, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
};
export const EXTENSIONES_ADMITIDAS = Object.keys(MIME_POR_EXTENSION);

export interface VersionDocumento {
  id: string;
  documentId: string;
  version: number;
  filePath: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  changeNote: string | null;
  createdAt: string;
}
export interface DocumentoVentas {
  id: string;
  title: string;
  description: string | null;
  category: CategoriaDocumento;
  tags: string[];
  kind: 'file' | 'link';
  externalUrl: string | null;
  currentVersion: number;
  status: 'active' | 'archived';
  createdAt: string;
  updatedAt: string;
  versiones: VersionDocumento[];
}
export type DocumentoConVersionActual = DocumentoVentas & { versionActual: VersionDocumento | null };

/** Valida extensión/MIME y tamaño. Devuelve el MIME canónico o lanza error claro. */
export function validarArchivo(input: { name: string; type?: string; size: number }): { mimeType: string; extension: string } {
  const extension = input.name.split('.').pop()?.toLowerCase() ?? '';
  const mimeType = MIME_POR_EXTENSION[extension];
  if (!mimeType) {
    throw new Error(`Formato no admitido (.${extension || 'sin extensión'}). Admitidos: ${EXTENSIONES_ADMITIDAS.join(', ')} y enlaces https.`);
  }
  if (input.type && input.type !== mimeType && !input.type.startsWith('image/')) {
    throw new Error(`El tipo del archivo (${input.type}) no coincide con su extensión (.${extension}).`);
  }
  if (!Number.isFinite(input.size) || input.size <= 0) throw new Error('El archivo está vacío.');
  if (input.size > MAX_FILE_BYTES) throw new Error(`El archivo supera el máximo de ${Math.round(MAX_FILE_BYTES / 1024 / 1024)} MB.`);
  return { mimeType, extension };
}

export function validarEnlace(url: string): string {
  let parsed: URL;
  try { parsed = new URL(url.trim()); } catch { throw new Error('El enlace no es una URL válida.'); }
  if (parsed.protocol !== 'https:') throw new Error('Solo se admiten enlaces https.');
  return parsed.toString();
}

/** PDF e imágenes se pueden previsualizar; DOCX/PPTX solo se descargan. */
export function esPrevisualizable(mimeType: string | null | undefined): boolean {
  return mimeType === 'application/pdf' || String(mimeType ?? '').startsWith('image/');
}

export function parseTags(texto: string): string[] {
  return [...new Set(texto.split(',').map((t) => t.trim().toLowerCase()).filter(Boolean))].slice(0, 12);
}

export function formatearTamano(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

export function filtrarDocumentos(
  docs: DocumentoConVersionActual[],
  filtro: { busqueda?: string; categoria?: string; tag?: string; incluirArchivados?: boolean }
): DocumentoConVersionActual[] {
  const q = (filtro.busqueda ?? '').trim().toLowerCase();
  return docs.filter((d) => {
    if (!filtro.incluirArchivados && d.status === 'archived') return false;
    if (filtro.categoria && filtro.categoria !== 'all' && d.category !== filtro.categoria) return false;
    if (filtro.tag && !d.tags.includes(filtro.tag.toLowerCase())) return false;
    if (!q) return true;
    return [d.title, d.description ?? '', CATEGORIA_LABEL[d.category], ...d.tags]
      .join(' ').toLowerCase().includes(q);
  });
}

export function siguienteVersion(actual: number): number {
  return Math.max(0, Math.floor(actual)) + 1;
}

function rutaArchivo(documentId: string, version: number, fileName: string): string {
  const seguro = fileName.replace(/[^\w.\-]+/g, '_').slice(-80);
  return `${documentId}/v${version}-${seguro}`;
}

// ---------------------------------------------------------------------------
// Persistencia (Supabase)
// ---------------------------------------------------------------------------
const mapVersion = (r: any): VersionDocumento => ({
  id: String(r.id), documentId: String(r.document_id), version: Number(r.version),
  filePath: String(r.file_path), fileName: String(r.file_name), mimeType: String(r.mime_type),
  sizeBytes: Number(r.size_bytes), changeNote: r.change_note ?? null, createdAt: String(r.created_at),
});
const mapDocumento = (r: any, versiones: VersionDocumento[]): DocumentoConVersionActual => {
  const ordenadas = [...versiones].sort((a, b) => b.version - a.version);
  return {
    id: String(r.id), title: String(r.title), description: r.description ?? null,
    category: String(r.category) as CategoriaDocumento, tags: Array.isArray(r.tags) ? r.tags.map(String) : [],
    kind: String(r.kind) as 'file' | 'link', externalUrl: r.external_url ?? null,
    currentVersion: Number(r.current_version), status: String(r.status) as 'active' | 'archived',
    createdAt: String(r.created_at), updatedAt: String(r.updated_at),
    versiones: ordenadas, versionActual: ordenadas[0] ?? null,
  };
};

export async function cargarDocumentos(): Promise<DocumentoConVersionActual[]> {
  const sb = getSupabase();
  const [{ data: docs, error }, { data: vers, error: errV }] = await Promise.all([
    sb.from('admin_sales_documents').select('*').order('updated_at', { ascending: false }),
    sb.from('admin_sales_document_versions').select('*').order('version', { ascending: false }),
  ]);
  if (error) throw new Error(error.message);
  if (errV) throw new Error(errV.message);
  const porDoc = new Map<string, VersionDocumento[]>();
  for (const v of (vers ?? []).map(mapVersion)) {
    porDoc.set(v.documentId, [...(porDoc.get(v.documentId) ?? []), v]);
  }
  return (docs ?? []).map((d) => mapDocumento(d, porDoc.get(String(d.id)) ?? []));
}

export async function crearDocumentoEnlace(input: {
  title: string; description?: string; category: CategoriaDocumento; tags: string[]; externalUrl: string;
}): Promise<void> {
  const externalUrl = validarEnlace(input.externalUrl);
  const { error } = await getSupabase().from('admin_sales_documents').insert({
    title: input.title.trim(), description: input.description?.trim() || null,
    category: input.category, tags: input.tags, kind: 'link', external_url: externalUrl, current_version: 0,
  });
  if (error) throw new Error(error.message);
}

export async function subirDocumento(input: {
  title: string; description?: string; category: CategoriaDocumento; tags: string[];
  file: File; changeNote?: string;
}): Promise<void> {
  const { mimeType } = validarArchivo({ name: input.file.name, type: input.file.type, size: input.file.size });
  const sb = getSupabase();
  const documentId = generarUuid();
  const version = 1;
  const filePath = rutaArchivo(documentId, version, input.file.name);
  const { error: errUp } = await sb.storage.from(BUCKET_DOCUMENTOS).upload(filePath, input.file, { contentType: mimeType, upsert: false });
  if (errUp) throw new Error(`Subiendo el archivo: ${errUp.message}`);
  const { error: errDoc } = await sb.from('admin_sales_documents').insert({
    id: documentId, title: input.title.trim(), description: input.description?.trim() || null,
    category: input.category, tags: input.tags, kind: 'file', current_version: version,
  });
  if (errDoc) {
    await sb.storage.from(BUCKET_DOCUMENTOS).remove([filePath]);
    throw new Error(errDoc.message);
  }
  const { error: errVer } = await sb.from('admin_sales_document_versions').insert({
    document_id: documentId, version, file_path: filePath, file_name: input.file.name,
    mime_type: mimeType, size_bytes: input.file.size, change_note: input.changeNote?.trim() || 'Versión inicial',
  });
  if (errVer) throw new Error(errVer.message);
}

export async function subirNuevaVersion(input: {
  documentId: string; currentVersion: number; file: File; changeNote?: string;
}): Promise<void> {
  const { mimeType } = validarArchivo({ name: input.file.name, type: input.file.type, size: input.file.size });
  const sb = getSupabase();
  const version = siguienteVersion(input.currentVersion);
  const filePath = rutaArchivo(input.documentId, version, input.file.name);
  const { error: errUp } = await sb.storage.from(BUCKET_DOCUMENTOS).upload(filePath, input.file, { contentType: mimeType, upsert: false });
  if (errUp) throw new Error(`Subiendo la nueva versión: ${errUp.message}`);
  const { error: errVer } = await sb.from('admin_sales_document_versions').insert({
    document_id: input.documentId, version, file_path: filePath, file_name: input.file.name,
    mime_type: mimeType, size_bytes: input.file.size, change_note: input.changeNote?.trim() || null,
  });
  if (errVer) {
    await sb.storage.from(BUCKET_DOCUMENTOS).remove([filePath]);
    throw new Error(errVer.message);
  }
  const { error: errDoc } = await sb.from('admin_sales_documents')
    .update({ current_version: version, updated_at: new Date().toISOString() }).eq('id', input.documentId);
  if (errDoc) throw new Error(errDoc.message);
}

export async function archivarDocumento(id: string, archived: boolean): Promise<void> {
  const { error } = await getSupabase().from('admin_sales_documents')
    .update({ status: archived ? 'archived' : 'active', updated_at: new Date().toISOString() }).eq('id', id);
  if (error) throw new Error(error.message);
}

/** URL firmada de corta duración (5 min) para ver o descargar una versión. */
export async function urlFirmadaVersion(version: VersionDocumento, descargar = false, expiraSegundos = 300): Promise<string> {
  const { data, error } = await getSupabase().storage.from(BUCKET_DOCUMENTOS)
    .createSignedUrl(version.filePath, expiraSegundos, descargar ? { download: version.fileName } : undefined);
  if (error || !data?.signedUrl) throw new Error(error?.message ?? 'No se pudo generar el enlace del archivo.');
  return data.signedUrl;
}

/** Enlace para compartir con un prospecto: URL firmada válida 24 horas. */
export async function urlParaCompartir(version: VersionDocumento): Promise<string> {
  return urlFirmadaVersion(version, true, 24 * 60 * 60);
}

export function enlaceWhatsApp(texto: string, url?: string): string {
  const cuerpo = url ? `${texto}\n${url}` : texto;
  return `https://wa.me/?text=${encodeURIComponent(cuerpo)}`;
}
export function enlaceCorreo(asunto: string, cuerpo: string): string {
  return `mailto:?subject=${encodeURIComponent(asunto)}&body=${encodeURIComponent(cuerpo)}`;
}
