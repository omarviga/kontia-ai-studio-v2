// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Evaluación de corrección documental (Fase 5)
 * ---------------------------------------------------------------------------
 * Cierra el flujo: concepto → hallazgo → revisión → **qué hacer y por qué**.
 *
 * LA VIABILIDAD NO SE DEDUCE DEL EJERCICIO FISCAL
 *
 * Una factura de un ejercicio anterior puede ser corregible y una del ejercicio en
 * curso puede no serlo. La viabilidad depende de hechos verificables:
 *
 *   · fecha del CFDI
 *   · estado en el SAT (vigente / cancelado)
 *   · si la declaración del ejercicio ya se presentó
 *   · el plazo de cancelación aplicable
 *
 * El punto de partida es siempre `requiere_validacion`. Sólo una evaluación con hechos
 * documentados lo convierte en otra cosa. Si falta un hecho, no se adivina: se queda
 * en `requiere_validacion`.
 *
 * APPEND-ONLY
 *
 * Cada evaluación es una fila. La vigente es la más reciente. No se actualiza ni se
 * borra: reevaluar AÑADE. Un dictamen fiscal que se puede reescribir no es un dictamen.
 *
 * LO QUE ESTE SERVICIO NO HACE
 *
 * No cancela CFDI, no modifica el XML y no sustituye el criterio de un especialista.
 * Registra una evaluación y su fundamento.
 */
import { getSupabase } from '@/kontia/lib/supabase';
import { generarUuid } from '@/kontia/lib/uuid';
import type { AccionSugerida, ViabilidadCorreccion } from './clasificacionFiscal';
import { registrarDecisionAudit } from './auditDecision';

// ---------------------------------------------------------------------------
// Hechos y cálculo
// ---------------------------------------------------------------------------
export interface HechosCorreccion {
  /** Fecha del comprobante (YYYY-MM-DD). */
  fecha_cfdi: string;
  estado_sat: 'vigente' | 'cancelado' | 'desconocido';
  /** ¿La declaración del ejercicio ya se presentó? `null` = no se sabe. */
  declaracion_presentada: boolean | null;
  /** Fecha límite de cancelación aplicable. `null` = no determinada. */
  plazo_cancelacion_sat: string | null;
  /** Total del comprobante. Decide si la cancelación requiere al receptor. */
  total_cfdi: number;
  /**
   * ¿La cancelación requiere aceptación del receptor?
   * Si se omite se calcula con la regla documentada (total > $1,000 MXN).
   */
  requiere_aceptacion_receptor?: boolean;
}

export interface EvaluacionViabilidad {
  viabilidad: ViabilidadCorreccion;
  /** Por qué se llegó a esa viabilidad. Se guarda: es el fundamento del dictamen. */
  motivo: string;
}

/**
 * Umbral del que depende la aceptación del receptor al cancelar.
 *
 * Base: Art. 29-A del CFF y las reglas de cancelación vigentes — cuando el comprobante
 * ampara operaciones y su total EXCEDE $1,000.00 MXN, el receptor debe aceptar la
 * cancelación. Por debajo no se requiere aceptación.
 *
 * El umbral se deja como constante NOMBRADA, no incrustada, para poder actualizarla
 * sin tocar la lógica.
 */
export const UMBRAL_ACEPTACION_RECEPTOR = 1000;

/** ¿Se requiere aceptación del receptor para cancelar? */
export function requiereAceptacionReceptor(
  hechos: Pick<HechosCorreccion, 'total_cfdi' | 'requiere_aceptacion_receptor'>
): boolean {
  if (typeof hechos.requiere_aceptacion_receptor === 'boolean') {
    return hechos.requiere_aceptacion_receptor;
  }
  return Number(hechos.total_cfdi ?? 0) > UMBRAL_ACEPTACION_RECEPTOR;
}

/**
 * Calcula la viabilidad de corregir el comprobante.
 *
 * Función PURA: mismos hechos, mismo resultado. Es lo que la hace verificable.
 *
 * Orden de decisión:
 *   1. CFDI cancelado        → no_procede  (ya no hay nada que corregir)
 *   2. Acción ≠ corrección   → no_procede  (la retención se regulariza, no se cancela)
 *   3. Hechos incompletos    → requiere_validacion (no se adivina)
 *   4. Dentro de plazo y sin declaración → viable / requiere_receptor
 *   5. Fuera de plazo o declaración presentada → documentada
 */
