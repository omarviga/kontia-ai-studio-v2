// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/** Utilidades puras de monitoreo: saneamiento, fingerprint, p95 y frescura de jobs. */
const SECRETAS = /(password|contrasena|token|secret|api[_-]?key|authorization|cookie|fiel|ciec|clave|private[_-]?key)/i;
const SENSIBLE = /(<\?xml|<cfdi:|<Complemento|contenido completo|raw_data)/i;
export function sanitizarTexto(valor: unknown, max = 500): string {
  const texto = String(valor ?? '').replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!texto) return '';
  const recortado = SENSIBLE.test(texto) ? '[contenido sensible omitido]' : texto;
  return recortado.slice(0, max);
}
export function sanitizarContexto(entrada: unknown): Record<string, unknown> {
  if (!entrada || typeof entrada !== 'object' || Array.isArray(entrada)) return {};
  const salida: Record<string, unknown> = {};
  for (const [clave, valor] of Object.entries(entrada as Record<string, unknown>).slice(0, 30)) {
    if (SECRETAS.test(clave)) continue;
    if (typeof valor === 'string') salida[clave] = sanitizarTexto(valor, 300);
    else if (typeof valor === 'number' || typeof valor === 'boolean' || valor === null) salida[clave] = valor;
    else if (Array.isArray(valor)) salida[clave] = valor.slice(0, 10).map((v) => typeof v === 'string' ? sanitizarTexto(v, 200) : null);
  }
  return salida;
}
export function fingerprint(kind: string, route: string, message: string): string {
  const normalizado = (kind + '|' + route + '|' + message).toLowerCase().replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/gi, ':id').replace(/\d+/g, ':n').replace(/\s+/g, ' ').trim();
  let h = 2166136261;
  for (let i = 0; i < normalizado.length; i++) { h ^= normalizado.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(16).padStart(8, '0');
}
export function percentil(valores: number[], p: number): number {
  if (!valores.length) return 0;
  const orden = [...valores].sort((a, b) => a - b);
  const idx = Math.min(orden.length - 1, Math.max(0, Math.ceil((p / 100) * orden.length) - 1));
  return Math.round(orden[idx] * 100) / 100;
}
export interface EstadoJob { estado: 'ok' | 'warn' | 'error' | 'unknown'; detalle: string; }
export function evaluarJob(ultima: { status?: string; started_at?: string } | null | undefined, horasEsperadas: number, ahora = Date.now()): EstadoJob {
  if (!ultima) return { estado: 'unknown', detalle: 'Sin ejecuciones registradas.' };
  if (ultima.status === 'failed') return { estado: 'error', detalle: 'Última ejecución fallida.' };
  if (!ultima.started_at) return { estado: 'unknown', detalle: 'Sin fecha de ejecución.' };
  const horas = (ahora - new Date(ultima.started_at).getTime()) / 3600000;
  if (horas > horasEsperadas) return { estado: 'warn', detalle: 'Sin ejecución en la ventana esperada (' + Math.round(horas) + ' h).' };
  return { estado: 'ok', detalle: 'Última ejecución dentro de la ventana.' };
}
