// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Registro de revisiones de conceptos
 * ---------------------------------------------------------------------------
 * Una revisión humana es la ÚNICA fuente legítima de naturaleza cuando el catálogo
 * del SAT no la proporciona. Aquí se registra de forma auditable:
 *
 *   1. Se actualiza el estado vigente en `cfdi_conceptos`.
 *   2. Se inserta una fila en `cfdi_concepto_revisiones` (append-only).
 *   3. Se re-ejecuta el motor para ese CFDI y se guarda el EFECTO FISCAL.
 *
 * NO se toca `sat_clave_clasificacion`: esa tabla clasifica la CLAVE para toda la
 * organización. Revisar un documento no debe reclasificar la clave global. La clave
 * original del CFDI tampoco se modifica: la propuesta vive en `clave_sugerida`.
 *
 * NO se ejecuta ninguna cancelación ni se modifica el XML.
 */
import { getSupabase } from '@/kontia/lib/supabase';
import { ejecutarMotorFiscal } from './motorFiscal';
import { registrarDecisionAudit } from './auditDecision';
import type { Naturaleza } from './clasificacionFiscal';

export interface EntradaRevision {
  conceptoId: string;
  naturaleza: Naturaleza;
  claveSugerida?: string | null;
  justificacion: string;
}

export interface ResultadoRevision {
  concepto_id: string;
  cfdi_document_id: string;
  naturaleza_anterior: Naturaleza | null;
  naturaleza_nueva: Naturaleza;
  clave_declarada: string;
  clave_sugerida: string | null;
  hallazgos_generados: number;
  hallazgos_actualizados: number;
  hallazgos_cerrados: number;
  importe_exigible_iva: number | null;
  importe_exigible_isr: number | null;
  hallazgos_abiertos: Array<{ regla: string; estado: string; exigible: number | null }>;
}

/**
 * Registra la revisión de un concepto.
 *
 * @throws si el concepto no existe o si la justificación viene vacía. Una revisión
 *   sin motivo no es auditable, y esa regla también está en la base (CHECK).
 */
