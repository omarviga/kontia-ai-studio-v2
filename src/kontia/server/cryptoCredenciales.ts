import { leerKeyVersion } from './masterKey';
/**
 * KONTIA — Cifrado de credenciales SAT en Node
 * ---------------------------------------------------------------------------
 * Réplica EXACTA de `supabase/functions/_shared/crypto.ts` (Deno), que a su vez coincide con
 * `workers/cfdi/credenciales.py` (Python):
 *
 *   master key (32 bytes, 64 hex)
 *     → HKDF-SHA256, salt "kontia-sat-credentials-v1", info "legal_entity:{id}", 32 bytes
 *     → data key por entidad
 *     → AES-256-GCM, nonce 12 bytes aleatorio, ciphertext en hex CON el tag al final
 *
 * POR QUÉ SE REPLICA Y NO SE IMPORTA
 *
 * `_shared/crypto.ts` lee la clave con `Deno.env` y este proceso es Node. Copiar 30 líneas es más
 * barato que adaptar el módulo de Deno; el riesgo de divergencia se controla con el cruce contra la
 * implementación de Python en `scripts/crear-empresa-demo.ts` (descifra lo que este módulo cifra).
 */

export const CURRENT_KEY_VERSION = 1;
const HKDF_SALT_TEXT = 'kontia-sat-credentials-v1';
const LONGITUD_NONCE = 12;

export interface CredencialCifrada {
  ciphertext: string;
  nonce: string;
  key_version: number;
}

function hexABytes(hex: string): Uint8Array {
  if (!/^[0-9a-f]*$/i.test(hex) || hex.length % 2 !== 0) {
    throw new Error('Hex inválido.');
  }
  return new Uint8Array(hex.match(/.{2}/g)?.map((b) => Number.parseInt(b, 16)) ?? []);
}

function bytesAHex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function textoABytes(texto: string): Uint8Array {
  return new TextEncoder().encode(texto);
}

/** TypeScript 5.7+ exige `BufferSource` con ArrayBuffer no compartido; se acota aquí. */
function fuente(bytes: Uint8Array): BufferSource {
  return bytes as unknown as BufferSource;
}

async function derivarDataKey(legalEntityId: string, masterKeyHex: string): Promise<CryptoKey> {
  if (!/^[0-9a-f]{64}$/i.test(masterKeyHex)) {
    throw new Error('KONTIA_MASTER_KEY debe ser exactamente 64 caracteres hexadecimales (32 bytes).');
  }
  const material = await crypto.subtle.importKey(
    'raw',
    fuente(hexABytes(masterKeyHex)),
    { name: 'HKDF' },
    false,
    ['deriveKey']
  );
  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: fuente(textoABytes(HKDF_SALT_TEXT)),
      info: fuente(textoABytes(`legal_entity:${legalEntityId}`)),
    },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

/** Cifra un valor con la data key de la entidad. */
export async function cifrarCredencial(
  plaintext: string,
  legalEntityId: string,
  masterKeyHex: string,
  keyVersion: number = leerKeyVersion()
): Promise<CredencialCifrada> {
  if (!plaintext) throw new Error('No se puede cifrar un valor vacío.');
  const dataKey = await derivarDataKey(legalEntityId, masterKeyHex);
  const nonce = crypto.getRandomValues(new Uint8Array(LONGITUD_NONCE));
  const cifrado = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: fuente(nonce) },
    dataKey,
    fuente(textoABytes(plaintext))
  );
  return {
    ciphertext: bytesAHex(new Uint8Array(cifrado)),
    nonce: bytesAHex(nonce),
    key_version: keyVersion,
  };
}

/** Descifra un valor (se usa para verificar el round-trip y los datos guardados). */
export async function descifrarCredencial(
  cifrada: CredencialCifrada,
  legalEntityId: string,
  masterKeyHex: string
): Promise<string> {
  const dataKey = await derivarDataKey(legalEntityId, masterKeyHex);
  const claro = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: fuente(hexABytes(cifrada.nonce)) },
    dataKey,
    fuente(hexABytes(cifrada.ciphertext))
  );
  return new TextDecoder().decode(claro);
}
