// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Motor fiscal: conceptos persistidos → hallazgos auditables
 * ---------------------------------------------------------------------------
 * Lee `cfdi_conceptos` y escribe `cfdi_hallazgos`. NO toca el XML ni los
 * comprobantes: sólo produce datos derivados, recalculables e idempotentes.
 *
 * DOS PREOCUPACIONES SEPARADAS
 *
 *   1. CLASIFICACIÓN de cada concepto (¿qué es según el catálogo oficial?)
 *   2. RETENCIÓN (¿qué regla aprobada y vigente aplica, y cuánto?)
 *
 * La segunda sólo se ejecuta si la primera concluyó que es un SERVICIO. Si la
 * naturaleza queda indeterminada, no se calcula retención: ése es el freno contra el
 * falso positivo de $2,298.85.
 *
 * PRECEDENCIA DE LA NATURALEZA (orden estricto)
 *
 *   1. `cfdi_conceptos.naturaleza_confirmada`  — revisión humana de ESE documento
 *   2. `sat_clave_clasificacion.naturaleza`    — clasificación revisada de la CLAVE
 *   3. `indeterminado`                         — no se inventa nada
 *
 * IDEMPOTENCIA
 *
 * Los hallazgos se hacen upsert por (concepto_id, regla_codigo) — índices únicos
 * parciales de la migración 0024. Reejecutar actualiza, no duplica.
 *
 * Si un concepto se reclasifica de servicio a bien, sus hallazgos de retención NO se
 * borran: se CIERRAN con `nota_cierre`. Un hallazgo es trazabilidad de un importe
 * observado, no basura.
 */
import { getSupabase } from '@/kontia/lib/supabase';
import {
  clasificarConcepto,
  evaluarRetencionesConcepto,
  reglaVigente,
  tipoPersona,
  type EntradaCatalogo,
  type Naturaleza,
  type ReglaRetencion,
} from './clasificacionFiscal';
import {
  validarMaterialidad,
  type ConceptoAfectado,
  type ContextoExpediente,
} from './fiscalValidation';
import { estadoExpedientes } from './evidencia';
import { trazaPagoPorCfdi } from './pagosPpd';
import {
  cargarRiesgo69B,
  estadoLista69B,
  hallazgoPorSituacion,
  FUNDAMENTO_69B,
} from './sat69b';
import {
  cargarCatalogosPago,
  validarMetodoYForma,
  validarComplementoPago,
} from './validacionPago';
import {
  DIAS_POR_PERIODICIDAD,
  SECCION_ANEXO8_RMF,
  SUBSIDIO_EMPLEO_2026,
  TARIFAS_ISR_ANEXO8_2026,
  TOLERANCIA_ISR_PESOS,
  calcularDesgloseIsrAnexo8,
  calcularIsrAnexo8,
  calcularSubsidioEmpleo2026,
  mapearPeriodicidadNomina,
  obtenerTablaIsrAnexo8,
  type CalculoSubsidioEmpleo,
  type DesgloseIsrAnexo8,
  type RenglonTarifaAnexo8,
} from './validadorIsrNomina';
import type { PeriodicidadNomina } from './simuladorNomina';

export {
  DIAS_POR_PERIODICIDAD,
  SECCION_ANEXO8_RMF,
  SUBSIDIO_EMPLEO_2026,
  TARIFAS_ISR_ANEXO8_2026,
  TOLERANCIA_ISR_PESOS,
  calcularDesgloseIsrAnexo8,
  calcularIsrAnexo8,
  calcularSubsidioEmpleo2026,
  mapearPeriodicidadNomina,
  obtenerTablaIsrAnexo8,
  type CalculoSubsidioEmpleo,
  type DesgloseIsrAnexo8,
  type PeriodicidadNomina,
  type RenglonTarifaAnexo8,
};

/**
 * Tablas de tarifas ISR 2026 (Anexo 8 RMF, DOF 28/12/2025) integradas al motor
 * fiscal para los periodos solicitados: mensual (B.V), quincenal (B.IV) y
 * decenal (B.III, 10 días). Reutiliza la fuente única de `validadorIsrNomina`.
 */
export const TARIFAS_ISR_MOTOR_FISCAL = {
  mensual: TARIFAS_ISR_ANEXO8_2026.mensual,
  quincenal: TARIFAS_ISR_ANEXO8_2026.quincenal,
  decenal: TARIFAS_ISR_ANEXO8_2026.decenal,
} as const;

export type PeriodicidadMotorFiscal = keyof typeof TARIFAS_ISR_MOTOR_FISCAL;

/**
 * Calcula el ISR conforme al Anexo 8 RMF 2026 (mensual, quincenal, decenal y
 * demás periodicidades soportadas) aplicando automáticamente el Subsidio para el
 * Empleo basado en UMA 2026 (Decreto DOF 31/12/2025: enero transitorio 15.59%
 * UMA 2025; feb–dic general 15.02% UMA 2026; tope mensual $11,492.66 MXN).
 *
 * Permite conciliar opcionalmente contra un `isrDeclarado` dentro de la
 * tolerancia de redondeo (`TOLERANCIA_ISR_PESOS`).
 */
export function calcularIsrConSubsidioUma(params: {
  baseGravada: number;
  periodicidad: PeriodicidadNomina;
  fechaPago?: string | null;
  isrDeclarado?: number | null;
}): DesgloseIsrAnexo8 {
  return calcularDesgloseIsrAnexo8(
    params.baseGravada,
    params.periodicidad,
    params.isrDeclarado,
    params.fechaPago
  );
}

export interface ResumenMotorFiscal {
  conceptos_evaluados: number;
  clasificacion_pending: number;
  description_mismatch: number;
  catalog_key_invalid: number;
  clasificacion_confirmed: number;
  hallazgos_generados: number;
  hallazgos_actualizados: number;
  hallazgos_cerrados: number;
  /** CPU/observabilidad: cuántos conceptos resultaron servicio. */
  conceptos_servicio: number;
  /** CFDI recibidos de servicios evaluados por materialidad. */
  cfdi_con_materialidad_evaluada: number;
  /** Hallazgos MAT-01/02/03 generados o actualizados en esta corrida. */
  hallazgos_materialidad: number;
  /** CFDI recibidos cuyo emisor está vigente en el listado 69-B (definitivo o presunto). */
  cfdi_con_riesgo_69b: number;
}

