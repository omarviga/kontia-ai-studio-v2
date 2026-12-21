// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Utilidades compartidas de parseo de extractos bancarios
 * ---------------------------------------------------------------------------
 * Los bancos mexicanos exportan CSV/XLSX con diferencias importantes:
 *   - Separador de columnas: coma o punto y coma.
 *   - Fecha: DD/MM/YYYY, YYYY-MM-DD o DD-MMM-YYYY.
 *   - Importes: "1,234.56" (anglosajón) o "1.234,56" (europeo),
 *     negativos entre paréntesis, o con signo.
 *   - Encabezado precedido de varias líneas de membrete.
 *
 * Estas utilidades centralizan esas variantes para que cada parser de banco sea
 * sólo un mapeo de columnas.
 */

const MONTHS_ES: Record<string, string> = {
  ENE: '01', FEB: '02', MAR: '03', ABR: '04', MAY: '05', JUN: '06',
  JUL: '07', AGO: '08', SEP: '09', OCT: '10', NOV: '11', DIC: '12',
  JAN: '01', APR: '04', AUG: '08', DEC: '12',
};

/**
 * Convierte un importe bancario a número.
 * Devuelve `null` cuando la celda está vacía o no representa un número, para
 * poder distinguir "celda vacía" de "cero".
 */
export function parseAmount(input: string | null | undefined): number | null {
  if (input == null) return null;
  let text = String(input).trim();
  if (!text) return null;

  // Negativo entre paréntesis: (1,234.56)
  let negative = false;
  if (/^\(.*\)$/.test(text)) {
    negative = true;
    text = text.slice(1, -1);
  }

  // Quitar símbolos de moneda, espacios y letras (MXN, USD, $)
  text = text.replace(/[^\d.,+-]/g, '');
  if (!text) return null;

  if (text.startsWith('-')) {
    negative = true;
    text = text.slice(1);
  }
  text = text.replace(/\+/g, '');

  const lastComma = text.lastIndexOf(',');
  const lastDot = text.lastIndexOf('.');

  if (lastComma !== -1 && lastDot !== -1) {
    // El último separador es el decimal; el otro es de miles.
    if (lastComma > lastDot) {
      text = text.replace(/\./g, '').replace(',', '.');
    } else {
      text = text.replace(/,/g, '');
    }
  } else if (lastComma !== -1) {
    // Sólo comas: decimal si deja 1-2 dígitos a la derecha, si no es de miles.
    const decimals = text.length - lastComma - 1;
    text = decimals >= 1 && decimals <= 2 ? text.replace(',', '.') : text.replace(/,/g, '');
  } else if (lastDot !== -1) {
    const decimals = text.length - lastDot - 1;
    if (decimals === 3) {
      // "1.234" — miles, no decimales.
      text = text.replace(/\./g, '');
    }
  }

  const value = Number.parseFloat(text);
  if (!Number.isFinite(value)) return null;
  return negative ? -Math.abs(value) : value;
}

/** Normaliza una fecha bancaria a `YYYY-MM-DD`. Devuelve `null` si no se reconoce. */
export function parseBankDate(input: string | null | undefined): string | null {
  if (input == null) return null;
  const text = String(input).trim();
  if (!text) return null;

  // YYYY-MM-DD o YYYY/MM/DD
  let m = text.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;

  // DD/MM/YYYY, DD-MM-YYYY, DD.MM.YYYY (formato mexicano: día primero)
  m = text.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/);
  if (m) {
    const year = m[3].length === 2 ? `20${m[3]}` : m[3];
    return `${year}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  }

  // DD-MMM-YYYY (ej. 05-OCT-2026)
  m = text.match(/^(\d{1,2})[-/\s]([A-Za-zÁÉÍÓÚ]{3})[-/\s](\d{2,4})/);
  if (m) {
    const month = MONTHS_ES[m[2].toUpperCase()];
    if (month) {
      const year = m[3].length === 2 ? `20${m[3]}` : m[3];
      return `${year}-${month}-${m[1].padStart(2, '0')}`;
    }
  }

  return null;
}

/** Detecta el separador de columnas dominante en una muestra de texto. */
export function detectDelimiter(content: string): string {
  const sample = content.split(/\r?\n/).slice(0, 40).join('\n');
  const candidates = [',', ';', '\t', '|'];
  let best = ',';
  let bestCount = 0;
  for (const candidate of candidates) {
    const count = sample.split(candidate).length - 1;
    if (count > bestCount) {
      bestCount = count;
      best = candidate;
    }
  }
  return best;
}

/** Divide una línea CSV respetando comillas dobles. */
export function parseDelimitedLine(line: string, delimiter: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (char === delimiter && !inQuotes) {
      result.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  result.push(current);

  return result.map((s) => s.trim().replace(/^"|"$/g, ''));
}

/**
 * Encuentra la fila de encabezado: la primera línea que contenga todas las
 * palabras clave indicadas. Evita confundir el membrete del banco con el header.
 */
export function findHeaderLineIndex(
  lines: string[],
  requiredKeywords: string[],
  searchLimit = 60
): number {
  const limit = Math.min(lines.length, searchLimit);
  for (let i = 0; i < limit; i++) {
    const normalized = lines[i].toUpperCase();
    if (requiredKeywords.every((kw) => normalized.includes(kw.toUpperCase()))) {
      return i;
    }
  }
  return -1;
}

/** Índice de una columna por coincidencia parcial de nombre en el encabezado. */
export function findColumnIndex(
  header: string[],
  candidates: string[]
): number {
  for (const candidate of candidates) {
    const index = header.findIndex((h) =>
      h.toUpperCase().includes(candidate.toUpperCase())
    );
    if (index !== -1) return index;
  }
  return -1;
}
