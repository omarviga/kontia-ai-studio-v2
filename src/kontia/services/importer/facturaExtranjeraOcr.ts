import { procesarImagenOcr, procesarPdfOcr, type ProgresoOcr } from './ocr';
import { extraerFacturaExtranjera, type FacturaExtranjeraExtraida } from './ocrFacturaExtranjera';

export interface ResultadoFacturaOcr {
  texto: string;
  extraida: FacturaExtranjeraExtraida;
  ms: number;
  paginas: number;
  origen: 'pdf' | 'imagen';
}

/** OCR local en el navegador; el archivo no se sube a un servidor. */
export async function procesarFacturaExtranjera(
  file: File,
  onProgreso?: (p: ProgresoOcr) => void
): Promise<ResultadoFacturaOcr> {
  const nombre = file.name.toLowerCase();
  let resultado;
  let origen: 'pdf' | 'imagen';
  if (nombre.endsWith('.pdf') || file.type === 'application/pdf') {
    resultado = await procesarPdfOcr(file, onProgreso);
    origen = 'pdf';
  } else if (file.type.startsWith('image/')) {
    resultado = await procesarImagenOcr(file, onProgreso);
    origen = 'imagen';
  } else {
    throw new Error('Formato no soportado. Sube la factura en PDF o imagen (JPG/PNG/WebP).');
  }
  return { texto: resultado.texto, extraida: extraerFacturaExtranjera(resultado.texto), ms: resultado.ms, paginas: resultado.paginas, origen };
}