export function evaluarViabilidadCorreccion(
  accion: AccionSugerida,
  hechos: HechosCorreccion,
  fechaEvaluacion: string
): EvaluacionViabilidad {
  if (hechos.estado_sat === 'cancelado') {
    return {
      viabilidad: 'no_procede',
      motivo:
        'El CFDI ya está cancelado en el SAT: no hay comprobante que corregir. ' +
        'Si existió retención, se evaluará como regularización, no como reemisión.',
    };
  }

  if (accion !== 'correccion_documental') {
    return {
      viabilidad: 'no_procede',
      motivo:
        `La acción sugerida es «${accion}», no una corrección documental. La retención ` +
        'se regulariza por entero, no cancelando el comprobante.',
    };
  }

  // Hechos incompletos: el punto de partida honesto. No se deduce del año.
  if (hechos.declaracion_presentada === null || hechos.estado_sat === 'desconocido') {
    return {
      viabilidad: 'requiere_validacion',
      motivo:
        'Faltan hechos para dictaminar (estado en el SAT o presentación de la ' +
        'declaración). No se deduce la viabilidad del ejercicio fiscal.',
    };
  }

  const dentroPlazo =
    hechos.plazo_cancelacion_sat !== null &&
    fechaEvaluacion.slice(0, 10) <= hechos.plazo_cancelacion_sat;

  if (!hechos.declaracion_presentada && dentroPlazo) {
    if (requiereAceptacionReceptor(hechos)) {
      return {
        viabilidad: 'requiere_receptor',
        motivo:
          `El comprobante (${hechos.total_cfdi.toFixed(2)}) excede el umbral de ` +
          `$${UMBRAL_ACEPTACION_RECEPTOR.toFixed(2)}: la cancelación requiere la ` +
          'aceptación del receptor antes de reemitir.',
      };
    }
    return {
      viabilidad: 'viable',
      motivo:
        `Dentro del plazo de cancelación (${hechos.plazo_cancelacion_sat}) y con la ` +
        'declaración sin presentar: procede cancelar y reemitir con la clave correcta.',
    };
  }

  if (hechos.declaracion_presentada || !dentroPlazo) {
    return {
      viabilidad: 'documentada',
      motivo: hechos.declaracion_presentada
        ? 'La declaración del ejercicio ya se presentó: se documenta el motivo y se ' +
          'evalúa la regularización que corresponda, en lugar de reemitir.'
        : 'El plazo de cancelación ya venció: se documenta el motivo y se evalúa la ' +
          'regularización que corresponda, en lugar de reemitir.',
    };
  }

  return {
    viabilidad: 'requiere_validacion',
    motivo: 'No se pudo determinar la viabilidad con los hechos disponibles.',
  };
}

// ---------------------------------------------------------------------------
// Persistencia
// ---------------------------------------------------------------------------
export interface EntradaEvaluacion {
  cfdiId: string;
  hechos: Omit<HechosCorreccion, 'fecha_cfdi' | 'total_cfdi'> &
    Partial<Pick<HechosCorreccion, 'fecha_cfdi' | 'total_cfdi'>>;
  justificacion: string;
  hallazgoId?: string | null;
  /** Sólo si el especialista se aparta de la viabilidad calculada: se exige motivo. */
  viabilidadManual?: ViabilidadCorreccion | null;
}

export interface ResultadoEvaluacion {
  evaluacion_id: string;
  accion_sugerida: AccionSugerida;
  viabilidad_correccion: ViabilidadCorreccion;
  motivo: string;
  justificacion: string;
  fecha_cfdi: string;
  total_cfdi: number;
}

/** Acción más exigente entre los conceptos del CFDI. */
function accionPredominante(acciones: AccionSugerida[]): AccionSugerida {
  const prioridad: Record<AccionSugerida, number> = {
    correccion_documental: 3,
    regularizacion_retencion: 2,
    revision: 1,
    sin_accion: 0,
  };
  return acciones.reduce<AccionSugerida>(
    (mayor, a) => (prioridad[a] > prioridad[mayor] ? a : mayor),
    'sin_accion'
  );
}

