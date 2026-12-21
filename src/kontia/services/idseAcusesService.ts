// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — SUA/IDSE: registro manual de acuses IDSE (migración 0162)
 * ---------------------------------------------------------------------------
 * El acuse lo registra el usuario a mano (o sube el PDF); KONTIA nunca
 * infiere ni inventa el resultado de un lote. Si el acuse dice rechazado,
 * el movimiento queda rechazado y visible; no se oculta ni se reintenta
 * nada solo. No hay envío a IDSE, no hay e.firma ni automatización del
 * portal (ADR-001; la fase 2 no se construyó y no se construye).
 *
 * PATRÓN DE STORAGE: el mismo que tax_obligation_evidence (0107) — bucket
 * privado + SHA-256 con check hex + idempotencia por (acuse, hash, kind) +
 * rollback con remove() si el insert falla + URL firmada de 1 hora. El
 * patrón REPSE (edge function + RPC + URL de 60 s) es más estricto pero más
 * pesado y el acuse no necesita esa severidad.
 *
 * ORDEN DE REGISTRO (sin transacción única entre insert y RPC): primero se
 * inserta el acuse, luego la RPC aplicar_resultado_acuse aplica el
 * resultado a los movimientos en una transacción. Si la RPC falla, el
 * servicio elimina el acuse recién creado para que el despacho pueda
 * reintentarlo con el formulario intacto. El PDF se sube DESPUÉS del
 * registro, nunca antes. La evidencia es append-only: no hay borrado
 * desde la UI.
 *
 * AUDITORÍA: el registro escribe en audit_events (idse_acuse_registrado).
 * Si la auditoría falla, la acción ya está tomada: el servicio devuelve
 * `auditoriaError` y la UI debe mostrarlo (contrato de registrarDecisionAudit).
 */
import { getSupabase } from '@/kontia/lib/supabase';
import { registrarDecisionAudit } from './auditDecision';

export type ResultadoAcuse = 'operado' | 'rechazado' | 'parcial';
export type ResultadoMovimientoAcuse = 'operado' | 'rechazado';
export type TipoEvidenciaAcuse = 'acuse_recibo' | 'constancia_presentacion' | 'otro';

export const TIPOS_EVIDENCIA_ACUSE: TipoEvidenciaAcuse[] = [
  'acuse_recibo',
  'constancia_presentacion',
  'otro',
];

export const ETIQUETAS_EVIDENCIA_ACUSE: Record<TipoEvidenciaAcuse, string> = {
  acuse_recibo: 'Acuse de recibo electrónico',
  constancia_presentacion: 'Constancia de presentación de movimientos',
  otro: 'Otro documento del acuse',
};

export const BUCKET_IDSE_ACUSES = 'idse-acuses';
export const TAMANO_MAXIMO_ACUSE = 10 * 1024 * 1024;

const MIME_PERMITIDOS_ACUSE = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/webp',
]);

export interface AcuseIdse {
  id: string;
  legalEntityId: string;
  registroPatronalId: string | null;
  archivoGeneradoId: string;
  folioLote: string;
  fechaPresentacion: string;
  resultado: ResultadoAcuse;
  notas: string | null;
  registradoEn: string;
}

export interface VinculoAcuseMovimiento {
  id: string;
  acuseId: string;
  movimientoId: string;
  resultado: ResultadoMovimientoAcuse;
  motivo: string | null;
  /** Datos del movimiento vinculado (cuando se cargan con el acuse). */
  trabajadorId?: string | null;
  tipoMovimiento?: string | null;
  fechaMovimiento?: string | null;
}

export interface AcuseEvidencia {
  id: string;
  acuseId: string;
  kind: TipoEvidenciaAcuse;
  fileName: string;
  filePath: string;
  fileHash: string;
  mimeType: string;
  sizeBytes: number;
  note: string | null;
  createdAt: string;
}

/** Entrada de un vínculo lote → movimiento elegida por el despacho. */
export interface VinculoAcuseEntrada {
  movimientoId: string;
  resultado: ResultadoMovimientoAcuse;
  motivo?: string | null;
}

