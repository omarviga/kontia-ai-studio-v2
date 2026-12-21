/**
 * KONTIA — Decisión de aprender reglas de clasificación (B4 + soporte mixto)
 * ---------------------------------------------------------------------------
 * Funciones PURAS: reciben los hechos y deciden si la confirmación de un CFDI
 * (completo o por concepto en CFDIs mixtos) debe convertirse en una o más
 * reglas de `classification_rules`. No consulta BD, no hace upsert.
 *
 * REGLAS:
 *  1. Confirmación a nivel documento (`decidirReglaAprendida`):
 *     - Nivel `class` (6 dígitos) siempre.
 *     - Solo si TODOS los conceptos comparten la misma clase (no genérica `0101*`).
 *     - Un CFDI mixto confirmado solo a nivel documento NO enseña, porque
 *       envenenaría una clase con la cuenta de otra.
 *  2. Confirmación por concepto (`decidirReglaAprendidaPorConcepto` /
 *     `decidirReglasAprendidasMixtas`):
 *     - Cada concepto confirmado con su propia cuenta/rama/submódulo aprende
 *       su regla `class` (6 dígitos), incluso dentro de un CFDI mixto.
 *     - Si dos conceptos de la misma clase dentro del mismo CFDI se confirman
 *       con cuentas distintas, esa clase se omite por contradicción.
 *     - Una clave genérica (`01010101`) nunca crea regla general de clase; solo
 *       puede aprender regla `key` si incluye RFC del proveedor (`issuerRfc`).
 */
import type { BusinessContext, TargetSubmodule } from '@/kontia/services/satGroupingCatalog';

export interface ConceptoParaAprender {
  /** ClaveProdServ tal como viene del CFDI. */
  claveProdServ: string;
}

export interface EntradaAprendizaje {
  conceptos: ConceptoParaAprender[];
  businessContext: BusinessContext | null;
  targetSubmodule: TargetSubmodule | null;
  satGroupingCode: string;
  /**
   * Encargo A: dirección real del CFDI confirmado. Forma parte de la identidad
   * de la regla: aprender una emitida NO debe sobrescribir la recibida de la
   * misma clase, y viceversa.
   */
  direccion: 'emitida' | 'recibida' | null;
}

export interface ReglaAprendidaPropuesta {
  productServicePrefix: string;
  matchLevel: 'class' | 'key';
  direccion: 'emitida' | 'recibida';
  businessContext: BusinessContext;
  targetSubmodule: TargetSubmodule;
  satGroupingCode: string;
  issuerRfc?: string;
}

export type ResultadoAprendizaje =
  | {
      aprender: true;
      regla: {
        productServicePrefix: string;
        matchLevel: 'class';
        direccion: 'emitida' | 'recibida';
        businessContext: BusinessContext;
        targetSubmodule: TargetSubmodule;
        satGroupingCode: string;
      };
    }
  | { aprender: false; motivo: string };

export interface ConceptoConfirmadoParaAprender {
  numero?: number;
  claveProdServ: string;
  satGroupingCode: string;
  businessContext: BusinessContext | null;
  targetSubmodule: TargetSubmodule | null;
  issuerRfc?: string | null;
}

export type ResultadoAprendizajeConcepto =
  | { aprender: true; regla: ReglaAprendidaPropuesta }
  | { aprender: false; motivo: string };

export interface ResultadoAprendizajeMixto {
  reglas: ReglaAprendidaPropuesta[];
  omitidas: Array<{ claveProdServ: string; motivo: string }>;
}

const PREFIJO_CLASE = 6;
const RFC_VALIDO = /^[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}$/;

function esGenerica(clave: string): boolean {
  return clave === '01010101' || clave.startsWith('0101');
}

/** Motivo por el que no se aprende a nivel documento, o null si todo está en orden. */
function validarAprendizaje(entrada: EntradaAprendizaje): string | null {
  if (!entrada.satGroupingCode || !entrada.satGroupingCode.trim()) {
    return 'No hay cuenta SAT confirmada que guardar como regla.';
  }
  if (!entrada.businessContext) {
    return 'La clasificación no declaró rama contable; no se aprende regla.';
  }
  if (!entrada.targetSubmodule) {
    return 'La clasificación no declaró submódulo; no se aprende regla.';
  }
  if (entrada.direccion !== 'emitida' && entrada.direccion !== 'recibida') {
    return 'No se pudo determinar la dirección del CFDI; no se aprende regla.';
  }
  if (entrada.conceptos.length === 0) {
    return 'El CFDI no tiene conceptos; no se aprende regla.';
  }
  for (const c of entrada.conceptos) {
    const clave = String(c.claveProdServ ?? '').trim();
    if (!/^\d{6,}$/.test(clave)) {
      return `La ClaveProdServ "${clave || '(vacía)'}" no tiene al menos 6 dígitos numéricos; no se aprende regla.`;
    }
  }
  return null;
}

/**
 * Decide si la confirmación a nivel documento se aprende como regla de nivel `class`.
 * Devuelve `aprender: false` con el motivo cuando no corresponde.
 */
