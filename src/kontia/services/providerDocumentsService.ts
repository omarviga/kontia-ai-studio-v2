// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Expediente documental del proveedor
 * ---------------------------------------------------------------------------
 * POR QUÉ EXISTE
 *
 * Una deducción sin constancia de situación fiscal ni opinión 32-D es una deducción en riesgo
 * (Art. 27 LISR, Art. 69-B CFF). El expediente no es un adorno administrativo: es el respaldo
 * que el contador necesita tener a mano cuando el SAT pregunta.
 *
 * DECISIONES
 *
 *  - Bucket **privado** + URLs firmadas de 1 hora: una CSF tiene RFC, régimen, domicilio y
 *    representante legal; público sería una fuga por diseño.
 *  - Se guarda el **SHA-256** del archivo: si alguien sustituye la CSF por otra, el hash lo
 *    delata. La ruta también incluye el nombre original para poder auditarlo.
 *  - El estado (`valid` / `pending` / `expired`) se calcula con `valid_to`, no se deja al
 *    criterio del usuario: un documento vencido no debe verse como vigente.
 */
import { getSupabase } from '@/kontia/lib/supabase';
import { redondear2 } from './contabilidad/tipos';

export type TipoDocumento =
  | 'csf'
  | 'opinion_32d'
  | 'acta_constitutiva'
  | 'poder_notarial'
  | 'comprobante_domicilio'
  | 'caratula_bancaria'
  | 'contrato'
  | 'ine_representante';

export const TIPOS_DOCUMENTO: Array<{ clave: TipoDocumento; nombre: string; obligatorio: boolean }> = [
  { clave: 'csf', nombre: 'Constancia de situación fiscal', obligatorio: true },
  { clave: 'opinion_32d', nombre: 'Opinión de cumplimiento (32-D)', obligatorio: true },
  { clave: 'acta_constitutiva', nombre: 'Acta constitutiva', obligatorio: false },
  { clave: 'poder_notarial', nombre: 'Poder notarial del representante', obligatorio: false },
  { clave: 'comprobante_domicilio', nombre: 'Comprobante de domicilio', obligatorio: false },
  { clave: 'caratula_bancaria', nombre: 'Carátula bancaria', obligatorio: false },
  { clave: 'contrato', nombre: 'Contrato de servicios', obligatorio: false },
  { clave: 'ine_representante', nombre: 'INE del representante legal', obligatorio: false },
];

export interface DocumentoProveedor {
  id: string;
  providerId: string;
  documentType: TipoDocumento | string;
  nombreArchivo: string;
  path: string;
  fileHash: string;
  validFrom: string | null;
  validTo: string | null;
  status: 'valid' | 'expired' | 'pending' | 'rejected' | 'superseded' | string;
  createdAt: string;
  /** Días restantes hasta `valid_to` (negativo si venció). `null` si no aplica. */
  diasParaVencer: number | null;
  urlFirmada?: string | null;
}

export type EstadoVencimiento = 'vigente' | 'por_vencer' | 'vencido' | 'sin_vigencia';

/** Umbral de aviso: 30 días antes del vencimiento. */
export const DIAS_AVISO = 30;

/**
 * Calcula el estado de vigencia de un documento.
 *
 * `por_vencer` es un estado propio, no un matiz de `vigente`: un documento que vence en 10
 * días requiere acción y no debe verse igual que uno que vence en 2 años.
 */
export function calcularVencimiento(
  validTo: string | null | undefined,
  hoy: string = new Date().toISOString().slice(0, 10)
): { estado: EstadoVencimiento; dias: number | null } {
  if (!validTo) return { estado: 'sin_vigencia', dias: null };
  // Diferencia de fechas puras en UTC. Antes se usaba 23:59:59 + `ceil`, lo que sumaba un día
  // (vence hoy → «1 día», venció ayer → «por vencer»). Lo detectó el candado.
  const [anio, mes, dia] = String(validTo).slice(0, 10).split('-').map(Number);
  const [hAnio, hMes, hDia] = String(hoy).slice(0, 10).split('-').map(Number);
  const fin = Date.UTC(anio, mes - 1, dia);
  const inicio = Date.UTC(hAnio, hMes - 1, hDia);
  const dias = Math.round((fin - inicio) / 86_400_000);
  if (dias < 0) return { estado: 'vencido', dias };
  if (dias <= DIAS_AVISO) return { estado: 'por_vencer', dias };
  return { estado: 'vigente', dias };
}

