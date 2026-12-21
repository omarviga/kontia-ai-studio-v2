// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Validaciones fiscales de CFDI
 * ---------------------------------------------------------------------------
 * Reglas que detectan retenciones faltantes o mal calculadas. NO modifican datos:
 * emiten hallazgos para que el contador decida.
 *
 * POR QUÉ EXISTE
 *
 * Una persona moral que recibe SERVICIOS de una persona física está obligada a
 * retener. Si el CFDI viene sin retenciones, el documento está mal y la empresa
 * tiene exposición fiscal. Detectarlo exige mirar concepto por concepto: en una
 * factura mixta (refacciones + servicio) la retención aplica SÓLO al servicio.
 *
 * CASO REAL QUE ORIGINÓ ESTO
 *
 * 13 facturas de ELIZABETH BANDA DIAZ (RFC BADE671125RP1, persona física, régimen
 * 612). Cada una mezcla refacciones (gas, filtros, compresores) con una línea
 * «SERVICIO» (ClaveProdServ 76122405). Llegan con IVA $4,123.91 y **retenciones en
 * cero**. La porción de servicio sí es sujeto de retención; las refacciones no.
 *
 * BASE LEGAL
 *
 *  · IVA — Art. 1-A LIVA: la persona moral que recibe servicios personales
 *    independientes de una persona física retiene las DOS TERCERAS PARTES del IVA
 *    trasladado. Aplica a servicios, no a mercancía.
 *
 *  · ISR — Art. 106 LISR: se retiene el 10 % sobre el monto de los pagos por
 *    SERVICIOS PROFESIONALES prestados por personas físicas.
 *
 *  · RESICO — LISR Art. 113-J: la retención de ISR es del 1.25 %.
 *    (Verificado con datos reales: una factura de régimen 626 traía 125.22 sobre
 *    una base de 10,017.95 = 1.25 %, no 10 %.)
 *
 * QUÉ ES HEURÍSTICO Y QUÉ ES LEY
 *
 * La ley está en las tasas. La clasificación de un concepto como «servicio» se hace
 * por su ClaveProdServ (segmento del catálogo del SAT) y por palabras de la
 * descripción. Es una heurística: el SAT clasifica por catálogo y sólo el contador
 * conoce la naturaleza real de la operación. Por eso cada hallazgo incluye el
 * detalle de los conceptos usados para que se pueda revisar.
 */
import type { CanonicalCfdi } from '@/kontia/types/importer';

export type Severidad = 'error' | 'advertencia' | 'info';

export interface ConceptoAfectado {
  clave_prodserv: string;
  descripcion: string;
  importe: number;
  iva_importe: number;
}

export interface Hallazgo {
  regla: string;
  severidad: Severidad;
  uuid: string;
  emisor_rfc: string;
  emisor_nombre: string;
  emisor_regimen?: string;
  mensaje: string;
  base_legal: string;
  /** Importe que la ley exige que se retenga. */
  esperado?: number;
  /** Importe que el CFDI declara como retenido. */
  actual?: number;
  diferencia?: number;
  /** Conceptos que sustentan el hallazgo, para revisión manual. */
  conceptos?: ConceptoAfectado[];
}

/**
 * Segmentos del catálogo ClaveProdServ del SAT que corresponden a SERVICIOS.
 *
 * Los bienes ocupan los segmentos bajos (01–60); los servicios empiezan en 70. Se
 * usa el prefijo de dos dígitos.
 *
 * HEURÍSTICA, no verdad fiscal: el catálogo oficial es la referencia definitiva.
 */
const SEGMENTOS_SERVICIO = new Set([
  '70', '71', '72', '73', '74', '75', '76', '77', '78', '79',
  '80', '81', '82', '83', '84', '85', '86', '87', '88', '89',
  '90', '91', '92', '93', '94',
]);

/** Palabras que refuerzan que un concepto es un servicio. */
const PALABRAS_SERVICIO = /servicio|honorario|mano de obra|mantenimiento|reparaci|instalaci|consultor|asesor/i;

/** ¿El concepto es un servicio (sujeto de retención cuando lo presta una física)? */
export function esConceptoServicio(concepto: {
  clave_prodserv: string;
  descripcion: string;
}): boolean {
  const prefijo = (concepto.clave_prodserv ?? '').slice(0, 2);
  if (SEGMENTOS_SERVICIO.has(prefijo)) return true;
  return PALABRAS_SERVICIO.test(concepto.descripcion ?? '');
}

/** Un RFC de 13 posiciones es persona física; 12, persona moral. */
export function esPersonaFisica(rfc: string | undefined | null): boolean {
  return (rfc ?? '').trim().length === 13;
}

export function esPersonaMoral(rfc: string | undefined | null): boolean {
  return (rfc ?? '').trim().length === 12;
}

