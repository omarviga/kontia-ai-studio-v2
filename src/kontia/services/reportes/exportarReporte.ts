// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Exportación común de reportes (CSV + XLSX).
 * La exportación usa el conjunto COMPLETO de filas, no el recorte de vista de 10,000.
 *
 * El XLSX se construye con `xlsx-js-style` (fork de SheetJS con estilos de celda)
 * para entregar un archivo con encabezado en azul marca, filas alternadas, bordes,
 * formatos de número y autofiltro. La fila de encabezado se detecta como la primera
 * fila cuyo largo coincide con el máximo de columnas del conjunto (los reportes con
 * título arriba — ER, BG, Flujo, cambios de capital — llevan el encabezado debajo de
 * una fila de título y una vacía).
 */
import type { WorkBook, WorkSheet } from 'xlsx-js-style';
import {
  COLOR_XLSX,
  anchoColumnas,
  estiloDato,
  estiloEncabezado,
  estiloTotal,
} from './estiloXlsx';
import type { ResultadoEstadoResultados } from '@/kontia/services/contabilidad/calcularEstadoResultados';
import type { IndicadoresEstadoResultados } from '@/kontia/services/contabilidad/indicadoresEstadoResultados';
import { etiquetaEstadoPeriodo, type AuditoriaReporte } from '@/kontia/services/contabilidad/auditoriaReporte';
import type { RazonFinanciera } from '@/kontia/services/contabilidad/calcularRazonesFinancieras';

type XlsxLib = typeof import('xlsx-js-style');
let xlsxCache: XlsxLib | null = null;
/** xlsx-js-style se carga con import() solo cuando alguien exporta un XLSX. */
async function cargarXlsx(): Promise<XlsxLib> {
  xlsxCache ??= await import('xlsx-js-style');
  return xlsxCache;
}