/**
 * Registra una evaluación de corrección documental para UN CFDI.
 *
 * Delega en `registrarEvaluacionCorreccionGrupo` con un solo comprobante: así toda
 * evaluación tiene `grupo_correccion_id` y hay un único camino de escritura. Un caso
 * de un comprobante es un grupo de uno.
 */
export async function registrarEvaluacionCorreccion(
  entrada: EntradaEvaluacion
): Promise<ResultadoEvaluacion> {
  const grupo = await registrarEvaluacionCorreccionGrupo({
    cfdiIds: [entrada.cfdiId],
    hechos: entrada.hechos,
    justificacion: entrada.justificacion,
    hallazgoId: entrada.hallazgoId,
    viabilidadManual: entrada.viabilidadManual,
  });
  return {
    evaluacion_id: grupo.evaluacion_ids[0],
    accion_sugerida: grupo.accion_sugerida,
    viabilidad_correccion: grupo.viabilidad_correccion,
    motivo: grupo.motivo,
    justificacion: entrada.justificacion.trim(),
    fecha_cfdi: grupo.fecha_cfdi,
    total_cfdi: grupo.total_cfdi,
  };
}

/** Comprobante candidato a corregirse junto con otro. */
export interface RelacionadoDetectado {
  cfdi_document_id: string;
  uuid: string;
  cfdi_type: string;
  fecha: string;
  total: number;
  issuer_rfc: string;
  issuer_name: string;
  clave_prodserv: string | null;
  descripcion_cfdi: string | null;
  /** Por qué se propone como relacionado. El usuario decide si lo incluye. */
  motivo: string;
}

/**
 * Detecta comprobantes relacionados con los indicados.
 *
 * CRITERIO (documentado, no un grafo): mismo emisor, mismo día, mismo importe **y la
 * MISMA CLAVE declarada**. Es el patrón del flujo de anticipos — `I Anticipo` +
 * `E Aplicación` por el mismo monto, fecha y clave — que debe corregirse junto porque
 * el egreso cancela al ingreso.
 *
 * POR QUÉ SE EXIGE LA MISMA CLAVE
 *
 * En el caso real de POWER MOTO, el mismo día y por el mismo importe de $249,137.93
 * hay TRES comprobantes:
 *
 *   11:26  I  84111506 «Servicios de facturación»  Anticipo     <- hay que corregir
 *   13:03  E  84111506 «Servicios de facturación»  Aplicación   <- hay que corregir
 *   13:03  I  25101801 «Motocicletas»              VEHÍCULO     <- está BIEN
 *
 * Por emisor/día/importe los tres coinciden. Sin exigir la clave se sugeriría incluir
 * en la corrección un comprobante correctamente clasificado. Exigirla deja fuera la
 * moto y conserva el par anticipo/aplicación, que es el que comparte el problema.
 *
 * Es una SUGERENCIA: devuelve candidatos para que el usuario marque cuáles incluye.
 */
