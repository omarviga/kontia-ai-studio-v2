/**
 * KONTIA — Catálogo contable semilla (12 dígitos + código agrupador SAT)
 * ---------------------------------------------------------------------------
 * POR QUÉ 12 DÍGITOS
 *
 * El catálogo existente usa 12 dígitos (`112000100000`) y el exportador CONTPAQi (`.pol`)
 * espera ese formato. Un catálogo mezclado en dos codificaciones es deuda garantizada, así
 * que la semilla respeta la que ya está en uso. El código agrupador SAT va en su propia
 * columna (`sat_grouping_code`), como manda el diseño.
 *
 * LO QUE ESTA SEMILLA **NO** HACE
 *
 * No inventa códigos agrupadores. Cada `satGroupingCode` se tomó de la tabla
 * `sat_account_groups` que ya existe en la base. Donde ese catálogo **no tiene hoja
 * postable** (capital y costo sólo tienen el padre `300` / `501`), la cuenta se marca con
 * `agrupadorEsHoja: false` y el verificador lo advierte. Completar el Anexo 24 requiere el
 * archivo oficial del SAT, no una suposición.
 *
 * Advertencia adicional detectada: el catálogo actual mapea «Gastos Financieros - Comisiones
 * Bancarias» a `601.84`, un código que **no existe** en `sat_account_groups` (las comisiones
 * bancarias son `603.01`). La semilla usa el código correcto; el existente se reporta, no se
 * modifica.
 */

export interface CuentaSemilla {
  /** Código contable de 12 dígitos (compatible CONTPAQi). */
  code: string;
  name: string;
  accountType: 'asset' | 'liability' | 'equity' | 'revenue' | 'expense' | 'cost';
  /** Código agrupador SAT tal como existe en `sat_account_groups`. */
  satGroupingCode: string;
  /** `false` cuando el agrupador es un padre (no postable) y hay que refinarlo. */
  agrupadorEsHoja: boolean;
}

export const CATALOGO_SEMILLA: CuentaSemilla[] = [
  // Activo
  { code: '110000100000', name: 'Bancos nacionales', accountType: 'asset', satGroupingCode: '102.01', agrupadorEsHoja: true },
  { code: '110000200000', name: 'Clientes nacionales', accountType: 'asset', satGroupingCode: '104.01', agrupadorEsHoja: true },
  { code: '110000300000', name: 'IVA acreditable', accountType: 'asset', satGroupingCode: '106.01', agrupadorEsHoja: true },
  { code: '110000400000', name: 'Almacén e inventarios', accountType: 'asset', satGroupingCode: '107', agrupadorEsHoja: false },
  { code: '119000100000', name: 'IVA pendiente de pago (PPD)', accountType: 'asset', satGroupingCode: '119.01', agrupadorEsHoja: true },
  { code: '160000100000', name: 'Otros activos fijos', accountType: 'asset', satGroupingCode: '160.01', agrupadorEsHoja: true },

  // Pasivo
  { code: '210000100000', name: 'Proveedores nacionales', accountType: 'liability', satGroupingCode: '201.01', agrupadorEsHoja: true },
  { code: '210000200000', name: 'IVA trasladado cobrado', accountType: 'liability', satGroupingCode: '203.01', agrupadorEsHoja: true },
  { code: '213000400000', name: 'ISN por pagar', accountType: 'liability', satGroupingCode: '213.04', agrupadorEsHoja: true },

  // Capital
  { code: '310000100000', name: 'Capital social', accountType: 'equity', satGroupingCode: '300', agrupadorEsHoja: false },
  { code: '310000200000', name: 'Resultado de ejercicios anteriores', accountType: 'equity', satGroupingCode: '300', agrupadorEsHoja: false },

  // Ingresos
  { code: '410000100000', name: 'Ingresos por ventas', accountType: 'revenue', satGroupingCode: '401.01', agrupadorEsHoja: true },
  { code: '410000200000', name: 'Ingresos por servicios', accountType: 'revenue', satGroupingCode: '402.01', agrupadorEsHoja: true },

  // Costo
  { code: '510000100000', name: 'Costo de ventas', accountType: 'cost', satGroupingCode: '501', agrupadorEsHoja: false },

  // Gastos
  { code: '620000100000', name: 'Gastos de venta', accountType: 'expense', satGroupingCode: '601.01', agrupadorEsHoja: true },
  { code: '620000200000', name: 'Gastos de administración', accountType: 'expense', satGroupingCode: '602.01', agrupadorEsHoja: true },
  { code: '620000300000', name: 'Comisiones bancarias', accountType: 'expense', satGroupingCode: '603.01', agrupadorEsHoja: true },
  { code: '620000400000', name: 'Intereses pagados', accountType: 'expense', satGroupingCode: '603.02', agrupadorEsHoja: true },
  { code: '620000600000', name: 'Gasto ISN (impuesto estatal sobre nóminas)', accountType: 'expense', satGroupingCode: '601.29', agrupadorEsHoja: true },
];

