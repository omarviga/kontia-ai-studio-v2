// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Motor determinista de clasificación fiscal (Hito 3)
 * ---------------------------------------------------------------------------
 * 10 reglas iniciales, versión `2026.1`. El motor NO contabiliza ni presenta: emite
 * resultados explicables para que el contador los apruebe o rechace POR CFDI.
 *
 * Principios:
 *  · Una regla sólo se emite cuando hay evidencia en los datos; no se inventa contexto.
 *  · Lo que exige contexto humano (indispensabilidad, uso mixto, límite anual de
 *    representación) se emite como `revision`, nunca como no deducible automático.
 *  · La aprobación es por CFDI y no se extiende a otros CFDI con la misma regla.
 */
import type { CanonicalCfdi } from '@/kontia/types/importer';

export const RULE_SET_VERSION = '2026.1';

export type ResultadoRegla = 'no_deducible' | 'iva_no_acreditable' | 'revision' | 'ok';
export type SeveridadRegla = 'alta' | 'media' | 'baja';

export interface ResultadoClasificacion {
  ruleCode: string;
  ruleName: string;
  ruleVersion: string;
  result: ResultadoRegla;
  severity: SeveridadRegla;
  confidence: number;
  legalBasis: string;
  reason: string;
  evidence: Record<string, unknown>;
}

export interface ContextoClasificacion {
  /** RFC del emisor → tipos de lista 69-B en los que aparece. */
  listas69b?: Map<string, string[]>;
  /** Acumulado anual de gastos de representación, si el contador lo capturó. */
  representacionAcumulada?: number;
  /** Ingresos anuales del contribuyente, si se capturaron. */
  ingresosAnuales?: number;
}

export interface ConceptoClasificable {
  descripcion: string;
  claveProdServ?: string;
  importe: number;
  ivaImporte?: number;
}

export interface CfdiClasificable {
  uuid: string;
  tipo: string;
  issuerRfc: string;
  issuerName: string;
  receiverRfc: string;
  subtotal: number;
  total: number;
  iva: number;
  retIsr: number;
  retIva: number;
  paymentForm?: string | null;
  paymentMethod?: string | null;
  usoCfdi?: string | null;
  conceptos: ConceptoClasificable[];
}