/** Error de instalación: la migración 0162 o el bucket todavía no existen. */
export class AcuseNoDisponibleError extends Error {
  constructor(
    message = 'El registro de acuses aún no está habilitado en esta instalación. Aplica la migración 0162.',
  ) {
    super(message);
    this.name = 'AcuseNoDisponibleError';
  }
}

export function esMigracionAcusePendiente(error: unknown): boolean {
  if (error instanceof AcuseNoDisponibleError) return true;
  const e = error as {
    name?: string;
    code?: string;
    message?: string;
    details?: string;
    error?: string;
  } | null;
  if (e?.name === 'AcuseNoDisponibleError') return true;
  const texto = `${e?.code ?? ''} ${e?.message ?? ''} ${e?.details ?? ''} ${e?.error ?? ''}`;
  return /42P01|PGRST205|Bucket not found|bucket.*not found|Could not find the table.*idse_acuse|idse_acuse.*does not exist|Could not find the function.*aplicar_resultado_acuse/i.test(
    texto,
  );
}

// ---------------------------------------------------------------------------
// Validación pura (probada en test:sua-idse, sin base de datos)
// ---------------------------------------------------------------------------

export interface ValidacionAcuse {
  errores: string[];
  advertencias: string[];
}

/**
 * Valida un registro de acuse ANTES de tocar la base. La fecha de
 * presentación no puede ser futura: un acuse no se presenta mañana.
 * `ahora` es inyectable para probar sin depender del reloj.
 */
export function validarRegistroAcuse(
  entrada: {
    folioLote: string;
    fechaPresentacion: string;
    resultado: string;
    vinculos: VinculoAcuseEntrada[];
  },
  ahora: Date = new Date(),
): ValidacionAcuse {
  const errores: string[] = [];
  const advertencias: string[] = [];
  const folio = (entrada.folioLote ?? '').trim();
  if (!folio) errores.push('El folio o número de lote es obligatorio (tal como lo devuelve el IDSE).');
  if (folio.length > 80) errores.push(`El folio tiene ${folio.length} caracteres (máximo 80).`);
  const fecha = new Date(entrada.fechaPresentacion);
  if (!entrada.fechaPresentacion || Number.isNaN(fecha.getTime())) {
    errores.push('La fecha y hora de presentación no es válida.');
  } else if (fecha.getTime() > ahora.getTime() + 5 * 60 * 1000) {
    errores.push('La fecha de presentación no puede ser futura: el acuse todavía no existe.');
  }
  if (!['operado', 'rechazado', 'parcial'].includes(entrada.resultado)) {
    errores.push('El resultado debe ser operado, rechazado o parcial.');
  }
  const vistos = new Set<string>();
  for (const v of entrada.vinculos) {
    if (!v.movimientoId) {
      errores.push('Un movimiento vinculado no tiene identificador.');
      continue;
    }
    if (vistos.has(v.movimientoId)) errores.push('Un movimiento está vinculado dos veces al mismo acuse.');
    vistos.add(v.movimientoId);
    if (v.resultado !== 'operado' && v.resultado !== 'rechazado') {
      errores.push('Cada movimiento vinculado necesita su resultado: operado o rechazado.');
    }
    if (v.resultado === 'rechazado' && !(v.motivo ?? '').trim()) {
      errores.push('El movimiento rechazado necesita su motivo (tal como lo dice el acuse).');
    }
  }
  const operados = entrada.vinculos.filter((v) => v.resultado === 'operado').length;
  const rechazados = entrada.vinculos.filter((v) => v.resultado === 'rechazado').length;
  if (entrada.resultado === 'operado' && rechazados > 0) {
    errores.push('El resultado es «operado» pero hay movimientos marcados como rechazados.');
  }
  if (entrada.resultado === 'rechazado' && operados > 0) {
    errores.push('El resultado es «rechazado» pero hay movimientos marcados como operados.');
  }
  if (entrada.resultado === 'parcial' && (operados === 0 || rechazados === 0)) {
    errores.push('El resultado es «parcial»: necesita al menos un movimiento operado y uno rechazado.');
  }
  if (entrada.resultado === 'parcial' && entrada.vinculos.length === 0) {
    errores.push('El resultado es «parcial» pero no hay movimientos vinculados.');
  }
  if (entrada.vinculos.length === 0 && entrada.resultado !== 'parcial') {
    advertencias.push(
      'Sin movimientos vinculados: el acuse queda registrado a nivel de archivo, pero ningún movimiento cambia de estado.',
    );
  }
  return { errores, advertencias };
}