export async function detectarRelacionados(cfdiIds: string[]): Promise<RelacionadoDetectado[]> {
  if (cfdiIds.length === 0) return [];
  const sb = getSupabase();
  const { data: bases, error } = await sb
    .from('cfdi_documents')
    .select('id, legal_entity_id, issuer_rfc, issuer_name, issue_date, total_amount')
    .in('id', cfdiIds);
  if (error) throw new Error(`Leyendo comprobantes base: ${error.message}`);

  const yaIncluidos = new Set(cfdiIds);
  const encontrados = new Map<string, RelacionadoDetectado>();

  const conceptosDe = async (cfdiId: string) => {
    const { data } = await sb
      .from('cfdi_conceptos')
      .select('clave_prodserv, descripcion_cfdi')
      .eq('cfdi_document_id', cfdiId)
      .limit(1);
    return {
      clave: data?.[0]?.clave_prodserv ? String(data[0].clave_prodserv) : null,
      descripcion: data?.[0]?.descripcion_cfdi ? String(data[0].descripcion_cfdi) : null,
    };
  };

  for (const base of bases ?? []) {
    const total = Number(base.total_amount ?? 0);
    const fechaBase = String(base.issue_date ?? '').slice(0, 10);
    const { clave: claveBase } = await conceptosDe(String(base.id));
    if (!claveBase) continue;

    const { data: candidatos } = await sb
      .from('cfdi_documents')
      .select('id, uuid, cfdi_type, issue_date, total_amount, issuer_rfc, issuer_name')
      .eq('legal_entity_id', String(base.legal_entity_id))
      .eq('issuer_rfc', String(base.issuer_rfc))
      .gte('total_amount', total - 0.01)
      .lte('total_amount', total + 0.01);

    for (const c of candidatos ?? []) {
      const id = String(c.id);
      if (yaIncluidos.has(id) || encontrados.has(id)) continue;
      if (String(c.issue_date ?? '').slice(0, 10) !== fechaBase) continue;

      const { clave, descripcion } = await conceptosDe(id);
      // Misma clave: comparte el problema de clasificación. Sin esto entraría también
      // la factura del bien, que está correcta.
      if (clave !== claveBase) continue;

      encontrados.set(id, {
        cfdi_document_id: id,
        uuid: String(c.uuid),
        cfdi_type: String(c.cfdi_type),
        fecha: String(c.issue_date ?? '').slice(0, 10),
        total: Number(c.total_amount ?? 0),
        issuer_rfc: String(c.issuer_rfc ?? ''),
        issuer_name: String(c.issuer_name ?? ''),
        clave_prodserv: clave,
        descripcion_cfdi: descripcion,
        motivo:
          `Mismo emisor (${base.issuer_name}), mismo día (${fechaBase}), mismo importe ` +
          `($${total.toFixed(2)}) y la misma clave ${clave}, que es la que se corrige. ` +
          'En el flujo de anticipos, el egreso de aplicación debe corregirse junto con ' +
          'el ingreso del anticipo.',
      });
    }
  }
  return [...encontrados.values()].sort((a, b) => a.fecha.localeCompare(b.fecha));
}

export interface EntradaEvaluacionGrupo {
  cfdiIds: string[];
  hechos: Omit<HechosCorreccion, 'fecha_cfdi' | 'total_cfdi'> &
    Partial<Pick<HechosCorreccion, 'fecha_cfdi' | 'total_cfdi'>>;
  justificacion: string;
  hallazgoId?: string | null;
  viabilidadManual?: ViabilidadCorreccion | null;
  /** Comprobantes considerados en la decisión (auditoría). Por defecto, `cfdiIds`. */
  relacionados?: string[];
}

export interface ResultadoEvaluacionGrupo {
  grupo_correccion_id: string;
  evaluacion_ids: string[];
  accion_sugerida: AccionSugerida;
  viabilidad_correccion: ViabilidadCorreccion;
  motivo: string;
  justificacion: string;
  fecha_cfdi: string;
  total_cfdi: number;
  comprobantes: number;
}

/**
 * Registra UNA decisión de corrección sobre VARIOS comprobantes.
 *
 * POR QUÉ EXISTE
 *
 * El par `I Anticipo` + `E Aplicación` (mismo emisor, día e importe) se corrige junto:
 * corregir sólo el ingreso deja el egreso apuntando a otra clave y descuadra el par.
 *
 * CÓMO
 *
 * Se determina la acción y la viabilidad UNA sola vez y se insertan N filas —una por
 * comprobante— que comparten `grupo_correccion_id`, justificación, viabilidad y hechos.
 * Append-only: una fila por CFDI, decisión única, trazabilidad individual.
 *
 * Hechos compartidos: `estado_sat`, `declaracion_presentada` y `plazo_cancelacion_sat`.
 * `fecha_cfdi` toma la más antigua del grupo (criterio conservador para el plazo) y
 * `total_cfdi` el mayor (si algún comprobante excede el umbral de aceptación del
 * receptor, el grupo entero la requiere).
 */