export interface ResumenExpediente {
  /** ¿Tiene todos los documentos obligatorios vigentes? */
  completo: boolean;
  csf: { presente: boolean; estado: EstadoVencimiento; dias: number | null };
  opinion32d: { presente: boolean; estado: EstadoVencimiento; dias: number | null };
  faltantes: TipoDocumento[];
  porVencer: number;
  vencidos: number;
  total: number;
  advertencias: string[];
}

/**
 * Verifica el expediente de un proveedor.
 *
 * Un expediente puede estar «completo» formalmente y aun así tener la CSF vencida: por eso se
 * mira estado y presencia por separado. Sólo se considera completo si los dos obligatorios
 * están presentes y vigentes.
 */
export function verificarExpediente(
  documentos: Array<Pick<DocumentoProveedor, 'documentType' | 'validTo' | 'status'>>,
  hoy: string = new Date().toISOString().slice(0, 10)
): ResumenExpediente {
  const advertencias: string[] = [];
  const evaluación = (tipo: TipoDocumento) => {
    const doc = documentos
      .filter((d) => String(d.documentType) === tipo && String(d.status) !== 'rejected' && String(d.status) !== 'superseded')
      .sort((a, b) => String(b.validTo ?? '').localeCompare(String(a.validTo ?? '')))[0];
    const vencimiento = calcularVencimiento(doc?.validTo ?? null, hoy);
    return { presente: Boolean(doc), estado: vencimiento.estado, dias: vencimiento.dias };
  };

  const csf = evaluación('csf');
  const opinion32d = evaluación('opinion_32d');

  const faltantes: TipoDocumento[] = [];
  if (!csf.presente) faltantes.push('csf');
  if (!opinion32d.presente) faltantes.push('opinion_32d');

  if (!csf.presente) {
    advertencias.push(
      'Falta la constancia de situación fiscal: la deducción no tiene respaldo documental (Art. 27 LISR).'
    );
  } else if (csf.estado === 'vencido') {
    advertencias.push('La constancia de situación fiscal está vencida.');
  } else if (csf.estado === 'por_vencer') {
    advertencias.push(`La constancia de situación fiscal vence en ${csf.dias} día(s).`);
  }
  if (!opinion32d.presente) {
    advertencias.push('Falta la opinión de cumplimiento 32-D.');
  } else if (opinion32d.estado === 'vencido') {
    advertencias.push('La opinión 32-D está vencida.');
  }

  const vencidos = documentos.filter((d) => calcularVencimiento(d.validTo, hoy).estado === 'vencido').length;
  const porVencer = documentos.filter((d) => calcularVencimiento(d.validTo, hoy).estado === 'por_vencer').length;

  const obligatoriosVigentes =
    csf.presente && csf.estado !== 'vencido' && opinion32d.presente && opinion32d.estado !== 'vencido';

  return {
    completo: obligatoriosVigentes,
    csf,
    opinion32d,
    faltantes,
    porVencer,
    vencidos,
    total: documentos.length,
    advertencias,
  };
}

/** SHA-256 del archivo, en hexadecimal y minúsculas. */
export async function calcularHashArchivo(archivo: Blob): Promise<string> {
  const buffer = await archivo.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const MIME_PERMITIDOS = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/webp',
  'application/xml',
  'text/xml',
]);
export const TAMANO_MAXIMO_BYTES = 10 * 1024 * 1024;

function nombreSeguro(nombre: string): string {
  return String(nombre)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .slice(0, 120);
}

/**
 * Sube el archivo al bucket privado y registra el documento.
 *
 * Valida antes de subir: tipo MIME, tamaño y archivo no vacío. Si la inserción en la base falla,
 * borra el objeto subido para no dejar archivos huérfanos (el bucket no se audita solo).
 */
