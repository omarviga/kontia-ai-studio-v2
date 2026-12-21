/**
 * KONTIA — Generador Oficial de Archivos de Pólizas para CONTPAQi Contabilidad (.pol)
 * Especificación oficial posicional y validación matemática de partida doble.
 */
import { JournalEntry } from '../types/kontia';

export interface ContpaqiValidationResult {
  isValid: boolean;
  totalDebits: number;
  totalCredits: number;
  difference: number;
  errors: string[];
}

export function validateJournalEntryForContpaqi(entry: JournalEntry): ContpaqiValidationResult {
  const errors: string[] = [];
  let totalDebits = 0;
  let totalCredits = 0;

  if (!entry.lines || entry.lines.length === 0) {
    errors.push('La póliza no contiene movimientos.');
    return { isValid: false, totalDebits: 0, totalCredits: 0, difference: 0, errors };
  }

  for (const line of entry.lines) {
    totalDebits += Number(line.debit || 0);
    totalCredits += Number(line.credit || 0);

    // Validar cuenta contable
    const accountCodeClean = line.account?.account_code?.replace(/[^0-9]/g, '') || '';
    if (!accountCodeClean || accountCodeClean.length < 4) {
      errors.push(`Línea ${line.line_number}: Código de cuenta contable inválido (${line.account?.account_code || 'vacío'}).`);
    }
  }

  const difference = Math.abs(Math.round((totalDebits - totalCredits) * 100) / 100);
  if (difference > 0.009) {
    errors.push(`Póliza descuadrada: Suma Debe ($${totalDebits.toFixed(2)}) != Suma Haber ($${totalCredits.toFixed(2)}). Diferencia: $${difference.toFixed(2)}.`);
  }

  return {
    isValid: errors.length === 0,
    totalDebits: Math.round(totalDebits * 100) / 100,
    totalCredits: Math.round(totalCredits * 100) / 100,
    difference,
    errors
  };
}

/**
 * Mapea el tipo de póliza al código numérico de CONTPAQi:
 * 1 = Ingresos
 * 2 = Egresos
 * 3 = Diario
 */
export function mapEntryTypeToContpaqiCode(type: JournalEntry['entry_type']): number {
  switch (type) {
    case 'ingreso': return 1;
    case 'egreso': return 2;
    case 'diario': return 3;
    default: return 3;
  }
}

/**
 * Convierte un JournalEntry o lote de pólizas al formato .pol estándar de CONTPAQi.
 */
export function generateContpaqiPolFile(entries: JournalEntry[]): string {
  const fileLines: string[] = [];

  for (const entry of entries) {
    const validation = validateJournalEntryForContpaqi(entry);
    if (!validation.isValid) {
      console.warn(`Póliza ${entry.entry_number} contiene advertencias al exportar:`, validation.errors);
    }

    // Formato de fecha para CONTPAQi: YYYYMMDD
    const dateFormatted = entry.entry_date.replace(/-/g, '');
    const contpaqiType = mapEntryTypeToContpaqiCode(entry.entry_type);
    const conceptClean = entry.concept.replace(/[\r\n\t]/g, ' ').substring(0, 100);

    // Registro P: Encabezado de Póliza
    // Sintaxis: P  Fecha  Tipo  Numero  Clase(1=Afectable)  Diario(0)  Concepto
    fileLines.push(`P  ${dateFormatted}  ${contpaqiType}  ${entry.entry_number}  1  0  ${conceptClean}`);

    // Registros C: Movimientos de Póliza
    // Sintaxis: C  Cuenta(sin guiones)  Referencia  TipoMov(0=Cargo, 1=Abono)  Importe  Diario(0)  Moneda(0=MXN)  Concepto  UUID
    entry.lines.forEach((line) => {
      const accountClean = (line.account?.account_code || '112000100000').replace(/[^0-9]/g, '');
      const isDebit = line.debit > 0;
      const movType = isDebit ? 0 : 1;
      const amount = isDebit ? line.debit : line.credit;
      const lineConcept = (line.concept || entry.concept).replace(/[\r\n\t]/g, ' ').substring(0, 100);
      const uuidRef = line.uuid_cfdi ? line.uuid_cfdi : '';

      fileLines.push(
        `C  ${accountClean}  ${line.rfc || 'REF-SPEI'}  ${movType}  ${amount.toFixed(2)}  0  0  ${lineConcept}  ${uuidRef}`
      );
    });
  }

  return fileLines.join('\r\n');
}

/**
 * Dispara la descarga del archivo plano .pol en el navegador.
 */
export function downloadContpaqiPol(entries: JournalEntry[], fileName = 'polizas_kontia.pol') {
  const content = generateContpaqiPolFile(entries);
  const blob = new Blob([content], { type: 'text/plain;charset=windows-1252' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

/**
 * Exporta un layout de pólizas en CSV estructurado con columnas contables estándar.
 */
export function generateContpaqiExcelCsv(entries: JournalEntry[]): string {
  const headers = [
    'Fecha',
    'Tipo Poliza',
    'Numero',
    'Concepto Poliza',
    'Num Mov',
    'Codigo Cuenta',
    'Nombre Cuenta',
    'Debe (Cargo)',
    'Haber (Abono)',
    'RFC Tercero',
    'UUID CFDI',
    'Centro Costos'
  ];

  const rows = [headers.join(',')];

  for (const entry of entries) {
    for (const line of entry.lines) {
      const row = [
        `"${entry.entry_date}"`,
        `"${entry.entry_type.toUpperCase()}"`,
        `"${entry.entry_number}"`,
        `"${entry.concept.replace(/"/g, '""')}"`,
        line.line_number,
        `"${line.account?.display_code || line.account?.account_code || ''}"`,
        `"${(line.account?.account_name || '').replace(/"/g, '""')}"`,
        line.debit.toFixed(2),
        line.credit.toFixed(2),
        `"${line.rfc || ''}"`,
        `"${line.uuid_cfdi || ''}"`,
        `"${line.dimension?.name || ''}"`
      ];
      rows.push(row.join(','));
    }
  }

  return rows.join('\r\n');
}
