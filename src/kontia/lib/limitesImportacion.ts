/**
 * KONTIA — Límites de importación masiva de XML
 * ---------------------------------------------------------------------------
 * Ampliados para cargas masivas del SAT. El total del lote se valida antes de procesar.
 */

export const MAX_ARCHIVOS_LOTE = 300;
export const MAX_BYTES_LOTE = 100 * 1024 * 1024; // 100 MB
export const MAX_BYTES_ARCHIVO = 2 * 1024 * 1024; // 2 MB por XML
export const MAX_BYTES_ZIP = 100 * 1024 * 1024; // 100 MB por ZIP del SAT

/** Motivo de rechazo de UN archivo (por nombre), o null si es válido. Permite rechazar solo los inválidos y conservar el resto del lote. */
export function validarArchivo(nombre: string, size: number): string | null {
  if (!size) return `${nombre}: archivo vacío.`;
  if (size > MAX_BYTES_ARCHIVO) return `${nombre}: supera los ${Math.round(MAX_BYTES_ARCHIVO / 1024 / 1024)} MB por XML.`;
  return null;
}

/** Devuelve el motivo de rechazo del lote, o null si es válido. */
export function validarLote(files: Array<{ size: number }>): string | null {
  if (files.length > MAX_ARCHIVOS_LOTE) {
    return `Máximo ${MAX_ARCHIVOS_LOTE} archivos por lote. No se importó ninguno.`;
  }
  const total = files.reduce((n, f) => n + f.size, 0);
  if (total > MAX_BYTES_LOTE) {
    return `El lote supera ${Math.round(MAX_BYTES_LOTE / 1024 / 1024)} MB. Divídelo en varios. No se importó ninguno.`;
  }
  return null;
}
