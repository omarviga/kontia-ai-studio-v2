/**
 * KONTIA — Tipos del catálogo agrupador SAT (Anexo 24 RMF 2026)
 * ---------------------------------------------------------------------------
 * Fuente: Diario Oficial de la Federación, 13 de enero de 2026.
 * Solo dos niveles: 1 (rubro, no postable) y 2 (cuenta de detalle, postable).
 * Los niveles 3+ son extensión interna del despacho y NO existen en el SAT.
 */

export interface SatGroup {
  /** Código agrupador oficial, ej. "601.50" */
  code: string;
  /** Nombre oficial del SAT, ej. "Teléfono, internet" */
  name: string;
  /** 1 = rubro (no postable) · 2 = cuenta de detalle (postable) */
  level: 1 | 2;
  /** Código del rubro padre (null para nivel 1) */
  parentCode: string | null;
  /** Solo nivel 2 se puede asignar a una póliza */
  isPostable: boolean;
  /** Naturaleza contable según el SAT */
  nature: 'deudora' | 'acreedora' | 'mixta';
  /** Versión del catálogo del que se cargó (ej. "2026-01") */
  releaseVersion: string;
}

/**
 * Submódulos de KONTIA donde se enruta cada CFDI.
 * El módulo Facturas es el hub; esto es a dónde se distribuye.
 */
export type TargetSubmodule =
  | 'gastos'
  | 'viaticos'
  | 'caja_chica'
  | 'activos_fijos'
  | 'nomina'
  | 'inventarios'
  | 'compras'
  /** B1: facturas emitidas (ventas a cliente / cuentas por cobrar). */
  | 'ventas';

/**
 * Contexto contable que distingue las ramas del SAT:
 * - gasto_general  → rama 601 (administración)
 * - gasto_venta    → rama 602 (ventas)
 * - financiero     → rama 603 (financieros)
 * - costo          → rama 501-504 (costos)
 * - ingreso        → rama 401-410 (ingresos por venta, B1)
 * Si es null, el motor usa el default del cliente.
 */
export type BusinessContext =
  | 'gasto_general'
  | 'gasto_venta'
  | 'financiero'
  | 'costo'
  | 'ingreso';