export function construirCsvCompleto(filas: Array<Array<string | number>>): string {
  return '\uFEFF' + filas.map((f) => f.map((c) => `"${String(c ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n') + '\r\n';
}

/** ¿El valor debe tratarse como importe numérico (con separador de miles)? */
function esNumerico(v: unknown): boolean {
  if (typeof v === 'number') return Number.isFinite(v);
  // Sólo cadenas con decimal explícito ("125.22"): los folios/códigos con ceros a la
  // izquierda ("000123") o años ("2024") se conservan como texto para no perder datos.
  return typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v) && v.includes('.');
}

function normalizar(v: unknown): { valor: unknown; numero: boolean; entero: boolean } {
  if (typeof v === 'number' && Number.isFinite(v)) {
    return { valor: v, numero: true, entero: Number.isInteger(v) };
  }
  if (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v) && v.includes('.')) {
    return { valor: Number(v), numero: true, entero: false };
  }
  return { valor: v, numero: false, entero: false };
}

/** Fila de total/subtotal, para resaltarla en negrita sobre teal suave. */
function esFilaTotal(fila: Array<string | number>): boolean {
  const concepto = String(fila[0] ?? '').trim();
  const patron = /^(total|saldo inicial|saldo final|utilidad bruta|utilidad neta|resultado del ejercicio|capital total|descuadre|control:)/i;
  return concepto.startsWith('=') || patron.test(concepto) || fila.some((c) => String(c).trim().toUpperCase() === 'TOTALES');
}

/** Columna mayoritariamente numérica: alinea a la derecha su encabezado y datos. */
function columnaNumerica(
  filas: Array<Array<string | number>>,
  filaEncabezado: number,
  c: number
): boolean {
  if (c === 0) return false;
  let numeros = 0;
  let total = 0;
  for (let r = filaEncabezado + 1; r < filas.length; r++) {
    const v = filas[r]?.[c];
    if (v === undefined || v === null || v === '') continue;
    total++;
    if (esNumerico(v)) numeros++;
  }
  return total > 0 && numeros / total >= 0.5;
}

/** Construye el libro con la hoja principal ya estilizada (sin serializar). */
export async function construirWorkbookReporte(
  filas: Array<Array<string | number>>,
  hoja = 'Reporte'
): Promise<WorkBook> {
  const XLSX = await cargarXlsx();
  const workbook = XLSX.utils.book_new();
  const worksheet = XLSX.utils.aoa_to_sheet(filas);

  const numCols = filas.reduce((m, f) => Math.max(m, f.length), 0);
  // La fila de encabezado es la primera con el ancho completo del conjunto.
  const filaEncabezado = numCols >= 2 ? filas.findIndex((f) => f.length === numCols) : -1;
  const ultimaFila = filas.length - 1;

  worksheet['!cols'] = anchoColumnas(filas).map((wch) => ({ wch }));
  if (filaEncabezado >= 0 && ultimaFila > filaEncabezado) {
    worksheet['!autofilter'] = {
      ref: XLSX.utils.encode_range({
        s: { r: filaEncabezado, c: 0 },
        e: { r: ultimaFila, c: Math.max(0, numCols - 1) },
      }),
    };
  }

  const columnasNumericas: boolean[] = [];
  if (filaEncabezado >= 0) {
    for (let c = 0; c < numCols; c++) columnasNumericas[c] = columnaNumerica(filas, filaEncabezado, c);
  }

  for (let r = 0; r <= ultimaFila; r++) {
    const fila = filas[r];
    const esEncabezado = r === filaEncabezado;
    const esDato = filaEncabezado >= 0 && r > filaEncabezado;
    const esTotal = esDato && esFilaTotal(fila);
    const esTitulo = filaEncabezado > 0 && r === 0;

    for (let c = 0; c < numCols; c++) {
      const addr = XLSX.utils.encode_cell({ r, c });
      const celda = worksheet[addr];
      if (!celda) continue;
      const { valor, numero, entero } = normalizar(fila[c]);

      if (numero) {
        celda.v = valor;
        celda.t = 'n';
      }

      const alinear = (): 'left' | 'right' => (numero ? 'right' : 'left');
      if (esEncabezado) {
        celda.s = estiloEncabezado(columnasNumericas[c] ? 'right' : 'left');
      } else if (esTotal) {
        celda.s = estiloTotal(alinear());
      } else if (esDato) {
        celda.s = estiloDato(alinear(), (r - filaEncabezado) % 2 === 1 ? COLOR_XLSX.cebra : undefined);
      } else if (esTitulo && c === 0) {
        celda.s = {
          font: { bold: true, sz: 13, color: { rgb: COLOR_XLSX.azulTexto } },
          alignment: { horizontal: 'left', vertical: 'center' },
        };
      } else if (esTitulo) {
        celda.s = {
          font: { sz: 11, color: { rgb: COLOR_XLSX.mutado } },
          alignment: { horizontal: 'left', vertical: 'center' },
        };
      }

      // El formato de número vive en el estilo (xlsx-js-style), no en `cell.z`.
      if (numero && celda.s) {
        celda.s.numFmt = entero ? '#,##0' : '#,##0.00';
      }
    }
  }

  XLSX.utils.book_append_sheet(workbook, worksheet, hoja);
  return workbook;
}

export async function construirXlsxCompleto(filas: Array<Array<string | number>>, hoja = 'Reporte'): Promise<ArrayBuffer> {
  const XLSX = await cargarXlsx();
  return XLSX.write(await construirWorkbookReporte(filas, hoja), { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
}

/**
 * Hoja "Indicadores" (F1): inputs + ratios con fórmulas de celda vivas, para que el
 * contador pueda auditar el cálculo en Excel. Referencias dentro de la propia hoja:
 *
 *   C2 = ingresos · C3 = utilidad bruta · C4 = utilidad neta
 *   C5 = ingresos anterior · C6 = utilidad neta anterior
 *   C7 = C3/C2 · C8 = C4/C2 · C9 = (C2-C5)/ABS(C5) · C10 = (C4-C6)/ABS(C6)
 */
async function hojaIndicadores(
  actual: ResultadoEstadoResultados,
  anterior: ResultadoEstadoResultados,
  indicadores: IndicadoresEstadoResultados
): Promise<WorkSheet> {
  const XLSX = await cargarXlsx();
  const ws = XLSX.utils.aoa_to_sheet([
    ['Indicador', 'Fórmula', 'Valor'],
    ['Ingresos', '', actual.ingresos],
    ['Utilidad bruta', '', actual.utilidadBruta],
    ['Utilidad neta', '', actual.utilidadOperativa],
    ['Ingresos anterior', '', anterior.ingresos],
    ['Utilidad neta anterior', '', anterior.utilidadOperativa],
    ['Margen bruto', '= utilidad bruta / ingresos', indicadores.margenBruto ?? '—'],
    ['Margen neto', '= utilidad neta / ingresos', indicadores.margenNeto ?? '—'],
    ['Crecimiento ingresos', '= (ingresos − anterior) / |anterior|', indicadores.crecimientoIngresos ?? '—'],
    ['Crecimiento utilidad neta', '= (utilidad neta − anterior) / |anterior|', indicadores.crecimientoUtilidadNeta ?? '—'],
  ]);
  ws['!cols'] = [{ wch: 26 }, { wch: 42 }, { wch: 16 }];

  const addr = (r: number, c: number) => XLSX.utils.encode_cell({ r, c });

  for (let c = 0; c < 3; c++) ws[addr(0, c)].s = estiloEncabezado(c === 2 ? 'right' : 'left');

  // Inputs (filas 1..5): valor con formato de importe, alineado a la derecha.
  for (let r = 1; r <= 5; r++) {
    ws[addr(r, 2)].s = { numFmt: '#,##0.00', alignment: { horizontal: 'right' } };
  }

  // Ratios (filas 6..9): fórmula de celda + valor cacheado + formato porcentual.
  const ratios: Array<[number, string, number | null]> = [
    [6, 'C3/C2', indicadores.margenBruto],
    [7, 'C4/C2', indicadores.margenNeto],
    [8, '(C2-C5)/ABS(C5)', indicadores.crecimientoIngresos],
    [9, '(C4-C6)/ABS(C6)', indicadores.crecimientoUtilidadNeta],
  ];
  for (const [r, formula, valor] of ratios) {
    ws[addr(r, 2)] =
      valor === null
        ? { t: 's', v: '—', s: { alignment: { horizontal: 'right' } } }
        : { t: 'n', f: formula, v: valor, s: { numFmt: '0.00%', alignment: { horizontal: 'right' } } };
  }

  // Columna de etiquetas y de fórmula descriptiva.
  for (let r = 1; r <= 9; r++) {
    ws[addr(r, 0)].s = {
      font: { bold: r >= 6, color: { rgb: COLOR_XLSX.mutado }, name: 'Calibri', sz: 11 },
      alignment: { horizontal: 'left', vertical: 'center' },
    };
    const f = ws[addr(r, 1)];
    if (f && String(f.v ?? '') !== '') {
      f.s = { font: { color: { rgb: COLOR_XLSX.mutado }, name: 'Calibri', sz: 11 }, alignment: { horizontal: 'left', vertical: 'center' } };
    }
  }

  return ws;
}

/** Hoja "Auditoría" (F3/F3b): trazabilidad + desglose de pólizas incluidas. */
async function hojaAuditoria(auditoria: AuditoriaReporte): Promise<WorkSheet> {
  const XLSX = await cargarXlsx();
  const t = auditoria.trazabilidad;
  const c = t.consistencia;
  const consistenciaTexto = c.consistente
    ? `${c.metodo}: consistente`
    : `${c.metodo}: diferencia ${c.diferencia.toFixed(2)}`;

  const pares: Array<[string, string | number]> = [
    ['Generado', t.generadoEn],
    ['Entidad', t.nombreEntidad],
    ['RFC', t.rfc],
    ['Organización (ID)', t.organizationId],
    ['Entidad (ID)', t.legalEntityId],
    ['Período', `${t.desde ?? '—'} a ${t.hasta ?? '—'}`],
    ['Moneda', t.moneda],
    ['Estado del período', etiquetaEstadoPeriodo(t.estadoPeriodo)],
    ['Pólizas incluidas', t.polizasIncluidas],
    ['Consistencia', consistenciaTexto],
    ['Tolerancia de consistencia', c.tolerancia.toFixed(2)],
    ['Detalle de consistencia', c.detalle],
    ['Fingerprint (SHA-256)', t.fingerprint],
  ];

  const filas: Array<Array<string | number>> = [
    ['KONTIA — AUDITORÍA DEL REPORTE FINANCIERO', ''],
    ...pares,
    ['', ''],
    ['Póliza', 'Fecha', 'Tipo SAT', 'Concepto'],
    ...auditoria.polizas.map((p) => [p.entryNumber ?? '', p.date, p.satPolizaType ?? '', p.concept ?? '']),
  ];
  const ws = XLSX.utils.aoa_to_sheet(filas);
  ws['!cols'] = [{ wch: 28 }, { wch: 72 }, { wch: 12 }, { wch: 48 }];
  const addr = (r: number, c: number) => XLSX.utils.encode_cell({ r, c });

  ws['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 1 } }];
  ws[addr(0, 0)].s = {
    font: { bold: true, color: { rgb: COLOR_XLSX.blanco }, name: 'Calibri', sz: 13 },
    fill: { fgColor: { rgb: COLOR_XLSX.azul }, patternType: 'solid' },
    alignment: { horizontal: 'left', vertical: 'center' },
  };

  for (let r = 1; r <= pares.length; r++) {
    ws[addr(r, 0)].s = {
      font: { bold: true, color: { rgb: COLOR_XLSX.mutado }, name: 'Calibri', sz: 11 },
      alignment: { vertical: 'top' },
    };
    const v = ws[addr(r, 1)];
    if (v) v.s = { font: { color: { rgb: COLOR_XLSX.texto }, name: 'Calibri', sz: 11 }, alignment: { vertical: 'top', wrapText: true } };
  }

  const encabezadoPolizas = pares.length + 2;
  for (let c = 0; c < 4; c++) ws[addr(encabezadoPolizas, c)].s = estiloEncabezado('left');
  for (let r = encabezadoPolizas + 1; r < filas.length; r++) {
    for (let c = 0; c < 4; c++) {
      const cell = ws[addr(r, c)];
      if (cell) cell.s = estiloDato('left', (r - encabezadoPolizas) % 2 === 1 ? COLOR_XLSX.cebra : undefined);
    }
  }

  return ws;
}

/** Formato del valor de una razón financiera según su unidad. */
function formatoValorRazon(razon: RazonFinanciera): string {
  if (razon.valor === null) return '—';
  switch (razon.unidad) {
    case '%': return `${razon.valor.toFixed(2)}%`;
    case 'veces': return razon.valor.toFixed(2);
    case 'días': return razon.valor.toFixed(0);
    case 'MXN': return razon.valor.toFixed(2);
  }
}

/** Hoja "Razones" (indicadores del Balance General). */
async function hojaRazones(razones: RazonFinanciera[]): Promise<WorkSheet> {
  const XLSX = await cargarXlsx();
  const filas: Array<Array<string | number>> = [
    ['Razón financiera', 'Grupo', 'Valor', 'Fórmula'],
    ...razones
      .filter((r) => r.disponible)
      .map((r) => [r.nombre, r.grupo, formatoValorRazon(r), r.formula]),
  ];
  const ws = XLSX.utils.aoa_to_sheet(filas);
  ws['!cols'] = [{ wch: 30 }, { wch: 16 }, { wch: 14 }, { wch: 48 }];
  const addr = (r: number, c: number) => XLSX.utils.encode_cell({ r, c });
  for (let c = 0; c < 4; c++) ws[addr(0, c)].s = estiloEncabezado(c === 2 ? 'right' : 'left');
  for (let r = 1; r < filas.length; r++) {
    for (let c = 0; c < 4; c++) {
      const cell = ws[addr(r, c)];
      if (cell) cell.s = estiloDato(c === 2 ? 'right' : 'left', (r - 1) % 2 === 1 ? COLOR_XLSX.cebra : undefined);
    }
  }
  return ws;
}

/** XLSX con auditoría genérica: hoja principal + "Auditoría" (para el flujo de efectivo). */
export async function construirXlsxConAuditoria(
  filas: Array<Array<string | number>>,
  hoja: string,
  auditoria?: AuditoriaReporte
): Promise<ArrayBuffer> {
  const XLSX = await cargarXlsx();
  const workbook = await construirWorkbookReporte(filas, hoja);
  if (auditoria) XLSX.utils.book_append_sheet(workbook, await hojaAuditoria(auditoria), 'Auditoría');
  return XLSX.write(workbook, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
}

/** XLSX del Balance General: hoja principal + "Razones" + "Auditoría" (opcionales). */
export async function construirXlsxBalanceGeneral(
  filas: Array<Array<string | number>>,
  hoja: string,
  razones?: RazonFinanciera[],
  auditoria?: AuditoriaReporte
): Promise<ArrayBuffer> {
  const XLSX = await cargarXlsx();
  const workbook = await construirWorkbookReporte(filas, hoja);
  if (razones && razones.length > 0) XLSX.utils.book_append_sheet(workbook, await hojaRazones(razones), 'Razones');
  if (auditoria) XLSX.utils.book_append_sheet(workbook, await hojaAuditoria(auditoria), 'Auditoría');
  return XLSX.write(workbook, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
}

/** XLSX de reporte financiero: hoja principal + "Indicadores" + "Auditoría" (opcional). */
export async function construirXlsxReporteFinanciero(
  filas: Array<Array<string | number>>,
  hoja: string,
  actual: ResultadoEstadoResultados,
  anterior: ResultadoEstadoResultados,
  indicadores: IndicadoresEstadoResultados,
  auditoria?: AuditoriaReporte
): Promise<ArrayBuffer> {
  const XLSX = await cargarXlsx();
  const workbook = await construirWorkbookReporte(filas, hoja);
  XLSX.utils.book_append_sheet(workbook, await hojaIndicadores(actual, anterior, indicadores), 'Indicadores');
  if (auditoria) XLSX.utils.book_append_sheet(workbook, await hojaAuditoria(auditoria), 'Auditoría');
  return XLSX.write(workbook, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
}

export function descargarCsv(filas: Array<Array<string | number>>, nombreArchivo: string): void {
  const blob = new Blob([construirCsvCompleto(filas)], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = nombreArchivo;
  a.click();
  URL.revokeObjectURL(url);
}

export async function descargarXlsx(filas: Array<Array<string | number>>, nombreArchivo: string, hoja = 'Reporte'): Promise<void> {
  const blob = new Blob([await construirXlsxCompleto(filas, hoja)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = nombreArchivo;
  a.click();
  URL.revokeObjectURL(url);
}

export async function descargarXlsxReporteFinanciero(
  filas: Array<Array<string | number>>,
  nombreArchivo: string,
  hoja: string,
  actual: ResultadoEstadoResultados,
  anterior: ResultadoEstadoResultados,
  indicadores: IndicadoresEstadoResultados,
  auditoria?: AuditoriaReporte
): Promise<void> {
  const blob = new Blob([await construirXlsxReporteFinanciero(filas, hoja, actual, anterior, indicadores, auditoria)], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = nombreArchivo;
  a.click();
  URL.revokeObjectURL(url);
}

export async function descargarXlsxBalanceGeneral(
  filas: Array<Array<string | number>>,
  nombreArchivo: string,
  hoja: string,
  razones?: RazonFinanciera[],
  auditoria?: AuditoriaReporte
): Promise<void> {
  const blob = new Blob([await construirXlsxBalanceGeneral(filas, hoja, razones, auditoria)], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = nombreArchivo;
  a.click();
  URL.revokeObjectURL(url);
}

export async function descargarXlsxConAuditoria(
  filas: Array<Array<string | number>>,
  nombreArchivo: string,
  hoja: string,
  auditoria?: AuditoriaReporte
): Promise<void> {
  const blob = new Blob([await construirXlsxConAuditoria(filas, hoja, auditoria)], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = nombreArchivo;
  a.click();
  URL.revokeObjectURL(url);
}
