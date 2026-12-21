/**
 * KONTIA — Importación de metadata CFDI del SAT a `sat_metadata_documents`
 * ---------------------------------------------------------------------------
 * QUÉ HACE
 *
 * Toma el archivo de metadata de descarga masiva (12 columnas, ver `satMetadata.ts`) y lo mapea a
 * la tabla de staging `sat_metadata_documents`. Idempotente: deduplica por (organización, uuid).
 *
 * QUÉ NO INVENTA
 *
 * La metadata NO trae subtotal, impuestos, uso de CFDI, régimen fiscal, forma de pago ni sellos.
 * Esos campos no existen aquí: se completan al importar el XML. Por eso la metadata es el
 * **universo de comprobantes** (sirve para detectar faltantes), no la fuente del cálculo fiscal.
 *
 * FECHAS: la metadata usa hora local del SAT (`2026-03-02 10:42:22`). Se interpreta como
 * `America/Mexico_City` (`-06:00`), igual que los CFDI ya cargados.
 */
import type { FilaMetadata } from '@/kontia/server/satMetadata';

export interface DestinoImportacion {
  organizationId: string;
  legalEntityId: string;
}

export interface DocumentoMetadataStaging {
  organization_id: string;
  legal_entity_id: string;
  uuid: string;
  rfc_emisor: string;
  nombre_emisor: string;
  rfc_receptor: string;
  nombre_receptor: string;
  pac: string;
  fecha_emision: string | null;
  fecha_certificacion: string | null;
  monto: number | null;
  efecto: string;
  estatus: string;
  fecha_cancelacion: string | null;
  fuente: string;
}

/** Convierte `YYYY-MM-DD HH:mm:ss` (hora local del SAT) a ISO con offset de Ciudad de México. */
export function fechaSatAISO(valor: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(valor.trim());
  if (!m) return null;
  return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}-06:00`;
}

/** Mapea una fila de metadata al registro de staging. */
export function mapearFilaAMetadata(
  fila: FilaMetadata,
  destino: DestinoImportacion
): DocumentoMetadataStaging {
  return {
    organization_id: destino.organizationId,
    legal_entity_id: destino.legalEntityId,
    uuid: fila.uuid.toUpperCase(),
    rfc_emisor: fila.rfcEmisor.toUpperCase(),
    nombre_emisor: fila.nombreEmisor,
    rfc_receptor: fila.rfcReceptor.toUpperCase(),
    nombre_receptor: fila.nombreReceptor,
    pac: fila.pac,
    fecha_emision: fechaSatAISO(fila.fechaEmision),
    fecha_certificacion: fechaSatAISO(fila.fechaCertificacionSat),
    monto: fila.monto,
    efecto: fila.efecto,
    estatus: fila.estatus,
    fecha_cancelacion: fila.fechaCancelacion ? fechaSatAISO(fila.fechaCancelacion) : null,
    fuente: 'metadata_descarga_masiva',
  };
}
