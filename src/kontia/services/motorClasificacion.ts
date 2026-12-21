/**
 * KONTIA — Motor de clasificación de CFDI al catálogo SAT
 * ---------------------------------------------------------------------------
 * Es un motor PURO: recibe todos los hechos y devuelve una sugerencia con
 * confianza. No consulta BD, no llama APIs, no envía correos.
 *
 * Reglas de diseño (decisiones de producto ya tomadas):
 *   1. Solo clasifica al código agrupador SAT (no a cuentas internas).
 *   2. businessContext es obligatorio (601 vs 602 vs 603 vs costo vs ingreso).
 *   3. is_postable se valida antes de asignar.
 *   4. Precedencia determinista:
 *      - Regla por proveedor + ClaveProdServ (RFC + prefijo, key > class > family > segment)
 *      - Regla general del cliente a nivel key (8 dígitos)
 *      - Historial confirmado por proveedor + ClaveProdServ (RFC + clave/clase)
 *      - Regla general del cliente (class > family > segment)
 *      - Catálogo semilla SAT / sugerencia asistida por descripción y UsoCFDI
 *   5. Devuelve targetSubmodule para que el hub Facturas enrute.
 *   6. Confianza numérica 0.0–1.0 con desglose de por qué y origen de sugerencia.
 *   7. Si falta algo o la confianza no alcanza el umbral, status = 'review'.
 */

import type { SatGroup, BusinessContext, TargetSubmodule } from './satGroupingCatalog';
import type { ClassificationRule, DireccionRegla, MatchLevel } from './classificationRules';
import {
  esClaveGenericaSat,
  sugerirPorCatalogoSemilla,
  USOS_CFDI_INVERSION,
} from './satSeedCatalog';

/** Concepto normalizado que llega desde el parser de CFDI. */
export interface NormalizedConcept {
  /** ClaveProdServ de 8 dígitos, ej. "81112101" */
  productServiceCode: string;
  /** Descripción tal como viene en el XML */
  description: string;
  /** Precio unitario sin IVA */
  unitPrice: number;
  /** Importe total de la línea sin IVA */
  lineTotal: number;
  /** Uso del CFDI declarado por el emisor: G01, G03, I04, etc. */
  cfdiUse: string;
  /** Forma de pago: 01 efectivo, 03 transferencia, 04 TDC, etc. */
  paymentForm: string;
  /** Método de pago: PUE o PPD */
  paymentMethod: 'PUE' | 'PPD';
  /** Objeto de impuesto: 01 no objeto, 02 sí objeto, 03 sí objeto sin desglose */
  objetoImp: '01' | '02' | '03';
  /** IVA trasladado del concepto */
  ivaAmount: number;
  /** Tasa de IVA del concepto (0.16, 0.08, 0.0…). B2: distingue 0% legítimo. */
  ivaRate?: number;
  /** Tipo de comprobante (I/E/N/P/T). B1: atajos por tipo. */
  cfdiType?: string;
  /** Dirección del CFDI respecto al cliente. B1: emitida = venta. */
  direccion?: 'emitida' | 'recibida';
  /** RFC del emisor (o contraparte) para memoria y reglas por proveedor */
  issuerRfc: string;
}

/** Antecedente confirmado previamente para la misma contraparte + ClaveProdServ. */
export interface SupplierClassificationHistory {
  issuerRfc: string;
  /** ClaveProdServ de 8 dígitos o prefijo (6 o 4 dígitos). */
  productServiceCode: string;
  direccion?: DireccionRegla;
  satGroupingCode: string;
  businessContext: BusinessContext;
  targetSubmodule: TargetSubmodule;
  /** Cantidad de confirmaciones previas para esa combinación (default 1). */
  confirmationsCount?: number;
}

/** Contexto que el caller arma con datos de BD y configuración. */
export interface ClassificationContext {
  tenantId: string;
  clientRfc: string;
  /** Catálogo SAT completo (o al menos los códigos usados por las reglas) */
  satGroups: SatGroup[];
  /** Reglas activas del cliente */
  rules: ClassificationRule[];
  /** Rama por defecto del cliente si una regla no especifica */
  defaultBusinessContext: BusinessContext;
  /** Umbral de activo fijo configurable por cliente (default $5,000) */
  activoFijoThreshold: number;
  /** Memoria histórica confirmada por proveedor + ClaveProdServ (opcional). */
  supplierHistory?: SupplierClassificationHistory[];
  /** Activa el respaldo por catálogo semilla SAT y descripción (default true). */
  enableSeedFallback?: boolean;
}