interface HallazgoFila {
  organization_id: string;
  legal_entity_id: string;
  cfdi_document_id: string;
  /**
   * `null` en los hallazgos de MATERIALIDAD: no dependen de un concepto sino del
   * expediente completo del CFDI (evidencia + pago). El índice único parcial de la
   * migración 0024 cubre ambos casos.
   */
  concepto_id: string | null;
  regla_codigo: string;
  severidad: 'error' | 'advertencia' | 'info';
  importe_observado: number | null;
  estado_retencion: 'pendiente' | 'calculada' | 'no_aplica' | 'requiere_revision';
  importe_exigible: number | null;
  regla_codigo_exigible: string | null;
  motivo: string;
  fundamento: string;
  catalogo_version: string | null;
  reglas_version: string | null;
  estado: 'abierto';
}

export interface RetencionConceptoEvaluada {
  cfdiId: string;
  conceptoId: string;
  comunes: Omit<
    HallazgoFila,
    | 'regla_codigo'
    | 'severidad'
    | 'importe_observado'
    | 'estado_retencion'
    | 'importe_exigible'
    | 'regla_codigo_exigible'
    | 'motivo'
    | 'fundamento'
  >;
  resultado: {
    regla: string;
    impuesto: 'ISR' | 'IVA';
    estado: HallazgoFila['estado_retencion'];
    importe_observado: number;
    importe_exigible: number | null;
    motivo: string;
    fundamento: string;
  };
}

const round2 = (n: number): number => Math.round((Number.isFinite(n) ? n : 0) * 100) / 100;

/**
 * Concilia las retenciones evaluadas contra el importe declarado a nivel CFDI
 * (`ret_iva` / `ret_isr`). En lugar de comparar cada concepto aislado contra el
 * total de la factura (lo que generaba falsos positivos en CFDI con varios
 * conceptos de servicio), suma las retenciones aprobadas por `(cfdiId, impuesto)`.
 *
 * - Si el total acumulado coincide con lo declarado (±tolerancia), no emite hallazgo.
 * - Si hay diferencia real en 1 concepto, ancla el hallazgo a ese `concepto_id`.
 * - Si hay diferencia real en varios conceptos, emite 1 hallazgo consolidado a nivel
 *   CFDI (`concepto_id: null`) con el total esperado y la diferencia exacta.
 * - Los resultados `SIN-CLASIFICACION`, `SIN-REGLA` y `requiere_revision` siguen
 *   reportándose por concepto para revisión humana.
 */
export function conciliarRetencionesPorCfdi(params: {
  evaluaciones: RetencionConceptoEvaluada[];
  declaradoPorCfdi: Map<string, { iva: number; isr: number }>;
  tolerancia?: number;
}): { porConcepto: HallazgoFila[]; porCfdi: HallazgoFila[] } {
  const tolerancia = params.tolerancia ?? 0.01;
  const porConcepto: HallazgoFila[] = [];
  const porCfdi: HallazgoFila[] = [];
  const grupos = new Map<string, RetencionConceptoEvaluada[]>();

  for (const ev of params.evaluaciones) {
    const r = ev.resultado;
    if (r.regla === 'SIN-CLASIFICACION' || r.regla === 'SIN-REGLA') {
      porConcepto.push({
        ...ev.comunes,
        regla_codigo: r.regla,
        severidad: 'info',
        importe_observado: null,
        estado_retencion: 'requiere_revision',
        importe_exigible: null,
        regla_codigo_exigible: null,
        motivo: r.motivo,
        fundamento: 'Sin regla aprobada aplicable: no se determina obligación.',
      });
      continue;
    }

    if (r.estado !== 'calculada') {
      // Reglas en borrador o no vigentes se informan para revisión sin mezclarse
      // con la conciliación automática de retenciones aprobadas.
      porConcepto.push({
        ...ev.comunes,
        regla_codigo: r.regla,
        severidad: 'advertencia',
        importe_observado: r.importe_observado,
        estado_retencion: r.estado,
        importe_exigible: null,
        regla_codigo_exigible: null,
        motivo: r.motivo,
        fundamento: r.fundamento,
      });
      continue;
    }

    const key = `${ev.cfdiId}|${r.impuesto}`;
    const arr = grupos.get(key) ?? [];
    arr.push(ev);
    grupos.set(key, arr);
  }

  for (const items of grupos.values()) {
    const primero = items[0];
    if (!primero) continue;
    const impuesto = primero.resultado.impuesto;
    const declInfo = params.declaradoPorCfdi.get(primero.cfdiId) ?? { iva: 0, isr: 0 };
    const declarado = round2(impuesto === 'IVA' ? declInfo.iva : declInfo.isr);
    const totalEsperado = round2(
      items.reduce((acc, it) => acc + Number(it.resultado.importe_observado ?? 0), 0)
    );
    const totalExigible = round2(
      items.reduce((acc, it) => acc + Number(it.resultado.importe_exigible ?? 0), 0)
    );
    const diferencia = round2(totalEsperado - declarado);

    if (Math.abs(diferencia) <= tolerancia) continue;

    if (items.length === 1) {
      const r = primero.resultado;
      porConcepto.push({
        ...primero.comunes,
        regla_codigo: r.regla,
        severidad: 'error',
        importe_observado: totalEsperado,
        estado_retencion: r.estado,
        importe_exigible: totalExigible,
        regla_codigo_exigible: r.regla,
        motivo:
          `${r.motivo} El CFDI declara ${declarado.toFixed(2)} de retención de ${impuesto}: ` +
          `diferencia de ${diferencia.toFixed(2)}.`,
        fundamento: r.fundamento,
      });
    } else {
      const reglasUnicas = [...new Set(items.map((it) => it.resultado.regla))];
      const fundamentosUnicos = [...new Set(items.map((it) => it.resultado.fundamento).filter(Boolean))];
      const reglaCodigo =
        reglasUnicas.length === 1 ? reglasUnicas[0] : `RET-${impuesto}-CONSOLIDADA`;
      porCfdi.push({
        ...primero.comunes,
        concepto_id: null,
        regla_codigo: reglaCodigo,
        severidad: 'error',
        importe_observado: totalEsperado,
        estado_retencion: 'calculada',
        importe_exigible: totalExigible,
        regla_codigo_exigible: reglaCodigo,
        motivo:
          `Consolidado de ${items.length} conceptos de servicio (${reglasUnicas.join(', ')}): ` +
          `retención esperada total de ${impuesto} ${totalEsperado.toFixed(2)}. ` +
          `El CFDI declara ${declarado.toFixed(2)}: diferencia de ${diferencia.toFixed(2)}.`,
        fundamento: fundamentosUnicos.join(' | '),
      });
    }
  }

  return { porConcepto, porCfdi };
}

