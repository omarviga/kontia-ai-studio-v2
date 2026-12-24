/**
 * KONTIA — Extracción de capa de texto de PDFs digitales (antes de OCR)
 * ---------------------------------------------------------------------------
 * Defecto corregido: los estados de cuenta digitales (p. ej. BBVA) traen texto
 * incrustado legible, pero `FileImporterModal` llamaba primero a AnyDoc (solo
 * disponible en dev local) y al fallar mandaba el PDF directo a OCR (Tesseract),
 * produciendo ruido y «No se reconocieron movimientos».
 *
 * Estrategia:
 *   1. Leer la capa de texto incrustada con `pdf.js` (`page.getTextContent()`),
 *      reconstruyendo líneas visuales por coordenada Y y ordenando tokens por X.
 *   2. Si hay texto incrustado útil: parsear directamente SIN ejecutar OCR.
 *      (Si aun así no se reconocen movimientos, opcionalmente intentar AnyDoc y,
 *      si falla, devolver un error honesto de formato en vez de culpar al escaneo.)
 *   3. Solo cuando el PDF NO tiene capa de texto útil (escaneado): usar OCR local.
 */
import type { ParseResult } from '@/kontia/types/importer';
import type { ProgresoOcr, ResultadoOcr } from './ocr';
import { parsearTextoOcr } from './ocrParser';

/** Forma mínima de un item devuelto por `pdfjs` `page.getTextContent()`. */
export interface PdfTextItemLike {
  str?: string;
  transform?: number[];
  hasEOL?: boolean;
  width?: number;
}

export interface ResultadoTextoPdf {
  texto: string;
  paginas: number;
  caracteres: number;
  tieneTexto: boolean;
  ms: number;
}

export interface ResultadoExtraccionPdf {
  parseResult: ParseResult;
  contenido: string;
  etiqueta: string;
  origen: 'pdf_text' | 'anydoc' | 'ocr';
  /** Diagnóstico explícito para pruebas y telemetría local. */
  usoOcr: boolean;
}

export interface DependenciasExtraccionPdf {
  extraerTexto: (
    file: File,
    onProgreso?: (p: ProgresoOcr) => void
  ) => Promise<ResultadoTextoPdf>;
  ejecutarOcr: (
    file: File,
    onProgreso?: (p: ProgresoOcr) => void
  ) => Promise<ResultadoOcr>;
  convertirAnyDoc?: (file: File) => Promise<{ markdown: string; formato: string }>;
  parsear?: (
    texto: string,
    opciones?: { origen?: 'pdf_text' | 'ocr' | 'anydoc' }
  ) => ParseResult;
  onMensaje?: (mensaje: string) => void;
  onProgreso?: (porcentaje: number) => void;
  minCaracteresTexto?: number;
  /** Omite la capa de texto y AnyDoc; renderiza cada página PDF a imagen y ejecuta OCR directo. */
  forzarOcr?: boolean | undefined;
}

const MONTO_DECIMAL_RE = /^-?\$?\s?\d{1,3}(?:,\d{3})*\.\d{2}$|^-?\$?\s?\d+\.\d{2}$/;
const COL_CARGO_RE = /^(?:CARGOS?|RETIROS?|DEBE|EGRESOS?)$/i;
const COL_ABONO_RE = /^(?:ABONOS?|DEP[ÓO]SITOS?|HABER|INGRESOS?)$/i;
const COL_SALDO_RE = /^(?:SALDO|OPERACI[ÓO]N|LIQUIDACI[ÓO]N|BALANCE)$/i;
const FIN_TABLA_MOVIMIENTOS_RE =
  /^(?:TOTAL(?:ES)?\s+(?:DE\s+)?MOVIMIENTOS|TOTAL\s+IMPORTE|CUADRO\s+RESUMEN|GLOSARIO\s+DE\s+ABREVIATURAS|BBVA\s+MEXICO,?\s+S\.?\s*A\.?|ESTIMADO\s+CLIENTE|LA\s+GAT\s+REAL|CUIDA\s+EL\s+MEDIO\s+AMBIENTE)\b/i;

interface ColumnaTabla {
  role: 'CARGO' | 'ABONO' | 'SALDO';
  center: number;
  minX: number;
  maxX: number;
}

