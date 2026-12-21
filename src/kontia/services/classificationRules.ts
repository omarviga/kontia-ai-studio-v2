/**
 * KONTIA — Contrato de reglas de clasificación
 * ---------------------------------------------------------------------------
 * Una regla dice: "si el ClaveProdServ empieza con X y es de contexto Y,
 * entonces va al código SAT Z y se enruta al submódulo W".
 *
 * Jerarquía de match (más específico gana):
 *   key (8) > class (6) > family (4) > segment (2)
 *
 * El UNIQUE (tenant_id, client_rfc, product_service_prefix, match_level)
 * de la BD impide dos reglas contradictorias. B11: la ambigüedad es imposible
 * por diseño, no solo improbable; el motor solo la detecta como defensa.
 */

import type { BusinessContext, TargetSubmodule } from './satGroupingCatalog';

export type MatchLevel = 'segment' | 'family' | 'class' | 'key';

/**
 * Dirección del CFDI respecto al contribuyente. Forma parte de la IDENTIDAD de
 * la regla (Encargo A, 2026-12-13): la misma clase puede necesitar dos reglas
 * legítimas — `901015` emitida → ingreso/ventas y `901015` recibida →
 * gasto/viáticos. Sin la dirección en la identidad, B4 sobrescribiría una con
 * la otra.
 */
export type DireccionRegla = 'emitida' | 'recibida';

export interface ClassificationRule {
  id: string;
  tenantId: string;
  clientRfc: string;
  /**
   * RFC del emisor/contraparte (opcional). Cuando viene presente, la regla
   * aplica solo a CFDIs de esa contraparte y tiene prioridad sobre reglas generales.
   */
  issuerRfc?: string | null;
  /** Prefijo del ClaveProdServ, con la longitud del matchLevel */
  productServicePrefix: string;
  matchLevel: MatchLevel;
  /** Dirección a la que aplica la regla (parte del UNIQUE). */
  direccion: DireccionRegla;
  /** Rama del SAT: obligatorio para saber a qué familia (601/602/...) va */
  businessContext: BusinessContext;
  /** Código agrupador SAT destino, ej. "601.50" */
  satGroupingCode: string;
  /** Submódulo de KONTIA al que se enruta el CFDI */
  targetSubmodule: TargetSubmodule;
  /** Menor número = mayor prioridad (solo si hay empate de nivel) */
  priority: number;
  isActive: boolean;
}

const RFC_VALIDO = /^[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}$/;

/**
 * Validaciones de coherencia para una regla antes de guardarla.
 * Lanzar error si algo está mal evita reglas huérfanas en la BD.
 */
export function validateRule(rule: Omit<ClassificationRule, 'id'>): void {
  const levelLength: Record<MatchLevel, number> = {
    segment: 2, family: 4, class: 6, key: 8,
  };

  if (rule.issuerRfc !== undefined && rule.issuerRfc !== null && rule.issuerRfc.trim() !== '') {
    const rfcNorm = rule.issuerRfc.trim().toUpperCase();
    if (!RFC_VALIDO.test(rfcNorm)) {
      throw new Error(`RFC del proveedor/emisor inválido: "${rule.issuerRfc}".`);
    }
  }

  if (!/^\d{2,8}$/.test(rule.productServicePrefix)) {
    throw new Error('El prefijo debe ser numérico de 2, 4, 6 u 8 dígitos.');
  }

  if (levelLength[rule.matchLevel] !== rule.productServicePrefix.length) {
    throw new Error(
      `El prefijo "${rule.productServicePrefix}" mide ${rule.productServicePrefix.length} ` +
      `dígitos, pero matchLevel="${rule.matchLevel}" requiere ${levelLength[rule.matchLevel]}.`
    );
  }

  if (!rule.satGroupingCode.match(/^\d{3}(\.\d{2})?$/)) {
    throw new Error(
      `Código SAT inválido: "${rule.satGroupingCode}". Formato esperado: "601" o "601.50".`
    );
  }

  // B7: la rama debe coincidir con el prefijo del código agrupador.
  // Verificado contra data/codigo_agrupador.xlsx (2026-12-13): 603 son "Gastos
  // de administración" (gasto_general), NO financiero; el financiero es 7xx.
  const prefijo = rule.satGroupingCode.slice(0, 3);
  const ramaPorPrefijo: Record<string, string> = {
    '601': 'gasto_general', '602': 'gasto_venta',
    // 603-621: gastos de administración/fabricación, PTU, ISR, depreciación...
    '603': 'gasto_general', '604': 'gasto_general', '605': 'gasto_general',
    '606': 'gasto_general', '607': 'gasto_general', '608': 'gasto_general',
    '609': 'gasto_general', '610': 'gasto_general', '611': 'gasto_general',
    '612': 'gasto_general', '613': 'gasto_general', '614': 'gasto_general',
    '501': 'costo', '502': 'costo', '503': 'costo', '504': 'costo', '505': 'costo',
    '401': 'ingreso', '402': 'ingreso', '403': 'ingreso', '404': 'ingreso',
    '405': 'ingreso', '406': 'ingreso', '407': 'ingreso', '408': 'ingreso',
    '409': 'ingreso', '410': 'ingreso',
    // 701/703 son gastos financieros (recibida); 702/704 productos (emitida).
    // La rama es la misma, así que la dirección se valida aparte abajo.
    '701': 'financiero', '702': 'financiero', '703': 'financiero', '704': 'financiero',
  };
  const ramaEsperada = ramaPorPrefijo[prefijo];
  if (ramaEsperada && ramaEsperada !== rule.businessContext) {
    throw new Error(
      `Rama incoherente: "${rule.satGroupingCode}" pertenece a "${ramaEsperada}", ` +
      `pero la regla declara "${rule.businessContext}".`
    );
  }

  // Encargo A: la dirección es parte de la identidad de la regla y debe ser
  // coherente con la rama y con el código agrupador.
  if (rule.direccion !== 'emitida' && rule.direccion !== 'recibida') {
    throw new Error(`Dirección inválida: "${String(rule.direccion)}". Usa "emitida" o "recibida".`);
  }
  // Ingreso siempre es emitida (el contribuyente vende).
  if (rule.businessContext === 'ingreso' && rule.direccion !== 'emitida') {
    throw new Error(
      `Rama incoherente: una regla de ingreso debe ser de CFDI emitidos, pero declara "${rule.direccion}".`
    );
  }
  // Gasto y costo siempre son recibidas (el contribuyente compra).
  if (['gasto_general', 'gasto_venta', 'costo'].includes(rule.businessContext) && rule.direccion !== 'recibida') {
    throw new Error(
      `Rama incoherente: una regla de ${rule.businessContext} debe ser de CFDI recibidos, pero declara "${rule.direccion}".`
    );
  }
  // Financiero: 701/703 son gastos (recibida); 702/704 son productos (emitida).
  if (rule.businessContext === 'financiero') {
    const esProducto = prefijo === '702' || prefijo === '704';
    const esperada = esProducto ? 'emitida' : 'recibida';
    if (rule.direccion !== esperada) {
      throw new Error(
        `Rama incoherente: "${rule.satGroupingCode}" es ${esProducto ? 'producto' : 'gasto'} financiero ` +
        `y debe ser "${esperada}", pero declara "${rule.direccion}".`
      );
    }
  }
}