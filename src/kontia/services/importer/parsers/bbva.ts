// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Parser de extractos BBVA México
 * ---------------------------------------------------------------------------
 * Formato típico exportado desde banca en línea (CSV):
 *
 *   Fecha,Concepto,Cargo,Abono,Saldo
 *   05/10/2026,SPEI RECIBIDO REF: 882049103948,"1,234.56",,185600.00
 *
 * Consideraciones:
 *  - El archivo suele traer 1..N líneas de membrete antes del encabezado.
 *  - BBVA puede separar con coma o punto y coma según la configuración regional.
 *  - En cada fila viene CARGO o ABONO, no ambos.
 */
import type { CanonicalTransaction, ParseError, ParseResult } from '@/kontia/types/importer';
import { normalizeDescription, extractSpeiReference } from '@/kontia/services/normalization';
import {
  detectDelimiter,
  findColumnIndex,
  parseAmount,
  parseBankDate,
  parseDelimitedLine,
} from '@/kontia/services/importer/csv';

/** Nombres con los que los bancos titulan la columna de fecha. */
const COLS_FECHA = ['FECHA'];
/** Nombres de la columna de descripción. */
const COLS_CONCEPTO = ['CONCEPTO', 'DESCRIPCION', 'DESCRIPCIÓN', 'DETALLE'];
/** Nombres de la columna de cargos (salidas). */
const COLS_CARGO = ['CARGO', 'RETIRO', 'DEBITO', 'DÉBITO'];
/** Nombres de la columna de abonos (entradas). */
const COLS_ABONO = ['ABONO', 'DEPOSITO', 'DEPÓSITO', 'CREDITO', 'CRÉDITO'];
/** Nombres de la columna de saldo. */
const COLS_SALDO = ['SALDO'];

interface IndicesColumnas {
  date: number;
  concept: number;
  charge: number;
  credit: number;
  balance: number;
  reference: number;
  operation: number;
}

/**
 * Detecta la línea de encabezado por su ESTRUCTURA, no por exigir palabras fijas.
 *
 * POR QUÉ NO SE USA `findHeaderLineIndex`
 *
 * Esa función exige que la línea contenga TODAS las palabras clave. Con
 * `['FECHA','CONCEPTO','CARGO','ABONO']`, un extracto real de BBVA que titula las
 * columnas `Retiro` y `Deposito` se rechaza entero:
 *
 *   «No se encontró un encabezado con Fecha/Concepto/Cargo/Abono»
 *   0 transacciones de 107 movimientos reales
 *
 * (Medido con el estado de cuenta de abril 2024 del cliente.)
 *
 * Aquí se recorre el archivo y se acepta la primera línea cuyas COLUMNAS
 * resuelvan fecha, concepto y al menos una de importe. Se valida exactamente lo
 * que luego se va a usar, en lugar de buscar subcadenas en el texto.
 */
function detectarEncabezado(
  lines: string[],
  delimiter: string,
  limiteBusqueda = 60
): { index: number; header: string[]; idx: IndicesColumnas } | null {
  const limite = Math.min(lines.length, limiteBusqueda);
  for (let i = 0; i < limite; i++) {
    const header = parseDelimitedLine(lines[i], delimiter);
    if (header.length < 2) continue;

    const idx: IndicesColumnas = {
      date: findColumnIndex(header, COLS_FECHA),
      concept: findColumnIndex(header, COLS_CONCEPTO),
      charge: findColumnIndex(header, COLS_CARGO),
      credit: findColumnIndex(header, COLS_ABONO),
      balance: findColumnIndex(header, COLS_SALDO),
      reference: findColumnIndex(header, ['REFERENCIA', 'REF']),
      operation: findColumnIndex(header, ['OPERACION', 'OPERACIÓN', 'FOLIO']),
    };

    if (idx.date !== -1 && idx.concept !== -1 && (idx.charge !== -1 || idx.credit !== -1)) {
      return { index: i, header, idx };
    }
  }
  return null;
}

