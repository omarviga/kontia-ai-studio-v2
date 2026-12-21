// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Registro y detección de parsers de extractos bancarios
 * ---------------------------------------------------------------------------
 * `detectBank` decide qué parser aplicar. La detección mira el membrete del
 * archivo y, como respaldo, la estructura del encabezado.
 *
 * Estado: sólo BBVA está implementado. Los demás bancos fallan de forma
 * EXPLÍCITA (no silenciosa) para que el usuario sepa que falta el parser en vez
 * de recibir una importación vacía o mal interpretada.
 */
import type { ParseResult, CanonicalTransaction, ParseError } from '@/kontia/types/importer';
import {
  detectDelimiter,
  findColumnIndex,
  findHeaderLineIndex,
  parseAmount,
  parseBankDate,
  parseDelimitedLine,
} from '@/kontia/services/importer/csv';
import { normalizeDescription, extractSpeiReference } from '@/kontia/services/normalization';
import { parseBBVA } from './bbva';

export type BankName =
  | 'BBVA'
  | 'Banorte'
  | 'Santander'
  | 'Banamex'
  | 'HSBC'
  | 'Scotiabank';

export const SUPPORTED_BANKS: BankName[] = ['BBVA'];

/** Bancos con parser pendiente (se reconocen pero no se pueden importar aún). */
export const PENDING_BANKS: BankName[] = ['Banorte', 'Santander', 'Banamex', 'HSBC', 'Scotiabank'];

/** Detecta el banco emisor a partir del contenido del archivo. */
export function detectBank(csvContent: string): BankName | null {
  const sample = csvContent.slice(0, 8000).toUpperCase();

  if (sample.includes('BBVA')) return 'BBVA';
  if (sample.includes('BANORTE')) return 'Banorte';
  if (sample.includes('SANTANDER')) return 'Santander';
  if (sample.includes('BANAMEX') || sample.includes('CITIBANAMEX')) return 'Banamex';
  if (sample.includes('HSBC')) return 'HSBC';
  if (sample.includes('SCOTIABANK')) return 'Scotiabank';

  // Respaldo estructural: encabezado estándar de BBVA sin membrete de marca.
  if (/FECHA[^\n]*(CONCEPTO|DESCRIPCI)/i.test(sample) && /(CARGO|ABONO|SALDO)/i.test(sample)) {
    return 'BBVA';
  }

  return null;
}

/**
 * Parser genérico para layouts de 5 columnas (Fecha, Concepto, Cargo, Abono,
 * Saldo). Se usa como base para los bancos pendientes una vez validados contra
 * archivos reales; hoy sólo lo consume el aviso de "parser no implementado".
 */
export function parseGenericBankLayout(csvContent: string, bankName: BankName): ParseResult {
  const lines = csvContent.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const transactions: CanonicalTransaction[] = [];
  const errors: ParseError[] = [];
  const metadata = { bank_name: bankName, rows_read: lines.length, rows_parsed: 0, rows_failed: 0 };

  const headerIndex = findHeaderLineIndex(lines, ['FECHA']);
  if (headerIndex === -1) {
    return {
      transactions: [],
      errors: [{ row: 0, field: 'header', value: '', message: 'No se encontró encabezado.' }],
      metadata: { ...metadata, rows_failed: 1 },
    };
  }

  const delimiter = detectDelimiter(csvContent);
  const header = parseDelimitedLine(lines[headerIndex], delimiter);
  const idx = {
    date: findColumnIndex(header, ['FECHA']),
    concept: findColumnIndex(header, ['CONCEPTO', 'DESCRIPCION', 'DESCRIPCIÓN', 'DETALLE']),
    charge: findColumnIndex(header, ['CARGO', 'RETIRO', 'DEBITO', 'DÉBITO']),
    credit: findColumnIndex(header, ['ABONO', 'DEPOSITO', 'DEPÓSITO', 'CREDITO', 'CRÉDITO']),
    balance: findColumnIndex(header, ['SALDO']),
  };

  let previousBalance: number | null = null;

  for (let i = headerIndex + 1; i < lines.length; i++) {
    const rowNumber = i + 1;
    const cols = parseDelimitedLine(lines[i], delimiter);
    if (cols.every((c) => c === '')) continue;

    const date = parseBankDate(cols[idx.date]);
    if (!date) {
      errors.push({ row: rowNumber, field: 'fecha', value: cols[idx.date] ?? '', message: 'Fecha no reconocida.' });
      continue;
    }

    const charge = Math.abs(parseAmount(cols[idx.charge]) ?? 0);
    const credit = Math.abs(parseAmount(cols[idx.credit]) ?? 0);
    const concept = (cols[idx.concept] ?? '').trim();

    let amount = 0;
    let type: 'credit' | 'debit' = 'credit';
    if (credit > 0 && charge === 0) {
      amount = credit;
      type = 'credit';
    } else if (charge > 0 && credit === 0) {
      amount = charge;
      type = 'debit';
    } else {
      errors.push({ row: rowNumber, field: 'importe', value: lines[i], message: 'Importe ambiguo o en cero.' });
      continue;
    }

    const balance = idx.balance !== -1 ? parseAmount(cols[idx.balance]) : null;
    const balance_after: number = balance ?? previousBalance ?? 0;
    previousBalance = balance_after;

    transactions.push({
      transaction_date: date,
      description: concept,
      normalized_description: normalizeDescription(concept),
      extracted_spei_reference: extractSpeiReference(concept) || undefined,
      transaction_type: type,
      amount,
      balance_after,
      raw_data: { fecha: cols[idx.date] ?? '', concepto: concept },
    });
  }

  return {
    transactions,
    errors,
    metadata: { ...metadata, rows_parsed: transactions.length, rows_failed: errors.length },
  };
}

/**
 * Parsea un extracto bancario llamando al parser del banco indicado.
 * @throws Error si el banco no tiene parser implementado.
 */
export function parseCSV(csvContent: string, bank: BankName): ParseResult {
  switch (bank) {
    case 'BBVA':
      return parseBBVA(csvContent);
    default:
      throw new Error(
        `Parser no implementado para ${bank}. Bancos disponibles: ${SUPPORTED_BANKS.join(', ')}.`
      );
  }
}
