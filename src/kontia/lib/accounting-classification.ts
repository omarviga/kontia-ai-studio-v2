// src/lib/accounting-classification.ts
export type { SatGroup, BusinessContext, TargetSubmodule } from '@/kontia/services/satGroupingCatalog';
export type { ClassificationRule, MatchLevel } from '@/kontia/services/classificationRules';
export { validateRule } from '@/kontia/services/classificationRules';
export { clasificarConcepto } from '@/kontia/services/motorClasificacion';
export type {
  NormalizedConcept,
  ClassificationContext,
  ClassificationSuggestion,
  ClassificationStatus,
} from '@/kontia/services/motorClasificacion';

export const matchLevelNames = {
  segment: 'Segmento', family: 'Familia', class: 'Clase', key: 'Clave',
} as const;

export const businessContextNames = {
  gasto_general: 'Gasto general',
  gasto_venta:   'Gasto de venta',
  financiero:    'Financiero',
  costo:         'Costo',
} as const;

export const submoduleNames = {
  gastos: 'Gastos', viaticos: 'Viáticos', caja_chica: 'Caja chica',
  activos_fijos: 'Activos fijos', nomina: 'Nómina', inventarios: 'Inventarios',
  compras: 'Compras',
} as const;

export const classificationExamples = [
  { code: '81112101', label: 'Internet' },
  { code: '90111500', label: 'Hotel' },
  { code: '43211508', label: 'Laptop' },
] as const;
