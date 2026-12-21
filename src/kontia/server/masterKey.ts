/**
 * KONTIA — Acceso único a la master key (Pilar 2)
 * ---------------------------------------------------------------------------
 * Regla: si `KONTIA_MASTER_KEY` no existe o es inválida, se lanza un error EXPLÍCITO.
 * Nunca se usa una clave por defecto, cadena vacía ni "modo sin cifrado".
 */
export const MASTER_KEY_ENV = 'KONTIA_MASTER_KEY';
export const MASTER_KEY_VERSION_ENV = 'KONTIA_MASTER_KEY_VERSION';

export function leerMasterKey(env: NodeJS.ProcessEnv = process.env): string {
  const key = String(env[MASTER_KEY_ENV] ?? '').trim();
  if (!key) {
    throw new Error(
      'KONTIA_MASTER_KEY no configurada. Define el secreto de 64 caracteres hex antes de cifrar, descifrar o rotar credenciales.'
    );
  }
  if (!/^[0-9a-f]{64}$/i.test(key)) {
    throw new Error('KONTIA_MASTER_KEY debe ser exactamente 64 caracteres hexadecimales (32 bytes).');
  }
  return key.toLowerCase();
}

export function leerKeyVersion(env: NodeJS.ProcessEnv = process.env): number {
  const raw = String(env[MASTER_KEY_VERSION_ENV] ?? '1').trim();
  const version = Number(raw);
  if (!Number.isInteger(version) || version < 1) {
    throw new Error('KONTIA_MASTER_KEY_VERSION debe ser un entero mayor o igual a 1.');
  }
  return version;
}

export function generarMasterKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Sólo para logs: nunca imprimir la key completa. */
export function enmascararKey(key: string): string {
  if (key.length < 12) return '***';
  return `${key.slice(0, 4)}…${key.slice(-4)}`;
}

/** Verifica que dos keys distintas no se confundan en una rotación. */
export function validarRotacion(oldKey: string, newKey: string): void {
  if (!/^[0-9a-f]{64}$/i.test(oldKey) || !/^[0-9a-f]{64}$/i.test(newKey)) {
    throw new Error('Las master keys deben ser 64 caracteres hexadecimales.');
  }
  if (oldKey.toLowerCase() === newKey.toLowerCase()) {
    throw new Error('La nueva master key debe ser distinta de la anterior.');
  }
}