function detectarColumnasEnFila(tokens: Array<{ str: string; x: number; width: number }>): ColumnaTabla[] | null {
  const crudas: Array<{ role: 'CARGO' | 'ABONO' | 'SALDO'; center: number }> = [];
  let maxXCargoAbono = -Infinity;

  for (const tok of tokens) {
    const s = tok.str.trim();
    const center = tok.x + (tok.width > 0 ? tok.width / 2 : s.length * 3);
    if (COL_CARGO_RE.test(s)) {
      crudas.push({ role: 'CARGO', center });
      maxXCargoAbono = Math.max(maxXCargoAbono, center);
    } else if (COL_ABONO_RE.test(s)) {
      crudas.push({ role: 'ABONO', center });
      maxXCargoAbono = Math.max(maxXCargoAbono, center);
    }
  }

  const tieneCargo = crudas.some((c) => c.role === 'CARGO');
  const tieneAbono = crudas.some((c) => c.role === 'ABONO');
  if (!tieneCargo || !tieneAbono) return null;

  for (const tok of tokens) {
    const s = tok.str.trim();
    const center = tok.x + (tok.width > 0 ? tok.width / 2 : s.length * 3);
    if (COL_SALDO_RE.test(s) && center > maxXCargoAbono) {
      crudas.push({ role: 'SALDO', center });
    }
  }

  crudas.sort((a, b) => a.center - b.center);
  if (crudas.length < 2) return null;

  return crudas.map((col, idx) => {
    const prev = idx > 0 ? crudas[idx - 1] : null;
    const next = idx < crudas.length - 1 ? crudas[idx + 1] : null;
    const gapIzq = prev ? (col.center - prev.center) / 2 : Math.max(42, next ? (next.center - col.center) * 0.75 : 45);
    const minX = prev ? (prev.center + col.center) / 2 : col.center - gapIzq;
    const maxX = next ? (col.center + next.center) / 2 : Infinity;
    return {
      role: col.role,
      center: col.center,
      minX,
      maxX,
    };
  });
}

/**
 * Reconstruye líneas visuales a partir de los items de texto de una página PDF.
 * Agrupa por coordenada `y` (con tolerancia para ligeras variaciones de baseline)
 * y ordena cada renglón de izquierda a derecha por `x`. Si la página contiene
 * encabezados de tabla (`CARGOS` / `ABONOS` / `OPERACIÓN` / `LIQUIDACIÓN`),
 * etiqueta los importes según la columna exacta donde caen.
 */
export function agruparTextItemsEnLineas(
  items: PdfTextItemLike[],
  toleranciaY = 2.5
): string[] {
  interface Token {
    str: string;
    x: number;
    y: number;
    width: number;
  }

  const tokens: Token[] = [];
  for (const item of items) {
    const raw = typeof item.str === 'string' ? item.str : '';
    const str = raw.replace(/\u00a0/g, ' ').trim();
    if (!str) continue;
    const t = Array.isArray(item.transform) ? item.transform : [];
    const x = typeof t[4] === 'number' && Number.isFinite(t[4]) ? t[4] : 0;
    const y = typeof t[5] === 'number' && Number.isFinite(t[5]) ? t[5] : 0;
    const width = typeof item.width === 'number' && Number.isFinite(item.width) ? item.width : 0;
    tokens.push({ str, x, y, width });
  }

  if (tokens.length === 0) return [];

  // En PDF el eje Y crece hacia arriba: ordenamos de arriba hacia abajo.
  tokens.sort((a, b) => b.y - a.y || a.x - b.x);

  const grupos: Array<{ y: number; tokens: Token[] }> = [];
  for (const token of tokens) {
    const ultimo = grupos[grupos.length - 1];
    if (ultimo && Math.abs(ultimo.y - token.y) <= toleranciaY) {
      ultimo.tokens.push(token);
      // Promedio móvil para absorber pequeñas desviaciones dentro de una fila.
      ultimo.y = (ultimo.y * (ultimo.tokens.length - 1) + token.y) / ultimo.tokens.length;
    } else {
      grupos.push({ y: token.y, tokens: [token] });
    }
  }

  let columnasActivas: ColumnaTabla[] | null = null;

  return grupos
    .map((grupo) => {
      grupo.tokens.sort((a, b) => a.x - b.x);

      const textoPlano = grupo.tokens.map((t) => t.str).join(' ').replace(/\s+/g, ' ').trim();
      const encabezado = detectarColumnasEnFila(grupo.tokens);
      if (encabezado) {
        columnasActivas = encabezado;
        return textoPlano;
      }

      if (columnasActivas && FIN_TABLA_MOVIMIENTOS_RE.test(textoPlano)) {
        columnasActivas = null;
      }

      let linea = '';
      let prevFin = -Infinity;
      for (const tok of grupo.tokens) {
        let textoToken = tok.str;
        if (columnasActivas && MONTO_DECIMAL_RE.test(tok.str)) {
          const tokCenter = tok.x + (tok.width > 0 ? tok.width / 2 : 0);
          const col = columnasActivas.find((c) => tokCenter >= c.minX && tokCenter < c.maxX);
          if (col) {
            textoToken = `[${col.role}:${tok.str.replace(/\s+/g, '')}]`;
          }
        }

        if (!linea) {
          linea = textoToken;
        } else {
          const hueco = tok.x - prevFin;
          // Insertamos espacio salvo que los fragmentos pertenezcan a la misma palabra.
          linea += hueco > 1 || prevFin === -Infinity ? ` ${textoToken}` : textoToken;
        }
        prevFin = tok.width > 0 ? tok.x + tok.width : tok.x;
      }
      return linea.replace(/\s+/g, ' ').trim();
    })
    .filter((l) => l.length > 0);
}

