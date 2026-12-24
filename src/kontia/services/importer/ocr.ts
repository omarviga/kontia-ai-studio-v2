/**
 * KONTIA — OCR de estados de cuenta PDF e imágenes
 * ---------------------------------------------------------------------------
 * Pipeline optimizado:
 *   PDF → renderizado en canvas (pdf.js, escala 1.75) → escala de grises + alto contraste
 *       → canvas directo a Tesseract.js (sin toDataURL PNG) → texto por página.
 *
 * Optimizaciones respecto al flujo original:
 *  · Reutiliza workers persistentes de Tesseract en memoria (no recarga WASM ni modelos
 *    entre archivos consecutivos).
 *  · Paraleliza páginas con `createScheduler()` (hasta 2 workers concurrentes) liberando
 *    cada canvas inmediatamente al terminar su página para contener la memoria.
 *  · Pasa el `canvas` (o `File`) directamente a `recognize` evitando la serialización
 *    PNG base64 en el hilo principal.
 *  · Normaliza a escala de grises con realce de contraste para tablas bancarias sombreadas
 *    y usa `'spa'` por defecto (idioma único más veloz) con `PSM.SINGLE_BLOCK` y
 *    preservación de espacios entre columnas.
 */

export interface ProgresoOcr {
  fase: 'pdf' | 'pagina' | 'ocr' | 'listo';
  pagina: number;
  totalPaginas: number;
  porcentaje: number;
  mensaje: string;
}

export interface ResultadoOcr {
  texto: string;
  paginas: number;
  /** Tiempo total de OCR en ms (diagnóstico). */
  ms: number;
}

export interface OpcionesOcr {
  idioma?: 'spa' | 'spa+eng' | undefined;
  /** Escala de renderizado pdf.js (por defecto 1.75; balance óptimo nitidez/velocidad). */
  escala?: number | undefined;
  /** Máximo de workers Tesseract en paralelo para PDFs multipágina (por defecto 2). */
  concurrencia?: number | undefined;
  /** Convierte el canvas a grises + alto contraste antes de OCR (por defecto true). */
  preprocesarImagen?: boolean | undefined;
}

interface WorkerLike {
  recognize: (input: unknown) => Promise<{ data: { text?: unknown } }>;
  setParameters?: (params: Record<string, unknown>) => Promise<unknown>;
  terminate: () => Promise<unknown>;
}

interface SchedulerLike {
  addWorker: (worker: WorkerLike) => string;
  addJob: (action: 'recognize', input: unknown) => Promise<{ data: { text?: unknown } }>;
  terminate: () => Promise<unknown>;
}

const MAX_WORKERS_DEFECTO = 2;
const ESCALA_PDF_DEFECTO = 1.75;

const erroresComunes = (error: unknown): string => {
  const mensaje = error instanceof Error ? error.message : String(error);
  if (/worker|fetch|network|Failed to load/i.test(mensaje)) {
    return `No se pudo cargar el motor OCR (¿sin red para los datos de idioma?). ${mensaje}`;
  }
  return mensaje;
};

/**
 * Convierte un canvas RGBA en escala de grises con realce de contraste in-place
 * para acelerar el OCR y limpiar fondos sombreados o marcas de agua tenues.
 */
export function preprocesarCanvasOcr(
  contexto: CanvasRenderingContext2D,
  ancho: number,
  alto: number,
): void {
  if (
    ancho <= 0 ||
    alto <= 0 ||
    typeof contexto.getImageData !== 'function' ||
    typeof contexto.putImageData !== 'function'
  ) {
    return;
  }
  try {
    const img = contexto.getImageData(0, 0, ancho, alto);
    const data = img.data;
    const contraste = 1.35;
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i] ?? 0;
      const g = data[i + 1] ?? 0;
      const b = data[i + 2] ?? 0;
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const ajustado = (lum - 128) * contraste + 128;
      const gris = ajustado <= 0 ? 0 : ajustado >= 255 ? 255 : ajustado | 0;
      data[i] = gris;
      data[i + 1] = gris;
      data[i + 2] = gris;
    }
    contexto.putImageData(img, 0, 0);
  } catch {
    // Si el canvas está tainted o el entorno no soporta ImageData, continuamos sin preprocesar.
  }
}

interface PoolOcrCache {
  idioma: string;
  workers: WorkerLike[];
  scheduler: SchedulerLike | null;
}

let poolCache: PoolOcrCache | null = null;
let poolPromesa: Promise<PoolOcrCache> | null = null;
let progresoListenerActivo: ((porcentaje: number) => void) | null = null;