export function decidirReglaAprendida(entrada: EntradaAprendizaje): ResultadoAprendizaje {
  const problema = validarAprendizaje(entrada);
  if (problema) return { aprender: false, motivo: problema };

  const clases = new Set(
    entrada.conceptos.map((c) => String(c.claveProdServ).trim().slice(0, PREFIJO_CLASE)),
  );

  if (clases.size > 1) {
    return {
      aprender: false,
      motivo:
        `El CFDI tiene conceptos de ${clases.size} clases distintas ` +
        `(${[...clases].join(', ')}); confirma cada concepto para aprender sus reglas por separado.`,
    };
  }

  const productServicePrefix = [...clases][0]!;
  if (esGenerica(productServicePrefix)) {
    return {
      aprender: false,
      motivo:
        'La clave genérica 01010101 no debe guardarse como regla general de clase; se conserva la confirmación en el CFDI.',
    };
  }

  return {
    aprender: true,
    regla: {
      productServicePrefix,
      matchLevel: 'class',
      direccion: entrada.direccion as 'emitida' | 'recibida',
      businessContext: entrada.businessContext as BusinessContext,
      targetSubmodule: entrada.targetSubmodule as TargetSubmodule,
      satGroupingCode: entrada.satGroupingCode.trim(),
    },
  };
}

/**
 * Decide si la confirmación de UN concepto específico puede guardarse como regla.
 * Permite aprender reglas por concepto en CFDIs mixtos.
 */
export function decidirReglaAprendidaPorConcepto(params: {
  concepto: ConceptoConfirmadoParaAprender;
  direccion: 'emitida' | 'recibida' | null;
}): ResultadoAprendizajeConcepto {
  const { concepto, direccion } = params;
  const clave = String(concepto.claveProdServ ?? '').trim();
  if (!concepto.satGroupingCode || !concepto.satGroupingCode.trim()) {
    return { aprender: false, motivo: 'Sin cuenta SAT confirmada en el concepto.' };
  }
  if (!concepto.businessContext) {
    return { aprender: false, motivo: 'Sin rama contable en el concepto.' };
  }
  if (!concepto.targetSubmodule) {
    return { aprender: false, motivo: 'Sin submódulo en el concepto.' };
  }
  if (direccion !== 'emitida' && direccion !== 'recibida') {
    return { aprender: false, motivo: 'Dirección del CFDI indeterminada.' };
  }
  if (!/^\d{6,}$/.test(clave)) {
    return {
      aprender: false,
      motivo: `ClaveProdServ "${clave || '(vacía)'}" sin al menos 6 dígitos.`,
    };
  }

  const rfcNorm = String(concepto.issuerRfc ?? '').trim().toUpperCase();
  const rfcValido = rfcNorm !== '' && RFC_VALIDO.test(rfcNorm);

  if (esGenerica(clave)) {
    if (rfcValido && /^\d{8}$/.test(clave)) {
      return {
        aprender: true,
        regla: {
          productServicePrefix: clave,
          matchLevel: 'key',
          direccion,
          businessContext: concepto.businessContext,
          targetSubmodule: concepto.targetSubmodule,
          satGroupingCode: concepto.satGroupingCode.trim(),
          issuerRfc: rfcNorm,
        },
      };
    }
    return {
      aprender: false,
      motivo: 'Clave genérica (01010101): solo se aprende como regla específica por proveedor + clave de 8 dígitos.',
    };
  }

  const regla: ReglaAprendidaPropuesta = {
    productServicePrefix: clave.slice(0, PREFIJO_CLASE),
    matchLevel: 'class',
    direccion,
    businessContext: concepto.businessContext,
    targetSubmodule: concepto.targetSubmodule,
    satGroupingCode: concepto.satGroupingCode.trim(),
  };
  if (rfcValido) {
    regla.issuerRfc = rfcNorm;
  }

  return { aprender: true, regla };
}

/**
 * Evalúa varios conceptos confirmados (típico en un CFDI mixto) y devuelve las
 * reglas aprendibles deduplicadas. Si dos conceptos producen la misma llave de
 * regla con destinos distintos, esa llave se omite por contradicción.
 */
export function decidirReglasAprendidasMixtas(params: {
  conceptos: ConceptoConfirmadoParaAprender[];
  direccion: 'emitida' | 'recibida' | null;
}): ResultadoAprendizajeMixto {
  const { conceptos, direccion } = params;
  if (conceptos.length === 0) {
    return {
      reglas: [],
      omitidas: [{ claveProdServ: '', motivo: 'El CFDI no tiene conceptos.' }],
    };
  }

  const porLlave = new Map<string, ReglaAprendidaPropuesta>();
  const conflictivas = new Set<string>();
  const omitidas: Array<{ claveProdServ: string; motivo: string }> = [];

  for (const c of conceptos) {
    const res = decidirReglaAprendidaPorConcepto({ concepto: c, direccion });
    if (!res.aprender) {
      omitidas.push({ claveProdServ: c.claveProdServ, motivo: res.motivo });
      continue;
    }
    const r = res.regla;
    const key = `${r.productServicePrefix}|${r.matchLevel}|${r.direccion}|${r.issuerRfc ?? ''}`;
    if (conflictivas.has(key)) continue;

    const previa = porLlave.get(key);
    if (!previa) {
      porLlave.set(key, r);
    } else if (
      previa.satGroupingCode !== r.satGroupingCode ||
      previa.businessContext !== r.businessContext ||
      previa.targetSubmodule !== r.targetSubmodule
    ) {
      porLlave.delete(key);
      conflictivas.add(key);
      omitidas.push({
        claveProdServ: c.claveProdServ,
        motivo: `Contradicción en el mismo CFDI para prefijo ${r.productServicePrefix}: no se aprende regla.`,
      });
    }
  }

  return {
    reglas: [...porLlave.values()],
    omitidas,
  };
}