export async function registrarRevisionConcepto(
  entrada: EntradaRevision
): Promise<ResultadoRevision> {
  const justificacion = (entrada.justificacion ?? '').trim();
  if (!justificacion) {
    throw new Error('La revisión necesita una justificación: sin motivo no es auditable.');
  }
  if (!entrada.conceptoId) throw new Error('Falta el concepto a revisar.');

  const sb = getSupabase();

  const { data: concepto, error: errConcepto } = await sb
    .from('cfdi_conceptos')
    // El `select` va como literal de una sola línea: si se concatena, TypeScript lo
    // trata como `string` y el cliente tipado devuelve `GenericStringError` en vez de
    // las columnas (23 errores de tipos medidos).
    .select('id, organization_id, legal_entity_id, cfdi_document_id, clave_prodserv, descripcion_cfdi, naturaleza_confirmada, catalogo_version')
    .eq('id', entrada.conceptoId)
    .single();
  if (errConcepto || !concepto) {
    throw new Error(`No se encontró el concepto: ${errConcepto?.message ?? 'sin datos'}`);
  }

  const anterior = (concepto.naturaleza_confirmada as Naturaleza | null) ?? null;
  const user = await sb.auth.getUser();
  const revisadoPor = user.data.user?.id ?? null;

  // 1. Estado vigente.
  const { error: errUpdate } = await sb
    .from('cfdi_conceptos')
    .update({
      naturaleza_confirmada: entrada.naturaleza,
      clave_sugerida: entrada.claveSugerida ?? null,
      nota_revision: justificacion,
      confirmado_por: revisadoPor,
      confirmado_en: new Date().toISOString(),
    })
    .eq('id', entrada.conceptoId);
  if (errUpdate) throw new Error(`No se pudo registrar la revisión: ${errUpdate.message}`);

  // 2. Re-ejecutar el motor SÓLO para el CFDI afectado: recalcula sus hallazgos sin
  //    recalcular los 184 comprobantes de la entidad.
  const { data: cfdi } = await sb
    .from('cfdi_documents')
    .select('uuid')
    .eq('id', String(concepto.cfdi_document_id))
    .single();

  const motor = await ejecutarMotorFiscal({
    organizationId: String(concepto.organization_id),
    legalEntityId: String(concepto.legal_entity_id),
    soloUuids: cfdi?.uuid ? [String(cfdi.uuid)] : undefined,
  });

  // 3. Efecto fiscal: qué hallazgos quedaron abiertos y con qué importe.
  const { data: hallazgos } = await sb
    .from('cfdi_hallazgos')
    .select('regla_codigo, estado_retencion, importe_exigible')
    .eq('concepto_id', entrada.conceptoId)
    .eq('estado', 'abierto')
    .order('regla_codigo');

  const iva = hallazgos?.find((h) => h.regla_codigo === 'RET-IVA-PF');
  const isr = hallazgos?.find((h) => h.regla_codigo === 'RET-ISR-621');

  const resultado: ResultadoRevision = {
    concepto_id: entrada.conceptoId,
    cfdi_document_id: String(concepto.cfdi_document_id),
    naturaleza_anterior: anterior,
    naturaleza_nueva: entrada.naturaleza,
    clave_declarada: String(concepto.clave_prodserv),
    clave_sugerida: entrada.claveSugerida ?? null,
    hallazgos_generados: motor.hallazgos_generados,
    hallazgos_actualizados: motor.hallazgos_actualizados,
    hallazgos_cerrados: motor.hallazgos_cerrados,
    importe_exigible_iva:
      iva?.importe_exigible !== null && iva?.importe_exigible !== undefined
        ? Number(iva.importe_exigible)
        : null,
    importe_exigible_isr:
      isr?.importe_exigible !== null && isr?.importe_exigible !== undefined
        ? Number(isr.importe_exigible)
        : null,
    hallazgos_abiertos: (hallazgos ?? []).map((h) => ({
      regla: String(h.regla_codigo),
      estado: String(h.estado_retencion),
      exigible: h.importe_exigible === null ? null : Number(h.importe_exigible),
    })),
  };

  // 4. Historial append-only, con el efecto ya calculado.
  const { error: errHistorial } = await sb.from('cfdi_concepto_revisiones').insert({
    organization_id: concepto.organization_id,
    legal_entity_id: concepto.legal_entity_id,
    concepto_id: entrada.conceptoId,
    cfdi_document_id: concepto.cfdi_document_id,
    naturaleza_anterior: anterior,
    naturaleza_nueva: entrada.naturaleza,
    clave_sugerida: entrada.claveSugerida ?? null,
    justificacion,
    hallazgos_generados: motor.hallazgos_generados,
    hallazgos_actualizados: motor.hallazgos_actualizados,
    hallazgos_cerrados: motor.hallazgos_cerrados,
    importe_exigible_iva: resultado.importe_exigible_iva,
    importe_exigible_isr: resultado.importe_exigible_isr,
    revisado_por: revisadoPor,
    catalogo_version: concepto.catalogo_version,
  });
  if (errHistorial) {
    throw new Error(
      `La revisión se aplicó pero no se pudo guardar en el historial: ${errHistorial.message}`
    );
  }

  // Auditoría: una revisión de naturaleza es una decisión fiscal y debe quedar en la
  // cadena. El historial de conceptos dice QUÉ se decidió; `audit_events` prueba QUIÉN
  // y CUÁNDO con hash encadenado.
  await registrarDecisionAudit({
    organizationId: String(concepto.organization_id),
    legalEntityId: String(concepto.legal_entity_id),
    eventType: 'concept_reviewed',
    entityType: 'cfdi_concepto',
    entityId: entrada.conceptoId,
    payload: {
      concepto_id: entrada.conceptoId,
      clave_declarada: String(concepto.clave_prodserv),
      naturaleza_anterior: anterior,
      naturaleza_nueva: entrada.naturaleza,
      clave_sugerida: entrada.claveSugerida ?? null,
      justificacion,
      hallazgos_actualizados: motor.hallazgos_actualizados,
    },
  });

  return resultado;
}

/**
 * Conceptos pendientes de revisión, ordenados por similitud ascendente.
 *
 * El orden es la decisión central de la pantalla: el catálogo describe categorías y
 * el CFDI artículos concretos, así que la similitud baja es lo NORMAL (medido: 93.5 %
 * de los conceptos dan 0.00). Por eso NO se usa para etiquetar discrepancias, sino
 * para priorizar: lo que menos se parece a su clave se revisa primero.
 */