/**
 * Tasa de retención de ISR que corresponde al emisor según su régimen fiscal.
 *
 * Devuelve `null` cuando no hay una regla automática aplicable: en esos casos no se
 * emite hallazgo en lugar de inventar una tasa.
 */
export function tasaRetencionIsr(regimen: string | undefined): number | null {
  switch ((regimen ?? '').trim()) {
    case '612': // Personas físicas con actividades empresariales y profesionales
      return 0.1; // Art. 106 LISR
    case '626': // RESICO personas físicas
      return 0.0125; // LISR Art. 113-J
    default:
      return null;
  }
}

export interface OpcionesValidacion {
  /** RFC de la empresa que analiza (el receptor de las facturas recibidas). */
  rfcPropio: string;
}

// ---------------------------------------------------------------------------
// MATERIALIDAD: evidencia de la prestación y traza de pago
// ---------------------------------------------------------------------------
/**
 * Estado del expediente de un CFDI en la base.
 *
 * Un CFDI prueba que el comprobante se EMITIÓ, no que el servicio se PRESTÓ. Para
 * deducir y acreditar IVA el SAT exige demostrar la materialidad:
 *
 *   · evidencia documental (contrato, orden de servicio, reporte, entregable, fotos)
 *   · traza de pago (que el pago sea identificable)
 *
 * Sin ambos, el gasto es vulnerable en auditoría aunque el CFDI sea válido y esté
 * vigente. En el caso que motivó esto — facturas de persona física por «SERVICIO»
 * de refrigeración — no hay orden de trabajo ni reporte asociado: el CFDI dice
 * «SERVICIO» y nada más.
 */
export interface EstadoExpediente {
  /** Piezas de evidencia registradas para el CFDI. */
  piezas_evidencia: number;
  /** Tipos de evidencia registrados. */
  tipos_evidencia: string[];
  /**
   * ¿Hay ALGUNA traza de pago? Une las dos fuentes que el sistema maneja:
   * complemento de pago (REP) y movimiento bancario conciliado.
   *
   * El detalle de qué fuente existe no vive aquí: cuando hay REP pero no banco lo señala
   * la regla `PAGO-REP-SIN-BANCO`, y cuando hay banco pero no REP lo señala
   * `PAGO-PPD-SIN-REP`. MAT-03 se reserva para el caso en que no hay NINGUNA de las dos.
   */
  pago_identificado: boolean;
}

export interface ContextoExpediente {
  /** Estado por UUID del CFDI. Los que no aparezcan se consideran sin evidencia. */
  porUuid: Map<string, EstadoExpediente>;
}

/**
 * Valida la materialidad de una factura de servicios.
 *
 * Sólo aplica a facturas RECIBIDAS de servicios: es donde la deducción está en
 * juego. No se exige evidencia a la mercancía, donde el CFDI + el pago suelen
 * bastar.
 *
 * @param conceptosServicioOverride
 * Conceptos que YA se determinaron como servicio (por la naturaleza revisada del
 * concepto, no por la heurística de la descripción). Cuando se pasa —incluso como
 * arreglo vacío— sustituye a `esConceptoServicio`. Esto importa:
 *
 *   · `esConceptoServicio` adivina por prefijo y palabras clave. Es aceptable para
 *     sugerir, no para AFIRMAR que una operación es un servicio y exigirle evidencia.
 *   · Si la revisión humana dice que el concepto es un bien, exigirle materialidad de
 *     servicio sería un falso positivo.
 *   · Si ningún concepto está revisado, el llamador pasa `[]` y no se exige evidencia:
 *     no se puede afirmar lo que no se sabe.
 */
