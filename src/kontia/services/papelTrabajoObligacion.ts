// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Papel de trabajo por obligación fiscal (XLSX)
 * ---------------------------------------------------------------------------
 * El contador necesita un archivo que pueda revisar, firmar y archivar. Este generador no
 * reinterpreta el cálculo: vuelca el `calculation_inputs` persistido, el estado de la obligación
 * y la evidencia documental en hojas separadas.
 *
 *   Resumen   → identificación, fechas, importes y huella del cálculo
 *   Cálculo   → desglose auditable (JSONB aplanado)
 *   Evidencia → archivos del expediente con SHA-256
 *   Notas     → alcance, advertencias y regla de verificación
 *
 * No genera PDF: el XLSX se puede revisar, filtrar y anexar al expediente. Desde la mejora de
 * estilo usa `xlsx-js-style` para encabezados, títulos combinados y resaltes, sin alterar ni un
 * dato del contenido auditado.
 */
import XLSX from 'xlsx-js-style';
import {
  dineroObligacion,
  ETIQUETAS_ESTADO,
  type ObligacionRow,
} from '@/kontia/services/obligacionesService';
import {
  ETIQUETAS_EVIDENCIA,
  type ObligacionEvidencia,
} from '@/kontia/services/obligacionEvidenciaService';
import { COLOR_XLSX, estiloDato, estiloEncabezado, estiloTotal } from '@/kontia/services/reportes/estiloXlsx';

type Celda = string | number;

const dos = (n: number): string => String(n).padStart(2, '0');

function aplanar(valor: unknown, prefijo = '', filas: Array<[string, Celda]> = [], nivel = 0): Array<[string, Celda]> {
  if (filas.length > 5000 || nivel > 12) return filas;
  if (valor === null || valor === undefined) {
    if (prefijo) filas.push([prefijo, '']);
    return filas;
  }
  if (Array.isArray(valor)) {
    if (valor.length === 0) {
      if (prefijo) filas.push([prefijo, '(vacío)']);
      return filas;
    }
    valor.forEach((item, i) => aplanar(item, `${prefijo}[${i}]`, filas, nivel + 1));
    return filas;
  }
  if (typeof valor === 'object') {
    const entradas = Object.entries(valor as Record<string, unknown>);
    if (entradas.length === 0) {
      if (prefijo) filas.push([prefijo, '(vacío)']);
      return filas;
    }
    for (const [clave, hijo] of entradas) {
      aplanar(hijo, prefijo ? `${prefijo}.${clave}` : clave, filas, nivel + 1);
    }
    return filas;
  }
  if (typeof valor === 'boolean') {
    filas.push([prefijo || 'valor', valor ? 'sí' : 'no']);
  } else if (typeof valor === 'number' || typeof valor === 'string') {
    filas.push([prefijo || 'valor', valor]);
  } else {
    filas.push([prefijo || 'valor', String(valor)]);
  }
  return filas;
}

function hoja(rows: Celda[][], cols: Array<{ wch: number }>): XLSX.WorkSheet {
  const ws = XLSX.utils.aoa_to_sheet(rows);
  ws['!cols'] = cols;
  return ws;
}

const addr = (r: number, c: number) => XLSX.utils.encode_cell({ r, c });

/** Aplica un estilo a una celda si existe. */
function marcar(ws: XLSX.WorkSheet, r: number, c: number, s: object): void {
  const celda = ws[addr(r, c)];
  if (celda) celda.s = s;
}

/** Estilo del par etiqueta/valor en Resumen y Notas. */
function marcarPar(ws: XLSX.WorkSheet, r: number, etiquetaBold = true): void {
  marcar(ws, r, 0, {
    font: { bold: etiquetaBold, color: { rgb: COLOR_XLSX.mutado }, name: 'Calibri', sz: 11 },
    alignment: { vertical: 'top' },
  });
  marcar(ws, r, 1, {
    font: { color: { rgb: COLOR_XLSX.texto }, name: 'Calibri', sz: 11 },
    alignment: { vertical: 'top', wrapText: true },
  });
}