/**
 * Vínculos por omisión para los movimientos candidatos de un archivo:
 * siguen el resultado general; en «parcial» quedan en operado y el
 * despacho corrige a mano los rechazados con su motivo. Nunca inventa
 * el resultado: la omisión es sólo el punto de partida del formulario.
 */
export function vinculosPorDefecto(
  movimientoIds: string[],
  resultado: ResultadoAcuse,
): VinculoAcuseEntrada[] {
  const porOmision: ResultadoMovimientoAcuse = resultado === 'rechazado' ? 'rechazado' : 'operado';
  return movimientoIds.map((movimientoId) => ({ movimientoId, resultado: porOmision }));
}

export function contarResultados(vinculos: VinculoAcuseEntrada[]): {
  operados: number;
  rechazados: number;
  total: number;
} {
  return {
    operados: vinculos.filter((v) => v.resultado === 'operado').length,
    rechazados: vinculos.filter((v) => v.resultado === 'rechazado').length,
    total: vinculos.length,
  };
}

/** Ruta del objeto en el bucket privado, con la organización como primer segmento (la RLS de Storage la exige). */
export function rutaEvidenciaAcuse(entrada: {
  organizationId: string;
  legalEntityId: string;
  acuseId: string;
  kind: TipoEvidenciaAcuse;
  hash: string;
  nombreOriginal: string;
  ahoraMs?: number;
}): string {
  const mimeExt = (entrada.nombreOriginal.split('.').pop() ?? '').toLowerCase();
  const extension = ['pdf', 'png', 'jpg', 'jpeg', 'webp'].includes(mimeExt) ? mimeExt : 'pdf';
  return `${entrada.organizationId}/${entrada.legalEntityId}/${entrada.acuseId}/${entrada.kind}-${entrada.ahoraMs ?? Date.now()}-${entrada.hash.slice(0, 12)}-${nombreSeguroAcuse(entrada.nombreOriginal)}.${extension}`;
}

export function nombreSeguroAcuse(nombre: string): string {
  const limpio = nombre
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return limpio || 'acuse';
}

// ---------------------------------------------------------------------------
// Mapeo de filas
// ---------------------------------------------------------------------------

const COLUMNAS_ACUSE =
  'id, legal_entity_id, registro_patronal_id, archivo_generado_id, folio_lote, fecha_presentacion, resultado, notas, registrado_en';
const COLUMNAS_EVIDENCIA =
  'id, acuse_id, kind, file_name, file_path, file_hash, mime_type, size_bytes, note, created_at';

function mapearAcuse(r: Record<string, unknown>): AcuseIdse {
  return {
    id: String(r.id),
    legalEntityId: String(r.legal_entity_id),
    registroPatronalId: r.registro_patronal_id ? String(r.registro_patronal_id) : null,
    archivoGeneradoId: String(r.archivo_generado_id),
    folioLote: String(r.folio_lote),
    fechaPresentacion: String(r.fecha_presentacion),
    resultado: String(r.resultado) as ResultadoAcuse,
    notas: r.notas ? String(r.notas) : null,
    registradoEn: String(r.registrado_en),
  };
}

