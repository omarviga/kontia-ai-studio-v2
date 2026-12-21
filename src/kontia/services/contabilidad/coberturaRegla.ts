/**
 * KONTIA — Cobertura de regla por clase (B15, encargo 2026-12-12)
 * ---------------------------------------------------------------------------
 * Función PURA y testeable que replica en TypeScript lo que la vista
 * `reglas_faltantes_por_clase` (migración 0229) calcula en SQL.
 *
 * POR QUÉ DUPLICAR LA LÓGICA EN DOS SITIOS: la vista hace la agregación real en
 * Postgres (por volumen y para respetar RLS), pero la regla de cobertura
 * —qué nivel cubre una clase— es una decisión de producto que conviene tener
 * probada y a la vista. Esta función es la especificación ejecutable; el
 * comentario de la vista 0229 documenta la equivalencia.
 *
 * Niveles del motor, de más a menos específico:
 *   class (6 dígitos) > family (4) > segment (2) > sin regla.
 *   `key` (8) NO aplica a nivel clase: es más específico que la clase, así que
 *   una regla de key nunca "cubre" una clase entera.
 */
export type CoberturaClase = 'class' | 'family' | 'segment' | 'sin_regla';

export interface ReglaParaCobertura {
  productServicePrefix: string;
  matchLevel: 'segment' | 'family' | 'class' | 'key';
  isActive: boolean;
}

const RANK: Record<string, number> = { class: 1, family: 2, segment: 3 };

/**
 * Mejor cobertura para una clase (6 dígitos) dadas las reglas del cliente.
 * Devuelve `sin_regla` cuando ninguna regla activa la cubre.
 */
export function coberturaDeClase(
  clase: string,
  reglas: ReadonlyArray<ReglaParaCobertura>,
): CoberturaClase {
  const prefijoClase = String(clase ?? '').trim();
  if (!/^\d{6}$/.test(prefijoClase)) return 'sin_regla';

  let mejor: CoberturaClase = 'sin_regla';
  let mejorRank = Infinity;

  for (const r of reglas) {
    if (!r.isActive) continue;
    // key no aplica a nivel clase.
    if (r.matchLevel === 'key') continue;
    const prefijo = String(r.productServicePrefix ?? '').trim();
    if (!prefijo || !prefijoClase.startsWith(prefijo)) continue;
    const rank = RANK[r.matchLevel];
    if (rank === undefined) continue;
    if (rank < mejorRank) {
      mejorRank = rank;
      mejor = r.matchLevel;
    }
  }
  return mejor;
}

/** Orden del panel: # CFDI desc, luego importe desc, luego clase asc. */
export function ordenarReglasFaltantes<T extends { cfdisEnRevision: number; importeTotal: number; clase: string }>(
  filas: ReadonlyArray<T>,
): T[] {
  return [...filas].sort((a, b) =>
    b.cfdisEnRevision - a.cfdisEnRevision ||
    b.importeTotal - a.importeTotal ||
    a.clase.localeCompare(b.clase),
  );
}
