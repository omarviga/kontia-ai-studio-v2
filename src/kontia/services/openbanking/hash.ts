/**
 * KONTIA — Hash canónico de movimientos bancarios
 * ---------------------------------------------------------------------------
 * POR QUÉ ES UN SOLO LUGAR
 *
 * El `content_hash` es lo que impide duplicar movimientos al re-sincronizar. Si el sandbox y el
 * adaptador de Belvo calcularan el hash de forma distinta, el mismo movimiento entraría dos veces
 * al cambiar de proveedor. Aquí vive una sola definición.
 *
 * QUÉ ENTRA Y QUÉ NO
 *
 * Entran: id externo del movimiento, fecha, dirección, importe (2 decimales), referencia y
 * descripción normalizada. NO entran campos volátiles del proveedor (timestamps de creación,
 * payload crudo, orden): si entraran, cada sincronización generaría hashes distintos.
 */

export async function sha256Hex(texto: string): Promise<string> {
  const datos = new TextEncoder().encode(texto);
  const digest = await crypto.subtle.digest('SHA-256', datos);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Normaliza para el hash: mayúsculas, sin acentos, espacios colapsados. */
export function normalizarParaHash(valor: string | null | undefined): string {
  return String(valor ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export interface MovimientoParaHash {
  externalMovementId: string;
  date: string;
  direction: 'credit' | 'debit';
  amount: number;
  reference?: string | null;
  description: string;
}

/**
 * Hash canónico: mismo movimiento en sandbox y Belvo → mismo hash.
 *
 * Estabilidad probada en `test:open-banking`: dos movimientos equivalentes con payload distinto
 * (campos extra del proveedor) producen el mismo hash; cambiar importe, fecha, dirección o
 * referencia produce hash distinto.
 */
export async function hashCanonicoMovimiento(m: MovimientoParaHash): Promise<string> {
  return sha256Hex(
    [
      normalizarParaHash(m.externalMovementId),
      m.date.slice(0, 10),
      m.direction,
      m.amount.toFixed(2),
      normalizarParaHash(m.reference),
      normalizarParaHash(m.description),
    ].join('|')
  );
}
