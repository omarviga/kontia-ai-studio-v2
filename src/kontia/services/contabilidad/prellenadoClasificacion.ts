/**
 * KONTIA — Prellenado de rama y submódulo en el drawer (B4.1, 2026-12-12)
 * ---------------------------------------------------------------------------
 * Funciones PURAS: dado un código agrupador SAT o una rama, devuelven el
 * prellenado que el contador verá en pantalla. No consultan BD y no guardan
 * nada: el prellenado es una sugerencia VISIBLE y editable, nunca una decisión
 * silenciosa.
 *
 * Por qué existe: sin regla, el motor no trae rama ni submódulo, así que el
 * drawer pasaba `null` y B4 nunca podía aprender en el flujo manual — justo el
 * caso para el que existe.
 *
 * La tabla de ramas es propiedad de la familia del agrupador en el Anexo 24.
 * Verificada contra `data/codigo_agrupador.xlsx` (1,079 códigos, 147 familias)
 * el 2026-12-12:
 *   401 Ingresos                          → ingreso
 *   402 Devoluciones/descuentos ingreso   → ingreso
 *   403 Otros ingresos                    → ingreso
 *   501 Costo de venta y/o servicio       → costo
 *   502 Compras                           → costo
 *   503 Devoluciones/descuentos compras   → costo
 *   504 Otras cuentas de costos           → costo
 *   505 Costo de activo fijo              → costo
 *   601 Gastos generales                  → gasto_general
 *   602 Gastos de venta                   → gasto_venta
 *   603 Gastos de administración          → gasto_general
 *   604–614 Gastos/Participaciones/ISR    → gasto_general
 *   701 Gastos financieros                → financiero
 *   702 Productos financieros             → financiero
 *   703 Otros gastos                      → financiero
 *   704 Otros productos                   → financiero
 *   1xx/2xx (activo/pasivo)               → sin prellenar
 */
import type { BusinessContext, TargetSubmodule } from '@/kontia/services/satGroupingCatalog';

/** Rama prellenada según la familia del código agrupador, o null si no aplica. */
export function ramaDesdeAgrupador(codigo: string | null | undefined): BusinessContext | null {
  const code = String(codigo ?? '').trim();
  if (!/^\d{3}(\.\d{2})?$/.test(code)) return null;
  const familia = code.slice(0, 3);
  const n = Number(familia);

  // Ingresos (401, 402, 403)
  if (familia === '401' || familia === '402' || familia === '403') return 'ingreso';
  // Costos (501 a 505)
  if (n >= 501 && n <= 505) return 'costo';
  // Gastos generales (601 y 603 a 614)
  if (familia === '601' || (n >= 603 && n <= 614)) return 'gasto_general';
  // Gastos de venta (602)
  if (familia === '602') return 'gasto_venta';
  // Resultado integral de financiamiento (701 a 704)
  if (n >= 701 && n <= 704) return 'financiero';
  // Activo (1xx), pasivo (2xx), capital (3xx) y familias fuera de la tabla: el
  // contador elige. No se prellena para no adivinar.
  return null;
}

/** Submódulo prellenado según la rama, o null si no hay rama. */
export function submoduloDesdeRama(rama: BusinessContext | null | undefined): TargetSubmodule | null {
  switch (rama) {
    case 'ingreso': return 'ventas';
    case 'costo': return 'compras';
    case 'gasto_general': return 'gastos';
    case 'gasto_venta': return 'gastos';
    case 'financiero': return 'gastos';
    default: return null;
  }
}

/**
 * Prellenado completo a partir del agrupador elegido. El contador puede
 * cambiar ambos valores después; esto solo parte de un punto razonable.
 */
export function prellenadoDesdeAgrupador(codigo: string | null | undefined): {
  rama: BusinessContext | null;
  submodulo: TargetSubmodule | null;
} {
  const rama = ramaDesdeAgrupador(codigo);
  return { rama, submodulo: submoduloDesdeRama(rama) };
}