export async function listarConceptosPendientes(params: {
  legalEntityId: string;
  soloPendientes?: boolean;
  limite?: number;
}): Promise<
  Array<{
    id: string;
    cfdi_document_id: string;
    clave_prodserv: string;
    descripcion_cfdi: string;
    descripcion_catalogo: string | null;
    similitud_descripcion: number | null;
    clasificacion_estado: string | null;
    naturaleza_confirmada: string | null;
    clave_sugerida: string | null;
    importe: number;
    iva_importe: number;
    catalogo_version: string | null;
  }>
> {
  const sb = getSupabase();
  let q = sb
    .from('cfdi_conceptos')
    // Literal de una sola línea: ver la nota de `registrarRevisionConcepto`.
    .select('id, cfdi_document_id, clave_prodserv, descripcion_cfdi, descripcion_catalogo, similitud_descripcion, clasificacion_estado, naturaleza_confirmada, clave_sugerida, importe, iva_importe, catalogo_version')
    .eq('legal_entity_id', params.legalEntityId);
  if (params.soloPendientes !== false) {
    q = q.is('naturaleza_confirmada', null);
  }
  const { data, error } = await q
    .order('similitud_descripcion', { ascending: true, nullsFirst: false })
    .order('importe', { ascending: false })
    .limit(params.limite ?? 500);
  if (error) throw new Error(`Listando conceptos: ${error.message}`);

  return (data ?? []).map((c) => ({
    id: String(c.id),
    cfdi_document_id: String(c.cfdi_document_id),
    clave_prodserv: String(c.clave_prodserv),
    descripcion_cfdi: String(c.descripcion_cfdi ?? ''),
    descripcion_catalogo: (c.descripcion_catalogo as string | null) ?? null,
    similitud_descripcion:
      c.similitud_descripcion === null ? null : Number(c.similitud_descripcion),
    clasificacion_estado: (c.clasificacion_estado as string | null) ?? null,
    naturaleza_confirmada: (c.naturaleza_confirmada as string | null) ?? null,
    clave_sugerida: (c.clave_sugerida as string | null) ?? null,
    importe: Number(c.importe),
    iva_importe: Number(c.iva_importe),
    catalogo_version: (c.catalogo_version as string | null) ?? null,
  }));
}

// ---------------------------------------------------------------------------
// Señales visuales del grupo
// ---------------------------------------------------------------------------
// TRES SEÑALES DISTINTAS, TRES COLORES DISTINTOS. Mezclarlas destruye su significado:
//
//   · GRIS   `sim 0.00`      → métrica. El catálogo describe categorías y el CFDI
//                              artículos concretos, así que 0.00 es lo NORMAL
//                              (93.5 % de los conceptos reales). No es una alarma.
//   · ÁMBAR  `sim 0.00` + revisado → revisé y sigue sin coincidir. AHÍ sí significa
//                              algo. Hoy no se ve, y eso es correcto: ningún grupo
//                              revisado sigue con similitud 0.
//   · AZUL   `importe alto`  → mide DINERO, no naturaleza. Prioriza por impacto sin
//                              afirmar nada sobre la clasificación.
//
// Por eso el grupo «Anticipo $252k» sale con azul + gris, NO con ámbar: su importe es
// alto y su similitud es 0.00, pero nadie lo ha revisado todavía.

/** Umbral de «importe alto». Nombrado para poder cambiarlo sin tocar la lógica. */
export const UMBRAL_IMPORTE_ALTO = 100_000;

/** ¿El grupo es de importe alto Y tiene algo pendiente? */
export function esImporteAlto(grupo: { total: number; pendientes: number }): boolean {
  return Number(grupo.total) > UMBRAL_IMPORTE_ALTO && Number(grupo.pendientes) > 0;
}

/**
 * ¿La similitud debe mostrarse en ámbar?
 *
 * Sólo cuando el grupo YA fue revisado y la similitud sigue en 0.00. Sin revisión, la
 * similitud 0 no distingue un error de una categoría correcta.
 */
export function similitudEnAmbar(grupo: { similitud: number | null; revisadas: number }): boolean {
  return grupo.similitud === 0 && Number(grupo.revisadas) > 0;
}

