// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Parser de estados de cuenta desde texto PDF digital u OCR
 * ---------------------------------------------------------------------------
 * Tanto la capa de texto digital (pdf.js) como el OCR entregan líneas de texto
 * con columnas separadas por espacios y descripciones partidas en varias líneas.
 * Este parser:
 *
 *  1. Detecta el año del periodo (si el membrete lo incluye) para fechas BBVA `DD/MMM` (p. ej. `03/NOV`).
 *  2. Detecta el bloque de cada movimiento por su fecha (dd/mm/aaaa, aaaa-mm-dd, dd MMM aaaa o dd/MMM con año del periodo).
 *     Si el layout repite fecha de operación y fecha de liquidación (p. ej. BBVA `OPER LIQ`), consume la segunda fecha.
 *  3. Acumula las líneas siguientes (descripción partida, importes en otra línea).
 *  4. Extrae importes; solo corrige confusiones típicas de OCR (O→0, I/l→1) cuando el origen es OCR.
 *  5. Determina débito/crédito por signo, palabras clave y —el juez más fuerte— el saldo corrido:
 *     si el saldo cambió exactamente por el importe, el signo del cambio es la dirección.
 *  6. Descarta encabezados, totales y pies de página; reporta errores por fila en vez de inventar.
 */
import type { CanonicalTransaction, ParseError, ParseResult } from '@/kontia/types/importer';
import { parseAmount, parseBankDate } from '@/kontia/services/importer/csv';
import { detectBank, type BankName } from '@/kontia/services/importer/parsers';
import { normalizeDescription, extractSpeiReference } from '@/kontia/services/normalization';

const MESES_LARGO = 'ENERO|FEBRERO|MARZO|ABRIL|MAYO|JUNIO|JULIO|AGOSTO|SEPTIEMBRE|OCTUBRE|NOVIEMBRE|DICIEMBRE';
const MESES_CORTO: Record<string, string> = {
  ENE: '01', FEB: '02', MAR: '03', ABR: '04', MAY: '05', JUN: '06',
  JUL: '07', AGO: '08', SEP: '09', OCT: '10', NOV: '11', DIC: '12',
  JAN: '01', APR: '04', AUG: '08', DEC: '12',
};

const FECHAS = [
  /^(\d{1,2}[\/.\-]\d{1,2}[\/.\-]\d{2,4})\b/,
  /^(\d{4}[\/.\-]\d{1,2}[\/.\-]\d{1,2})\b/,
  new RegExp(`^(\\d{1,2}\\s+(?:${MESES_LARGO}|[A-Za-zÁÉÍÓÚ]{3})\\s+\\d{2,4})\\b`, 'i'),
];
const FECHA_CORTA_BBVA = /^(\d{1,2})[\/.\-\s]([A-Za-zÁÉÍÓÚ]{3})\b/i;

const RUIDO = /SALDO\s+(ANTERIOR|FINAL|INICIAL|PROMEDIO|DE\s+OPERACI[ÓO]N|LIQUIDACI[ÓO]N)|TOTAL(ES)?\b|SUBTOTAL|RESUMEN|P[ÁA]GINA\s+\d|PAGE\s+\d|ESTADO\s+DE\s+CUENTA|CONTINUACI[ÓO]N|FECHA\s+DE\s+CORTE|PERIODO\s+DEL|^\s*$|^[-=_]{4,}/i;
const CARGO = /CARGO|RETIRO|PAGO|COMPRA|D[ÉE]BITO|ABONO\s+EN\s+CUENTA\s+NO|CHEQUE|COMISI[ÓO]N|IMPUESTO|N[ÓO]MINA|TRANSFERENCIA\s+(ENVIADA|REALIZADA)|SPEI\s+ENVIADO|DISP\s+EFECTIVO|IVA\s+COMISI/i;
const ABONO = /ABONO|DEP[ÓO]SITO|CR[ÉE]DITO|TRANSFERENCIA\s+(RECIBIDA|ENTRANTE)|SPEI\s+RECIBIDO|COBRO|INTER[ÉE]S\s+GANADO|TRASPASO\s+DE/i;

