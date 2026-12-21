// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Reglas Deterministas de Normalización e Idempotencia (P0-5)
 * 
 * Reglas de normalización aplicadas antes del cálculo de content_hash
 * para garantizar unicidad e idempotencia matemática entre bancos mexicanos.
 */

/**
 * Limpia y normaliza descripciones bancarias eliminando acentos, caracteres especiales
 * y colapsando espacios en blanco múltiples.
 */
export function normalizeDescription(rawDesc: string): string {
  if (!rawDesc) return '';
  return rawDesc
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '') // Remover diacríticos
    .toUpperCase()
    .replace(/[^A-Z0-9\s\-_.,/]/g, '') // Mantener caracteres alfanuméricos y puntuación contable
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Extrae la clave de rastreo / referencia numérica SPEI común en bancos mexicanos
 * (BBVA, Banorte, Santander, Banamex, HSBC).
 */
export function extractSpeiReference(text: string): string {
  if (!text) return '';
  const match = text.match(/(?:SPEI|TRANSF|REF|RASTREO|AUT|FOLIO)[:\s]*([0-9]{6,25})/i);
  if (match && match[1]) {
    return match[1].trim();
  }
  // Si hay una cadena de 8 o más números continuos en la referencia
  const digitMatch = text.match(/\b([0-9]{8,20})\b/);
  return digitMatch ? digitMatch[1] : '';
}

/**
 * Calcula el SHA-256 criptográfico para una cadena de texto usando Web Crypto API
 * con fallback determinista sincrónico para entornos herméticos.
 */
export async function calculateSha256(input: string): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle && typeof TextEncoder !== 'undefined') {
    try {
      const msgBuffer = new TextEncoder().encode(input);
      const hashBuffer = await crypto.subtle.digest('SHA-256', msgBuffer);
      const hashArray = Array.from(new Uint8Array(hashBuffer));
      return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
    } catch {
      // Fallback
    }
  }
  return fallbackSha256(input);
}

/**
 * Implementación de SHA-256 pura en TypeScript para garantizar determinismo inmediato.
 */
export function fallbackSha256(ascii: string): string {
  function rightRotate(value: number, amount: number) {
    return (value >>> amount) | (value << (32 - amount));
  }

  const mathPow = Math.pow;
  const maxWord = mathPow(2, 32);
  const lengthProperty = 'length';
  let i, j;
  let result = '';

  const words: number[] = [];
  const asciiBitLength = ascii[lengthProperty] * 8;

  let hash = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
  ];

  const k = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];

  let compositeBitLength = asciiBitLength;
  for (i = 0; i < ascii[lengthProperty]; i++) {
    words[i >> 2] |= (ascii.charCodeAt(i) & 0xff) << ((3 - (i % 4)) * 8);
  }

  words[compositeBitLength >> 5] |= 0x80 << (24 - (compositeBitLength % 32));
  words[(((compositeBitLength + 64) >> 9) << 4) + 15] = compositeBitLength;

  const w = new Array(64);
  for (i = 0; i < words[lengthProperty]; i += 16) {
    let a = hash[0], b = hash[1], c = hash[2], d = hash[3];
    let e = hash[4], f = hash[5], g = hash[6], h = hash[7];

    for (j = 0; j < 64; j++) {
      if (j < 16) {
        w[j] = words[j + i];
      } else {
        const gamma0 = rightRotate(w[j - 15], 7) ^ rightRotate(w[j - 15], 18) ^ (w[j - 15] >>> 3);
        const gamma1 = rightRotate(w[j - 2], 17) ^ rightRotate(w[j - 2], 19) ^ (w[j - 2] >>> 10);
        w[j] = (w[j - 16] + gamma0 + w[j - 7] + gamma1) | 0;
      }

      const s1 = rightRotate(e, 6) ^ rightRotate(e, 11) ^ rightRotate(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + s1 + ch + k[j] + w[j]) | 0;
      const s0 = rightRotate(a, 2) ^ rightRotate(a, 13) ^ rightRotate(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + maj) | 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) | 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) | 0;
    }

    hash[0] = (hash[0] + a) | 0;
    hash[1] = (hash[1] + b) | 0;
    hash[2] = (hash[2] + c) | 0;
    hash[3] = (hash[3] + d) | 0;
    hash[4] = (hash[4] + e) | 0;
    hash[5] = (hash[5] + f) | 0;
    hash[6] = (hash[6] + g) | 0;
    hash[7] = (hash[7] + h) | 0;
  }

  for (i = 0; i < 8; i++) {
    for (j = 3; j >= 0; j--) {
      const b = (hash[i] >> (j * 8)) & 0xff;
      result += b.toString(16).padStart(2, '0');
    }
  }

  return result;
}

/**
 * Genera el content_hash determinista estricto según la especificación P0-5.
 */
export function generateTransactionContentHash(params: {
  legalEntityId: string;
  bankAccountId: string;
  transactionDate: string;
  amount: number;
  extractedSpeiReference: string;
  balanceAfter: number;
}): string {
  const payload = [
    params.legalEntityId,
    params.bankAccountId,
    params.transactionDate,
    params.amount.toFixed(2),
    params.extractedSpeiReference || 'NO_SPEI',
    params.balanceAfter.toFixed(2)
  ].join('|');

  return fallbackSha256(payload);
}

/* ==========================================================================
   Fase 2 — Idempotencia de la capa de importación
   --------------------------------------------------------------------------
   Funciones añadidas para el flujo de importación (extractos bancarios y CFDI).

   ADVERTENCIA — los hashes NO son intercambiables:
     `generateTransactionContentHash` (Módulo 1) usa `extractedSpeiReference`
     —con el literal 'NO_SPEI'— y `balanceAfter`.
     `computeContentHash` (Fase 2) usa `reference`, `operation_number` y
     `balance_after`, con cadena vacía en vez de 'NO_SPEI'.
   Ambos producen hashes distintos para el mismo movimiento. Elige uno y sé
   consistente: la unicidad en la BD es `unique (bank_account_id, content_hash)`.
   ========================================================================== */

/**
 * Cadena determinista que se hashea para un movimiento importado.
 * Cambiar este formato invalida los hashes ya almacenados.
 */
export function buildContentHashPayload(params: {
  legal_entity_id: string;
  bank_account_id: string;
  transaction_date: string;
  amount: number;
  reference?: string | null;
  operation_number?: string | null;
  balance_after?: number | null;
}): string {
  return [
    params.legal_entity_id,
    params.bank_account_id,
    params.transaction_date,
    params.amount.toFixed(2),
    params.reference ?? '',
    params.operation_number ?? '',
    params.balance_after != null ? params.balance_after.toFixed(2) : ''
  ].join('|');
}

/** SHA-256 determinista de un movimiento bancario, para idempotencia. */
export function computeContentHash(params: {
  legal_entity_id: string;
  bank_account_id: string;
  transaction_date: string;
  amount: number;
  reference?: string | null;
  operation_number?: string | null;
  balance_after?: number | null;
}): string {
  return fallbackSha256(buildContentHashPayload(params));
}

/** SHA-256 del contenido de un archivo, para trazabilidad de la importación (P0-7). */
export function computeFileHash(content: string | ArrayBuffer): string {
  const text =
    typeof content === 'string'
      ? content
      : Array.from(new Uint8Array(content))
          .map((byte) => String.fromCharCode(byte))
          .join('');
  return fallbackSha256(text);
}
