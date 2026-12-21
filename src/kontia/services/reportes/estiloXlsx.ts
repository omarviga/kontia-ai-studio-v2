// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Paleta y estilos compartidos de hojas de cálculo (xlsx-js-style).
 * ---------------------------------------------------------------------------
 * Centraliza los colores de marca y los constructores de estilo para que el
 * exportador genérico de reportes y el papel de trabajo usen exactamente la
 * misma apariencia. Los colores provienen de `src/index.css` (tokens de tema).
 */
import type { CellStyle } from 'xlsx-js-style';

export const COLOR_XLSX = {
  /** --color-primary */
  azul: '173B52',
  /** on-primary-fixed */
  azulTexto: '0B2537',
  /** --color-secondary */
  teal: '137D75',
  /** secondary-container (resalte de filas totales) */
  tealSuave: 'D8EEEA',
  /** --color-on-surface */
  texto: '14283C',
  /** --color-on-surface-variant */
  mutado: '51657A',
  /** --color-outline-variant */
  borde: 'DDE6EF',
  /** --color-surface-container-low (filas alternadas) */
  cebra: 'F8FAFC',
  blanco: 'FFFFFF',
} as const;

type Alineacion = 'left' | 'center' | 'right';

function bordeFino(): NonNullable<CellStyle['border']> {
  return {
    top: { style: 'thin', color: { rgb: COLOR_XLSX.borde } },
    bottom: { style: 'thin', color: { rgb: COLOR_XLSX.borde } },
    left: { style: 'thin', color: { rgb: COLOR_XLSX.borde } },
    right: { style: 'thin', color: { rgb: COLOR_XLSX.borde } },
  };
}

/** Encabezado de tabla: texto blanco en negrita sobre azul marca. */
export function estiloEncabezado(horizontal: Alineacion = 'left'): CellStyle {
  return {
    font: { bold: true, color: { rgb: COLOR_XLSX.blanco }, name: 'Calibri', sz: 11 },
    fill: { fgColor: { rgb: COLOR_XLSX.azul }, patternType: 'solid' },
    alignment: { horizontal, vertical: 'center' },
    border: bordeFino(),
  };
}

/** Fila de total/subtotal: negrita sobre teal suave. */
export function estiloTotal(horizontal: Alineacion = 'left'): CellStyle {
  return {
    font: { bold: true, color: { rgb: COLOR_XLSX.azulTexto }, name: 'Calibri', sz: 11 },
    fill: { fgColor: { rgb: COLOR_XLSX.tealSuave }, patternType: 'solid' },
    alignment: { horizontal, vertical: 'center' },
    border: bordeFino(),
  };
}

/** Celda de dato normal, con relleno opcional (cebra). */
export function estiloDato(horizontal: Alineacion = 'left', relleno?: string): CellStyle {
  return {
    font: { color: { rgb: COLOR_XLSX.texto }, name: 'Calibri', sz: 11 },
    fill: relleno ? { fgColor: { rgb: relleno }, patternType: 'solid' } : undefined,
    alignment: { horizontal, vertical: 'center' },
    border: bordeFino(),
  };
}

/**
 * Anchos de columna por contenido (caracteres, con tope) para que el archivo
 * abra legible sin ajuste manual. Se suma un margen pequeño y se limita a 48
 * para que las columnas de texto largo (observaciones, sellos) no abran
 * desproporcionadas.
 */
export function anchoColumnas(filas: Array<Array<string | number>>): number[] {
  const numCols = filas.reduce((m, f) => Math.max(m, f.length), 0);
  const anchos: number[] = [];
  for (let c = 0; c < numCols; c++) {
    let max = 10;
    for (const fila of filas) {
      const v = fila[c];
      if (v === undefined || v === null) continue;
      const largo = String(v).length;
      if (largo > max) max = largo;
    }
    anchos.push(Math.min(max + 2, 48));
  }
  return anchos;
}

/** Devuelve el color de cebra para una fila de datos (1 = cebra, 0 = blanco). */
export function rellenoCebra(indiceRelativo: number): string | undefined {
  return indiceRelativo % 2 === 1 ? COLOR_XLSX.cebra : undefined;
}