/** Encabezado de tabla (varias columnas) en azul marca. */
function marcarEncabezado(ws: XLSX.WorkSheet, r: number, numCols: number): void {
  for (let c = 0; c < numCols; c++) marcar(ws, r, c, estiloEncabezado('left'));
}

/** Filas de datos con cebra opcional. */
function marcarDatos(ws: XLSX.WorkSheet, inicio: number, fin: number, numCols: number, conCebra = true): void {
  for (let r = inicio; r <= fin; r++) {
    for (let c = 0; c < numCols; c++) {
      marcar(ws, r, c, estiloDato('left', conCebra && (r - inicio) % 2 === 1 ? COLOR_XLSX.cebra : undefined));
    }
  }
}

export function construirPapelTrabajo(
  obligacion: ObligacionRow,
  evidencias: ObligacionEvidencia[]
): XLSX.WorkBook {
  const wb = XLSX.utils.book_new();
  const periodo = `${obligacion.periodYear}-${dos(obligacion.periodMonth)}`;

  // ── Resumen ──────────────────────────────────────────────────────────────
  const resumen: Celda[][] = [
    ['KONTIA — PAPEL DE TRABAJO DE OBLIGACIÓN FISCAL', ''],
    ['Generado', new Date().toISOString()],
    ['Advertencia', 'Documento de trabajo. No sustituye la declaración ni la revisión del contador.'],
    ['', ''],
    ['Obligación', obligacion.obligationName],
    ['Clave', obligacion.obligationKey],
    ['Fundamento', obligacion.fundamento ?? '—'],
    ['Período', periodo],
    ['Vencimiento', obligacion.dueDate],
    ['Estado', ETIQUETAS_ESTADO[obligacion.status]],
    ['', ''],
    ['Importe calculado', dineroObligacion(obligacion.calculatedAmount)],
    ['Importe presentado', dineroObligacion(obligacion.presentedAmount)],
    ['Importe pagado', dineroObligacion(obligacion.paidAmount)],
    ['Referencia de acuse', obligacion.acuseRef ?? '—'],
    ['Referencia de comprobante', obligacion.comprobanteRef ?? '—'],
    ['Motivo no aplica', obligacion.noAplicaMotivo ?? '—'],
    ['', ''],
    ['Hash del cálculo', obligacion.calculationHash ?? 'Sin cálculo registrado'],
    ['Cálculo desactualizado', obligacion.calculationStale ? 'Sí — recalcular' : 'No'],
    ['Fecha del cálculo', obligacion.calculatedAt ?? '—'],
    ['Última actualización', obligacion.updatedAt],
  ];
  const hojaResumen = hoja(resumen, [{ wch: 46 }, { wch: 62 }]);
  hojaResumen['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 1 } }];
  marcar(hojaResumen, 0, 0, {
    font: { bold: true, color: { rgb: COLOR_XLSX.blanco }, name: 'Calibri', sz: 13 },
    fill: { fgColor: { rgb: COLOR_XLSX.azul }, patternType: 'solid' },
    alignment: { horizontal: 'left', vertical: 'center' },
  });
  for (let r = 1; r < resumen.length; r++) {
    if (String(resumen[r][0]) === '' && String(resumen[r][1] ?? '') === '') continue;
    marcarPar(hojaResumen, r, r !== 2);
  }
  // Fila de advertencia con resalte ámbar.
  marcar(hojaResumen, 2, 0, {
    font: { bold: true, color: { rgb: COLOR_XLSX.mutado }, name: 'Calibri', sz: 11 },
    fill: { fgColor: { rgb: 'FBF0DA' }, patternType: 'solid' },
    alignment: { vertical: 'top' },
  });
  marcar(hojaResumen, 2, 1, {
    font: { color: { rgb: '653D00' }, name: 'Calibri', sz: 11 },
    fill: { fgColor: { rgb: 'FBF0DA' }, patternType: 'solid' },
    alignment: { vertical: 'top', wrapText: true },
  });
  XLSX.utils.book_append_sheet(wb, hojaResumen, 'Resumen');

  // ── Cálculo ──────────────────────────────────────────────────────────────
  const calculo: Celda[][] = [['Ruta del componente', 'Valor']];
  if (obligacion.calculationInputs) {
    for (const [ruta, valor] of aplanar(obligacion.calculationInputs)) {
      calculo.push([ruta, valor]);
    }
  } else {
    calculo.push(['Sin cálculo registrado', 'Usa «Sugerir cálculo» en el tablero de obligaciones.']);
  }
  calculo.push(
    ['', ''],
    ['Nota', 'Los campos terminados en _centavos están expresados en centavos enteros.']
  );
  const hojaCalculo = hoja(calculo, [{ wch: 64 }, { wch: 72 }]);
  marcarEncabezado(hojaCalculo, 0, 2);
  marcarDatos(hojaCalculo, 1, calculo.length - 3, 2);
  marcarPar(hojaCalculo, calculo.length - 1);
  XLSX.utils.book_append_sheet(wb, hojaCalculo, 'Cálculo');

  // ── Evidencia ────────────────────────────────────────────────────────────
  const evidencia: Celda[][] = [
    ['Tipo', 'Archivo', 'SHA-256', 'Tamaño (bytes)', 'Nota', 'Fecha de carga'],
  ];
  if (evidencias.length === 0) {
    evidencia.push(['Sin archivos en el expediente', '', '', '', '', '']);
  } else {
    for (const e of evidencias) {
      evidencia.push([
        ETIQUETAS_EVIDENCIA[e.kind],
        e.fileName,
        e.fileHash,
        e.sizeBytes,
        e.note ?? '',
        e.createdAt,
      ]);
    }
  }
  const hojaEvidencia = hoja(evidencia, [
    { wch: 28 },
    { wch: 42 },
    { wch: 68 },
    { wch: 16 },
    { wch: 36 },
    { wch: 24 },
  ]);
  marcarEncabezado(hojaEvidencia, 0, 6);
  if (evidencias.length > 0) marcarDatos(hojaEvidencia, 1, evidencia.length - 1, 6);
  else marcarDatos(hojaEvidencia, 1, 1, 6, false);
  XLSX.utils.book_append_sheet(wb, hojaEvidencia, 'Evidencia');

  // ── Notas ────────────────────────────────────────────────────────────────
  const notas: Celda[][] = [
    ['Alcance', ''],
    [
      'Qué es',
      'Papel de trabajo generado por KONTIA a partir de la obligación, su cálculo persistido y los archivos del expediente.',
    ],
    [
      'Qué no es',
      'No es una declaración, no se presenta ante el SAT y no sustituye la revisión profesional del contador.',
    ],
    [
      'Cálculo',
      'El desglose corresponde al último cálculo confirmado. Si la balanza cambió, la obligación se marca «Recalcular» y este papel puede estar desactualizado.',
    ],
    [
      'Evidencia',
      'Los archivos viven en un bucket privado; este XLSX sólo contiene metadatos y el SHA-256. Los enlaces firmados caducan.',
    ],
    [
      'Verificación',
      'Las fechas y facilidades deben verificarse contra las disposiciones vigentes del SAT antes de presentar.',
    ],
  ];
  const hojaNotas = hoja(notas, [{ wch: 46 }, { wch: 62 }]);
  marcar(hojaNotas, 0, 0, estiloTotal('left'));
  for (let r = 1; r < notas.length; r++) marcarPar(hojaNotas, r);
  XLSX.utils.book_append_sheet(wb, hojaNotas, 'Notas');

  return wb;
}

export function nombrePapelTrabajo(obligacion: ObligacionRow): string {
  const periodo = `${obligacion.periodYear}-${dos(obligacion.periodMonth)}`;
  return `KONTIA_Papel_Trabajo_${obligacion.obligationKey}_${periodo}.xlsx`;
}

/** Descarga el XLSX en el navegador. */
export function descargarPapelTrabajo(
  obligacion: ObligacionRow,
  evidencias: ObligacionEvidencia[]
): void {
  const wb = construirPapelTrabajo(obligacion, evidencias);
  const salida = XLSX.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer;
  const blob = new Blob([salida], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = nombrePapelTrabajo(obligacion);
  a.click();
  URL.revokeObjectURL(url);
}