const limpiar = (texto: string): string =>
  texto
    .replace(/\u00a0/g, ' ')
    .replace(/[|¦]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** Detecta el año de 4 dígitos desde el encabezado del periodo/corte del estado de cuenta. */
export function detectarAnioPeriodo(texto: string): string | null {
  const patrones = [
    /PERIODO[^\n\d]{0,20}\d{1,2}[\/.\-]\d{1,2}[\/.\-](\d{4})/i,
    /PERIODO[^\n]{0,30}(?:AL|A)\s+\d{1,2}[\/.\-]\d{1,2}[\/.\-](\d{4})/i,
    /FECHA\s+DE\s+CORTE[^\n\d]{0,20}\d{1,2}[\/.\-]\d{1,2}[\/.\-](\d{4})/i,
    /DEL\s+\d{1,2}[\/.\-\s](?:[A-Za-zÁÉÍÓÚ]{3}|\d{1,2})[\/.\-\s](\d{4})/i,
    /AL\s+\d{1,2}[\/.\-\s](?:[A-Za-zÁÉÍÓÚ]{3}|\d{1,2})[\/.\-\s](\d{4})/i,
  ];
  for (const regex of patrones) {
    const m = regex.exec(texto);
    if (m?.[1]) return m[1];
  }
  return null;
}

/** Corrige confusiones de OCR sólo dentro de tokens numéricos (no toca las palabras). */
const corregirNumero = (token: string): string =>
  token
    .replace(/[Oo]/g, '0')
    .replace(/[Il]/g, '1')
    .replace(/[S]/g, '5')
    .replace(/[B]/g, '8');

const extraerImportes = (
  texto: string,
  usarCorreccionOcr: boolean
): Array<{ valor: number; crudo: string }> => {
  const salida: Array<{ valor: number; crudo: string }> = [];
  const preparado = usarCorreccionOcr
    ? texto.replace(/[0-9OoIl|][0-9OoIl|.,]*/g, (token) =>
        /\d/.test(token) ? corregirNumero(token) : token
      )
    : texto;
  const regex =
    /-?\(?\$?\s?\d{1,3}(?:[,\s]\d{3})*(?:\.\d{2})\)?|-?\(?\$?\s?\d+\.\d{2}\)?/g;
  for (const match of preparado.matchAll(regex)) {
    const crudo = match[0];
    const valor = parseAmount(crudo);
    if (valor !== null && Number.isFinite(valor)) salida.push({ valor, crudo });
  }
  return salida;
};

const coincidirFecha = (
  cadena: string,
  usarCorreccionOcr: boolean,
  anioPeriodo: string | null
): { fecha: string | null; resto: string } => {
  let normalizada = cadena;
  if (usarCorreccionOcr) {
    const prefijo = cadena.slice(0, 24);
    if (/^[\dOoIl]{1,2}[\/.\-][\dOoIl]{1,2}[\/.\-][\dOoIl]{2,4}/.test(prefijo)) {
      const largo = prefijo.match(/^[\dOoIl]{1,2}[\/.\-][\dOoIl]{1,2}[\/.\-][\dOoIl]{2,4}/)?.[0].length ?? 0;
      normalizada = corregirNumero(cadena.slice(0, largo)) + cadena.slice(largo);
    }
  }
  for (const regex of FECHAS) {
    const match = regex.exec(normalizada);
    if (!match) continue;
    const token = usarCorreccionOcr ? corregirNumero(match[1]) : match[1];
    const fecha = parseBankDate(token);
    if (fecha) return { fecha, resto: normalizada.slice(match[0].length).trim() };
  }
  if (anioPeriodo) {
    const matchCorta = FECHA_CORTA_BBVA.exec(normalizada);
    if (matchCorta) {
      const dia = Number(matchCorta[1]);
      const mes = MESES_CORTO[matchCorta[2].toUpperCase()];
      if (mes && dia >= 1 && dia <= 31) {
        return {
          fecha: `${anioPeriodo}-${mes}-${String(dia).padStart(2, '0')}`,
          resto: normalizada.slice(matchCorta[0].length).trim(),
        };
      }
    }
  }
  return { fecha: null, resto: normalizada };
};

const fechaDeLinea = (
  linea: string,
  usarCorreccionOcr: boolean,
  anioPeriodo: string | null
): { fecha: string | null; resto: string } => {
  const primera = coincidirFecha(linea, usarCorreccionOcr, anioPeriodo);
  if (!primera.fecha) return primera;
  // BBVA imprime columnas OPER y LIQ juntas (`03/NOV 03/NOV ...` o `03/11/2026 03/11/2026 ...`).
  // Si hay una segunda fecha inmediatamente después, la quitamos del concepto.
  const segunda = coincidirFecha(primera.resto, usarCorreccionOcr, anioPeriodo);
  return {
    fecha: primera.fecha,
    resto: segunda.fecha ? segunda.resto : primera.resto,
  };
};

/** Descripción sin importes, fechas ni ruido de columnas. */
const descripcionDe = (
  bloque: string,
  resto: string,
  usarCorreccionOcr: boolean
): string => {
  let texto = resto;
  for (const { crudo } of extraerImportes(bloque, usarCorreccionOcr)) {
    texto = texto.replace(crudo, ' ');
  }
  return limpiar(texto.replace(/[|¦]/g, ' ')).replace(/^[-.:\s]+/, '').slice(0, 500);
};

interface Bloque {
  fecha: string;
  lineas: string[];
  resto: string;
  numero: number;
}

const finalizar = (
  bloque: Bloque,
  anterior: { saldo: number | null },
  salida: CanonicalTransaction[],
  errores: ParseError[],
  usarCorreccionOcr: boolean
): void => {
  const bloqueTexto = limpiar(bloque.lineas.join(' '));
  const importes = extraerImportes(bloqueTexto, usarCorreccionOcr);
  if (importes.length === 0) return;

  const saldo = importes.length >= 2 ? importes[importes.length - 1].valor : null;
  const candidatos = saldo !== null ? importes.slice(0, -1) : importes;
  const noCero = candidatos.filter((c) => Math.abs(c.valor) > 0.001);
  if (noCero.length === 0) {
    errores.push({
      row: bloque.numero,
      field: 'importe',
      value: bloqueTexto,
      message: 'El bloque tiene importes en cero; no se puede determinar el movimiento.',
    });
    return;
  }
  const elegido = noCero.length === 1
    ? noCero[0]
    : noCero.reduce((mayor, actual) => (Math.abs(actual.valor) > Math.abs(mayor.valor) ? actual : mayor));

  const descripcion =
    descripcionDe(bloqueTexto, [bloque.resto, ...bloque.lineas.slice(1)].join(' '), usarCorreccionOcr) ||
    'Movimiento sin descripción';
  let tipo: 'credit' | 'debit' | null = null;
  const negativo = /^\s*-/.test(elegido.crudo) || /^\s*\(/.test(elegido.crudo);
  const diferencia =
    saldo !== null && anterior.saldo !== null ? Math.round((saldo - anterior.saldo) * 100) / 100 : null;

  if (negativo) tipo = 'debit';
  else if (CARGO.test(descripcion)) tipo = 'debit';
  else if (ABONO.test(descripcion)) tipo = 'credit';
  else if (saldo !== null && anterior.saldo !== null && diferencia !== null) {
    if (Math.abs(Math.abs(diferencia) - Math.abs(elegido.valor)) <= 0.01) {
      tipo = diferencia > 0 ? 'credit' : 'debit';
    }
  }

  if (!tipo) {
    errores.push({
      row: bloque.numero,
      field: 'direccion',
      value: bloqueTexto,
      message: 'No se pudo determinar débito/crédito (sin signo, palabra clave ni saldo corrido).',
    });
    return;
  }

  const monto = Math.abs(elegido.valor);
  salida.push({
    transaction_date: bloque.fecha,
    description: descripcion,
    normalized_description: normalizeDescription(descripcion),
    extracted_spei_reference: extractSpeiReference(descripcion) || undefined,
    transaction_type: tipo,
    amount: monto,
    balance_after: saldo ?? anterior.saldo ?? 0,
    raw_data: {
      ocr_bloque: bloqueTexto.slice(0, 500),
      ocr_importe: elegido.crudo,
      ocr_direccion: tipo,
    },
  });
  anterior.saldo = saldo ?? anterior.saldo;
};

export function parsearTextoOcr(
  texto: string,
  opciones: { banco?: BankName | null; origen?: 'pdf_text' | 'ocr' | 'anydoc' } = {}
): ParseResult {
  const origen = opciones.origen ?? 'ocr';
  const usarCorreccionOcr = origen === 'ocr';
  const anioPeriodo = detectarAnioPeriodo(texto);
  const lineas = texto
    .replace(/\r/g, '\n')
    .split(/\n+/)
    .map(limpiar)
    .filter((l) => l.length > 0);
  const banco = opciones.banco ?? detectBank(texto) ?? 'BBVA';
  const errores: ParseError[] = [];
  const transacciones: CanonicalTransaction[] = [];
  const anterior: { saldo: number | null } = { saldo: null };
  let bloque: Bloque | null = null;

  const cerrar = () => {
    if (bloque) finalizar(bloque, anterior, transacciones, errores, usarCorreccionOcr);
    bloque = null;
  };

  lineas.forEach((linea, indice) => {
    if (RUIDO.test(linea)) {
      cerrar();
      return;
    }
    const { fecha, resto } = fechaDeLinea(linea, usarCorreccionOcr, anioPeriodo);
    if (fecha) {
      cerrar();
      bloque = { fecha, lineas: [linea], resto, numero: indice + 1 };
      return;
    }
    if (!bloque) return;
    bloque.lineas.push(linea);
  });
  cerrar();

  const advertencias: string[] = [];
  if (!detectBank(texto)) {
    advertencias.push(
      origen === 'ocr'
        ? 'No se reconoció el banco en el texto OCR; se aplicó el layout genérico. Revisa los movimientos.'
        : 'No se reconoció el banco en el texto del PDF; se aplicó el layout genérico. Revisa los movimientos.'
    );
  }
  if (transacciones.length === 0) {
    advertencias.push(
      origen === 'ocr'
        ? 'El OCR no produjo movimientos reconocibles. Prueba con mayor resolución o un PDF digital.'
        : 'La capa de texto del PDF no produjo movimientos reconocibles.'
    );
  }

  return {
    transactions: transacciones,
    errors: errores,
    metadata: {
      bank_name: banco,
      rows_read: lineas.length,
      rows_parsed: transacciones.length,
      rows_failed: errores.length,
      ocr: origen === 'ocr',
      advertencias,
    },
  };
}
