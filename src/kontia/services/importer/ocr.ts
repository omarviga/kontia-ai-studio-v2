/**
 * KONTIA — OCR de estados de cuenta PDF
 * ---------------------------------------------------------------------------
 * Pipeline: PDF → imagen por página (pdf.js) → OCR (tesseract.js) → texto.
 *
 * Decisiones:
 *  · El OCR corre **en el navegador**: el PDF y las imágenes no se suben a un servidor.
 *  · Se renderiza a escala 2 para que el texto de estados de cuenta scaneados sea legible.
 *  · Las páginas se procesan una por una y se liberan, para no llenar la memoria (~1 GB).
 *  · El idioma es `spa+eng` porque los extractos mexicanos mezclan español, RFC y números.
 *  · Tesseract descarga los datos de idioma la primera vez (requiere red). Si falla, el error
 *    se propaga y la importación no inventa movimientos.
 *
 * El texto resultante se interpreta con `parsearTextoOcr` (probado con fixtures).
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

const erroresComunes = (error: unknown): string => {
  const mensaje = error instanceof Error ? error.message : String(error);
  if (/worker|fetch|network|Failed to load/i.test(mensaje)) {
    return `No se pudo cargar el motor OCR (¿sin red para los datos de idioma?). ${mensaje}`;
  }
  return mensaje;
};

export async function procesarImagenOcr(
  file: File,
  onProgreso?: (p: ProgresoOcr) => void
): Promise<ResultadoOcr> {
  const inicio = performance.now();
  const avisar = (p: ProgresoOcr) => onProgreso?.(p);
  avisar({ fase: 'ocr', pagina: 1, totalPaginas: 1, porcentaje: 5, mensaje: 'Preparando imagen…' });
  const { createWorker } = await import('tesseract.js');
  const trabajador = await createWorker('spa+eng', 1, {
    logger: (m) => {
      if (m.status === 'recognizing text') {
        avisar({ fase: 'ocr', pagina: 1, totalPaginas: 1, porcentaje: 10 + Math.round(m.progress * 85), mensaje: 'OCR ' + Math.round(m.progress * 100) + '%' });
      }
    },
  });
  try {
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const lector = new FileReader();
      lector.onload = () => resolve(String(lector.result ?? ''));
      lector.onerror = () => reject(new Error('No se pudo leer la imagen.'));
      lector.readAsDataURL(file);
    });
    const { data: resultado } = await trabajador.recognize(dataUrl);
    return { texto: String(resultado.text ?? '').trim(), paginas: 1, ms: Math.round(performance.now() - inicio) };
  } catch (e) {
    throw new Error(erroresComunes(e));
  } finally {
    await trabajador.terminate();
  }
}

export async function procesarPdfOcr(
  file: File,
  onProgreso?: (p: ProgresoOcr) => void
): Promise<ResultadoOcr> {
  const inicio = performance.now();
  const avisar = (p: ProgresoOcr) => onProgreso?.(p);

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

  const { createWorker } = await import('tesseract.js');
  const trabajador = await createWorker('spa+eng', 1, {
    logger: (m) => {
      if (m.status === 'recognizing text') {
        avisar({
          fase: 'ocr',
          pagina: 0,
          totalPaginas,
          porcentaje: 10 + Math.round(m.progress * 85),
          mensaje: `OCR ${Math.round(m.progress * 100)}%`,
        });
      }
    },
  });

  const textos: string[] = [];
  try {
    for (let pagina = 1; pagina <= totalPaginas; pagina++) {
      avisar({
        fase: 'pagina',
        pagina,
        totalPaginas,
        porcentaje: 10 + Math.round(((pagina - 1) / totalPaginas) * 80),
        mensaje: `Renderizando página ${pagina}/${totalPaginas}…`,
      });
      const paginaPdf = await documento.getPage(pagina);
      const viewport = paginaPdf.getViewport({ scale: 2 });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const contexto = canvas.getContext('2d');
      if (!contexto) throw new Error('El navegador no pudo crear el canvas para la página.');
      await paginaPdf.render({ canvas, canvasContext: contexto, viewport }).promise;
      const imagen = canvas.toDataURL('image/png');
      canvas.width = 0;
      canvas.height = 0;

      avisar({
        fase: 'ocr',
        pagina,
        totalPaginas,
        porcentaje: 10 + Math.round(((pagina - 0.5) / totalPaginas) * 80),
        mensaje: `OCR de la página ${pagina}/${totalPaginas}…`,
      });
      const { data: resultado } = await trabajador.recognize(imagen);
      textos.push(`--- PÁGINA ${pagina} ---\n${String(resultado.text ?? '').trim()}`);
    }
  } finally {
    await trabajador.terminate();
    await tarea.destroy();
  }

  avisar({ fase: 'listo', pagina: totalPaginas, totalPaginas, porcentaje: 100, mensaje: 'Texto listo' });
  return {
    texto: textos.join('\n\n'),
    paginas: totalPaginas,
    ms: Math.round(performance.now() - inicio),
  };
}