// ---------------------------------------------------------------------------
// Revisión AGRUPADA
// ---------------------------------------------------------------------------
// Medido: 277 conceptos pendientes = 128 pares (clave, descripción). «50202302 /
// BOLSA DE 5KG» aparece 64 veces. Revisar fila por fila obliga al contador a tomar la
// misma decisión 64 veces; agrupado, una revisión cierra las 64 y deja trazabilidad
// individual (una fila de historial por concepto).

export interface GrupoPendiente {
  clave_prodserv: string;
  descripcion_cfdi: string;
  descripcion_catalogo: string | null;
  catalogo_version: string | null;
  similitud: number | null;
  facturas: number;
  pendientes: number;
  revisadas: number;
  total: number;
  concepto_ids: string[];
  /** Sólo los que faltan por revisar: es lo que aplica «Revisar grupo». */
  concepto_ids_pendientes: string[];
  cfdi_ids: string[];
  clasificacion_estado: string | null;
}

/**
 * Grupos de conceptos pendientes, ordenados por similitud ascendente y luego por
 * importe. La vista `v_revision_agrupada` usa `security_invoker`, así que RLS filtra
 * por organización: no hay que filtrar a mano.
 */
export async function listarGruposPendientes(params: {
  legalEntityId: string;
  incluirRevisados?: boolean;
  limite?: number;
}): Promise<GrupoPendiente[]> {
  const sb = getSupabase();
  let q = sb
    .from('v_revision_agrupada')
    .select('clave_prodserv, descripcion_cfdi, descripcion_catalogo, catalogo_version, similitud, facturas, pendientes, revisadas, total, concepto_ids, concepto_ids_pendientes, cfdi_ids, clasificacion_estado')
    .eq('legal_entity_id', params.legalEntityId);
  if (params.incluirRevisados !== true) q = q.gt('pendientes', 0);
  const { data, error } = await q
    .order('similitud', { ascending: true, nullsFirst: false })
    .order('total', { ascending: false })
    .limit(params.limite ?? 500);
  if (error) throw new Error(`Listando grupos: ${error.message}`);

  return (data ?? []).map((g) => ({
    clave_prodserv: String(g.clave_prodserv),
    descripcion_cfdi: String(g.descripcion_cfdi ?? ''),
    descripcion_catalogo: (g.descripcion_catalogo as string | null) ?? null,
    catalogo_version: (g.catalogo_version as string | null) ?? null,
    similitud: g.similitud === null ? null : Number(g.similitud),
    facturas: Number(g.facturas),
    pendientes: Number(g.pendientes),
    revisadas: Number(g.revisadas),
    total: Number(g.total),
    concepto_ids: (g.concepto_ids as string[]) ?? [],
    concepto_ids_pendientes: (g.concepto_ids_pendientes as string[]) ?? [],
    cfdi_ids: (g.cfdi_ids as string[]) ?? [],
    clasificacion_estado: (g.clasificacion_estado as string | null) ?? null,
  }));
}

/** Facturas individuales de un grupo (UUID, fecha, emisor, importe). */
export async function listarDetalleGrupo(cfdiIds: string[]): Promise<
  Array<{
    cfdi_document_id: string;
    uuid: string;
    fecha: string;
    emisor_nombre: string;
    emisor_rfc: string;
    importe: number;
    concepto_id: string;
    descripcion_cfdi: string;
    naturaleza_confirmada: string | null;
  }>
> {
  if (cfdiIds.length === 0) return [];
  const sb = getSupabase();
  const { data: cfdis, error } = await sb
    .from('cfdi_documents')
    .select('id, uuid, issue_date, issuer_name, issuer_rfc')
    .in('id', cfdiIds);
  if (error) throw new Error(`Leyendo facturas del grupo: ${error.message}`);

  const { data: conceptos, error: errConceptos } = await sb
    .from('cfdi_conceptos')
    .select('id, cfdi_document_id, descripcion_cfdi, importe, naturaleza_confirmada')
    .in('cfdi_document_id', cfdiIds);
  if (errConceptos) throw new Error(`Leyendo conceptos del grupo: ${errConceptos.message}`);

  const cfdiPorId = new Map((cfdis ?? []).map((c) => [String(c.id), c]));
  return (conceptos ?? [])
    .map((c) => {
      const cfdi = cfdiPorId.get(String(c.cfdi_document_id));
      return {
        cfdi_document_id: String(c.cfdi_document_id),
        uuid: String(cfdi?.uuid ?? ''),
        fecha: String(cfdi?.issue_date ?? '').slice(0, 10),
        emisor_nombre: String(cfdi?.issuer_name ?? ''),
        emisor_rfc: String(cfdi?.issuer_rfc ?? ''),
        importe: Number(c.importe),
        concepto_id: String(c.id),
        descripcion_cfdi: String(c.descripcion_cfdi ?? ''),
        naturaleza_confirmada: (c.naturaleza_confirmada as string | null) ?? null,
      };
    })
    .sort((a, b) => b.importe - a.importe);
}