export async function registrarEvaluacionCorreccionGrupo(
  entrada: EntradaEvaluacionGrupo
): Promise<ResultadoEvaluacionGrupo> {
  const justificacion = (entrada.justificacion ?? '').trim();
  if (!justificacion) {
    throw new Error('La evaluación necesita justificación: sin motivo no es auditable.');
  }
  const ids = [...new Set((entrada.cfdiIds ?? []).filter(Boolean))];
  if (ids.length === 0) throw new Error('No hay comprobantes que evaluar.');

  const sb = getSupabase();

  // 1. Cargar y validar que todos pertenecen a la misma organización y entidad legal.
  type FilaCfdi = {
    id: string;
    organization_id: string;
    legal_entity_id: string;
    uuid: string;
    issue_date: string;
    sat_status: string;
    total_amount: number;
    issuer_name: string;
    issuer_rfc: string;
  };
  const comprobantes: FilaCfdi[] = [];
  for (let i = 0; i < ids.length; i += 150) {
    const { data, error } = await sb
      .from('cfdi_documents')
      .select('id, organization_id, legal_entity_id, uuid, issue_date, sat_status, total_amount, issuer_name, issuer_rfc')
      .in('id', ids.slice(i, i + 150));
    if (error) throw new Error(`Leyendo comprobantes: ${error.message}`);
    for (const c of data ?? []) {
      comprobantes.push({
        id: String(c.id),
        organization_id: String(c.organization_id),
        legal_entity_id: String(c.legal_entity_id),
        uuid: String(c.uuid),
        issue_date: String(c.issue_date ?? '').slice(0, 10),
        sat_status: String(c.sat_status ?? 'vigente'),
        total_amount: Number(c.total_amount ?? 0),
        issuer_name: String(c.issuer_name ?? ''),
        issuer_rfc: String(c.issuer_rfc ?? ''),
      });
    }
  }
  if (comprobantes.length !== ids.length) {
    throw new Error(
      `Se pidieron ${ids.length} comprobantes y se encontraron ${comprobantes.length}.`
    );
  }
  const orgs = new Set(comprobantes.map((c) => c.organization_id));
  const entidades = new Set(comprobantes.map((c) => c.legal_entity_id));
  if (orgs.size > 1 || entidades.size > 1) {
    throw new Error(
      'Los comprobantes de una evaluación en grupo deben pertenecer a la misma ' +
        'organización y entidad legal.'
    );
  }

  // 2. Acción sugerida: la más exigente entre todos los comprobantes.
  const acciones: AccionSugerida[] = [];
  for (let i = 0; i < ids.length; i += 150) {
    const lote = ids.slice(i, i + 150);
    const { data: conceptos } = await sb
      .from('cfdi_conceptos')
      .select('clasificacion_estado')
      .in('cfdi_document_id', lote);
    const { data: hallazgos } = await sb
      .from('cfdi_hallazgos')
      .select('estado_retencion')
      .in('cfdi_document_id', lote)
      .eq('estado', 'abierto');
    const hayRetencionCalculada = (hallazgos ?? []).some(
      (h) => h.estado_retencion === 'calculada'
    );
    for (const c of conceptos ?? []) {
      if (c.clasificacion_estado === 'catalog_key_invalid') acciones.push('revision');
      else if (c.clasificacion_estado === 'description_mismatch')
        acciones.push('correccion_documental');
      else if (hayRetencionCalculada) acciones.push('revision');
      else acciones.push('sin_accion');
    }
  }
  const accion = accionPredominante(acciones.length > 0 ? acciones : ['sin_accion']);

  // 3. Hechos compartidos + viabilidad calculada UNA vez.
  const fechaCfdi = comprobantes.map((c) => c.issue_date).sort()[0];
  const totalCfdi = Math.max(...comprobantes.map((c) => c.total_amount));
  const hechos: HechosCorreccion = {
    fecha_cfdi: fechaCfdi,
    estado_sat: entrada.hechos.estado_sat,
    declaracion_presentada: entrada.hechos.declaracion_presentada,
    plazo_cancelacion_sat: entrada.hechos.plazo_cancelacion_sat,
    total_cfdi: totalCfdi,
    requiere_aceptacion_receptor: entrada.hechos.requiere_aceptacion_receptor,
  };
  const ahora = new Date().toISOString();
  const calculada = evaluarViabilidadCorreccion(accion, hechos, ahora);
  const viabilidad = entrada.viabilidadManual ?? calculada.viabilidad;
  const motivo =
    entrada.viabilidadManual && entrada.viabilidadManual !== calculada.viabilidad
      ? `${calculada.motivo} Criterio del especialista: ${entrada.viabilidadManual}.`
      : calculada.motivo;

  const relacionados = [...new Set([...(entrada.relacionados ?? []), ...ids])];
  const grupoId = generarUuid();
  const user = await sb.auth.getUser();

  // 4. N filas, misma decisión. `hechos_evaluados` guarda el contexto compartido.
  const filas = comprobantes.map((c) => ({
    organization_id: c.organization_id,
    legal_entity_id: c.legal_entity_id,
    cfdi_document_id: c.id,
    hallazgo_id: entrada.hallazgoId ?? null,
    accion_sugerida: accion,
    viabilidad_correccion: viabilidad,
    justificacion,
    hechos_evaluados: {
      estado_sat: hechos.estado_sat,
      declaracion_presentada: hechos.declaracion_presentada,
      plazo_cancelacion_sat: hechos.plazo_cancelacion_sat,
      fecha_cfdi: fechaCfdi,
      total_cfdi: totalCfdi,
      importe_comprobante: c.total_amount,
      comprobante_tipo: null,
      emisor: c.issuer_name,
      emisor_rfc: c.issuer_rfc,
      relacionados,
      fecha_evaluacion: ahora,
      accion_calculada: accion,
      viabilidad_calculada: calculada.viabilidad,
      motivo_calculado: calculada.motivo,
      umbral_aceptacion_receptor: UMBRAL_ACEPTACION_RECEPTOR,
    },
    fundamento:
      'Art. 29-A CFF — obligación de reflejar la operación real y reglas de ' +
      'cancelación del CFDI aplicables.',
    estado_sat: hechos.estado_sat,
    declaracion_presentada: hechos.declaracion_presentada,
    plazo_cancelacion_sat: hechos.plazo_cancelacion_sat,
    fecha_cfdi: c.issue_date,
    total_cfdi: c.total_amount,
    evaluado_por: user.data.user?.id ?? null,
    criterio_version: 'correccion-grupo-v1',
    grupo_correccion_id: grupoId,
    cfdi_relacionados: relacionados,
  }));

  const { data: insertadas, error: errInsert } = await sb
    .from('cfdi_correccion_documental')
    .insert(filas)
    .select('id');
  if (errInsert) throw new Error(`No se pudo guardar la evaluación: ${errInsert.message}`);

  // Auditoría: el dictamen de corrección es una decisión fiscal con consecuencias
  // (reemitir o regularizar). Un evento por DECISIÓN, no por comprobante.
  await registrarDecisionAudit({
    organizationId: comprobantes[0].organization_id,
    legalEntityId: comprobantes[0].legal_entity_id,
    eventType: 'correction_evaluated',
    entityType: 'cfdi_correccion_documental',
    entityId: null,
    payload: {
      grupo_correccion_id: grupoId,
      comprobantes: comprobantes.length,
      cfdi_ids: comprobantes.map((c) => c.id),
      relacionados,
      accion_sugerida: accion,
      viabilidad_correccion: viabilidad,
      motivo,
      justificacion,
      hechos: {
        estado_sat: hechos.estado_sat,
        declaracion_presentada: hechos.declaracion_presentada,
        plazo_cancelacion_sat: hechos.plazo_cancelacion_sat,
        total_cfdi: totalCfdi,
      },
    },
  });

  return {
    grupo_correccion_id: grupoId,
    evaluacion_ids: (insertadas ?? []).map((f) => String(f.id)),
    accion_sugerida: accion,
    viabilidad_correccion: viabilidad,
    motivo,
    justificacion,
    fecha_cfdi: fechaCfdi,
    total_cfdi: totalCfdi,
    comprobantes: comprobantes.length,
  };
}