export function parseBBVA(csvContent: string): ParseResult {
  const lines = csvContent.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const transactions: CanonicalTransaction[] = [];
  const errors: ParseError[] = [];
  const baseMetadata = {
    bank_name: 'BBVA',
    rows_read: lines.length,
    rows_parsed: 0,
    rows_failed: 0,
  };

  const delimiter = detectDelimiter(csvContent);
  const detectado = detectarEncabezado(lines, delimiter);

  if (!detectado) {
    return {
      transactions: [],
      errors: [
        {
          row: 0,
          field: 'header',
          value: lines[0] ?? '',
          message:
            'No se encontró un encabezado con Fecha, Concepto y una columna de importe ' +
            '(Cargo/Abono/Retiro/Depósito). ¿El archivo es de otro banco?',
        },
      ],
      metadata: { ...baseMetadata, rows_failed: 1 },
    };
  }

  const headerIndex = detectado.index;
  const header = detectado.header;
  const idx = detectado.idx;
  // `header` se conserva porque los mensajes de error lo citan.
  void header;

  let previousBalance: number | null = null;

  for (let i = headerIndex + 1; i < lines.length; i++) {
    const rowNumber = i + 1; // 1-based, como lo ve el usuario en el archivo
    const cols = parseDelimitedLine(lines[i], delimiter);

    if (cols.every((c) => c === '')) continue;

    const rawDate = cols[idx.date] ?? '';
    const concept = (cols[idx.concept] ?? '').trim();
    const chargeRaw = idx.charge !== -1 ? (cols[idx.charge] ?? '') : '';
    const creditRaw = idx.credit !== -1 ? (cols[idx.credit] ?? '') : '';

    // FILAS DE RESUMEN. Los extractos traen renglones como «SALDO INICIAL» y
    // «SALDO FINAL» sin fecha ni importe. Reportarlos como error de fecha inflaría
    // el contador de fallos y alarmaría al usuario sin motivo: no son movimientos.
    if (!rawDate.trim() && !chargeRaw.trim() && !creditRaw.trim()) continue;

    const transaction_date = parseBankDate(rawDate);
    if (!transaction_date) {
      errors.push({
        row: rowNumber,
        field: 'fecha',
        value: rawDate,
        message: 'Fecha no reconocida (se esperaba DD/MM/YYYY).',
      });
      continue;
    }

    const charge = idx.charge !== -1 ? parseAmount(cols[idx.charge]) : null;
    const credit = idx.credit !== -1 ? parseAmount(cols[idx.credit]) : null;
    const balanceRaw = idx.balance !== -1 ? parseAmount(cols[idx.balance]) : null;

    // Se toma el valor absoluto y el signo se expresa con transaction_type.
    const chargeAbs = charge != null ? Math.abs(charge) : 0;
    const creditAbs = credit != null ? Math.abs(credit) : 0;

    let amount: number;
    let transaction_type: 'credit' | 'debit';

    if (creditAbs > 0 && chargeAbs === 0) {
      amount = creditAbs;
      transaction_type = 'credit';
    } else if (chargeAbs > 0 && creditAbs === 0) {
      amount = chargeAbs;
      transaction_type = 'debit';
    } else if (creditAbs > 0 && chargeAbs > 0) {
      // Algunos layouts usan una sola columna de importe con signo.
      if (creditAbs >= chargeAbs) {
        amount = creditAbs;
        transaction_type = 'credit';
      } else {
        amount = chargeAbs;
        transaction_type = 'debit';
      }
    } else {
      errors.push({
        row: rowNumber,
        field: 'importe',
        value: lines[i],
        message: 'Cargo y abono en cero o vacíos.',
      });
      continue;
    }

    if (!concept) {
      errors.push({
        row: rowNumber,
        field: 'concepto',
        value: '',
        message: 'Concepto vacío.',
      });
      continue;
    }

    // El esquema declara balance_after NOT NULL: si el extracto no lo trae,
    // se arrastra el saldo anterior para no enviar undefined.
    const balance_after: number = balanceRaw ?? previousBalance ?? 0;
    previousBalance = balance_after;

    const reference = idx.reference !== -1 ? (cols[idx.reference] ?? '').trim() : '';
    const operation = idx.operation !== -1 ? (cols[idx.operation] ?? '').trim() : '';
    const spei = extractSpeiReference(`${reference} ${concept}`);

    transactions.push({
      transaction_date,
      description: concept,
      normalized_description: normalizeDescription(concept),
      reference: reference || undefined,
      extracted_spei_reference: spei || undefined,
      operation_number: operation || undefined,
      transaction_type,
      amount,
      balance_after,
      raw_data: {
        fecha: rawDate,
        concepto: concept,
        cargo: idx.charge !== -1 ? (cols[idx.charge] ?? '') : '',
        abono: idx.credit !== -1 ? (cols[idx.credit] ?? '') : '',
        saldo: idx.balance !== -1 ? (cols[idx.balance] ?? '') : '',
      },
    });
  }

  return {
    transactions,
    errors,
    metadata: {
      ...baseMetadata,
      rows_parsed: transactions.length,
      rows_failed: errors.length,
    },
  };
}
