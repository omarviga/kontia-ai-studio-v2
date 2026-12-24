/**
 * KONTIA — Cargador unificado de `pdfjs-dist` + worker sincronizado
 * ---------------------------------------------------------------------------
 * Evita desajustes entre la versión de la API (`pdfjs-dist`) y el worker
 * (`The API version "..." does not match the Worker version "..."`):
 *   1) Resuelve primero el worker directamente desde `node_modules/pdfjs-dist`
 *      vía Vite `?url` (mismo paquete, URL con hash inmutable en build).
 *   2) Como respaldo, usa `/pdf.worker.min.mjs?v=<version>` desde `public/`
 *      invalidando caché de versiones previas en el navegador.
 */

let workerSrcCache: string | null = null;

async function resolverWorkerSrc(version?: string): Promise<string> {
  if (workerSrcCache) return workerSrcCache;
  try {
    const mod = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
    if (typeof mod.default === 'string' && mod.default.length > 0) {
      workerSrcCache = mod.default;
      return workerSrcCache;
    }
  } catch {
    // Fallback al asset estático en public/ si el bundler actual no resuelve ?url.
  }
  const fallback = version
    ? `/pdf.worker.min.mjs?v=${encodeURIComponent(version)}`
    : '/pdf.worker.min.mjs';
  workerSrcCache = fallback;
  return fallback;
}

export async function cargarPdfJs() {
  const pdfjs = await import('pdfjs-dist');
  const version =
    'version' in pdfjs && typeof pdfjs.version === 'string' ? pdfjs.version : undefined;
  pdfjs.GlobalWorkerOptions.workerSrc = await resolverWorkerSrc(version);
  return pdfjs;
}

export function resetPdfJsWorkerCacheParaPruebas(): void {
  workerSrcCache = null;
}