/** Una decisión de corrección que cubrió uno o varios comprobantes. */
export interface GrupoEvaluacion {
  grupo_correccion_id: string;
  comprobantes: number;
  total: number;
  ids: string[];
  accion_sugerida: string;
  viabilidad_correccion: string;
  justificacion: string;
  evaluado_en: string;
  estado_sat: string | null;
  declaracion_presentada: boolean | null;
  plazo_cancelacion_sat: string | null;
  /** Detalle por comprobante, para expandir el grupo en la pantalla. */
  comprobantes_detalle: Array<{
    cfdi_document_id: string;
    uuid: string | null;
    cfdi_type: string | null;
    fecha: string | null;
    total: number | null;
  }>;
}

/**
 * Historial de evaluaciones AGRUPADO por decisión.
 *
 * POR QUÉ NO SE LISTA POR COMPROBANTE
 *
 * El par anticipo/aplicación se corrigió con UN dictamen que escribió dos filas. Si la
 * pantalla las muestra sueltas se pierde lo que se construyó: que fue una sola decisión
 * sobre dos comprobantes. Aquí se colapsan por `grupo_correccion_id` y la justificación
 * se muestra UNA vez.
 *
 * Las evaluaciones anteriores del mismo comprobante aparecen como grupos distintos y
 * más antiguos: append-only significa que el historial completo se conserva, incluido el
 * intento previo a la revisión que concluyó `sin_accion`.
 */