export type ClassificationStatus = 'suggested' | 'review' | 'ambiguous';

export type SuggestionOrigin =
  | 'supplier_rule'
  | 'client_rule'
  | 'supplier_history'
  | 'seed_catalog'
  | 'assisted_description';

/**
 * B18 (encargo 2026-12-10, tabla confirmada por Omar):
 * a dónde va el pago para conciliarse, derivado de forma + método de pago.
 */
export type ReconciliationRoute = 'bank' | 'cash' | 'pending' | 'other';

export const FORMAS_BANCARIAS = new Set([
  '02', '03', '04', '05', '06', '28', '29', '31',
]);
export const FORMA_EFECTIVO = '01';
export const FORMA_POR_DEFINIR = '99';
/** Formas que no se concilian contra banco ni caja: revisión manual. */
export const FORMAS_OTRAS = new Set([
  '08', '12', '13', '14', '15', '17', '23', '24', '25', '26', '27', '30',
]);

/**
 * B18: ruta de conciliación. No decide la cuenta SAT ni el submódulo; solo dice
 * dónde buscar el movimiento para conciliar.
 */
export function rutaConciliacion(
  paymentForm: string | null | undefined,
  paymentMethod: string | null | undefined,
): ReconciliationRoute {
  const forma = String(paymentForm ?? '').trim();
  const metodo = String(paymentMethod ?? '').trim().toUpperCase();

  // PPD: la forma real llega en el REP; el motor no la inventa.
  if (metodo === 'PPD' || forma === FORMA_POR_DEFINIR) return 'pending';
  if (forma === FORMA_EFECTIVO) return 'cash';
  if (FORMAS_BANCARIAS.has(forma)) return 'bank';
  if (FORMAS_OTRAS.has(forma)) return 'other';
  return 'other';
}

/**
 * B16: dos umbrales distintos, no uno.
 *   0.65 → `suggested`: hay una sugerencia, el contador DEBE confirmarla.
 *   0.85 → auto-aprobación visual (la UI puede destacarla, pero nunca postea).
 * El motor solo decide `suggested` desde 0.65; el 0.85 es política de UI.
 */
export const UMBRAL_SUGERIDO = 0.65;
export const UMBRAL_AUTO_APROBACION = 0.85;

export interface ClassificationSuggestion {
  status: ClassificationStatus;
  /** 0.0–1.0; solo ≥ 0.85 permite auto-aprobación visual */
  confidence: number;
  /** ClaveProdServ normalizada */
  code: string;
  /** Jerarquía derivada del código */
  hierarchy: { segment: string; family: string; class: string };
  /** Código SAT asignado (si status = 'suggested' o sugerencia asistida en 'review') */
  satGroup?: SatGroup;
  /** Rama contable (601 vs 602 vs 603 vs costo vs ingreso) */
  businessContext?: BusinessContext;
  /** Submódulo al que se enruta en el hub Facturas */
  targetSubmodule?: TargetSubmodule;
  /** B18: a dónde va el pago para conciliarse. */
  reconciliationRoute?: ReconciliationRoute;
  /** Procedencia de la sugerencia (regla proveedor, regla cliente, historial, semilla o texto). */
  suggestionOrigin?: SuggestionOrigin;
  /** true cuando proviene del catálogo semilla en modo sombra (arranque en frío, nunca confirmable en lote). */
  isShadow?: boolean;
  /** Reglas y señales que contribuyeron al dictamen */
  rulesApplied: string[];
  /** Explicación en lenguaje natural para la UI */
  reasons: string[];
  /** Si hay más de una regla válida con la misma especificidad */
  ambiguousCandidates?: Array<{ rule: ClassificationRule; satGroup: SatGroup }>;
}