export interface ResultadoRevisionGrupo {
  conceptos_revisados: number;
  facturas_afectadas: number;
  hallazgos_generados: number;
  hallazgos_actualizados: number;
  hallazgos_cerrados: number;
  importe_exigible_iva_total: number;
  importe_exigible_isr_total: number;
}

/**
 * Revisa un grupo completo en UNA acción.
 *
 * Escribe una fila de historial POR CONCEPTO (trazabilidad individual, append-only),
 * pero ejecuta el motor UNA sola vez para todos los CFDI afectados. Llamar a
 * `registrarRevisionConcepto` en bucle re-ejecutaría el motor 64 veces para el grupo
 * de «BOLSA DE 5KG»; esto lo hace una.
 *
 * El orden importa y por eso no es un bucle simple:
 *   1. actualizar el estado vigente de los conceptos
 *   2. ejecutar el motor (necesita el estado ya actualizado)
 *   3. leer los hallazgos resultantes para guardar el EFECTO en el historial
 *   4. insertar el historial con ese efecto
 */
export async function registrarRevisionGrupo(entrada: {
  conceptoIds: string[];
  naturaleza: Naturaleza;
  claveSugerida?: string | null;
  justificacion: string;
}): Promise<ResultadoRevisionGrupo> {
  const justificacion = (entrada.justificacion ?? '').trim();
  if (!justificacion) {
    throw new Error('La revisión necesita una justificación: sin motivo no es auditable.');
  }
  const ids = [...new Set((entrada.conceptoIds ?? []).filter(Boolean))];
  if (ids.length === 0) throw new Error('No hay conceptos que revisar.');

  const sb = getSupabase();

  const conceptos: Array<{
    id: string;
    organization_id: string;
    legal_entity_id: string;
    cfdi_document_id: string;
    naturaleza_confirmada: Naturaleza | null;
    catalogo_version: string | null;
  }> = [];
  for (let i = 0; i < ids.length; i += 150) {
    const lote = ids.slice(i, i + 150);
    const { data, error } = await sb
      .from('cfdi_conceptos')
      .select('id, organization_id, legal_entity_id, cfdi_document_id, naturaleza_confirmada, catalogo_version')
      .in('id', lote);
    if (error) throw new Error(`Leyendo conceptos: ${error.message}`);
    for (const c of data ?? []) {
      conceptos.push({
        id: String(c.id),
        organization_id: String(c.organization_id),
        legal_entity_id: String(c.legal_entity_id),
        cfdi_document_id: String(c.cfdi_document_id),
        naturaleza_confirmada: (c.naturaleza_confirmada as Naturaleza | null) ?? null,
        catalogo_version: (c.catalogo_version as string | null) ?? null,
      });
    }
  }
  if (conceptos.length === 0) throw new Error('No se encontraron los conceptos indicados.');

  const user = await sb.auth.getUser();
  const revisadoPor = user.data.user?.id ?? null;

  for (let i = 0; i < conceptos.length; i += 100) {
    const lote = conceptos.slice(i, i + 100).map((c) => c.id);
    const { error } = await sb
      .from('cfdi_conceptos')
      .update({
        naturaleza_confirmada: entrada.naturaleza,
        clave_sugerida: entrada.claveSugerida ?? null,
        nota_revision: justificacion,
        confirmado_por: revisadoPor,
        confirmado_en: new Date().toISOString(),
      })
      .in('id', lote);
    if (error) throw new Error(`Actualizando conceptos del grupo: ${error.message}`);
  }

  const cfdiIds = [...new Set(conceptos.map((c) => c.cfdi_document_id))];
  const uuids: string[] = [];
  for (let i = 0; i < cfdiIds.length; i += 150) {
    const lote = cfdiIds.slice(i, i + 150);
    const { data } = await sb.from('cfdi_documents').select('uuid').in('id', lote);
    for (const f of data ?? []) uuids.push(String(f.uuid));
  }

  const motor = await ejecutarMotorFiscal({
    organizationId: conceptos[0].organization_id,
    legalEntityId: conceptos[0].legal_entity_id,
    soloUuids: uuids,
  });

  const efecto = new Map<string, { iva: number | null; isr: number | null }>();
  for (let i = 0; i < conceptos.length; i += 150) {
    const lote = conceptos.slice(i, i + 150).map((c) => c.id);
    const { data } = await sb
      .from('cfdi_hallazgos')
      .select('concepto_id, regla_codigo, importe_exigible')
      .in('concepto_id', lote)
      .eq('estado', 'abierto');
    for (const h of data ?? []) {
      const actual = efecto.get(String(h.concepto_id)) ?? { iva: null, isr: null };
      if (h.regla_codigo === 'RET-IVA-PF' && h.importe_exigible !== null) {
        actual.iva = Number(h.importe_exigible);
      }
      if (String(h.regla_codigo).startsWith('RET-ISR') && h.importe_exigible !== null) {
        actual.isr = Number(h.importe_exigible);
      }
      efecto.set(String(h.concepto_id), actual);
    }
  }

  const filas = conceptos.map((c) => {
    const e = efecto.get(c.id);
    return {
      organization_id: c.organization_id,
      legal_entity_id: c.legal_entity_id,
      concepto_id: c.id,
      cfdi_document_id: c.cfdi_document_id,
      naturaleza_anterior: c.naturaleza_confirmada,
      naturaleza_nueva: entrada.naturaleza,
      clave_sugerida: entrada.claveSugerida ?? null,
      justificacion,
      hallazgos_generados: 0,
      hallazgos_actualizados: 0,
      hallazgos_cerrados: 0,
      importe_exigible_iva: e?.iva ?? null,
      importe_exigible_isr: e?.isr ?? null,
      revisado_por: revisadoPor,
      catalogo_version: c.catalogo_version,
    };
  });
  for (let i = 0; i < filas.length; i += 100) {
    const { error } = await sb.from('cfdi_concepto_revisiones').insert(filas.slice(i, i + 100));
    if (error) throw new Error(`Guardando el historial del grupo: ${error.message}`);
  }

  // UN evento de auditoría para el grupo, no uno por concepto: la decisión fue una
  // sola. Si se auditara por concepto, 64 filas dirían lo mismo y la cadena dejaría de
  // ser legible. El detalle queda en `concepto_ids`.
  await registrarDecisionAudit({
    organizationId: conceptos[0].organization_id,
    legalEntityId: conceptos[0].legal_entity_id,
    eventType: 'concept_reviewed',
    entityType: 'cfdi_concepto',
    entityId: null,
    payload: {
      modo: 'grupo',
      conceptos_revisados: conceptos.length,
      facturas_afectadas: cfdiIds.length,
      concepto_ids: conceptos.map((c) => c.id),
      naturaleza_nueva: entrada.naturaleza,
      clave_sugerida: entrada.claveSugerida ?? null,
      justificacion,
      importe_exigible_iva_total: filas.reduce((a, f) => a + (f.importe_exigible_iva ?? 0), 0),
      importe_exigible_isr_total: filas.reduce((a, f) => a + (f.importe_exigible_isr ?? 0), 0),
    },
  });

  return {
    conceptos_revisados: conceptos.length,
    facturas_afectadas: cfdiIds.length,
    hallazgos_generados: motor.hallazgos_generados,
    hallazgos_actualizados: motor.hallazgos_actualizados,
    hallazgos_cerrados: motor.hallazgos_cerrados,
    importe_exigible_iva_total: filas.reduce((a, f) => a + (f.importe_exigible_iva ?? 0), 0),
    importe_exigible_isr_total: filas.reduce((a, f) => a + (f.importe_exigible_isr ?? 0), 0),
  };
}