export async function subirDocumento(entrada: {
  organizationId: string;
  legalEntityId: string;
  providerId: string;
  documentType: TipoDocumento;
  archivo: File;
  validFrom?: string | null;
  validTo?: string | null;
}): Promise<DocumentoProveedor> {
  if (!entrada.archivo || entrada.archivo.size === 0) {
    throw new Error('El archivo está vacío.');
  }
  if (entrada.archivo.size > TAMANO_MAXIMO_BYTES) {
    throw new Error('El archivo supera 10 MB. Escanea en menor resolución o divide el PDF.');
  }
  const mime = entrada.archivo.type || 'application/octet-stream';
  if (!MIME_PERMITIDOS.has(mime)) {
    throw new Error(`Tipo de archivo no permitido (${mime}). Usa PDF, PNG, JPG o XML.`);
  }

  const sb = getSupabase();
  const hash = await calcularHashArchivo(entrada.archivo);
  const path = `${entrada.organizationId}/${entrada.legalEntityId}/${entrada.providerId}/${Date.now()}-${nombreSeguro(
    entrada.archivo.name
  )}`;

  const { error: errSubida } = await sb.storage
    .from('provider-documents')
    .upload(path, entrada.archivo, { contentType: mime, upsert: false });
  if (errSubida) throw new Error(`Subiendo el archivo: ${errSubida.message}`);

  const vencimiento = calcularVencimiento(entrada.validTo ?? null);
  const status = vencimiento.estado === 'vencido' ? 'expired' : 'valid';

  const { data: creado, error: errInsert } = await sb
    .from('provider_documents')
    .insert({
      organization_id: entrada.organizationId,
      legal_entity_id: entrada.legalEntityId,
      provider_id: entrada.providerId,
      document_type: entrada.documentType,
      file_storage_path: path,
      file_hash: hash,
      valid_from: entrada.validFrom ?? null,
      valid_to: entrada.validTo ?? null,
      status,
    })
    .select('id, document_type, file_storage_path, file_hash, valid_from, valid_to, status, created_at')
    .single();

  if (errInsert || !creado) {
    // No dejar el archivo huérfano en el bucket.
    await sb.storage.from('provider-documents').remove([path]);
    throw new Error(`Registrando el documento: ${errInsert?.message}`);
  }

  return {
    id: String(creado.id),
    providerId: entrada.providerId,
    documentType: String(creado.document_type),
    nombreArchivo: entrada.archivo.name,
    path: String(creado.file_storage_path),
    fileHash: String(creado.file_hash),
    validFrom: creado.valid_from === null ? null : String(creado.valid_from),
    validTo: creado.valid_to === null ? null : String(creado.valid_to),
    status: String(creado.status),
    createdAt: String(creado.created_at),
    diasParaVencer: vencimiento.dias,
  };
}

/** Documentos de un proveedor con URL firmada (1 hora). */
export async function listarDocumentos(providerId: string): Promise<DocumentoProveedor[]> {
  const sb = getSupabase();
  const { data, error } = await sb
    .from('provider_documents')
    .select('id, provider_id, document_type, file_storage_path, file_hash, valid_from, valid_to, status, created_at')
    .eq('provider_id', providerId)
    .neq('status', 'superseded')
    .order('created_at', { ascending: false });
  if (error) throw new Error(`Leyendo documentos: ${error.message}`);

  const filas = data ?? [];
  const documentos: DocumentoProveedor[] = [];
  for (const d of filas) {
    const path = String(d.file_storage_path);
    const { data: firmada } = await sb.storage
      .from('provider-documents')
      .createSignedUrl(path, 3600);
    const vencimiento = calcularVencimiento(d.valid_to === null ? null : String(d.valid_to));
    documentos.push({
      id: String(d.id),
      providerId: String(d.provider_id),
      documentType: String(d.document_type),
      nombreArchivo: path.split('/').pop() ?? path,
      path,
      fileHash: String(d.file_hash),
      validFrom: d.valid_from === null ? null : String(d.valid_from),
      validTo: d.valid_to === null ? null : String(d.valid_to),
      status: String(d.status),
      createdAt: String(d.created_at),
      diasParaVencer: vencimiento.dias,
      urlFirmada: firmada?.signedUrl ?? null,
    });
  }
  return documentos;
}

/** Documentos de todos los proveedores de la entidad (para el reporte de expedientes). */
export async function listarDocumentosDeEntidad(
  legalEntityId: string
): Promise<Array<{ providerId: string; documentType: string; validTo: string | null; status: string }>> {
  const sb = getSupabase();
  const { data } = await sb
    .from('provider_documents')
    .select('provider_id, document_type, valid_to, status')
    .eq('legal_entity_id', legalEntityId)
    .neq('status', 'superseded');
  return (data ?? []).map((d) => ({
    providerId: String(d.provider_id),
    documentType: String(d.document_type),
    validTo: d.valid_to === null ? null : String(d.valid_to),
    status: String(d.status),
  }));
}

/** Archiva el documento (baja lógica). El archivo y el hash se conservan como evidencia. */
export async function archivarDocumento(documento: { id: string }): Promise<void> {
  const sb = getSupabase();
  const { data: usuario } = await sb.auth.getUser();
  if (!usuario.user) throw new Error('Se requiere sesión para archivar el documento.');
  const { error } = await sb
    .from('provider_documents')
    .update({
      status: 'superseded',
      superseded_by: usuario.user.id,
      superseded_at: new Date().toISOString(),
    })
    .eq('id', documento.id)
    .neq('status', 'superseded');
  if (error) throw new Error(`Archivando el documento: ${error.message}`);
}