const LEVEL_RANK: Record<MatchLevel, number> = { key: 4, class: 3, family: 2, segment: 1 };
const LEVEL_LENGTH: Record<MatchLevel, number> = { segment: 2, family: 4, class: 6, key: 8 };
const USOS_DEDUCCION_PERSONAL = new Set([
  'D01', 'D02', 'D03', 'D04', 'D05', 'D06', 'D07', 'D08', 'D09', 'D10',
]);

function inferirNivelPorLongitud(prefix: string): MatchLevel | null {
  switch (prefix.length) {
    case 8: return 'key';
    case 6: return 'class';
    case 4: return 'family';
    case 2: return 'segment';
    default: return null;
  }
}

function aplicarSenalesFiscales(params: {
  concept: NormalizedConcept;
  code: string;
  context: ClassificationContext;
  businessContext: BusinessContext;
  targetSubmodule: TargetSubmodule;
  confidence: number;
  rulesApplied: string[];
  reasons: string[];
  isSupplierSpecific: boolean;
  maxConfidence?: number;
}): number {
  const { concept, code, context, businessContext, targetSubmodule, rulesApplied, reasons } = params;
  let confidence = params.confidence;
  const uso = String(concept.cfdiUse ?? '').trim().toUpperCase();

  // Señales de UsoCFDI ampliadas (G01, G03, I01–I08, D*, S01)
  if (uso === 'G03') {
    if (
      businessContext === 'gasto_general' ||
      businessContext === 'gasto_venta' ||
      targetSubmodule === 'gastos' ||
      targetSubmodule === 'viaticos' ||
      targetSubmodule === 'caja_chica'
    ) {
      confidence += 0.05;
      rulesApplied.push('CFDI_USE_COHERENT');
    } else if (targetSubmodule === 'activos_fijos') {
      confidence -= 0.10;
      rulesApplied.push('CFDI_USE_INCONSISTENT');
      reasons.push('El UsoCFDI G03 (gastos en general) no coincide con el submódulo de activos fijos. Revisar.');
    }
  } else if (USOS_CFDI_INVERSION.has(uso)) {
    if (targetSubmodule === 'activos_fijos') {
      confidence += 0.05;
      rulesApplied.push('CFDI_USE_ACTIVO_FIJO');
    } else if (targetSubmodule === 'gastos' || targetSubmodule === 'viaticos' || targetSubmodule === 'caja_chica') {
      confidence -= 0.10;
      rulesApplied.push('CFDI_USE_INCONSISTENT');
      reasons.push(`El UsoCFDI ${uso} declara inversión en activo fijo, pero la regla apunta a ${targetSubmodule}. Revisar.`);
    }
  } else if (uso === 'G01') {
    if (targetSubmodule === 'compras' || targetSubmodule === 'inventarios') {
      confidence += 0.05;
      rulesApplied.push('CFDI_USE_COMPRA');
    } else if (targetSubmodule === 'activos_fijos') {
      confidence -= 0.08;
      rulesApplied.push('CFDI_USE_INCONSISTENT');
      reasons.push('UsoCFDI G01 (adquisición de mercancías) en regla de activo fijo. Revisar.');
    }
  } else if (USOS_DEDUCCION_PERSONAL.has(uso)) {
    confidence -= 0.12;
    rulesApplied.push('CFDI_USE_DEDUCCION_PERSONAL');
    reasons.push(`UsoCFDI ${uso} corresponde a deducción personal: verificar si aplica a la operación del contribuyente.`);
  } else if (uso === 'S01') {
    confidence -= 0.15;
    rulesApplied.push('CFDI_USE_SIN_EFECTOS_FISCALES');
    reasons.push('UsoCFDI S01 (Sin efectos fiscales): verificar deducibilidad y tratamiento contable.');
  }

  // Objeto de impuesto: si es "01" (no objeto) y el código es de gasto, baja confianza
  if (concept.objetoImp === '01' && businessContext !== 'costo' && businessContext !== 'ingreso') {
    confidence -= 0.15;
    rulesApplied.push('OBJETO_IMP_NO_OBJETO');
    reasons.push('ObjetoImp=01 (no objeto de impuesto) en un gasto: verificar.');
  }

  // Umbral de activo fijo: si es activo fijo pero el precio no lo justifica, revisar
  if (targetSubmodule === 'activos_fijos' && concept.unitPrice < context.activoFijoThreshold) {
    confidence -= 0.20;
    rulesApplied.push('UMBRAL_ACTIVO_FIJO_NO_ALCANZADO');
    reasons.push(
      `El precio unitario ($${concept.unitPrice.toFixed(2)}) no alcanza el umbral ` +
      `de activo fijo ($${context.activoFijoThreshold.toFixed(2)}). Revisar si debe ser gasto.`
    );
  }

  // Clave genérica del SAT: con regla/historial específico del proveedor se atenúa la penalización;
  // con regla general obliga a revisión humana.
  if (esClaveGenericaSat(code)) {
    const penalizacion = params.isSupplierSpecific ? 0.10 : 0.25;
    confidence -= penalizacion;
    rulesApplied.push('PRODSERV_GENERICA');
    reasons.push(
      params.isSupplierSpecific
        ? 'La ClaveProdServ es genérica (01010101), respaldada por antecedente específico del emisor.'
        : 'La ClaveProdServ es genérica (01010101). El SAT no puede validar la naturaleza del gasto.'
    );
  }

  // B17: validaciones fiscales de forma/método de pago
  const forma = String(concept.paymentForm ?? '').trim();
  const metodo = String(concept.paymentMethod ?? '').trim().toUpperCase();
  if (metodo === 'PUE' && forma === FORMA_POR_DEFINIR) {
    confidence -= 0.20;
    rulesApplied.push('PUE_CON_FORMA_POR_DEFINIR');
    reasons.push('PUE con forma de pago 99 (Por definir) es inconsistente: un PUE se paga al emitir.');
  }
  if (metodo === 'PPD' && forma !== FORMA_POR_DEFINIR) {
    confidence -= 0.15;
    rulesApplied.push('PPD_CON_FORMA_DEFINIDA');
    reasons.push('PPD con forma de pago distinta de 99: el REP es quien trae la forma real.');
  }
  if (metodo && metodo !== 'PUE' && metodo !== 'PPD') {
    confidence -= 0.10;
    rulesApplied.push('METODO_PAGO_DESCONOCIDO');
    reasons.push(`Método de pago "${metodo}" fuera de PUE/PPD.`);
  }

  const ceiling = params.maxConfidence ?? 1;
  return Math.round(Math.max(0, Math.min(ceiling, confidence)) * 100) / 100;
}