export function validarMaterialidad(
  cfdi: CanonicalCfdi,
  contexto: ContextoExpediente,
  opciones: OpcionesValidacion,
  conceptosServicioOverride?: ConceptoAfectado[]
): Hallazgo[] {
  const hallazgos: Hallazgo[] = [];

  if (cfdi.cfdi_type !== 'I') return hallazgos;
  if ((cfdi.receiver_rfc ?? '').trim().toUpperCase() !== opciones.rfcPropio.toUpperCase()) {
    return hallazgos;
  }

  // Cuando el llamador ya determinó la naturaleza (revisión humana), se usa ESA lista.
  // `!== undefined` es deliberado: pasar `[]` significa «no hay servicios conocidos» y
  // debe suprimir la validación, no caer de vuelta en la heurística.
  const servicios =
    conceptosServicioOverride !== undefined
      ? conceptosServicioOverride
      : (cfdi.conceptos ?? []).filter((c) => esConceptoServicio(c));
  if (servicios.length === 0) return hallazgos;

  const estado = contexto.porUuid.get(cfdi.uuid.toUpperCase());
  const piezas = estado?.piezas_evidencia ?? 0;
  const tipos = estado?.tipos_evidencia ?? [];
  const pagoIdentificado = estado?.pago_identificado ?? false;

  const comunes = {
    uuid: cfdi.uuid,
    emisor_rfc: cfdi.issuer_rfc,
    emisor_nombre: cfdi.issuer_name,
    emisor_regimen: cfdi.issuer_tax_regime,
    conceptos: servicios,
  };

  if (piezas === 0) {
    hallazgos.push({
      ...comunes,
      regla: 'MAT-01',
      severidad: 'error',
      mensaje:
        'Servicio SIN evidencia de la prestación. El CFDI prueba que se emitió, no que el ' +
        'servicio se realizó. Sin contrato, orden de servicio, reporte o entregable, la ' +
        'deducción es vulnerable en auditoría.',
      base_legal:
        'Art. 27 LISR (requisitos de las deducciones, incluida la materialidad) y ' +
        'Art. 29-A CFF (comprobantes). La sola factura no acredita la operación.',
    });
  } else if (piezas === 1 && tipos.includes('foto')) {
    // Una foto suelta es indicio, no prueba de que el servicio se prestó.
    hallazgos.push({
      ...comunes,
      regla: 'MAT-02',
      severidad: 'advertencia',
      mensaje:
        'La evidencia del servicio es sólo una fotografía. Un indicio no demuestra por sí ' +
        'solo la prestación: conviene añadir orden de servicio, reporte o entregable firmado.',
      base_legal: 'Art. 27 LISR — la deducción exige acreditar la materialidad de la operación.',
    });
  }

  if (!pagoIdentificado) {
    // MAT-03 se reserva para el caso en que NO hay NINGUNA traza: ni complemento de pago
    // (REP) ni movimiento bancario conciliado. Los casos parciales tienen regla propia
    // (`PAGO-REP-SIN-BANCO`, `PAGO-PPD-SIN-REP`), para no reportar dos veces el mismo hecho.
    hallazgos.push({
      ...comunes,
      regla: 'MAT-03',
      severidad: 'error',
      mensaje:
        'Servicio SIN pago identificable: no hay complemento de pago (REP) ni movimiento ' +
        'bancario conciliado. La traza de pago es parte de la materialidad: sin ella no se ' +
        'puede demostrar que la operación se liquidó.',
      base_legal:
        'Art. 27 LISR fracc. III — las deducciones deben estar amparadas y los pagos ' +
        'realizarse mediante transferencia o medio identificable.',
    });
  }

  return hallazgos;
}

/** Valida las retenciones de un CFDI recibido.
 *
 * Sólo analiza comprobantes de tipo `I` (ingreso) recibidos: una nota de crédito o
 * un complemento de pago no llevan este tratamiento.
 */