export async function listarEvaluacionesAgrupadas(cfdiIds: string[]): Promise<GrupoEvaluacion[]> {
  if (cfdiIds.length === 0) return [];
  const sb = getSupabase();

  const CAMPOS =
    'id, cfdi_document_id, grupo_correccion_id, accion_sugerida, viabilidad_correccion, justificacion, estado_sat, declaracion_presentada, plazo_cancelacion_sat, total_cfdi, evaluado_en, cfdi_documents(uuid, issue_date, cfdi_type)';

  // PASO 1: qué grupos de corrección tocan estos comprobantes.
  //
  // El paso 2 es imprescindible: si sólo se traen las filas del comprobante
  // seleccionado, un par anticipo/aplicación aparece como «1 comprobante» en lugar de
  // 2, porque la otra fila del MISMO grupo cuelga de un comprobante distinto. El grupo
  // se muestra completo o no se muestra.
  const { data: referencias, error: errRefs } = await sb
    .from('cfdi_correccion_documental')
    .select('id, cfdi_document_id, grupo_correccion_id')
    .in('cfdi_document_id', cfdiIds);
  if (errRefs) throw new Error(`Leyendo el historial de correcciones: ${errRefs.message}`);

  const idsGrupo = [
    ...new Set(
      (referencias ?? [])
        .map((r) => (r.grupo_correccion_id ? String(r.grupo_correccion_id) : null))
        .filter((g): g is string => Boolean(g))
    ),
  ];
  // Evaluaciones anteriores a la 0030: sin grupo, cada una es su propio grupo.
  const idsSueltos = (referencias ?? [])
    .filter((r) => !r.grupo_correccion_id)
    .map((r) => String(r.id));

  if (idsGrupo.length === 0 && idsSueltos.length === 0) return [];

  // PASO 2: TODAS las filas de esos grupos, más las evaluaciones sueltas.
  const filas: unknown[] = [];
  for (let i = 0; i < idsGrupo.length; i += 100) {
    const { data, error } = await sb
      .from('cfdi_correccion_documental')
      .select(CAMPOS)
      .in('grupo_correccion_id', idsGrupo.slice(i, i + 100))
      // Los tests marcan sus filas con [TEST]: nunca deben verse en la pantalla.
      .not('justificacion', 'like', '[TEST]%')
      .order('evaluado_en', { ascending: false });
    if (error) throw new Error(`Leyendo el historial de correcciones: ${error.message}`);
    filas.push(...(data ?? []));
  }
  for (let i = 0; i < idsSueltos.length; i += 100) {
    const { data, error } = await sb
      .from('cfdi_correccion_documental')
      .select(CAMPOS)
      .in('id', idsSueltos.slice(i, i + 100))
      .not('justificacion', 'like', '[TEST]%');
    if (error) throw new Error(`Leyendo el historial de correcciones: ${error.message}`);
    filas.push(...(data ?? []));
  }
  const data = filas;

  type Fila = {
    id: string;
    cfdi_document_id: string;
    grupo_correccion_id: string | null;
    accion_sugerida: string;
    viabilidad_correccion: string;
    justificacion: string;
    estado_sat: string | null;
    declaracion_presentada: boolean | null;
    plazo_cancelacion_sat: string | null;
    total_cfdi: number | string | null;
    evaluado_en: string;
    cfdi_documents?: unknown;
  };

  const grupos = new Map<string, GrupoEvaluacion>();
  for (const f of (data ?? []) as unknown as Fila[]) {
    // Las evaluaciones anteriores a la migración 0030 no tienen grupo: cada una es su
    // propio grupo, con un id sintético que no colisiona con un uuid real.
    const clave = f.grupo_correccion_id ?? `individual:${f.id}`;
    const doc = (Array.isArray(f.cfdi_documents) ? f.cfdi_documents[0] : f.cfdi_documents) as
      | { uuid?: string; issue_date?: string; cfdi_type?: string }
      | null
      | undefined;

    const detalle = {
      cfdi_document_id: String(f.cfdi_document_id),
      uuid: doc?.uuid ? String(doc.uuid) : null,
      cfdi_type: doc?.cfdi_type ? String(doc.cfdi_type) : null,
      fecha: doc?.issue_date ? String(doc.issue_date).slice(0, 10) : null,
      total: f.total_cfdi === null || f.total_cfdi === undefined ? null : Number(f.total_cfdi),
    };

    const existente = grupos.get(clave);
    if (existente) {
      existente.comprobantes += 1;
      // El importe del grupo es el MAYOR de sus comprobantes, no la suma. En el par
      // anticipo/aplicación ambos documentos llevan el MISMO dinero: sumarlos daría el
      // doble ($578,000) de una operación de $289,000. El detalle por comprobante queda
      // a un clic para quien necesite el desglose.
      existente.total = Math.max(existente.total, detalle.total ?? 0);
      existente.ids.push(detalle.cfdi_document_id);
      existente.comprobantes_detalle.push(detalle);
      if (String(f.evaluado_en) > existente.evaluado_en) existente.evaluado_en = String(f.evaluado_en);
      continue;
    }

    grupos.set(clave, {
      grupo_correccion_id: clave,
      comprobantes: 1,
      total: detalle.total ?? 0,
      ids: [detalle.cfdi_document_id],
      accion_sugerida: String(f.accion_sugerida),
      viabilidad_correccion: String(f.viabilidad_correccion),
      justificacion: String(f.justificacion ?? ''),
      evaluado_en: String(f.evaluado_en),
      estado_sat: f.estado_sat,
      declaracion_presentada: f.declaracion_presentada,
      plazo_cancelacion_sat: f.plazo_cancelacion_sat,
      comprobantes_detalle: [detalle],
    });
  }

  return [...grupos.values()].sort((a, b) => b.evaluado_en.localeCompare(a.evaluado_en));
}