async function crearWorkerConfigurado(
  tesseract: {
    createWorker: (
      langs?: string,
      oem?: number,
      options?: Record<string, unknown>,
    ) => Promise<WorkerLike>;
    PSM?: Record<string, string>;
  },
  idioma: string,
): Promise<WorkerLike> {
  const trabajador = await tesseract.createWorker(idioma, 1, {
    logger: (m: { status?: string; progress?: number }) => {
      if (m.status === 'recognizing text' && typeof m.progress === 'number') {
        progresoListenerActivo?.(m.progress);
      }
    },
  });
  if (typeof trabajador.setParameters === 'function') {
    await trabajador.setParameters({
      tessedit_pageseg_mode: tesseract.PSM?.['SINGLE_BLOCK'] ?? '6',
      preserve_interword_spaces: '1',
      user_defined_dpi: '150',
    });
  }
  return trabajador;
}

async function obtenerPoolOcr(idioma: string, cantidadDeseada: number): Promise<PoolOcrCache> {
  const objetivo = Math.max(1, Math.min(MAX_WORKERS_DEFECTO, cantidadDeseada));

  if (poolPromesa) {
    await poolPromesa.catch(() => null);
  }

  if (poolCache && poolCache.idioma !== idioma) {
    await liberarWorkersOcr();
  }

  if (poolCache && poolCache.workers.length >= objetivo) {
    return poolCache;
  }

  const inicializar = async (): Promise<PoolOcrCache> => {
    const tesseract = (await import('tesseract.js')) as unknown as {
      createWorker: (
        langs?: string,
        oem?: number,
        options?: Record<string, unknown>,
      ) => Promise<WorkerLike>;
      createScheduler?: () => SchedulerLike;
      PSM?: Record<string, string>;
    };

    const actuales = poolCache?.workers ?? [];
    const faltantes = objetivo - actuales.length;
    const nuevos =
      faltantes > 0
        ? await Promise.all(
            Array.from({ length: faltantes }, () => crearWorkerConfigurado(tesseract, idioma)),
          )
        : [];
    const todos = [...actuales, ...nuevos];

    let scheduler = poolCache?.scheduler ?? null;
    if (!scheduler && typeof tesseract.createScheduler === 'function') {
      scheduler = tesseract.createScheduler();
      for (const w of todos) scheduler.addWorker(w);
    } else if (scheduler) {
      for (const w of nuevos) scheduler.addWorker(w);
    }

    poolCache = { idioma, workers: todos, scheduler };
    return poolCache;
  };

  poolPromesa = inicializar();
  try {
    return await poolPromesa;
  } catch (err) {
    await liberarWorkersOcr().catch(() => undefined);
    throw err;
  } finally {
    poolPromesa = null;
  }
}

/** Libera los workers persistentes de Tesseract (útil en tests o al desmontar). */
export async function liberarWorkersOcr(): Promise<void> {
  const actual = poolCache;
  poolCache = null;
  if (!actual) return;
  if (actual.scheduler) {
    await actual.scheduler.terminate().catch(() => undefined);
    return;
  }
  await Promise.all(actual.workers.map((w) => w.terminate().catch(() => undefined)));
}

export async function procesarImagenOcr(
  file: File,
  onProgreso?: (p: ProgresoOcr) => void,
  opciones: OpcionesOcr = {},
): Promise<ResultadoOcr> {
  const inicio = performance.now();
  const avisar = (p: ProgresoOcr) => onProgreso?.(p);
  const idioma = opciones.idioma ?? 'spa';

  avisar({
    fase: 'ocr',
    pagina: 1,
    totalPaginas: 1,
    porcentaje: 5,
    mensaje: 'Preparando motor OCR…',
  });

  progresoListenerActivo = (progress) => {
    avisar({
      fase: 'ocr',
      pagina: 1,
      totalPaginas: 1,
      porcentaje: 10 + Math.round(progress * 85),
      mensaje: `OCR ${Math.round(progress * 100)}%`,
    });
  };

  try {
    const pool = await obtenerPoolOcr(idioma, 1);
    const worker = pool.workers[0]!;
    const resultado = pool.scheduler
      ? await pool.scheduler.addJob('recognize', file)
      : await worker.recognize(file);
    avisar({ fase: 'listo', pagina: 1, totalPaginas: 1, porcentaje: 100, mensaje: 'Texto listo' });
    return {
      texto: String(resultado.data.text ?? '').trim(),
      paginas: 1,
      ms: Math.round(performance.now() - inicio),
    };
  } catch (e) {
    await liberarWorkersOcr().catch(() => undefined);
    throw new Error(erroresComunes(e));
  } finally {
    progresoListenerActivo = null;
  }
}