function mapearEvidencia(r: Record<string, unknown>): AcuseEvidencia {
  return {
    id: String(r.id),
    acuseId: String(r.acuse_id),
    kind: String(r.kind) as TipoEvidenciaAcuse,
    fileName: String(r.file_name),
    filePath: String(r.file_path),
    fileHash: String(r.file_hash),
    mimeType: String(r.mime_type),
    sizeBytes: Number(r.size_bytes),
    note: r.note ? String(r.note) : null,
    createdAt: String(r.created_at),
  };
}

function lanzarSiFaltaInstalacion(error: { code?: string; message?: string; details?: string }): never {
  if (esMigracionAcusePendiente(error)) throw new AcuseNoDisponibleError();
  throw new Error(`No se pudo acceder al registro de acuses: ${error.message ?? 'error desconocido'}`);
}

async function usuarioActualId(): Promise<string> {
  const { data, error } = await getSupabase().auth.getUser();
  if (error || !data.user) throw new Error('No hay sesión activa para registrar el acuse.');
  return data.user.id;
}

// ---------------------------------------------------------------------------
// Lecturas: historial por registro patronal y período
// ---------------------------------------------------------------------------

export async function listarAcuses(entrada: {
  organizationId: string;
  legalEntityId?: string | null;
  registroPatronalId?: string | null;
  desde?: string | null;
  hasta?: string | null;
}): Promise<AcuseIdse[]> {
  let q = getSupabase()
    .from('idse_acuses')
    .select(COLUMNAS_ACUSE)
    .eq('organization_id', entrada.organizationId);
  if (entrada.legalEntityId) q = q.eq('legal_entity_id', entrada.legalEntityId);
  if (entrada.registroPatronalId) q = q.eq('registro_patronal_id', entrada.registroPatronalId);
  if (entrada.desde) q = q.gte('fecha_presentacion', `${entrada.desde}T00:00:00`);
  if (entrada.hasta) q = q.lte('fecha_presentacion', `${entrada.hasta}T23:59:59`);
  const { data, error } = await q.order('fecha_presentacion', { ascending: false }).limit(200);
  if (error) lanzarSiFaltaInstalacion(error);
  return (data ?? []).map((r: Record<string, unknown>) => mapearAcuse(r));
}

export async function listarAcusesPorArchivo(archivoGeneradoId: string): Promise<AcuseIdse[]> {
  const { data, error } = await getSupabase()
    .from('idse_acuses')
    .select(COLUMNAS_ACUSE)
    .eq('archivo_generado_id', archivoGeneradoId)
    .order('registrado_en', { ascending: false });
  if (error) lanzarSiFaltaInstalacion(error);
  return (data ?? []).map((r: Record<string, unknown>) => mapearAcuse(r));
}

/** Vínculos de un acuse con los datos del movimiento (trabajador, tipo, fecha) para mostrarlos en el historial. */
export async function listarVinculosAcuse(acuseId: string): Promise<VinculoAcuseMovimiento[]> {
  const sb = getSupabase();
  const { data, error } = await sb
    .from('idse_acuse_movimientos')
    .select('id, acuse_id, movimiento_id, resultado, motivo')
    .eq('acuse_id', acuseId)
    .order('created_at');
  if (error) lanzarSiFaltaInstalacion(error);
  const vinculos = (data ?? []) as Array<Record<string, unknown>>;
  if (vinculos.length === 0) return [];
  const ids = vinculos.map((v) => String(v.movimiento_id));
  const { data: movs } = await sb
    .from('imss_movimientos_afiliatorios')
    .select('id, trabajador_id, tipo, fecha_movimiento')
    .in('id', ids);
  const porId = new Map(
    ((movs ?? []) as Array<Record<string, unknown>>).map((m) => [String(m.id), m]),
  );
  return vinculos.map((v) => {
    const m = porId.get(String(v.movimiento_id));
    return {
      id: String(v.id),
      acuseId: String(v.acuse_id),
      movimientoId: String(v.movimiento_id),
      resultado: String(v.resultado) as ResultadoMovimientoAcuse,
      motivo: v.motivo ? String(v.motivo) : null,
      trabajadorId: m?.trabajador_id ? String(m.trabajador_id) : null,
      tipoMovimiento: m?.tipo ? String(m.tipo) : null,
      fechaMovimiento: m?.fecha_movimiento ? String(m.fecha_movimiento) : null,
    };
  });
}