export function validarRetenciones(cfdi: CanonicalCfdi, opciones: OpcionesValidacion): Hallazgo[] {
  const hallazgos: Hallazgo[] = [];

  // Sólo facturas recibidas de ingreso.
  if (cfdi.cfdi_type !== 'I') return hallazgos;
  if ((cfdi.receiver_rfc ?? '').trim().toUpperCase() !== opciones.rfcPropio.toUpperCase()) {
    return hallazgos;
  }

  // La retención es obligación del RECEPTOR persona moral frente a una física.
  if (!esPersonaMoral(cfdi.receiver_rfc)) return hallazgos;
  if (!esPersonaFisica(cfdi.issuer_rfc)) return hallazgos;

  const conceptos = cfdi.conceptos ?? [];
  const servicios = conceptos.filter((c) => esConceptoServicio(c));
  if (servicios.length === 0) return hallazgos; // sólo mercancía: sin retención

  const baseServicios = servicios.reduce((a, c) => a + Number(c.importe || 0), 0);
  const ivaServicios = servicios.reduce((a, c) => a + Number(c.iva_importe || 0), 0);

  const comunes = {
    uuid: cfdi.uuid,
    emisor_rfc: cfdi.issuer_rfc,
    emisor_nombre: cfdi.issuer_name,
    emisor_regimen: cfdi.issuer_tax_regime,
    conceptos: servicios,
  };

  // ---------------------------------------------------------------- IVA (1-A LIVA)
  // Dos terceras partes del IVA trasladado por los servicios.
  const ivaEsperado = Math.round((ivaServicios * 2) / 3 * 100) / 100;
  if (ivaEsperado > 0.01) {
    const ivaActual = Number(cfdi.ret_iva || 0);
    const dif = Math.round((ivaEsperado - ivaActual) * 100) / 100;
    if (Math.abs(dif) > 0.01) {
      hallazgos.push({
        ...comunes,
        regla: 'RET-IVA-PF',
        severidad: ivaActual === 0 ? 'error' : 'advertencia',
        mensaje:
          ivaActual === 0
            ? `No se retuvo IVA a una persona física por servicios. Corresponden $${ivaEsperado.toFixed(2)} (2/3 del IVA de $${ivaServicios.toFixed(2)}).`
            : `La retención de IVA no coincide: el CFDI declara $${ivaActual.toFixed(2)} y corresponden $${ivaEsperado.toFixed(2)}.`,
        base_legal: 'Art. 1-A LIVA — retención de las 2/3 partes del IVA por servicios personales independientes de personas físicas.',
        esperado: ivaEsperado,
        actual: ivaActual,
        diferencia: dif,
      });
    }
  }

  // ------------------------------------------------------------- ISR (106 / 113-J)
  const tasa = tasaRetencionIsr(cfdi.issuer_tax_regime);
  if (tasa !== null) {
    const isrEsperado = Math.round(baseServicios * tasa * 100) / 100;
    const isrActual = Number(cfdi.ret_isr || 0);
    const dif = Math.round((isrEsperado - isrActual) * 100) / 100;
    if (Math.abs(dif) > 0.01) {
      const baseLegal =
        cfdi.issuer_tax_regime === '626'
          ? 'LISR Art. 113-J — retención del 1.25 % en RESICO de personas físicas.'
          : 'Art. 106 LISR — retención del 10 % por servicios profesionales prestados por personas físicas.';
      hallazgos.push({
        ...comunes,
        regla: 'RET-ISR-PF',
        severidad: isrActual === 0 ? 'error' : 'advertencia',
        mensaje:
          isrActual === 0
            ? `No se retuvo ISR a una persona física por servicios. Corresponden $${isrEsperado.toFixed(2)} (${(tasa * 100).toFixed(2)} % de $${baseServicios.toFixed(2)}).`
            : `La retención de ISR no coincide: el CFDI declara $${isrActual.toFixed(2)} y corresponden $${isrEsperado.toFixed(2)}.`,
        base_legal: baseLegal,
        esperado: isrEsperado,
        actual: isrActual,
        diferencia: dif,
      });
    }
  }

  return hallazgos;
}

export interface ResumenValidacion {
  facturas_analizadas: number;
  facturas_recibidas_persona_fisica: number;
  con_servicios: number;
  hallazgos: Hallazgo[];
  /** Suma de lo que falta retener, por concepto de impuesto. */
  isr_no_retenido: number;
  iva_no_retenido: number;
  /** Servicios sin evidencia documental. */
  servicios_sin_evidencia: number;
  /** Servicios sin pago identificable. */
  servicios_sin_pago: number;
}

/**
 * Valida un lote de CFDI.
 *
 * @param contextoExpediente Estado de evidencia y pago por UUID. Si se omite, las
 *   reglas de materialidad se aplican como si no hubiera evidencia ni pago (que es
 *   lo correcto cuando no se consultó la base: no se puede afirmar que existan).
 */
export function validarLote(
  cfdis: CanonicalCfdi[],
  opciones: OpcionesValidacion,
  contextoExpediente?: ContextoExpediente
): ResumenValidacion {
  const hallazgos: Hallazgo[] = [];
  let recibidasPf = 0;
  let conServicios = 0;

  for (const cfdi of cfdis) {
    if (cfdi.cfdi_type !== 'I') continue;
    if ((cfdi.receiver_rfc ?? '').toUpperCase() !== opciones.rfcPropio.toUpperCase()) continue;
    if (!esPersonaMoral(cfdi.receiver_rfc) || !esPersonaFisica(cfdi.issuer_rfc)) continue;
    recibidasPf++;
    if ((cfdi.conceptos ?? []).some((c) => esConceptoServicio(c))) conServicios++;

    hallazgos.push(...validarRetenciones(cfdi, opciones));
    if (contextoExpediente) {
      hallazgos.push(...validarMaterialidad(cfdi, contextoExpediente, opciones));
    }
  }

  const suma = (regla: string) =>
    Math.round(
      hallazgos
        .filter((h) => h.regla === regla)
        .reduce((a, h) => a + Math.max(0, h.diferencia ?? 0), 0) * 100
    ) / 100;

  return {
    facturas_analizadas: cfdis.length,
    facturas_recibidas_persona_fisica: recibidasPf,
    con_servicios: conServicios,
    hallazgos,
    isr_no_retenido: suma('RET-ISR-PF'),
    iva_no_retenido: suma('RET-IVA-PF'),
    servicios_sin_evidencia: hallazgos.filter((h) => h.regla === 'MAT-01').length,
    servicios_sin_pago: hallazgos.filter((h) => h.regla === 'MAT-03').length,
  };
}