const norm = (s: string): string =>
  String(s ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

const textoConceptos = (c: CfdiClasificable): string =>
  norm(c.conceptos.map((x) => x.descripcion).join(' | '));

const contiene = (texto: string, palabras: string[]): boolean =>
  palabras.some((p) => texto.includes(norm(p)));

const sinIva = (c: CfdiClasificable): number => Number(c.iva ?? 0);
const dinero = (n: number) => Number(n ?? 0);

const regla = (
  code: string,
  name: string,
  result: ResultadoRegla,
  severity: SeveridadRegla,
  confidence: number,
  legalBasis: string,
  reason: string,
  evidence: Record<string, unknown> = {}
): ResultadoClasificacion => ({
  ruleCode: code,
  ruleName: name,
  ruleVersion: RULE_SET_VERSION,
  result,
  severity,
  confidence,
  legalBasis,
  reason,
  evidence,
});

/** Convierte un CFDI canónico del importador al modelo mínimo de clasificación. */
export function desdeCfdiCanonico(cfdi: CanonicalCfdi): CfdiClasificable {
  return {
    uuid: cfdi.uuid,
    tipo: cfdi.cfdi_type,
    issuerRfc: cfdi.issuer_rfc,
    issuerName: cfdi.issuer_name,
    receiverRfc: cfdi.receiver_rfc,
    subtotal: dinero(cfdi.subtotal_amount),
    total: dinero(cfdi.total_amount),
    iva: dinero(cfdi.iva_amount),
    retIsr: dinero(cfdi.ret_isr),
    retIva: dinero(cfdi.ret_iva),
    paymentForm: cfdi.payment_form ?? null,
    paymentMethod: cfdi.payment_method ?? null,
    usoCfdi: cfdi.receiver_uso_cfdi ?? null,
    conceptos: (cfdi.conceptos ?? []).map((c) => ({
      descripcion: c.descripcion,
      claveProdServ: c.clave_prodserv,
      importe: dinero(c.importe),
      ivaImporte: dinero(c.iva_importe),
    })),
  };
}

/* ==========================================================================
   Las 10 reglas
   ========================================================================== */

export function evaluarCfdi(
  cfdi: CfdiClasificable,
  contexto: ContextoClasificacion = {}
): ResultadoClasificacion[] {
  if (cfdi.tipo !== 'I') return []; // Notas de crédito / pagos no se clasifican como gasto.
  const textos = textoConceptos(cfdi);
  const resultados: ResultadoClasificacion[] = [];
  const esPersonaFisica = /^[A-ZÑ&]{4}\d{6}/.test(String(cfdi.issuerRfc ?? '').toUpperCase());

  // 1. Multas, recargos y sanciones.
  if (contiene(textos, ['multa', 'recargo', 'sancion', 'infraccion'])) {
    resultados.push(regla('multas_recargos', 'Multas, recargos y sanciones', 'no_deducible', 'alta', 0.98,
      'LISR Art. 28, fracción VI',
      'Las multas, recargos y sanciones no son deducibles.', { conceptos: cfdi.conceptos }));
  }

  // 2. Donativos no onerosos.
  if (contiene(textos, ['donativo', 'donacion', 'donación'])) {
    resultados.push(regla('donativos_no_onerosos', 'Donativos no onerosos', 'no_deducible', 'alta', 0.9,
      'LISR Art. 27, fracción I y Art. 151',
      'Un donativo no oneroso no es deducible salvo que se entregue a donataria autorizada con comprobante deducible.',
      { conceptos: cfdi.conceptos }));
  }

  // 3. Efectivo > $2,000 POR OPERACIÓN (no acumulado).
  if (String(cfdi.paymentForm ?? '') === '01' && dinero(cfdi.total) > 2000) {
    resultados.push(regla('efectivo_mayor_2000', 'Pago en efectivo mayor a $2,000', 'no_deducible', 'alta', 0.99,
      'LISR Art. 27, fracción III',
      `El CFDI se pagó en efectivo por ${dinero(cfdi.total).toFixed(2)}; excede $2,000 en una sola operación y todo el gasto es no deducible.`,
      { total: dinero(cfdi.total), forma_pago: cfdi.paymentForm }));
  }

  // 4. Gastos de representación: el límite del 1 % es anual y requiere contexto.
  if (contiene(textos, ['representacion', 'representación', 'atencion', 'atención', 'obsequio', 'cortesia', 'cortesía'])) {
    const excede = contexto.representacionAcumulada !== undefined && contexto.ingresosAnuales
      ? dinero(contexto.representacionAcumulada) > dinero(contexto.ingresosAnuales) * 0.01
      : null;
    resultados.push(regla('representacion', 'Gastos de representación', 'revision', 'media', excede === null ? 0.5 : 0.9,
      'LISR Art. 28, fracción XX',
      excede === null
        ? 'Gasto de representación: el límite del 1 % es anual. Verifica el acumulado y la proporción antes de deducir.'
        : excede
          ? 'El acumulado de representación excede el 1 % de los ingresos anuales; el exceso no es deducible.'
          : 'El acumulado de representación está dentro del 1 % de los ingresos anuales; revisa la indispensabilidad.',
      { representacion_acumulada: contexto.representacionAcumulada ?? null, ingresos_anuales: contexto.ingresosAnuales ?? null }));
  }

  // 5. Gastos no relacionados con la actividad.
  if (contiene(textos, ['no relacionado', 'gasto personal', 'uso personal', 'no vinculado'])) {
    resultados.push(regla('no_relacionado', 'Gasto no relacionado con la actividad', 'no_deducible', 'alta', 0.9,
      'LISR Art. 27, fracción I',
      'La descripción del concepto sugiere un gasto no relacionado con la actividad; no es deducible salvo prueba en contrario.',
      { conceptos: cfdi.conceptos }));
  }

  // 6. Estricta indispensabilidad: regla 6 NUNCA se resuelve automáticamente.
  //    Se emite en gastos materiales (> $10,000) donde el contexto humano es indispensable.
  if (dinero(cfdi.total) >= 10_000) {
    resultados.push(regla('estricta_indispensabilidad', 'Estricta indispensabilidad', 'revision', 'media', 0.35,
      'LISR Art. 27, fracción I',
      'Gasto material: la estricta indispensabilidad no puede determinarse por el CFDI. Requiere revisión manual y evidencia de materialidad.',
      { total: dinero(cfdi.total) }));
  }

  // 7. IVA no acreditable por operación exenta/no objeto o uso no relacionado.
  if (sinIva(cfdi) > 0 && (contiene(textos, ['exento', 'exenta', 'no objeto']) || contiene(textos, ['no relacionado', 'gasto personal']))) {
    resultados.push(regla('iva_no_acreditable', 'IVA no acreditable', 'revision', 'media', 0.6,
      'LIVA Arts. 4 y 5',
      'El IVA podría no ser acreditable por exención, no objeto o falta de relación con la actividad. Requiere clasificación del contador; no se prorratea automáticamente.',
      { iva: sinIva(cfdi), uso_cfdi: cfdi.usoCfdi ?? null }));
  }

  // 8. Retención faltante o incompleta en servicios de persona física.
  if (esPersonaFisica && contiene(textos, ['servicio', 'servicios', 'profesional', 'consultoria', 'consultoría'])) {
    if (dinero(cfdi.retIsr) === 0 && dinero(cfdi.retIva) === 0) {
      resultados.push(regla('retencion_faltante', 'Retención faltante', 'revision', 'alta', 0.7,
        'LISR Art. 106 y LIVA Art. 1-A',
        'Servicio de persona física sin retenciones de ISR/IVA. Revisa si la operación está sujeta a retención.',
        { ret_isr: 0, ret_iva: 0, issuer_rfc: cfdi.issuerRfc }));
    } else if (dinero(cfdi.retIsr) > 0 && dinero(cfdi.retIva) === 0) {
      resultados.push(regla('retencion_iva_faltante', 'Retención de IVA faltante', 'revision', 'media', 0.6,
        'LIVA Art. 1-A',
        'El CFDI trae retención de ISR pero no de IVA; verifica si corresponde retener las dos terceras partes.',
        { ret_isr: dinero(cfdi.retIsr), ret_iva: 0 }));
    }
  }

  // 9. Listas 69-B del emisor.
  const listas = contexto.listas69b?.get(String(cfdi.issuerRfc ?? '').toUpperCase()) ?? [];
  if (listas.includes('definitivo')) {
    resultados.push(regla('lista_69b_definitivo', 'Proveedor 69-B definitivo', 'no_deducible', 'alta', 1,
      'CFF Art. 69-B',
      'El emisor aparece en la lista 69-B definitiva. La operación no es deducible ni acreditable salvo sentencia favorable adjunta.',
      { issuer_rfc: cfdi.issuerRfc, listas }));
  } else if (listas.includes('presunto')) {
    resultados.push(regla('lista_69b_presunto', 'Proveedor 69-B presunto', 'revision', 'alta', 1,
      'CFF Art. 69-B',
      'El emisor aparece en la lista 69-B presunta. Requiere revisión y evidencia de materialidad antes de deducir.',
      { issuer_rfc: cfdi.issuerRfc, listas }));
  } else if (listas.includes('sentencia_favorable') || listas.includes('desvirtuado')) {
    resultados.push(regla('lista_69b_desvirtuado', 'Proveedor 69-B desvirtuado/sentencia favorable', 'ok', 'baja', 1,
      'CFF Art. 69-B',
      'El emisor desvirtuó la presunción o cuenta con sentencia favorable; conserva la evidencia.',
      { issuer_rfc: cfdi.issuerRfc, listas }));
  }

  return resultados;
}

/* ==========================================================================
   Regla 10 — Gastos sin CFDI (partidas contables, no CFDI)
   ========================================================================== */

export interface PartidaGasto {
  id: string;
  entryId?: string;
  accountType: string;
  debit: number;
  credit: number;
  cfdiUuid?: string | null;
  activityId?: string | null;
}

export interface HallazgoSinCfdi {
  ruleCode: 'gasto_sin_cfdi';
  result: 'no_deducible' | 'revision';
  entryId?: string;
  lineaId: string;
  monto: number;
  reason: string;
  legalBasis: string;
}

/**
 * Regla 10: sólo partidas de GASTO/COSTO sin CFDI. No aplica a retiros bancarios ni a
 * partidas de balance (activo/pasivo/capital).
 */
export function detectarGastosSinCfdi(partidas: PartidaGasto[]): HallazgoSinCfdi[] {
  return partidas
    .filter((p) => {
      const tipo = String(p.accountType ?? '').toLowerCase();
      const esGasto = tipo === 'expense' || tipo === 'cost';
      const monto = Number(p.debit ?? 0) - Number(p.credit ?? 0);
      return esGasto && monto > 0 && !p.cfdiUuid;
    })
    .map((p) => ({
      ruleCode: 'gasto_sin_cfdi' as const,
      result: 'no_deducible' as const,
      entryId: p.entryId,
      lineaId: p.id,
      monto: Math.round((Number(p.debit ?? 0) - Number(p.credit ?? 0)) * 100) / 100,
      reason: 'Partida de gasto/costo sin CFDI de soporte. No es deducible sin comprobante fiscal.',
      legalBasis: 'LISR Art. 27, fracción III y CFF Art. 29',
    }));
}

/** Resumen para la cola de revisión. */
export function resumirResultados(resultados: ResultadoClasificacion[]): {
  total: number;
  noDeducibles: number;
  ivaNoAcreditable: number;
  revision: number;
  ok: number;
} {
  return {
    total: resultados.length,
    noDeducibles: resultados.filter((r) => r.result === 'no_deducible').length,
    ivaNoAcreditable: resultados.filter((r) => r.result === 'iva_no_acreditable').length,
    revision: resultados.filter((r) => r.result === 'revision').length,
    ok: resultados.filter((r) => r.result === 'ok').length,
  };
}