/**
 * Determina si el texto extraído de la capa digital del PDF es suficiente para
 * evitar OCR (descarta escaneos que solo traen una marca de agua o pie de página).
 */
export function tieneCapaTextoUtil(texto: string, minCaracteres = 40): boolean {
  const alfanum = texto.replace(/--- PÁGINA \d+ ---/g, '').replace(/[^A-Za-zÁÉÍÓÚÜÑáéíóúüñ0-9]/g, '');
  return alfanum.length >= minCaracteres;
}

/** Extrae la capa de texto incrustada de un PDF usando pdf.js (sin canvas ni OCR). */
export async function extraerTextoPdf(
  file: File,
  onProgreso?: (p: ProgresoOcr) => void
): Promise<ResultadoTextoPdf> {
  const inicio = performance.now();
  const avisar = (p: ProgresoOcr) => onProgreso?.(p);

  avisar({ fase: 'pdf', pagina: 0, totalPaginas: 0, porcentaje: 5, mensaje: 'Leyendo texto del PDF…' });

  const { cargarPdfJs } = await import('@/kontia/lib/pdfjsLoader');
  const pdfjs = await cargarPdfJs();

  const data = new Uint8Array(await file.arrayBuffer());
  const tarea = pdfjs.getDocument({ data });
  const paginasTexto: string[] = [];
  let totalPaginas = 0;

  try {
    const documento = await tarea.promise;
    totalPaginas = documento.numPages;

    for (let pagina = 1; pagina <= totalPaginas; pagina++) {
      avisar({
        fase: 'pagina',
        pagina,
        totalPaginas,
        porcentaje: 10 + Math.round((pagina / totalPaginas) * 70),
        mensaje: `Extrayendo texto de la página ${pagina}/${totalPaginas}…`,
      });
      const paginaPdf = await documento.getPage(pagina);
      const contenido = await paginaPdf.getTextContent();
      const lineas = agruparTextItemsEnLineas(contenido.items as PdfTextItemLike[]);
      if (lineas.length > 0) {
        paginasTexto.push(`--- PÁGINA ${pagina} ---\n${lineas.join('\n')}`);
      }
      paginaPdf.cleanup();
    }
  } finally {
    await tarea.destroy();
  }

  const texto = paginasTexto.join('\n\n').trim();
  const caracteres = texto.replace(/--- PÁGINA \d+ ---/g, '').replace(/\s+/g, '').length;
  return {
    texto,
    paginas: totalPaginas,
    caracteres,
    tieneTexto: tieneCapaTextoUtil(texto),
    ms: Math.round(performance.now() - inicio),
  };
}

/**
 * Orquesta la lectura de un PDF bancario:
 *   1. Capa de texto incrustada (pdf.js) primero.
 *   2. Si hay texto incrustado: NO ejecuta OCR. Si el parser directo no encuentra
 *      movimientos, intenta AnyDoc (si está disponible); si tampoco, lanza error
 *      honesto de formato.
 *   3. Si NO hay texto incrustado: ejecuta OCR local.
 */