/** Resumen para el CLI y para el verificador. */
export function resumenSemilla(): {
  cuentas: number;
  porNaturaleza: Record<string, number>;
  conAgrupadorHoja: number;
  conAgrupadorPadre: number;
  faltantesDeNaturaleza: string[];
} {
  const porNaturaleza: Record<string, number> = {};
  for (const c of CATALOGO_SEMILLA) {
    porNaturaleza[c.accountType] = (porNaturaleza[c.accountType] ?? 0) + 1;
  }
  const requeridas = ['asset', 'liability', 'equity', 'revenue', 'expense'];
  return {
    cuentas: CATALOGO_SEMILLA.length,
    porNaturaleza,
    conAgrupadorHoja: CATALOGO_SEMILLA.filter((c) => c.agrupadorEsHoja).length,
    conAgrupadorPadre: CATALOGO_SEMILLA.filter((c) => !c.agrupadorEsHoja).length,
    faltantesDeNaturaleza: requeridas.filter((t) => (porNaturaleza[t] ?? 0) === 0),
  };
}

// ---------------------------------------------------------------------------
// Complementar un catálogo existente
// ---------------------------------------------------------------------------

export interface CuentaExistente {
  id: string;
  code: string;
  name: string;
  accountType: string;
  satGroupingCode: string | null;
  isActive: boolean;
}

export type MotivoSalto = 'nombre_equivalente' | 'mismo_agrupador' | 'codigo_ocupado';

export interface PlanComplemento {
  /** Cuentas de la semilla que sí se insertan. */
  insertar: CuentaSemilla[];
  /** Cuentas existentes inactivas que se reactivan en lugar de duplicar. */
  reactivar: CuentaExistente[];
  /** Cuentas de la semilla que se omiten, con el motivo. */
  saltar: Array<{ semilla: CuentaSemilla; motivo: MotivoSalto; contra: string }>;
  /** Cuentas existentes que ya cubrían el concepto (para reporte). */
  cubiertas: number;
}

/** Normaliza un nombre para comparar: minúsculas, sin acentos, sin signos. */
export function normalizarNombre(texto: string): string {
  return String(texto ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Decide qué cuentas semilla insertar, cuáles reactivar y cuáles omitir.
 *
 * TRES SEÑALES, EN ORDEN
 *
 *  1. Nombre equivalente (exacto o el existente empieza con el de la semilla). Cubre el caso
 *     «Bancos nacionales» vs «Bancos Nacionales - BBVA Operativa»: son el mismo concepto y
 *     duplicarlo dejaría dos cuentas de banco sin que nadie sepa cuál usar.
 *  2. Mismo código agrupador hoja + mismo tipo. Si el catálogo ya tiene una cuenta para
 *     «102.01 Bancos nacionales», el concepto está cubierto aunque el nombre difiera.
 *  3. Si la coincidencia está **inactiva**, se reactiva en lugar de insertar.
 *
 * El código agrupador sólo cuenta cuando la semilla usa una hoja: las cuentas con agrupador
 * padre (`300`, `501`, `107`) comparten código entre sí y compararlas por código haría que la
 * segunda se descartara a sí misma.
 */
export function planComplementar(
  existentes: CuentaExistente[],
  semilla: CuentaSemilla[] = CATALOGO_SEMILLA
): PlanComplemento {
  const insertar: CuentaSemilla[] = [];
  const reactivar: CuentaExistente[] = [];
  const saltar: PlanComplemento['saltar'] = [];
  const yaUsados = new Set<string>();

  for (const cuenta of semilla) {
    const nombreSemilla = normalizarNombre(cuenta.name);
    const tipo = String(cuenta.accountType).toLowerCase();

    // 0. Código contable ya ocupado por otra cuenta: no se puede insertar sin sobrescribir.
    const porCodigo = existentes.find((e) => e.code === cuenta.code);
    if (porCodigo && normalizarNombre(porCodigo.name) !== nombreSemilla) {
      saltar.push({ semilla: cuenta, motivo: 'codigo_ocupado', contra: porCodigo.name });
      continue;
    }

    let coincidencia: CuentaExistente | undefined;
    let motivo: MotivoSalto = 'nombre_equivalente';

    // 1. Nombre equivalente.
    coincidencia = existentes.find((e) => {
      const nombreExistente = normalizarNombre(e.name);
      return (
        nombreExistente === nombreSemilla ||
        nombreExistente.startsWith(`${nombreSemilla} `) ||
        nombreSemilla.startsWith(`${nombreExistente} `)
      );
    });

    // 2. Mismo agrupador hoja + tipo (el concepto ya está cubierto).
    if (!coincidencia && cuenta.agrupadorEsHoja) {
      coincidencia = existentes.find(
        (e) =>
          String(e.accountType).toLowerCase() === tipo &&
          e.satGroupingCode === cuenta.satGroupingCode
      );
      motivo = 'mismo_agrupador';
    }

    if (!coincidencia) {
      insertar.push(cuenta);
      continue;
    }
    if (coincidencia.isActive === false && !yaUsados.has(coincidencia.id)) {
      reactivar.push(coincidencia);
      yaUsados.add(coincidencia.id);
    } else {
      saltar.push({ semilla: cuenta, motivo, contra: coincidencia.name });
    }
  }

  return {
    insertar,
    reactivar,
    saltar,
    cubiertas: saltar.length + reactivar.length,
  };
}