export async function listarEvidenciasAcuse(acuseId: string): Promise<AcuseEvidencia[]> {
  const { data, error } = await getSupabase()
    .from('idse_acuse_evidencias')
    .select(COLUMNAS_EVIDENCIA)
    .eq('acuse_id', acuseId)
    .order('created_at', { ascending: false });
  if (error) lanzarSiFaltaInstalacion(error);
  return (data ?? []).map((r: Record<string, unknown>) => mapearEvidencia(r));
}

// ---------------------------------------------------------------------------
// Registro del acuse (manual) + aplicación del resultado
// ---------------------------------------------------------------------------

export async function aplicarResultadoAcuse(
  acuseId: string,
  vinculos: VinculoAcuseEntrada[],
): Promise<number> {
  const { data, error } = await getSupabase().rpc('aplicar_resultado_acuse', {
    p_acuse_id: acuseId,
    p_vinculos: vinculos.map((v) => ({
      movimiento_id: v.movimientoId,
      resultado: v.resultado,
      motivo: v.motivo?.trim() ? v.motivo.trim() : null,
    })),
  });
  if (error) lanzarSiFaltaInstalacion(error);
  return Number(data ?? 0);
}

export async function registrarAcuse(entrada: {
  organizationId: string;
  legalEntityId: string;
  registroPatronalId?: string | null;
  archivoGeneradoId: string;
  folioLote: string;
  fechaPresentacion: string;
  resultado: ResultadoAcuse;
  notas?: string | null;
  vinculos: VinculoAcuseEntrada[];
}): Promise<{ acuse: AcuseIdse; auditoriaError: string | null }> {
  const validacion = validarRegistroAcuse({
    folioLote: entrada.folioLote,
    fechaPresentacion: entrada.fechaPresentacion,
    resultado: entrada.resultado,
    vinculos: entrada.vinculos,
  });
  if (validacion.errores.length > 0) throw new Error(validacion.errores[0]);

  const sb = getSupabase();
  const folio = entrada.folioLote.trim();
  // Idempotencia: mismo archivo + mismo folio → ya está registrado.
  const { data: existente, error: errExistente } = await sb
    .from('idse_acuses')
    .select(COLUMNAS_ACUSE)
    .eq('archivo_generado_id', entrada.archivoGeneradoId)
    .eq('folio_lote', folio)
    .maybeSingle();
  if (errExistente) lanzarSiFaltaInstalacion(errExistente);
  if (existente) {
    throw new Error(
      `El archivo ya tiene un acuse registrado con el folio «${folio}». Revisa el historial: no se registra dos veces el mismo acuse.`,
    );
  }

  const { data, error } = await sb
    .from('idse_acuses')
    .insert({
      organization_id: entrada.organizationId,
      legal_entity_id: entrada.legalEntityId,
      registro_patronal_id: entrada.registroPatronalId ?? null,
      archivo_generado_id: entrada.archivoGeneradoId,
      folio_lote: folio,
      fecha_presentacion: entrada.fechaPresentacion,
      resultado: entrada.resultado,
      notas: entrada.notas?.trim() ? entrada.notas.trim() : null,
      registrado_por: await usuarioActualId(),
    })
    .select(COLUMNAS_ACUSE)
    .single();
  if (error) {
    if (String(error.code) === '23505') {
      throw new Error(
        `El archivo ya tiene un acuse registrado con el folio «${folio}». Revisa el historial: no se registra dos veces el mismo acuse.`,
      );
    }
    lanzarSiFaltaInstalacion(error);
  }
  const acuse = mapearAcuse(data as Record<string, unknown>);

  try {
    if (entrada.vinculos.length > 0) {
      await aplicarResultadoAcuse(acuse.id, entrada.vinculos);
    }
    // El acuse implica que el archivo se cargó: sale de «generado».
    await sb
      .from('sua_archivos_generados')
      .update({ estado: 'confirmado_cargado' })
      .eq('id', entrada.archivoGeneradoId)
      .eq('estado', 'generado');
  } catch (e) {
    // Si la RPC ya aplicó resultados, borrar el acuse dejaría movimientos
    // operado/rechazado apuntando a un acuse inexistente. En ese caso se
    // conserva el acuse y se pide revisar el estado del archivo.
    const { data: afectados } = await sb
      .from('imss_movimientos_afiliatorios')
      .select('id')
      .eq('resultado_acuse_id', acuse.id)
      .limit(1);
    if (!afectados || afectados.length === 0) {
      await sb.from('idse_acuses').delete().eq('id', acuse.id);
    } else {
      throw new Error('El resultado del acuse se aplicó, pero no se pudo marcar el archivo como cargado. No se eliminó el acuse; revisa el estado del archivo y el historial de movimientos.');
    }
    throw e;
  }

  const conteo = contarResultados(entrada.vinculos);
  const auditoria = await registrarDecisionAudit({
    organizationId: entrada.organizationId,
    legalEntityId: entrada.legalEntityId,
    eventType: 'idse_acuse_registrado',
    entityType: 'idse_acuse',
    entityId: acuse.id,
    payload: {
      archivo_generado_id: entrada.archivoGeneradoId,
      folio_lote: folio,
      fecha_presentacion: entrada.fechaPresentacion,
      resultado: entrada.resultado,
      movimientos_operados: conteo.operados,
      movimientos_rechazados: conteo.rechazados,
      movimientos_vinculados: conteo.total,
    },
  });
  return { acuse, auditoriaError: auditoria.ok ? null : (auditoria.error ?? 'Error desconocido al auditar.') };
}