/**
 * Genera alertas de expediente incompleto o vencido.
 *
 * Idempotente: el índice único parcial (`provider_id`, `alert_type` donde status='active')
 * evita duplicar la misma alerta al resincronizar. Devuelve cuántas se crearon.
 */
export async function generarAlertasExpediente(entrada: {
  organizationId: string;
  legalEntityId: string;
}): Promise<{ creadas: number; proveedoresIncompletos: number; total: number }> {
  const sb = getSupabase();
  const [{ data: proveedores }, documentos] = await Promise.all([
    sb
      .from('providers')
      .select('id, rfc, legal_name')
      .eq('legal_entity_id', entrada.legalEntityId)
      .eq('status', 'active'),
    listarDocumentosDeEntidad(entrada.legalEntityId),
  ]);

  const porProveedor = new Map<string, typeof documentos>();
  for (const d of documentos) {
    const arr = porProveedor.get(d.providerId) ?? [];
    arr.push(d);
    porProveedor.set(d.providerId, arr);
  }

  let creadas = 0;
  let incompletos = 0;
  const total = (proveedores ?? []).length;

  for (const p of proveedores ?? []) {
    const resumen = verificarExpediente(porProveedor.get(String(p.id)) ?? []);
    if (resumen.completo && resumen.porVencer === 0) continue;
    incompletos++;

    const alertas: Array<{ tipo: string; severidad: 'info' | 'warning' | 'critical'; titulo: string; mensaje: string }> = [];
    if (resumen.faltantes.includes('csf')) {
      alertas.push({
        tipo: 'csf_faltante',
        severidad: 'warning',
        titulo: 'Falta constancia de situación fiscal',
        mensaje: 'Sin CSF la deducción no tiene respaldo (Art. 27 LISR). Carga el documento en el expediente.',
      });
    } else if (resumen.csf.estado === 'vencido') {
      alertas.push({
        tipo: 'csf_vencida',
        severidad: 'critical',
        titulo: 'Constancia de situación fiscal vencida',
        mensaje: 'La CSF del proveedor está vencida: actualízala antes de deducir.',
      });
    } else if (resumen.csf.estado === 'por_vencer') {
      alertas.push({
        tipo: 'documento_por_vencer',
        severidad: 'info',
        titulo: 'CSF próxima a vencer',
        mensaje: `La CSF vence en ${resumen.csf.dias} día(s). Solicita la actualización.`,
      });
    }
    if (resumen.faltantes.includes('opinion_32d')) {
      alertas.push({
        tipo: 'opinion_32d_faltante',
        severidad: 'warning',
        titulo: 'Falta opinión 32-D',
        mensaje: 'Sin opinión de cumplimiento no se puede verificar el supuesto de Art. 69-B.',
      });
    } else if (resumen.opinion32d.estado === 'vencido') {
      alertas.push({
        tipo: 'opinion_32d_vencida',
        severidad: 'critical',
        titulo: 'Opinión 32-D vencida',
        mensaje: 'La opinión de cumplimiento está vencida: actualízala.',
      });
    }

    for (const a of alertas) {
      const { data: existente } = await sb
        .from('provider_alerts')
        .select('id')
        .eq('provider_id', String(p.id))
        .eq('alert_type', a.tipo)
        .eq('status', 'active')
        .maybeSingle();
      if (existente) continue;
      const { error } = await sb.from('provider_alerts').insert({
        organization_id: entrada.organizationId,
        legal_entity_id: entrada.legalEntityId,
        provider_id: String(p.id),
        alert_type: a.tipo,
        severity: a.severidad,
        title: a.titulo,
        message: a.mensaje,
        metadata: { rfc: p.rfc, origen: 'expediente' },
      });
      if (!error) creadas++;
    }
  }

  return { creadas, proveedoresIncompletos: incompletos, total };
}

/** Totales del expediente para la pantalla de proveedores. */
export function resumenCartera(resumenes: ResumenExpediente[]): {
  completos: number;
  incompletos: number;
  conVencidos: number;
  porcentaje: number;
} {
  const completos = resumenes.filter((r) => r.completo).length;
  const conVencidos = resumenes.filter((r) => r.vencidos > 0).length;
  const total = resumenes.length;
  return {
    completos,
    incompletos: total - completos,
    conVencidos,
    porcentaje: total === 0 ? 0 : redondear2((completos / total) * 100),
  };
}