/**
 * Ejecuta el motor para una entidad legal.
 *
 * @param soloClaves opcional: limitar a ciertas claves (para pruebas).
 */
export async function ejecutarMotorFiscal(params: {
  organizationId: string;
  legalEntityId: string;
  soloUuids?: string[];
}): Promise<ResumenMotorFiscal> {
  const { organizationId, legalEntityId, soloUuids } = params;
  const sb = getSupabase();

  const resumen: ResumenMotorFiscal = {
    conceptos_evaluados: 0,
    clasificacion_pending: 0,
    description_mismatch: 0,
    catalog_key_invalid: 0,
    clasificacion_confirmed: 0,
    hallazgos_generados: 0,
    hallazgos_actualizados: 0,
    hallazgos_cerrados: 0,
    conceptos_servicio: 0,
    cfdi_con_materialidad_evaluada: 0,
    hallazgos_materialidad: 0,
    cfdi_con_riesgo_69b: 0,
  };

  // ------------------------------------------------------------ 1. Cargar CFDI
  let consultaCfdi = sb
    .from('cfdi_documents')
    .select('id, uuid, issue_date, issuer_rfc, issuer_name, issuer_tax_regime, receiver_rfc, ret_isr, ret_iva, cfdi_type, is_69b_risk, payment_method, payment_form, total_amount')
    .eq('legal_entity_id', legalEntityId);
  if (soloUuids && soloUuids.length > 0) consultaCfdi = consultaCfdi.in('uuid', soloUuids);
  const { data: cfdis, error: errCfdi } = await consultaCfdi;
  if (errCfdi) throw new Error(`Leyendo CFDI: ${errCfdi.message}`);
  if (!cfdis || cfdis.length === 0) return resumen;

  const cfdiPorId = new Map(cfdis.map((c) => [String(c.id), c]));
  const ids = [...cfdiPorId.keys()];

  // -------------------------------------------------------- 2. Cargar conceptos
  type ConceptoFila = {
    id: string;
    cfdi_document_id: string;
    numero: number;
    clave_prodserv: string;
    descripcion_cfdi: string;
    importe: number;
    iva_importe: number;
    naturaleza_confirmada: Naturaleza | null;
  };
  const conceptos: ConceptoFila[] = [];
  for (let i = 0; i < ids.length; i += 150) {
    const lote = ids.slice(i, i + 150);
    const { data, error } = await sb
      .from('cfdi_conceptos')
      .select('id, cfdi_document_id, numero, clave_prodserv, descripcion_cfdi, importe, iva_importe, naturaleza_confirmada')
      .in('cfdi_document_id', lote);
    if (error) throw new Error(`Leyendo conceptos: ${error.message}`);
    for (const c of data ?? []) {
      conceptos.push({
        id: String(c.id),
        cfdi_document_id: String(c.cfdi_document_id),
        numero: Number(c.numero),
        clave_prodserv: String(c.clave_prodserv),
        descripcion_cfdi: String(c.descripcion_cfdi ?? ''),
        importe: Number(c.importe),
        iva_importe: Number(c.iva_importe),
        naturaleza_confirmada: (c.naturaleza_confirmada as Naturaleza | null) ?? null,
      });
    }
  }
  if (conceptos.length === 0) return resumen;

  // -------------------------------------- 2b. Expediente y traza de pago (6b)
  // Materialidad: el CFDI prueba que se EMITIÓ, no que el servicio se PRESTÓ. Para
  // evaluarla hacen falta dos datos que viven fuera de `cfdi_conceptos`:
  //
  //   · piezas de evidencia (contrato, orden, reporte…) → RPC `cfdi_evidence_status`
  //   · pago identificado en banco → `match_cfdi_links` de un match NO rechazado
  //
  // Un match rechazado no identifica un pago: se desvinculó precisamente porque no lo era.
  // Traza de pago COMPLETA: complemento de pago (REP) + conciliación bancaria.
  // Antes sólo se miraba `match_cfdi_links`, así que una factura con REP pero sin
  // movimiento conciliado se reportaba como «sin pago identificable» — un falso
  // positivo que `trazaPagoPorCfdi` evita al unir las dos fuentes y decir cuál existe.
  const expedientes = await estadoExpedientes(legalEntityId).catch(
    () => new Map<string, { cfdi_document_id: string; piezas: number; tipos: string[]; suficiente: boolean }>()
  );
  const trazaPagos = await trazaPagoPorCfdi([...cfdiPorId.keys()]).catch(
    () => new Map<string, { tiene_rep: boolean; tiene_movimiento_bancario: boolean; identificado: boolean; detalle: string }>()
  );

  // Naturaleza efectiva por concepto (revisión humana > clasificación de la clave).
  // Se guarda para la pasada de materialidad, que corre después del bucle.
  const naturalezaPorConcepto = new Map<string, Naturaleza | null>();

  // ------------------------------------------------------------- 3. Catálogo
  const claves = [...new Set(conceptos.map((c) => c.clave_prodserv))].filter((c) =>
    /^\d{8}$/.test(c)
  );
  const catalogo = new Map<string, EntradaCatalogo>();
  const clasificaciones = new Map<string, Naturaleza>();
  for (let i = 0; i < claves.length; i += 300) {
    const lote = claves.slice(i, i + 300);
    const { data: cat } = await sb
      .from('sat_clave_prodserv')
      .select('clave, descripcion, catalogo_version')
      .in('clave', lote);
    for (const f of cat ?? []) {
      catalogo.set(String(f.clave), {
        clave: String(f.clave),
        descripcion: (f.descripcion as string | null) ?? null,
        catalogo_version: String(f.catalogo_version),
      });
    }
    const { data: clas } = await sb
      .from('sat_clave_clasificacion')
      .select('clave, naturaleza, vigente_hasta')
      .in('clave', lote);
    const hoy = new Date().toISOString().slice(0, 10);
    for (const f of clas ?? []) {
      const hasta = f.vigente_hasta as string | null;
      if (hasta && hasta < hoy) continue;
      clasificaciones.set(String(f.clave), f.naturaleza as Naturaleza);
    }
  }

  // ---------------------------------------------------------------- 4. Reglas
  const { data: filasReglas, error: errReglas } = await sb
    .from('sat_reglas_retencion')
    .select('*');
  if (errReglas) throw new Error(`Leyendo reglas: ${errReglas.message}`);
  const reglas = (filasReglas ?? []).map((r) => ({ ...r, tasa: Number(r.tasa) })) as unknown as ReglaRetencion[];
  const reglasVersion = reglas
    .map((r) => `${r.codigo}:v${(r as unknown as { version: number }).version}`)
    .sort()
    .join(',');

  // ------------------------------------------------- 5. Clasificar y actualizar
  const hallazgos: HallazgoFila[] = [];
  const evaluacionesRetencion: RetencionConceptoEvaluada[] = [];
  const declaradoPorCfdi = new Map<string, { iva: number; isr: number }>(
    cfdis.map((c) => [
      String(c.id),
      { iva: Number(c.ret_iva ?? 0), isr: Number(c.ret_isr ?? 0) },
    ])
  );
  const actualizaciones: Array<Record<string, unknown>> = [];
  const ahora = new Date().toISOString();

  for (const concepto of conceptos) {
    const cfdi = cfdiPorId.get(concepto.cfdi_document_id);
    if (!cfdi) continue;

    const clasificado = clasificarConcepto(
      { clave_prodserv: concepto.clave_prodserv, descripcion: concepto.descripcion_cfdi },
      catalogo,
      clasificaciones,
      concepto.naturaleza_confirmada ?? undefined
    );
    resumen.conceptos_evaluados++;
    naturalezaPorConcepto.set(
      concepto.id,
      concepto.naturaleza_confirmada ?? clasificado.naturaleza ?? null
    );

    if (clasificado.estado === 'classification_pending') resumen.clasificacion_pending++;
    else if (clasificado.estado === 'description_mismatch') resumen.description_mismatch++;
    else if (clasificado.estado === 'catalog_key_invalid') resumen.catalog_key_invalid++;
    else resumen.clasificacion_confirmed++;

    actualizaciones.push({
      // Se incluyen TODAS las columnas NOT NULL y `organization_id`, no sólo las que
      // cambian. Motivo medido: el upsert con `onConflict: 'id'` se evalúa también
      // como INSERT propuesto, y la política RLS necesita `organization_id` para
      // decidir. Con un payload parcial responde «new row violates row-level security
      // policy for table cfdi_conceptos».
      id: concepto.id,
      organization_id: organizationId,
      legal_entity_id: legalEntityId,
      cfdi_document_id: concepto.cfdi_document_id,
      numero: concepto.numero,
      clave_prodserv: concepto.clave_prodserv,
      descripcion_cfdi: concepto.descripcion_cfdi,
      importe: concepto.importe,
      iva_importe: concepto.iva_importe,
      clasificacion_estado: clasificado.estado,
      clasificacion_naturaleza: clasificado.naturaleza,
      descripcion_catalogo: clasificado.descripcion_catalogo,
      catalogo_version: clasificado.catalogo_version,
      clasificado_en: ahora,
      // Métrica de priorización para la pantalla de revisión. NO decide el estado.
      similitud_descripcion: Number(clasificado.similitud.toFixed(4)),
    });

    const comunes = {
      organization_id: organizationId,
      legal_entity_id: legalEntityId,
      cfdi_document_id: concepto.cfdi_document_id,
      concepto_id: concepto.id,
      catalogo_version: clasificado.catalogo_version,
      reglas_version: reglasVersion,
      estado: 'abierto' as const,
    };

    // ---- Hallazgo de CLASIFICACIÓN (cuando el documento no está en orden) ----
    if (clasificado.estado === 'description_mismatch') {
      hallazgos.push({
        ...comunes,
        regla_codigo: 'CLAS-DISCREPANCIA',
        severidad: 'advertencia',
        importe_observado: concepto.importe,
        estado_retencion: 'pendiente',
        importe_exigible: null,
        regla_codigo_exigible: null,
        motivo:
          `La descripción del CFDI («${concepto.descripcion_cfdi.slice(0, 80)}») no ` +
          `corresponde a la del catálogo («${(clasificado.descripcion_catalogo ?? '').slice(0, 80)}»). ` +
          'Revisar si la clave declarada es la correcta.',
        fundamento:
          'Art. 29-A CFF — el comprobante debe reflejar la operación realizada; la ' +
          'ClaveProdServ debe corresponder al bien o servicio efectivamente prestado.',
      });
    } else if (clasificado.estado === 'catalog_key_invalid') {
      hallazgos.push({
        ...comunes,
        regla_codigo: 'CLAS-CLAVE-INVALIDA',
        severidad: 'error',
        importe_observado: concepto.importe,
        estado_retencion: 'pendiente',
        importe_exigible: null,
        regla_codigo_exigible: null,
        motivo: `La clave ${concepto.clave_prodserv} no existe en el catálogo oficial del SAT.`,
        fundamento: 'Art. 29-A CFF — la ClaveProdServ debe existir en el catálogo del SAT.',
      });
    }

    // ---- Hallazgos de RETENCIÓN: sólo si es servicio ----
    if (clasificado.naturaleza !== 'servicio') continue;
    resumen.conceptos_servicio++;

    const fecha = String(cfdi.issue_date ?? '').slice(0, 10);
    const resultados = evaluarRetencionesConcepto({
      concepto: clasificado,
      importe: concepto.importe,
      ivaImporte: concepto.iva_importe,
      emisorRfc: String(cfdi.issuer_rfc ?? ''),
      emisorRegimen: (cfdi.issuer_tax_regime as string | undefined) ?? undefined,
      receptorRfc: String(cfdi.receiver_rfc ?? ''),
      fecha,
      reglas: reglas.filter((r) => reglaVigente(r, fecha)),
    });

    for (const r of resultados) {
      evaluacionesRetencion.push({
        cfdiId: concepto.cfdi_document_id,
        conceptoId: concepto.id,
        comunes,
        resultado: r,
      });
    }
  }

  const retencionesConciliadas = conciliarRetencionesPorCfdi({
    evaluaciones: evaluacionesRetencion,
    declaradoPorCfdi,
  });
  hallazgos.push(...retencionesConciliadas.porConcepto);

  // ------------------------------------------------ 6. Persistir clasificación
  for (let i = 0; i < actualizaciones.length; i += 200) {
    const lote = actualizaciones.slice(i, i + 200);
    const { error } = await sb.from('cfdi_conceptos').upsert(lote, {
      onConflict: 'id',
      ignoreDuplicates: false,
    });
    if (error) throw new Error(`Actualizando clasificación de conceptos: ${error.message}`);
  }

  // --------------------------- 6b. MATERIALIDAD (nivel CFDI, no de concepto)
  // La retención se calcula por concepto; la materialidad se acredita por FACTURA
  // (contrato, orden, reporte, pago). Por eso estos hallazgos llevan `concepto_id` NULL.
  //
  // La naturaleza del concepto decide si se exige: usar la heurística de la descripción
  // para AFIRMAR que algo es un servicio produciría falsos positivos en bienes. Se usa
  // la naturaleza revisada si existe; si no, la que el catálogo asignó a la clave.
  const { data: entidad } = await sb
    .from('legal_entities')
    .select('rfc')
    .eq('id', legalEntityId)
    .single();
  const rfcPropio = String(entidad?.rfc ?? '').trim().toUpperCase();

  const contextoMaterialidad: ContextoExpediente = { porUuid: new Map() };
  for (const [cfdiId, cfdi] of cfdiPorId) {
    contextoMaterialidad.porUuid.set(String(cfdi.uuid).toUpperCase(), {
      piezas_evidencia: expedientes.get(cfdiId)?.piezas ?? 0,
      tipos_evidencia: expedientes.get(cfdiId)?.tipos ?? [],
      pago_identificado: trazaPagos.get(cfdiId)?.identificado ?? false,
    });
  }

  const conceptosPorCfdi = new Map<string, ConceptoFila[]>();
  for (const c of conceptos) {
    const arr = conceptosPorCfdi.get(c.cfdi_document_id) ?? [];
    arr.push(c);
    conceptosPorCfdi.set(c.cfdi_document_id, arr);
  }

  const hallazgosCfdi: HallazgoFila[] = [];
  for (const [cfdiId, cfdi] of cfdiPorId) {
    const serviciosCfdi = (conceptosPorCfdi.get(cfdiId) ?? []).filter(
      (c) => naturalezaPorConcepto.get(c.id) === 'servicio'
    );
    if (serviciosCfdi.length === 0) continue;

    const afectados: ConceptoAfectado[] = serviciosCfdi.map((c) => ({
      clave_prodserv: c.clave_prodserv,
      descripcion: c.descripcion_cfdi,
      importe: c.importe,
      iva_importe: c.iva_importe,
    }));

    const mat = validarMaterialidad(
      {
        uuid: String(cfdi.uuid),
        cfdi_type: String(cfdi.cfdi_type),
        receiver_rfc: String(cfdi.receiver_rfc ?? ''),
        issuer_rfc: String(cfdi.issuer_rfc ?? ''),
        issuer_name: String(cfdi.issuer_name ?? ''),
        issuer_tax_regime: String(cfdi.issuer_tax_regime ?? ''),
        conceptos: [],
      } as unknown as Parameters<typeof validarMaterialidad>[0],
      contextoMaterialidad,
      { rfcPropio },
      afectados
    );
    resumen.cfdi_con_materialidad_evaluada++;

    const importeServicios = afectados.reduce((a, c) => a + c.importe, 0);
    for (const h of mat) {
      hallazgosCfdi.push({
        organization_id: organizationId,
        legal_entity_id: legalEntityId,
        cfdi_document_id: cfdiId,
        concepto_id: null,
        regla_codigo: h.regla,
        severidad: h.severidad,
        importe_observado: importeServicios,
        // La materialidad NO genera retención: es un requisito de deducción, no una
        // obligación de retener. Mezclarlo con `estado_retencion` sería confundir dos
        // consecuencias distintas.
        estado_retencion: 'no_aplica',
        importe_exigible: null,
        regla_codigo_exigible: null,
        motivo: h.mensaje,
        fundamento: h.base_legal,
        catalogo_version: null,
        reglas_version: reglasVersion,
        estado: 'abierto',
      });
    }
  }
  // ------------- 6b-bis. TRAZA DE PAGO (REP vs movimiento bancario) ----------
  // MAT-03 pregunta «¿hay pago identificable?». Estas dos reglas separan las DOS
  // fuentes que lo responden, porque tener una sin la otra es un riesgo distinto:
  //
  //   REP sin banco  → el pago existe fiscalmente pero no hay prueba bancaria.
  //   PPD sin REP    → hay factura diferida sin reconocimiento fiscal del cobro.
  const { count: repsEnEntidad } = await sb
    .from('payment_complements')
    .select('id', { count: 'exact', head: true })
    .eq('legal_entity_id', legalEntityId);

  // GUARDA ANTI-RUIDO: si la entidad no tiene NINGÚN complemento importado, la ausencia
  // de REP no prueba que falte el cobro: prueba que no se han importado complementos.
  // Marcar 86 facturas PPD en ese escenario sería ruido, no una señal.
  const hayRepsImportados = (repsEnEntidad ?? 0) > 0;
  const DIAS_PPD_SIN_REP = 60;
  const hoy = new Date();

  for (const cfdi of cfdis) {
    const cfdiId = String(cfdi.id);
    const traza = trazaPagos.get(cfdiId);
    const importe = Number(cfdi.total_amount ?? 0);

    if (traza?.tiene_rep && !traza.tiene_movimiento_bancario) {
      hallazgosCfdi.push({
        organization_id: organizationId,
        legal_entity_id: legalEntityId,
        cfdi_document_id: cfdiId,
        concepto_id: null,
        regla_codigo: 'PAGO-REP-SIN-BANCO',
        severidad: 'advertencia',
        importe_observado: importe,
        estado_retencion: 'no_aplica',
        importe_exigible: null,
        regla_codigo_exigible: null,
        motivo:
          'Existe complemento de pago (REP) que reconoce la exhibición, pero ningún ' +
          'movimiento bancario conciliado que la respalde. Fiscalmente el pago está ' +
          'reconocido; falta la traza bancaria que lo demuestre.',
        fundamento:
          'Art. 27 LISR fracc. III y Art. 29-A CFF — la operación debe poder acreditarse ' +
          'con el medio de pago identificable, no sólo con el comprobante.',
        catalogo_version: null,
        reglas_version: reglasVersion,
        estado: 'abierto',
      });
    }

    const tipo = String(cfdi.cfdi_type ?? '').toUpperCase();
    const metodo = String(cfdi.payment_method ?? '').toUpperCase();
    if (hayRepsImportados && !traza?.tiene_rep && tipo === 'I' && metodo === 'PPD') {
      const emision = new Date(String(cfdi.issue_date ?? ''));
      const dias = Number.isFinite(emision.getTime())
        ? Math.floor((hoy.getTime() - emision.getTime()) / 86_400_000)
        : 0;
      if (dias > DIAS_PPD_SIN_REP) {
        hallazgosCfdi.push({
          organization_id: organizationId,
          legal_entity_id: legalEntityId,
          cfdi_document_id: cfdiId,
          concepto_id: null,
          regla_codigo: 'PAGO-PPD-SIN-REP',
          severidad: 'info',
          importe_observado: importe,
          estado_retencion: 'no_aplica',
          importe_exigible: null,
          regla_codigo_exigible: null,
          motivo:
            `Factura PPD emitida hace ${dias} días sin complemento de pago registrado. ` +
            'Si ya se cobró, falta el REP; si no se ha cobrado, el saldo sigue abierto.',
          fundamento:
            'Art. 29-A CFF y regla del Complemento de Pago del Anexo 20 — los pagos en ' +
            'parcialidades o diferidos se documentan con un CFDI de tipo P.',
          catalogo_version: null,
          reglas_version: reglasVersion,
          estado: 'abierto',
        });
      }
    }
  }

  resumen.hallazgos_materialidad = hallazgosCfdi.length;

  // ------------------- 6c. LISTADO 69-B (Art. 69-B del CFF) -------------------
  // El riesgo más caro del sistema: con un comprobante de un contribuyente en el
  // listado DEFINITIVO no hay deducción ni acreditamiento que valga.
  //
  // Se cruzan únicamente los EMISORES de las facturas RECIBIDAS (las que el cliente
  // deduce o acredita). Las emitidas por él no son su riesgo.
  //
  // `evaluar69B` resuelve por la publicación MÁS RECIENTE: un contribuyente que
  // desvirtuó la presunción o ganó sentencia favorable NO genera hallazgo.
  const estadoLista = await estadoLista69B().catch(() => null);
  const recibidas = [...cfdiPorId.values()].filter(
    (c) => String(c.receiver_rfc ?? '').trim().toUpperCase() === rfcPropio
  );
  const emisores = [
    ...new Set(recibidas.map((c) => String(c.issuer_rfc ?? '').trim().toUpperCase())),
  ].filter(Boolean);
  const riesgo69B = await cargarRiesgo69B(emisores);

  const cfdiConRiesgo69B: string[] = [];
  for (const cfdi of recibidas) {
    const cfdiId = String(cfdi.id);
    const rfcEmisor = String(cfdi.issuer_rfc ?? '').trim().toUpperCase();
    const resultado = riesgo69B.get(rfcEmisor);
    if (!resultado) continue;

    const regla = hallazgoPorSituacion(resultado);
    if (!regla) continue; // desvirtuado / sentencia favorable: sin hallazgo

    cfdiConRiesgo69B.push(cfdiId);
    resumen.cfdi_con_riesgo_69b++;

    const importe = (conceptosPorCfdi.get(cfdiId) ?? []).reduce((a, c) => a + c.importe, 0);
    const frescura = !estadoLista
      ? 'sin fuente de listado configurada'
      : estadoLista.dias_desde_sync === null
        ? 'el listado no registra fecha de sincronización'
        : `listado sincronizado hace ${estadoLista.dias_desde_sync} día(s)` +
          (estadoLista.desactualizada ? ' · DESACTUALIZADO, conviene resincronizar' : '');

    hallazgosCfdi.push({
      organization_id: organizationId,
      legal_entity_id: legalEntityId,
      cfdi_document_id: cfdiId,
      concepto_id: null,
      regla_codigo: regla.regla,
      severidad: regla.severidad,
      importe_observado: importe,
      estado_retencion: 'no_aplica',
      importe_exigible: null,
      regla_codigo_exigible: null,
      motivo:
        `${resultado.explicacion} Emisor ${rfcEmisor}` +
        (resultado.historial[0]?.nombre ? ` (${resultado.historial[0].nombre})` : '') +
        ` · situación vigente: ${resultado.situacionVigente}` +
        (resultado.fechaVigente ? ` desde ${resultado.fechaVigente}` : '') +
        ` · ${frescura}.`,
      fundamento: FUNDAMENTO_69B[regla.regla as keyof typeof FUNDAMENTO_69B],
      catalogo_version: null,
      reglas_version: reglasVersion,
      estado: 'abierto',
    });
  }

  // `is_69b_risk` se persiste: el motor de conciliación lo usa para puntuar y hasta
  // ahora leía `false` por omisión, no por cruce.
  const aMarcar = cfdiConRiesgo69B;
  const aDesmarcar = (cfdis ?? [])
    .filter((c) => Boolean(c.is_69b_risk) && !cfdiConRiesgo69B.includes(String(c.id)))
    .map((c) => String(c.id));
  for (const [lista, valor] of [
    [aMarcar, true],
    [aDesmarcar, false],
  ] as const) {
    for (let i = 0; i < lista.length; i += 150) {
      const lote = lista.slice(i, i + 150);
      const { error } = await sb
        .from('cfdi_documents')
        .update({ is_69b_risk: valor })
        .in('id', lote);
      if (error) throw new Error(`Actualizando is_69b_risk: ${error.message}`);
    }
  }
  // ---------------- 6d. FORMA Y MÉTODO DE PAGO (Anexo 20) -------------------
  // `payment_form` y `payment_method` se guardaban como texto libre. Ahora se valida
  // que existan en el catálogo del SAT y que sean consistentes entre sí: un PUE debe
  // traer forma de pago concreta y un PPD no debe declararla todavía.
  const catalogosPago = await cargarCatalogosPago().catch(() => ({
    formas: new Set<string>(),
    metodos: new Set<string>(),
  }));

  const empujarHallazgoPago = (
    cfdiId: string,
    importe: number,
    h: { regla: string; severidad: 'error' | 'advertencia'; motivo: string; fundamento: string }
  ) => {
    hallazgosCfdi.push({
      organization_id: organizationId,
      legal_entity_id: legalEntityId,
      cfdi_document_id: cfdiId,
      concepto_id: null,
      regla_codigo: h.regla,
      severidad: h.severidad,
      importe_observado: importe,
      estado_retencion: 'no_aplica',
      importe_exigible: null,
      regla_codigo_exigible: null,
      motivo: h.motivo,
      fundamento: h.fundamento,
      catalogo_version: null,
      reglas_version: reglasVersion,
      estado: 'abierto',
    });
  };

  for (const cfdi of cfdis) {
    const cfdiId = String(cfdi.id);
    for (const h of validarMetodoYForma(
      {
        cfdi_type: String(cfdi.cfdi_type ?? ''),
        payment_method: (cfdi.payment_method as string | null) ?? null,
        payment_form: (cfdi.payment_form as string | null) ?? null,
      },
      catalogosPago
    )) {
      empujarHallazgoPago(cfdiId, Number(cfdi.total_amount ?? 0), h);
    }
  }

  // Complementos de pago (REP): el hallazgo se ancla a la FACTURA que el complemento
  // paga, porque es ahí donde el usuario puede actuar.
  const complementosPorCfdi = new Map<string, string[]>();
  for (let i = 0; i < ids.length; i += 150) {
    const lote = ids.slice(i, i + 150);
    const { data: aplicaciones } = await sb
      .from('payment_complement_documents')
      .select('cfdi_document_id, payment_complement_id, partiality_number, imp_saldo_ant, imp_pagado, imp_saldo_insoluto')
      .in('cfdi_document_id', lote);
    for (const a of aplicaciones ?? []) {
      const arr = complementosPorCfdi.get(String(a.cfdi_document_id)) ?? [];
      if (!arr.includes(String(a.payment_complement_id))) arr.push(String(a.payment_complement_id));
      complementosPorCfdi.set(String(a.cfdi_document_id), arr);
    }
  }

  if (complementosPorCfdi.size > 0) {
    const idsComplementos = [
      ...new Set([...complementosPorCfdi.values()].flat()),
    ];
    for (let i = 0; i < idsComplementos.length; i += 150) {
      const lote = idsComplementos.slice(i, i + 150);
      const { data: comps } = await sb
        .from('payment_complements')
        .select('id, payment_form, currency, tipo_cambio')
        .in('id', lote);
      const { data: doctos } = await sb
        .from('payment_complement_documents')
        .select('payment_complement_id, cfdi_document_id, partiality_number, imp_saldo_ant, imp_pagado, imp_saldo_insoluto')
        .in('payment_complement_id', lote);

      for (const comp of comps ?? []) {
        const propios = (doctos ?? []).filter(
          (d) => String(d.payment_complement_id) === String(comp.id)
        );
        const hallazgosComp = validarComplementoPago(
          {
            payment_form: String(comp.payment_form ?? ''),
            currency: String(comp.currency ?? ''),
            tipo_cambio: Number(comp.tipo_cambio ?? 0),
            doctos: propios.map((d) => ({
              num_parcialidad: Number(d.partiality_number),
              imp_saldo_ant: Number(d.imp_saldo_ant),
              imp_pagado: Number(d.imp_pagado),
              imp_saldo_insoluto: Number(d.imp_saldo_insoluto),
            })),
          },
          catalogosPago
        );
        if (hallazgosComp.length === 0) continue;

        // Un complemento puede pagar varias facturas: se anota en cada una.
        for (const docto of propios) {
          for (const h of hallazgosComp) {
            empujarHallazgoPago(
              String(docto.cfdi_document_id),
              Number(docto.imp_pagado ?? 0),
              h
            );
          }
        }
      }
    }
  }

  resumen.hallazgos_materialidad = hallazgosCfdi.length;
  hallazgosCfdi.push(...retencionesConciliadas.porCfdi);

  // ------------------------------------------------- 7. Persistir hallazgos
  // NO se usa upsert con `onConflict`: los índices únicos son PARCIALES
  // (`where concepto_id is not null`), y PostgREST no los infiere para ON CONFLICT
  // («there is no unique or exclusion constraint matching the ON CONFLICT
  // specification» — medido). Se separa explícitamente: se leen los existentes, se
  // actualizan por id y se insertan los nuevos.
  const conConcepto = hallazgos.filter((h) => h.concepto_id);
  const existentes = new Map<string, string>(); // "concepto|regla" -> id
  const idsConceptosConHallazgo = [...new Set(conConcepto.map((h) => h.concepto_id))];
  for (let i = 0; i < idsConceptosConHallazgo.length; i += 150) {
    const lote = idsConceptosConHallazgo.slice(i, i + 150);
    const { data } = await sb
      .from('cfdi_hallazgos')
      .select('id, concepto_id, regla_codigo')
      .in('concepto_id', lote);
    for (const f of data ?? []) {
      existentes.set(`${f.concepto_id}|${f.regla_codigo}`, String(f.id));
    }
  }

  for (const h of conConcepto) {
    const previo = existentes.get(`${h.concepto_id}|${h.regla_codigo}`);
    if (previo) {
      const { error } = await sb
        .from('cfdi_hallazgos')
        .update({
          severidad: h.severidad,
          importe_observado: h.importe_observado,
          estado_retencion: h.estado_retencion,
          importe_exigible: h.importe_exigible,
          regla_codigo_exigible: h.regla_codigo_exigible,
          motivo: h.motivo,
          fundamento: h.fundamento,
          catalogo_version: h.catalogo_version,
          reglas_version: h.reglas_version,
          // Si estaba cerrado y vuelve a aplicar, se reabre.
          estado: 'abierto',
          actualizado_en: ahora,
        })
        .eq('id', previo);
      if (error) throw new Error(`Actualizando hallazgo: ${error.message}`);
      resumen.hallazgos_actualizados++;
    } else {
      const { error } = await sb.from('cfdi_hallazgos').insert(h);
      if (error) throw new Error(`Insertando hallazgo: ${error.message}`);
      resumen.hallazgos_generados++;
    }
  }

  // --- Hallazgos de MATERIALIDAD (nivel CFDI, `concepto_id` NULL) --------------
  // Mismo patrón: los índices parciales no se infieren en ON CONFLICT, así que se leen
  // los existentes y se decide insert/update.
  const existentesCfdi = new Map<string, string>(); // "cfdi|regla" -> id
  const idsCfdiConMat = [...new Set(hallazgosCfdi.map((h) => h.cfdi_document_id))];
  for (let i = 0; i < idsCfdiConMat.length; i += 150) {
    const lote = idsCfdiConMat.slice(i, i + 150);
    const { data } = await sb
      .from('cfdi_hallazgos')
      .select('id, cfdi_document_id, regla_codigo')
      .in('cfdi_document_id', lote)
      .is('concepto_id', null);
    for (const f of data ?? []) {
      existentesCfdi.set(`${f.cfdi_document_id}|${f.regla_codigo}`, String(f.id));
    }
  }

  for (const h of hallazgosCfdi) {
    const previo = existentesCfdi.get(`${h.cfdi_document_id}|${h.regla_codigo}`);
    if (previo) {
      const { error } = await sb
        .from('cfdi_hallazgos')
        .update({
          severidad: h.severidad,
          importe_observado: h.importe_observado,
          estado_retencion: h.estado_retencion,
          importe_exigible: h.importe_exigible,
          regla_codigo_exigible: h.regla_codigo_exigible,
          motivo: h.motivo,
          fundamento: h.fundamento,
          reglas_version: h.reglas_version,
          estado: 'abierto',
          actualizado_en: ahora,
        })
        .eq('id', previo);
      if (error) throw new Error(`Actualizando hallazgo de materialidad: ${error.message}`);
      resumen.hallazgos_actualizados++;
    } else {
      const { error } = await sb.from('cfdi_hallazgos').insert(h);
      if (error) throw new Error(`Insertando hallazgo de materialidad: ${error.message}`);
      resumen.hallazgos_generados++;
    }
  }

  // ------------------------------- 8. Cerrar hallazgos que ya no aplican
  // Si un concepto dejó de ser servicio (o cambió su regla), sus hallazgos abiertos
  // se CIERRAN, nunca se borran.
  const vigentes = new Set(hallazgos.map((h) => `${h.concepto_id}|${h.regla_codigo}`));
  const idsConceptos = conceptos.map((c) => c.id);
  for (let i = 0; i < idsConceptos.length; i += 150) {
    const lote = idsConceptos.slice(i, i + 150);
    const { data: abiertos } = await sb
      .from('cfdi_hallazgos')
      .select('id, concepto_id, regla_codigo')
      .eq('estado', 'abierto')
      .in('concepto_id', lote);
    const aCerrar = (abiertos ?? []).filter(
      (h) => !vigentes.has(`${h.concepto_id}|${h.regla_codigo}`)
    );
    for (const h of aCerrar) {
      const { error } = await sb
        .from('cfdi_hallazgos')
        .update({
          estado: 'cerrado',
          nota_cierre: 'Ya no aplica: la clasificación o la regla cambiaron en esta evaluación.',
          // Al cerrar se retira el importe exigible: un hallazgo cerrado NO puede
          // seguir afirmando una obligación. `importe_observado` se conserva intacto,
          // porque es la trazabilidad de lo que el motor detectó en su momento.
          //
          // Sin esto, al reclasificar un servicio como bien el hallazgo quedaba
          // «cerrado» pero con `importe_exigible = 2298.85`, es decir, cerrado y
          // cobrando a la vez. Medido por test:hallazgos.
          importe_exigible: null,
          regla_codigo_exigible: null,
          actualizado_en: ahora,
        })
        .eq('id', h.id);
      if (!error) resumen.hallazgos_cerrados++;
    }
  }

  // --- Cerrar MAT-* que ya no aplican (nivel CFDI) ----------------------------
  // Los hallazgos de materialidad tienen `concepto_id` NULL, así que el bucle anterior
  // NO los alcanza. Si se captura evidencia suficiente, MAT-01 debe cerrarse solo.
  const vigentesCfdi = new Set(
    hallazgosCfdi.map((h) => `${h.cfdi_document_id}|${h.regla_codigo}`)
  );
  for (let i = 0; i < ids.length; i += 150) {
    const lote = ids.slice(i, i + 150);
    const { data: abiertosCfdi } = await sb
      .from('cfdi_hallazgos')
      .select('id, cfdi_document_id, regla_codigo')
      .eq('estado', 'abierto')
      .is('concepto_id', null)
      // SIN filtro por regla: cualquier hallazgo de nivel CFDI (MAT-*, 69B-*, y los que
      // vengan) que no se reemita en esta corrida debe cerrarse. Filtrar por 'MAT-%'
      // dejaba los 69B abiertos para siempre.
      .in('cfdi_document_id', lote);
    const aCerrar = (abiertosCfdi ?? []).filter(
      (h) => !vigentesCfdi.has(`${h.cfdi_document_id}|${h.regla_codigo}`)
    );
    for (const h of aCerrar) {
      const { error } = await sb
        .from('cfdi_hallazgos')
        .update({
          estado: 'cerrado',
          nota_cierre:
            'Ya no aplica: se capturó evidencia suficiente o se identificó el pago en esta evaluación.',
          importe_exigible: null,
          regla_codigo_exigible: null,
          actualizado_en: ahora,
        })
        .eq('id', h.id);
      if (!error) resumen.hallazgos_cerrados++;
    }
  }

  return resumen;
}