export async function extraerMovimientosPdf(
  file: File,
  deps: DependenciasExtraccionPdf
): Promise<ResultadoExtraccionPdf> {
  const parsear = deps.parsear ?? ((texto, opts) => parsearTextoOcr(texto, opts));
  const minChars = deps.minCaracteresTexto ?? 40;

  if (deps.forzarOcr) {
    deps.onMensaje?.(`${file.name}: convirtiendo PDF a imagen para extracción OCR directa…`);
    const ocr = await deps.ejecutarOcr(file, (p) => {
      deps.onMensaje?.(`${file.name}: ${p.mensaje}`);
      deps.onProgreso?.(Math.min(95, p.porcentaje));
    });
    const desdeOcr = parsear(ocr.texto, { origen: 'ocr' });
    if (desdeOcr.transactions.length === 0) {
      throw new Error(
        'No se reconocieron movimientos al convertir el PDF a imagen. ' +
          'Verifica que el estado de cuenta sea legible o usa el CSV/TXT del banco.'
      );
    }
    return {
      parseResult: desdeOcr,
      contenido: ocr.texto,
      etiqueta: `PDF imagen → OCR (${ocr.paginas} pág., ${ocr.ms} ms)`,
      origen: 'ocr',
      usoOcr: true,
    };
  }

  deps.onMensaje?.(`${file.name}: leyendo capa de texto del PDF…`);
  let capaTexto: ResultadoTextoPdf | null = null;
  let errorCapaTexto: unknown = null;

  try {
    capaTexto = await deps.extraerTexto(file, (p) => {
      deps.onMensaje?.(`${file.name}: ${p.mensaje}`);
      deps.onProgreso?.(Math.min(85, p.porcentaje));
    });
  } catch (err) {
    errorCapaTexto = err;
  }

  const hayTextoUtil =
    capaTexto !== null &&
    (capaTexto.tieneTexto && tieneCapaTextoUtil(capaTexto.texto, minChars));

  if (capaTexto && hayTextoUtil) {
    const desdeTexto = parsear(capaTexto.texto, { origen: 'pdf_text' });
    if (desdeTexto.transactions.length > 0) {
      return {
        parseResult: desdeTexto,
        contenido: capaTexto.texto,
        etiqueta: `PDF texto digital (${capaTexto.paginas} pág., ${capaTexto.ms} ms)`,
        origen: 'pdf_text',
        usoOcr: false,
      };
    }

    // Tiene texto incrustado, pero el parser lineal no encontró filas:
    // intentamos AnyDoc (si está disponible en el entorno), SIN caer en OCR.
    if (deps.convertirAnyDoc) {
      try {
        deps.onMensaje?.(`${file.name}: intentando conversión estructurada del PDF digital…`);
        const anydoc = await deps.convertirAnyDoc(file);
        const desdeAnyDoc = parsear(anydoc.markdown, { origen: 'anydoc' });
        if (desdeAnyDoc.transactions.length > 0) {
          return {
            parseResult: desdeAnyDoc,
            contenido: anydoc.markdown,
            etiqueta: `AnyDoc (${anydoc.formato.toUpperCase()})`,
            origen: 'anydoc',
            usoOcr: false,
          };
        }
      } catch {
        // AnyDoc es opcional; si no está disponible conservamos el error honesto.
      }
    }

    throw new Error(
      `El PDF contiene texto digital (${capaTexto.caracteres} caracteres en ${capaTexto.paginas} pág.), ` +
        'pero no se reconocieron movimientos con el formato actual. No se usó OCR. ' +
        'Exporta el estado de cuenta en CSV/TXT o revisa el formato de fechas e importes.'
    );
  }

  // Sin capa de texto útil (PDF escaneado o error leyendo capa de texto): fallback a OCR local.
  deps.onMensaje?.(
    errorCapaTexto
      ? `${file.name}: no se pudo leer la capa de texto; usando OCR local…`
      : `${file.name}: PDF sin capa de texto (escaneado); usando OCR local…`
  );
  const ocr = await deps.ejecutarOcr(file, (p) => {
    deps.onMensaje?.(`${file.name}: ${p.mensaje}`);
    deps.onProgreso?.(Math.min(95, p.porcentaje));
  });
  const desdeOcr = parsear(ocr.texto, { origen: 'ocr' });
  if (desdeOcr.transactions.length === 0) {
    throw new Error(
      'No se reconocieron movimientos. Revisa la calidad del PDF (escaneo legible, sin inclinación) ' +
        'o usa el CSV/TXT del banco.'
    );
  }
  return {
    parseResult: desdeOcr,
    contenido: ocr.texto,
    etiqueta: `PDF OCR (${ocr.paginas} pág., ${ocr.ms} ms)`,
    origen: 'ocr',
    usoOcr: true,
  };
}