// ---------------------------------------------------------------------------
// PDF del acuse (patrón tax-evidence: hash, idempotencia, rollback)
// ---------------------------------------------------------------------------

async function sha256HexArchivo(archivo: File): Promise<string> {
  const bytes = await archivo.arrayBuffer();
  if (!globalThis.crypto?.subtle) {
    throw new Error('Este navegador no puede calcular SHA-256; usa un navegador actualizado.');
  }
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function inferirMimeAcuse(archivo: File): string {
  if (archivo.type && MIME_PERMITIDOS_ACUSE.has(archivo.type)) return archivo.type;
  const ext = archivo.name.split('.').pop()?.toLowerCase();
  if (ext === 'pdf') return 'application/pdf';
  if (ext === 'png') return 'image/png';
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
  if (ext === 'webp') return 'image/webp';
  return archivo.type || 'application/octet-stream';
}

async function validarPdfAcuse(archivo: File, mime: string): Promise<void> {
  if (!archivo.name.trim()) throw new Error('El archivo no tiene nombre.');
  if (archivo.size <= 0) throw new Error('El archivo está vacío.');
  if (archivo.size > TAMANO_MAXIMO_ACUSE) {
    throw new Error('El archivo supera el límite de 10 MB.');
  }
  if (!MIME_PERMITIDOS_ACUSE.has(mime)) {
    throw new Error('Formato no permitido. Usa PDF, PNG, JPG o WEBP.');
  }
  const bytes = new Uint8Array(await archivo.slice(0, 12).arrayBuffer());
  const empieza = (...firma: number[]): boolean => firma.every((b, i) => bytes[i] === b);
  if (mime === 'application/pdf' && !empieza(0x25, 0x50, 0x44, 0x46, 0x2d)) {
    throw new Error('El archivo no parece un PDF válido.');
  }
  if (mime === 'image/png' && !empieza(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) {
    throw new Error('El archivo no parece un PNG válido.');
  }
  if (mime === 'image/jpeg' && !empieza(0xff, 0xd8, 0xff)) {
    throw new Error('El archivo no parece un JPG válido.');
  }
  if (mime === 'image/webp' && !(empieza(0x52, 0x49, 0x46, 0x46) && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50)) {
    throw new Error('El archivo no parece un WEBP válido.');
  }
}

export async function subirPdfAcuse(entrada: {
  acuseId: string;
  kind: TipoEvidenciaAcuse;
  archivo: File;
  note?: string;
}): Promise<AcuseEvidencia> {
  if (!TIPOS_EVIDENCIA_ACUSE.includes(entrada.kind)) {
    throw new Error('Tipo de evidencia de acuse no válido.');
  }
  const sb = getSupabase();
  const { data: acuse, error: errAcuse } = await sb
    .from('idse_acuses')
    .select('id, organization_id, legal_entity_id')
    .eq('id', entrada.acuseId)
    .maybeSingle();
  if (errAcuse) lanzarSiFaltaInstalacion(errAcuse);
  if (!acuse) throw new Error('El acuse no existe o no pertenece a la empresa activa.');

  const mime = inferirMimeAcuse(entrada.archivo);
  await validarPdfAcuse(entrada.archivo, mime);
  const hash = await sha256HexArchivo(entrada.archivo);

  // Idempotencia: mismo PDF, mismo acuse, mismo tipo → ya está guardado.
  const { data: existente, error: errExistente } = await sb
    .from('idse_acuse_evidencias')
    .select(COLUMNAS_EVIDENCIA)
    .eq('acuse_id', entrada.acuseId)
    .eq('file_hash', hash)
    .eq('kind', entrada.kind)
    .maybeSingle();
  if (errExistente) lanzarSiFaltaInstalacion(errExistente);
  if (existente) return mapearEvidencia(existente as Record<string, unknown>);

  const { data: usuario, error: errUsuario } = await sb.auth.getUser();
  if (errUsuario || !usuario.user) throw new Error('Sesión no disponible para guardar el PDF del acuse.');

  const org = String(acuse.organization_id);
  const entidad = String(acuse.legal_entity_id);
  const archivoPath = rutaEvidenciaAcuse({
    organizationId: org,
    legalEntityId: entidad,
    acuseId: entrada.acuseId,
    kind: entrada.kind,
    hash,
    nombreOriginal: entrada.archivo.name,
  });

  const { error: errSubida } = await sb.storage
    .from(BUCKET_IDSE_ACUSES)
    .upload(archivoPath, entrada.archivo, { contentType: mime, upsert: false });
  if (errSubida) {
    if (esMigracionAcusePendiente(errSubida)) throw new AcuseNoDisponibleError();
    throw new Error(`No se pudo subir el PDF del acuse: ${errSubida.message}`);
  }

  const { data, error: errInsert } = await sb
    .from('idse_acuse_evidencias')
    .insert({
      acuse_id: entrada.acuseId,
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
    .select(COLUMNAS_EVIDENCIA)
    .single();

  if (errInsert) {
    // Si otra pestaña insertó el mismo archivo, devolvemos el existente; si no, limpiamos el objeto.
    const { data: carrera } = await sb
      .from('idse_acuse_evidencias')
      .select(COLUMNAS_EVIDENCIA)
      .eq('acuse_id', entrada.acuseId)
      .eq('file_hash', hash)
      .eq('kind', entrada.kind)
      .maybeSingle();
    if (carrera) return mapearEvidencia(carrera as Record<string, unknown>);
    await sb.storage.from(BUCKET_IDSE_ACUSES).remove([archivoPath]);
    lanzarSiFaltaInstalacion(errInsert);
  }
  return mapearEvidencia(data as Record<string, unknown>);
}

export async function urlFirmadaAcuse(evidencia: AcuseEvidencia): Promise<string> {
  const sb = getSupabase();
  const { data, error } = await sb.storage
    .from(BUCKET_IDSE_ACUSES)
    .createSignedUrl(evidencia.filePath, 3600);
  if (error || !data?.signedUrl) {
    throw new Error(`No se pudo abrir el PDF del acuse: ${error?.message ?? 'sin URL firmada'}`);
  }
  return data.signedUrl;
}
