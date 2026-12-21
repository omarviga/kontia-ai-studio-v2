/**
 * KONTIA — Rotación de master key y verificación de restore (Pilar 2)
 * ---------------------------------------------------------------------------
 * La rotación es MANUAL y auditada. Este módulo sólo transforma y verifica; el script decide si
 * escribe, y exige confirmación explícita. Nunca se ejecuta sola en producción.
 */
import { cifrarCredencial, descifrarCredencial, type CredencialCifrada } from './cryptoCredenciales';

export interface CredencialFila {
  id: string;
  legal_entity_id: string;
  campos: Record<string, CredencialCifrada | null>;
}

export interface CredencialRotada {
  id: string;
  campos: Record<string, CredencialCifrada>;
}

export async function rotarCredenciales(entrada: {
  filas: CredencialFila[];
  oldKey: string;
  newKey: string;
  newVersion: number;
}): Promise<{ rotadas: CredencialRotada[]; errores: string[] }> {
  if (entrada.oldKey === entrada.newKey) throw new Error('La nueva master key debe ser distinta.');
  const rotadas: CredencialRotada[] = [];
  const errores: string[] = [];
  for (const fila of entrada.filas) {
    const campos: Record<string, CredencialCifrada> = {};
    for (const [nombre, cifrada] of Object.entries(fila.campos)) {
      if (!cifrada) continue;
      try {
        const claro = await descifrarCredencial(cifrada, fila.legal_entity_id, entrada.oldKey);
        campos[nombre] = await cifrarCredencial(claro, fila.legal_entity_id, entrada.newKey, entrada.newVersion);
      } catch (e) {
        errores.push(`${fila.id}/${nombre}: no se pudo descifrar con la key anterior (${(e as Error).message}).`);
      }
    }
    if (Object.keys(campos).length) rotadas.push({ id: fila.id, campos });
  }
  return { rotadas, errores };
}

/** Respaldo de la key anterior cifrado con la key NUEVA (para recuperación rápida). */
export async function respaldarKeyAnterior(
  oldKey: string,
  newKey: string,
  oldVersion: number
): Promise<{ ciphertext: string; iv: string; version: number; sha256: string }> {
  const cifrado = await cifrarCredencial(oldKey, 'master-key-backup', newKey, oldVersion);
  const material = new TextEncoder().encode(`${oldVersion}:${cifrado.ciphertext}:${cifrado.nonce}`);
  const digest = await crypto.subtle.digest('SHA-256', material);
  return { ciphertext: cifrado.ciphertext, iv: cifrado.nonce, version: oldVersion, sha256: bytesAHex(new Uint8Array(digest)) };
}

export interface ConteoRestore {
  tabla: string;
  origen: number;
  staging: number;
}

export interface ResultadoRestore {
  ok: boolean;
  errores: string[];
}

/** Verifica integridad básica del restore: conteos, cadena de auditoría y credenciales. */
export function verificarRestore(entrada: {
  conteos: ConteoRestore[];
  cadenaAuditoriaOk: boolean;
  credencialesDescifrables: boolean;
  detalleCadena?: string;
}): ResultadoRestore {
  const errores: string[] = [];
  for (const c of entrada.conteos) {
    if (c.origen !== c.staging) errores.push(`Conteo distinto en ${c.tabla}: origen ${c.origen}, staging ${c.staging}.`);
  }
  if (!entrada.cadenaAuditoriaOk) errores.push(`Cadena de auditoría inválida${entrada.detalleCadena ? `: ${entrada.detalleCadena}` : '.'}`);
  if (!entrada.credencialesDescifrables) errores.push('Hay credenciales que no se descifran con la master key actual.');
  return { ok: errores.length === 0, errores };
}

function hexABytes(hex: string): Uint8Array {
  if (!/^[0-9a-f]*$/i.test(hex) || hex.length % 2 !== 0) throw new Error('Hex inválido.');
  return new Uint8Array(hex.match(/.{2}/g)?.map((b) => Number.parseInt(b, 16)) ?? []);
}
function bytesAHex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}
