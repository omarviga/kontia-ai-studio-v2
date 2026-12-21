/**
 * KONTIA — Controles parametrizados de reportes (Hito 5)
 * Los 4 candados del hub viven aquí para que todo reporte use la misma regla:
 * permisos, aislamiento por organización, vacío y exportación.
 */
import { REPORTES, type RolReporte } from './reportRegistry';

export const LIMITE_FILAS_REPORTE = 10_000;

export function puedeVerReporte(reportId: string, role: string | null | undefined): boolean {
  if (!role) return false;
  const reporte = REPORTES.find((r) => r.id === reportId);
  return Boolean(reporte && reporte.roles.includes(role as RolReporte));
}

export function limitarFilas<T>(filas: T[], limite = LIMITE_FILAS_REPORTE): {
  visibles: T[];
  total: number;
  truncado: boolean;
} {
  return {
    visibles: filas.slice(0, limite),
    total: filas.length,
    truncado: filas.length > limite,
  };
}

/** Candado RLS: ninguna fila del reporte puede pertenecer a otra organización. */
export function filasMismaOrganizacion(
  filas: Array<{ organization_id?: string | null }>,
  organizationId: string
): boolean {
  return filas.every((f) => f.organization_id === organizationId);
}

/** Candado de vacío: el reporte vacío devuelve 0, no lanza y tiene mensaje explícito. */
export function resumenVacio(filas: unknown[]): { vacio: boolean; mensaje: string; total: number } {
  return {
    vacio: filas.length === 0,
    mensaje: filas.length === 0 ? 'Sin datos para el período seleccionado.' : '',
    total: filas.length,
  };
}

/** Candado de exportación: CSV con BOM, cabecera y contenido verificable. */
export function construirCsv(filas: string[][]): string {
  return '\uFEFF' + filas.map((f) => f.map((c) => `"${String(c ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n') + '\r\n';
}

export function nombreArchivoReporte(reportId: string, periodo: string, extension: 'csv' | 'xlsx'): string {
  return `${reportId}-${periodo}.${extension}`;
}