/** Evaluación vigente = la más reciente. Append-only: nunca se actualiza. */
export async function obtenerEvaluacionVigente(cfdiId: string) {
  const sb = getSupabase();
  const { data, error } = await sb
    .from('cfdi_correccion_documental')
    .select('id, accion_sugerida, viabilidad_correccion, justificacion, hechos_evaluados, estado_sat, declaracion_presentada, plazo_cancelacion_sat, fecha_cfdi, total_cfdi, evaluado_en, criterio_version')
    .eq('cfdi_document_id', cfdiId)
    .order('evaluado_en', { ascending: false })
    .limit(1);
  if (error) throw new Error(`Leyendo la evaluación: ${error.message}`);
  return (data ?? [])[0] ?? null;
}

/** Historial completo de evaluaciones de un CFDI. */
export async function listarEvaluaciones(cfdiId: string) {
  const sb = getSupabase();
  const { data, error } = await sb
    .from('cfdi_correccion_documental')
    .select('id, accion_sugerida, viabilidad_correccion, justificacion, estado_sat, declaracion_presentada, plazo_cancelacion_sat, evaluado_en, criterio_version')
    .eq('cfdi_document_id', cfdiId)
    .order('evaluado_en', { ascending: false });
  if (error) throw new Error(`Listando evaluaciones: ${error.message}`);
  return data ?? [];
}
