/**
 * KONTIA — Generador de UUID v4 que funciona en cualquier contexto
 * ---------------------------------------------------------------------------
 * `crypto.randomUUID()` sólo existe en contextos seguros (HTTPS o localhost).
 * Servida por HTTP plano (por ejemplo, por IP de LAN: http://192.168.1.97:3000),
 * la app rompía con «crypto.randomUUID is not a function» en cuanto el flujo
 * generaba su primer UUID. Medido 2026-12-04: «Buscar coincidencias» en
 * Conciliación falló 3 veces (2 antes de recargar, 1 después) sin cambiar
 * ningún contador. El primer `crypto.randomUUID()` de ese flujo es el `matchId`
 * de `reconciliationService.runReconciliation`, que sólo se alcanza cuando el
 * motor encuentra un match — por eso el defecto apareció al corregir el seed
 * (antes, con 0 propuestas, nunca se llegaba a esa línea).
 *
 * `generarUuid()` usa `crypto.randomUUID()` cuando existe y, si no, genera un
 * UUID v4 válido con `crypto.getRandomValues()` (disponible también en
 * contextos no seguros) o, en último caso, con `Math.random()`.
 */
export function generarUuid(): string {
  const cripto = (globalThis as unknown as { crypto?: Crypto }).crypto;
  if (cripto && typeof cripto.randomUUID === 'function') {
    return cripto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (cripto && typeof cripto.getRandomValues === 'function') {
    cripto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  // Versión 4 y variante RFC 4122 (10xx), aplicadas dentro del mapeo para no
  // leer por índice (así el archivo pasa también el typecheck estricto).
  const hex = Array.from(bytes, (b, i) => {
    let v = b;
    if (i === 6) v = (v & 0x0f) | 0x40;
    if (i === 8) v = (v & 0x3f) | 0x80;
    return v.toString(16).padStart(2, '0');
  }).join('');
  return (
    hex.slice(0, 8) +
    '-' +
    hex.slice(8, 12) +
    '-' +
    hex.slice(12, 16) +
    '-' +
    hex.slice(16, 20) +
    '-' +
    hex.slice(20)
  );
}
