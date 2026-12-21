/**
 * KONTIA — F-12: hash de snapshot que cubre inputs, outputs y resultado.
 * ---------------------------------------------------------------------------
 * snapshot_hash = SHA-256(ruleSetVersion | inputsHash | outputsHash | resultHash)
 *
 * Determinista:
 *  · JSON canónico con claves ordenadas recursivamente.
 *  · Sin timestamps, IP, hostname, Math.random ni datos volátiles.
 *  · Mismo input/output/resultado ⇒ mismo hash en cualquier máquina.
 */
export interface HashesSnapshot {
  inputsHash: string;
  outputsHash: string;
  resultHash: string;
  snapshotHash: string;
}

function ordenar(valor: unknown): unknown {
  if (Array.isArray(valor)) return valor.map(ordenar);
  if (valor && typeof valor === 'object') {
    const objeto = valor as Record<string, unknown>;
    const salida: Record<string, unknown> = {};
    for (const clave of Object.keys(objeto).sort()) salida[clave] = ordenar(objeto[clave]);
    return salida;
  }
  return valor;
}

/** JSON canónico: claves ordenadas en todos los niveles. No incluye fechas ni azar. */
export function canonicalJson(valor: unknown): string {
  return JSON.stringify(ordenar(valor));
}

async function sha256Hex(texto: string): Promise<string> {
  const bytes = new TextEncoder().encode(texto);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function calcularHashesSnapshot(entrada: {
  ruleSetVersion: string;
  inputsHash: string;
  outputs: unknown;
  result: unknown;
}): Promise<HashesSnapshot> {
  if (!entrada.ruleSetVersion || !entrada.inputsHash) {
    throw new Error('El snapshot exige versión de reglas y hash de inputs.');
  }
  const outputsHash = await sha256Hex(canonicalJson(entrada.outputs));
  const resultHash = await sha256Hex(canonicalJson(entrada.result));
  const snapshotHash = await sha256Hex(
    `${entrada.ruleSetVersion}|${entrada.inputsHash}|${outputsHash}|${resultHash}`
  );
  return { inputsHash: entrada.inputsHash, outputsHash, resultHash, snapshotHash };
}