/**
 * Clasifica un concepto de CFDI al catálogo SAT.
 * Es determinista: mismo input → mismo output.
 */
export function clasificarConcepto(
  concept: NormalizedConcept,
  context: ClassificationContext
): ClassificationSuggestion {
  const code = (concept.productServiceCode ?? '').trim();
  const reasons: string[] = [];
  const rulesApplied: string[] = [];

  // ---- Validación 0: código de 8 dígitos numéricos
  if (!/^\d{8}$/.test(code)) {
    return {
      status: 'review',
      confidence: 0,
      code,
      hierarchy: { segment: '', family: '', class: '' },
      rulesApplied: [],
      reasons: [`La ClaveProdServ "${code}" no tiene 8 dígitos numéricos.`],
    };
  }

  const hierarchy = {
    segment: code.slice(0, 2),
    family: code.slice(0, 4),
    class: code.slice(0, 6),
  };

  // ---- B1: atajos por tipo de comprobante (no son gasto ni venta)
  const tipo = (concept.cfdiType ?? '').toUpperCase();
  if (tipo === 'T') {
    return {
      status: 'review', confidence: 0, code, hierarchy,
      rulesApplied: ['CFDI_TRASLADO'],
      reasons: ['Un CFDI de traslado no es gasto ni venta: requiere revisión manual.'],
    };
  }
  if (tipo === 'P') {
    return {
      status: 'review', confidence: 0, code, hierarchy,
      rulesApplied: ['CFDI_PAGO'],
      reasons: ['Un complemento de pago (REP) no se clasifica como gasto: su tratamiento es propio.'],
    };
  }

  // ---- Validación 1: CFDI 4.0 coherente (objetoImp + IVA)
  if (concept.objetoImp === '02' && concept.ivaAmount === 0) {
    const tasa = concept.ivaRate;
    if (tasa !== undefined && tasa > 0) {
      return {
        status: 'review', confidence: 0, code, hierarchy,
        rulesApplied: [],
        reasons: [`ObjetoImp=02 con tasa ${tasa} pero IVA trasladado 0. CFDI 4.0 inconsistente.`],
      };
    }
  }

  // ---- Encargo A: dirección del CFDI (emitida/recibida) — obligatoria en I/E
  if (tipo === 'I' || tipo === 'E') {
    const direccion = concept.direccion;
    if (direccion !== 'emitida' && direccion !== 'recibida') {
      return {
        status: 'review', confidence: 0, code, hierarchy,
        rulesApplied: ['DIRECCION_INDETERMINADA'],
        reasons: [
          `No se pudo determinar si el CFDI es emitido o recibido por el contribuyente. ` +
          `Sin dirección no se aplica ninguna regla: un CFDI ${tipo === 'E' ? 'de egreso' : 'de ingreso'} ` +
          `puede ser venta propia o compra recibida.`,
        ],
      };
    }
  }

  const direccionCfdi = concept.direccion;
  const issuerRfcNorm = String(concept.issuerRfc ?? '').trim().toUpperCase();
  const forma = String(concept.paymentForm ?? '').trim();
  const metodo = String(concept.paymentMethod ?? '').trim().toUpperCase();
  const reconciliationRoute = rutaConciliacion(forma, metodo);

  // ---- Paso 1: filtrar reglas del contribuyente (específicas por RFC y generales)
  const matchingRules = context.rules.filter((rule) => {
    if (!rule.isActive) return false;
    if (rule.clientRfc !== context.clientRfc) return false;
    if (rule.tenantId !== context.tenantId) return false;
    if (!code.startsWith(rule.productServicePrefix)) return false;
    if (LEVEL_LENGTH[rule.matchLevel] !== rule.productServicePrefix.length) return false;
    if (direccionCfdi && rule.direccion !== direccionCfdi) return false;
    const ruleIssuer = String(rule.issuerRfc ?? '').trim().toUpperCase();
    if (ruleIssuer && ruleIssuer !== issuerRfcNorm) return false;
    return true;
  });

  const supplierRules = matchingRules.filter((r) => Boolean(String(r.issuerRfc ?? '').trim()));
  const generalRules = matchingRules.filter((r) => !String(r.issuerRfc ?? '').trim());

  // ---- Historial por proveedor + ClaveProdServ (cuando no hay regla explícita de proveedor)
  const supplierHistories = (context.supplierHistory ?? []).filter((h) => {
    const hRfc = String(h.issuerRfc ?? '').trim().toUpperCase();
    if (!issuerRfcNorm || hRfc !== issuerRfcNorm) return false;
    const prefix = String(h.productServiceCode ?? '').trim();
    if (!inferirNivelPorLongitud(prefix)) return false;
    if (!code.startsWith(prefix)) return false;
    if (direccionCfdi && h.direccion && h.direccion !== direccionCfdi) return false;
    return true;
  });

  supplierHistories.sort((a, b) => {
    const byLen = b.productServiceCode.trim().length - a.productServiceCode.trim().length;
    if (byLen !== 0) return byLen;
    return (b.confirmationsCount ?? 1) - (a.confirmationsCount ?? 1);
  });

  const generalKeyRuleExists = generalRules.some((r) => r.matchLevel === 'key');
  const topHistory = supplierHistories[0];
  const historyKeyMatches =
    Boolean(topHistory) && topHistory!.productServiceCode.trim().length === 8;

  // Decisión de fuente ganadora:
  // 1. Regla explícita con RFC emisor
  // 2. Regla general a nivel key (8 dígitos)
  // 3. Historial confirmado RFC + clave exacta (8 dígitos)
  // 4. Regla general a nivel class / family / segment
  // 5. Historial confirmado RFC + clase/familia (6/4 dígitos)
  const useSupplierRules = supplierRules.length > 0;
  const useSupplierHistory =
    !useSupplierRules &&
    !generalKeyRuleExists &&
    Boolean(topHistory) &&
    (historyKeyMatches || generalRules.length === 0);

  const candidates = useSupplierRules ? supplierRules : generalRules;

  if (!useSupplierHistory && candidates.length === 0) {
    // Distinguir «no hay regla» de «hay regla pero del lado contrario»
    const delLadoContrario = context.rules.filter((rule) =>
      rule.isActive &&
      rule.clientRfc === context.clientRfc &&
      rule.tenantId === context.tenantId &&
      code.startsWith(rule.productServicePrefix) &&
      LEVEL_LENGTH[rule.matchLevel] === rule.productServicePrefix.length &&
      direccionCfdi && rule.direccion && rule.direccion !== direccionCfdi,
    );
    if (direccionCfdi && delLadoContrario.length > 0) {
      return {
        status: 'review',
        confidence: 0,
        code,
        hierarchy,
        reconciliationRoute,
        rulesApplied: [],
        reasons: [
          `CFDI ${direccionCfdi === 'emitida' ? 'emitido' : 'recibido'} sin regla para ${code}: ` +
          `solo existe una regla para CFDIs ${direccionCfdi === 'emitida' ? 'recibidos' : 'emitidos'}, ` +
          `que no aplica. Crea la regla de la dirección correcta.`,
        ],
      };
    }

    // ---- Paso 1b (Mejora 3): catálogo semilla SAT y sugerencia asistida por descripción
    if (context.enableSeedFallback !== false) {
      const seedMatch = sugerirPorCatalogoSemilla({
        code,
        description: concept.description,
        cfdiUse: concept.cfdiUse,
        ...(direccionCfdi ? { direccion: direccionCfdi } : {}),
        unitPrice: concept.unitPrice,
        activoFijoThreshold: context.activoFijoThreshold,
        satGroups: context.satGroups,
      });

      if (seedMatch) {
        const originTag =
          seedMatch.origin === 'seed_prefix'
            ? `SHADOW_SEED_${seedMatch.seedId}`
            : `SHADOW_ASISTIDA_${seedMatch.seedId}`;
        rulesApplied.push('MODO_SOMBRA_SEMILLA', originTag);
        if (seedMatch.corroboratedByDescription) {
          rulesApplied.push('CORROBORADO_DESCRIPCION');
        }
        if (seedMatch.promotedToAsset) {
          rulesApplied.push('CANDIDATO_ACTIVO_FIJO');
        }

        const confidence = aplicarSenalesFiscales({
          concept,
          code,
          context,
          businessContext: seedMatch.businessContext,
          targetSubmodule: seedMatch.targetSubmodule,
          confidence: seedMatch.baseConfidence,
          rulesApplied,
          reasons,
          isSupplierSpecific: false,
          maxConfidence: Math.min(seedMatch.maxConfidence, 0.60),
        });

        // Modo sombra: jamás produce status 'suggested'; queda en 'review' hasta validación humana.
        const status: ClassificationStatus = 'review';
        reasons.unshift(seedMatch.reason);
        reasons.push(
          `Modo sombra (${Math.round(confidence * 100)}% < ${Math.round(UMBRAL_SUGERIDO * 100)}%): requiere validación del contador y queda excluido de lotes masivos.`
        );

        return {
          status,
          confidence,
          code,
          hierarchy,
          satGroup: seedMatch.satGroup,
          businessContext: seedMatch.businessContext,
          targetSubmodule: seedMatch.targetSubmodule,
          reconciliationRoute,
          suggestionOrigin:
            seedMatch.origin === 'seed_prefix' ? 'seed_catalog' : 'assisted_description',
          isShadow: true,
          rulesApplied,
          reasons,
        };
      }
    }

    return {
      status: 'review',
      confidence: 0,
      code,
      hierarchy,
      reconciliationRoute,
      rulesApplied: [],
      reasons: [`No hay regla para ${code} ni coincidencia en catálogo semilla.`],
    };
  }

  // ---- Rama Historial de Proveedor (RFC + ClaveProdServ)
  if (useSupplierHistory && topHistory) {
    const prefix = topHistory.productServiceCode.trim();
    const matchLevel = inferirNivelPorLongitud(prefix) ?? 'class';
    const tiedHistory = supplierHistories.filter(
      (h) =>
        h.productServiceCode.trim().length === prefix.length &&
        (h.satGroupingCode !== topHistory.satGroupingCode ||
          h.targetSubmodule !== topHistory.targetSubmodule),
    );
    if (tiedHistory.length > 0) {
      return {
        status: 'review',
        confidence: 0.45,
        code,
        hierarchy,
        reconciliationRoute,
        suggestionOrigin: 'supplier_history',
        rulesApplied: [`SUPPLIER_HISTORY_CONFLICT_${issuerRfcNorm}`],
        reasons: [
          `El proveedor ${issuerRfcNorm} tiene antecedentes previos en conflicto para ${prefix}. Revisar manualmente.`,
        ],
      };
    }

    const satGroup = context.satGroups.find((g) => g.code === topHistory.satGroupingCode);
    if (!satGroup) {
      return {
        status: 'review',
        confidence: 0,
        code,
        hierarchy,
        reconciliationRoute,
        suggestionOrigin: 'supplier_history',
        rulesApplied: [`SUPPLIER_HISTORY_${issuerRfcNorm}`],
        reasons: [
          `El historial del proveedor ${issuerRfcNorm} apunta a "${topHistory.satGroupingCode}", pero no está en el catálogo SAT cargado.`,
        ],
      };
    }
    if (!satGroup.isPostable) {
      return {
        status: 'review',
        confidence: 0,
        code,
        hierarchy,
        satGroup,
        reconciliationRoute,
        suggestionOrigin: 'supplier_history',
        rulesApplied: [`SUPPLIER_HISTORY_${issuerRfcNorm}`],
        reasons: [
          `"${satGroup.code}" es un rubro de nivel 1 (${satGroup.name}). Elige una cuenta de nivel 2.`,
        ],
      };
    }

    const confirmations = Math.max(1, topHistory.confirmationsCount ?? 1);
    let baseConfidence =
      matchLevel === 'key'
        ? confirmations >= 2 ? 0.85 : 0.80
        : matchLevel === 'class'
          ? 0.74
          : 0.65;
    rulesApplied.push(`SUPPLIER_HISTORY_${matchLevel.toUpperCase()}_${issuerRfcNorm}_${prefix}`);

    const confidence = aplicarSenalesFiscales({
      concept,
      code,
      context,
      businessContext: topHistory.businessContext,
      targetSubmodule: topHistory.targetSubmodule,
      confidence: baseConfidence,
      rulesApplied,
      reasons,
      isSupplierSpecific: true,
    });

    const status: ClassificationStatus = confidence >= UMBRAL_SUGERIDO ? 'suggested' : 'review';
    if (status === 'suggested') {
      reasons.unshift(
        `Memoria del proveedor ${issuerRfcNorm} (${prefix}, ${confirmations} confirmación(es)): "${satGroup.name}" (${satGroup.code}).`
      );
      reasons.push(`Rama contable: ${topHistory.businessContext}.`);
      reasons.push(`Se enviará al submódulo: ${topHistory.targetSubmodule}.`);
    } else {
      reasons.push(`La confianza es menor al ${Math.round(UMBRAL_SUGERIDO * 100)}%: requiere revisión del contador.`);
    }

    return {
      status,
      confidence,
      code,
      hierarchy,
      satGroup,
      businessContext: topHistory.businessContext,
      targetSubmodule: topHistory.targetSubmodule,
      reconciliationRoute,
      suggestionOrigin: 'supplier_history',
      rulesApplied,
      reasons,
    };
  }

  // ---- Paso 2: ordenar por especificidad, luego prioridad, luego id
  const sortedCandidates = [...candidates].sort((a, b) => {
    const byLevel = LEVEL_RANK[b.matchLevel] - LEVEL_RANK[a.matchLevel];
    if (byLevel !== 0) return byLevel;
    const byPriority = a.priority - b.priority;
    if (byPriority !== 0) return byPriority;
    return a.id.localeCompare(b.id);
  });

  // ---- Paso 3: detectar ambigüedad real (misma especificidad y prioridad)
  const top = sortedCandidates[0]!;
  const tied = sortedCandidates.filter(
    (r) =>
      r.matchLevel === top.matchLevel &&
      r.priority === top.priority &&
      (r.satGroupingCode !== top.satGroupingCode || r.targetSubmodule !== top.targetSubmodule)
  );

  if (tied.length > 0) {
    const ambiguousCandidates = [top, ...tied]
      .map((rule) => {
        const satGroup = context.satGroups.find((g) => g.code === rule.satGroupingCode);
        return satGroup ? { rule, satGroup } : null;
      })
      .filter((x): x is { rule: ClassificationRule; satGroup: SatGroup } => x !== null);

    return {
      status: 'ambiguous',
      confidence: 0.5,
      code,
      hierarchy,
      reconciliationRoute,
      rulesApplied: ambiguousCandidates.map((c) => c.rule.id),
      reasons: [
        `Hay ${ambiguousCandidates.length} reglas válidas con la misma especificidad y prioridad.`,
        'El contador debe elegir cuál aplica.',
      ],
      ambiguousCandidates,
    };
  }

  // ---- Paso 4: resolver el SatGroup destino
  const satGroup = context.satGroups.find((g) => g.code === top.satGroupingCode);
  if (!satGroup) {
    return {
      status: 'review',
      confidence: 0,
      code,
      hierarchy,
      reconciliationRoute,
      rulesApplied: [top.id],
      reasons: [
        `La regla apunta a "${top.satGroupingCode}", pero ese código no está en el catálogo SAT cargado.`,
      ],
    };
  }

  // ---- Paso 5: validar que sea postable (nivel 2)
  if (!satGroup.isPostable) {
    return {
      status: 'review',
      confidence: 0,
      code,
      hierarchy,
      satGroup,
      reconciliationRoute,
      rulesApplied: [top.id],
      reasons: [
        `"${satGroup.code}" es un rubro de nivel 1 (${satGroup.name}). ` +
        'No se puede asignar a una póliza; elige una cuenta de nivel 2.',
      ],
    };
  }

  // ---- Paso 6: calcular confianza y reglas aplicadas
  const isSupplierRule = Boolean(String(top.issuerRfc ?? '').trim());
  let baseConfidence = 0.5; // base: match de segmento
  if (top.matchLevel === 'family') baseConfidence = 0.65;
  if (top.matchLevel === 'class') baseConfidence = 0.80;
  if (top.matchLevel === 'key') baseConfidence = 0.95;
  if (isSupplierRule) {
    baseConfidence = Math.min(0.98, baseConfidence + 0.05);
    rulesApplied.push(`SUPPLIER_RULE_${issuerRfcNorm}_${top.matchLevel.toUpperCase()}_${top.productServicePrefix}`);
  } else {
    rulesApplied.push(`MATCH_${top.matchLevel.toUpperCase()}_${top.productServicePrefix}`);
  }

  const confidence = aplicarSenalesFiscales({
    concept,
    code,
    context,
    businessContext: top.businessContext,
    targetSubmodule: top.targetSubmodule,
    confidence: baseConfidence,
    rulesApplied,
    reasons,
    isSupplierSpecific: isSupplierRule,
  });

  // Determinar status final (B16: 0.65 = sugerido, requiere confirmar).
  const status: ClassificationStatus = confidence >= UMBRAL_SUGERIDO ? 'suggested' : 'review';
  if (confidence < UMBRAL_SUGERIDO) {
    reasons.push(`La confianza es menor al ${Math.round(UMBRAL_SUGERIDO * 100)}%: requiere revisión del contador.`);
  }

  if (status === 'suggested') {
    reasons.unshift(
      isSupplierRule
        ? `Regla de proveedor ${issuerRfcNorm} (${top.matchLevel} ${top.productServicePrefix}): "${satGroup.name}" (${satGroup.code}).`
        : `Coincidencia por ${top.matchLevel} ${top.productServicePrefix}: "${satGroup.name}" (${satGroup.code}).`
    );
    if (top.businessContext) {
      reasons.push(`Rama contable: ${top.businessContext}.`);
    }
    if (top.targetSubmodule) {
      reasons.push(`Se enviará al submódulo: ${top.targetSubmodule}.`);
    }
  }

  return {
    status,
    confidence,
    code,
    hierarchy,
    satGroup,
    businessContext: top.businessContext,
    targetSubmodule: top.targetSubmodule,
    reconciliationRoute,
    suggestionOrigin: isSupplierRule ? 'supplier_rule' : 'client_rule',
    rulesApplied,
    reasons,
  };
}