export async function procesarPdfOcr(
  file: File,
  onProgreso?: (p: ProgresoOcr) => void,
  opciones: OpcionesOcr = {},
): Promise<ResultadoOcr> {
  const inicio = performance.now();
  const avisar = (p: ProgresoOcr) => onProgreso?.(p);
  const idioma = opciones.idioma ?? 'spa';
  const escala = opciones.escala ?? ESCALA_PDF_DEFECTO;
  const preprocesar = opciones.preprocesarImagen ?? true;

  avisar({ fase: 'pdf', pagina: 0, totalPaginas: 0, porcentaje: 2, mensaje: 'Leyendo PDF…' });

  const pdfjs = await import('pdfjs-dist');
  // El worker se sirve como asset estático desde public/ (ver scripts/preparar-pdf-worker.mjs).
  // Evita el fallo de ?url con pnpm en el servidor de desarrollo.
  pdfjs.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';

  const data = new Uint8Array(await file.arrayBuffer());
  const tarea = pdfjs.getDocument({ data });
  const documento = await tarea.promise;
  const totalPaginas = documento.numPages;

  avisar({
    fase: 'pdf',
    pagina: 0,
    totalPaginas,
    porcentaje: 5,
    mensaje: `${totalPaginas} página(s) detectada(s)`,
  });

  const concurrencia = Math.max(
    1,
    Math.min(totalPaginas, opciones.concurrencia ?? MAX_WORKERS_DEFECTO),
  );
  const pool = await obtenerPoolOcr(idioma, concurrencia);
  const textos: string[] = new Array(totalPaginas);
  let completadas = 0;

  // pdf.js rinde mejor serializando `getPage + render` ligeramente mientras el OCR corre
  // en paralelo en ambos workers; así nunca se acumulan más de `concurrencia` canvases en RAM.
  let siguientePagina = 1;

  progresoListenerActivo = (progress) => {
    if (totalPaginas === 1) {
      avisar({
        fase: 'ocr',
        pagina: 1,
        totalPaginas: 1,
        porcentaje: 15 + Math.round(progress * 80),
        mensaje: `OCR página 1/1 · ${Math.round(progress * 100)}%`,
      });
    }
  };

  try {
    const correrLector = async (workerIdx: number) => {
      while (siguientePagina <= totalPaginas) {
        const pagina = siguientePagina++;
        avisar({
          fase: 'pagina',
          pagina,
          totalPaginas,
          porcentaje: 10 + Math.round((completadas / totalPaginas) * 85),
          mensaje: `Convirtiendo página ${pagina}/${totalPaginas} a imagen…`,
        });

        const paginaPdf = await documento.getPage(pagina);
        const viewport = paginaPdf.getViewport({ scale: escala });
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        try {
          const contexto = canvas.getContext('2d');
          if (!contexto) throw new Error('El navegador no pudo crear el canvas para la página.');
          await paginaPdf.render({ canvas, canvasContext: contexto, viewport }).promise;
          if (preprocesar) {
            preprocesarCanvasOcr(contexto, canvas.width, canvas.height);
          }

          avisar({
            fase: 'ocr',
            pagina,
            totalPaginas,
            porcentaje: 10 + Math.round(((completadas + 0.35) / totalPaginas) * 85),
            mensaje: `Extrayendo texto de imagen ${pagina}/${totalPaginas}…`,
          });

          const worker = pool.workers[workerIdx % pool.workers.length]!;
          const resultado = pool.scheduler
            ? await pool.scheduler.addJob('recognize', canvas)
            : await worker.recognize(canvas);

          textos[pagina - 1] = `--- PÁGINA ${pagina} ---\n${String(resultado.data.text ?? '').trim()}`;
          completadas++;
          avisar({
            fase: 'ocr',
            pagina,
            totalPaginas,
            porcentaje: 10 + Math.round((completadas / totalPaginas) * 85),
            mensaje: `Página ${completadas}/${totalPaginas} procesada`,
          });
        } finally {
          canvas.width = 0;
          canvas.height = 0;
          paginaPdf.cleanup();
        }
      }
    };

    await Promise.all(Array.from({ length: concurrencia }, (_, idx) => correrLector(idx)));
  } catch (e) {
    await liberarWorkersOcr().catch(() => undefined);
    throw new Error(erroresComunes(e));
  } finally {
    progresoListenerActivo = null;
    await tarea.destroy();
  }

  avisar({
    fase: 'listo',
    pagina: totalPaginas,
    totalPaginas,
    porcentaje: 100,
    mensaje: 'Texto listo',
  });
  return {
    texto: textos.filter(Boolean).join('\n\n'),
    paginas: totalPaginas,
    ms: Math.round(performance.now() - inicio),
  };
}
