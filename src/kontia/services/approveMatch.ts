// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Aprobación de matches (persistencia real)
 * ---------------------------------------------------------------------------
 * DEFECTO QUE CORRIGE
 *
 * `handleApproveMatch` en la página sólo hacía `setState`: la UI mostraba
 * «Conciliados (1)» y un toast de éxito, pero la base quedaba intacta. Recargar
 * devolvía «Conciliados (0)», el match seguía `proposed` y la póliza `draft`.
 *
 * Se detectó USANDO la UI (clic en «Aprobar» + recarga), no con `tsc`: el código
 * compilaba y el tipo era correcto, pero no persistía nada. El propio toast lo
 * admitía: «quedó marcada como contabilizada en pantalla».
 *
 * QUÉ HACE
 *
 * Una aprobación toca TRES tablas y debe hacerlo como una sola decisión:
 *
 *   1. `reconciliation_matches`  → status 'confirmed', approved_at, approved_by
 *   2. `bank_transactions`       → status 'reconciled'
 *   3. `journal_entries`         → status 'posted', posted_at, posted_by
 *
 * Si se actualiza el match pero no la póliza, el estado queda incoherente: un match
 * confirmado con póliza en borrador. Por eso el servicio devuelve cuántas filas tocó
 * de cada tabla y el llamador puede detectar una actualización parcial.
 *
 * Un matiz respecto al SQL de referencia: el movimiento bancario NO se busca en
 * `match_cfdi_links` (esa tabla enlaza CFDI, no movimientos). El movimiento está en
 * `reconciliation_matches.bank_transaction_id`.
 *
 * IDEMPOTENCIA
 *
 * Aprobar dos veces no duplica ni reescribe `approved_at`: la primera aprobación
 * manda. No es una transición reversible: no existe desaprobar.
 */
import { getSupabase } from '@/kontia/lib/supabase';
import { generarUuid } from '@/kontia/lib/uuid';
import { registrarDecisionAudit } from './auditDecision';
import { construirBorradorRegenerado, necesitaBorrador } from './regenerarBorradorMatch';
import { etiquetaCuentaBancaria } from './contabilidad/bloqueoSinVinculo';
import {
  conCompatSatPolizaType,
  sinCampoSatPolizaType,
} from './contabilidad/journalPolizaCompat';
import type {
  BankTransaction,
  CfdiDocument,
  ChartOfAccount,
  ReconciliationMatch,
} from '@/kontia/types/kontia';
import type { VinculoFlujo } from './contabilidad/resolverCorrespondencia';

export interface ResultadoAprobacion {
  match_id: string;
  /** true si el match YA estaba confirmado y no se reescribió nada. */
  ya_estaba_confirmado: boolean;
  match_actualizado: boolean;
  transaccion_actualizada: boolean;
  polizas_actualizadas: number;
  /** true si se reconstruyó el borrador que le faltaba al match. */
  poliza_regenerada?: boolean;
  /** Incoherencias detectadas (p. ej. match confirmado sin póliza). */
  advertencias: string[];
}

type FilaMatch = Record<string, unknown>;

/**
 * Asegura que el match tenga póliza en borrador; si no la tiene, la
 * regenera con `buildProposedJournalEntry` (vía construirBorradorRegenerado).
 * Lanza el error de bloqueo si la cuenta sigue sin vínculo.
 */
async function asegurarBorrador(
  sb: ReturnType<typeof getSupabase>,
  match: FilaMatch,
  userId: string
): Promise<{ creada: boolean }> {
  const matchId = String(match.id);
  const { data: existentes } = await sb
    .from('journal_entries')
    .select('id, status')
    .eq('reconciliation_match_id', matchId);
  if ((existentes ?? []).length > 0) return { creada: false };

  const { data: tx, error: errTx } = await sb
    .from('bank_transactions')
    .select('*')
    .eq('id', String(match.bank_transaction_id))
    .single();
  if (errTx || !tx) throw new Error(`No se encontró el movimiento del match: ${errTx?.message ?? ''}`);

  const [
    { data: enlaces },
    { data: catalogo, error: errCatalogo },
    { data: vinculos, error: errVinculos },
    { data: banco },
  ] = await Promise.all([
    sb.from('match_cfdi_links').select('id, cfdi_document_id, allocated_amount').eq('match_id', matchId),
    sb.from('chart_of_accounts').select('*').eq('legal_entity_id', String(match.legal_entity_id)).eq('is_active', true),
    sb.from('bank_account_links').select('id, bank_account_id, account_id, valid_from, valid_to').eq('legal_entity_id', String(match.legal_entity_id)),
    sb.from('bank_accounts').select('bank_name, account_number').eq('id', String(tx.bank_account_id)).maybeSingle(),
  ]);
  if (errCatalogo) throw new Error(`Leyendo catálogo contable: ${errCatalogo.message}`);
  if (errVinculos) throw new Error(`Leyendo correspondencia bancaria-contable: ${errVinculos.message}`);

  const cfdiIds = (enlaces ?? []).map((l) => String(l.cfdi_document_id));
  const { data: cfdis } = cfdiIds.length
    ? await sb.from('cfdi_documents').select('*').in('id', cfdiIds)
    : { data: [] as Array<Record<string, unknown>> };
  const cfdiPorId = new Map((cfdis ?? []).map((c) => [String(c.id), c]));

  let fiscalPeriodId = '';
  if (match.session_id) {
    const { data: sesion } = await sb
      .from('reconciliation_sessions')
      .select('fiscal_period_id')
      .eq('id', String(match.session_id))
      .maybeSingle();
    fiscalPeriodId = sesion?.fiscal_period_id ? String(sesion.fiscal_period_id) : '';
  }
  if (!fiscalPeriodId) {
    const fecha = String(tx.transaction_date ?? '').slice(0, 10);
    const [anio, mes] = fecha.split('-').map(Number);
    const { data: periodo } = await sb
      .from('fiscal_periods')
      .select('id')
      .eq('legal_entity_id', String(match.legal_entity_id))
      .eq('fiscal_year', anio)
      .eq('month', mes)
      .maybeSingle();
    fiscalPeriodId = periodo?.id ? String(periodo.id) : '';
  }
  if (!fiscalPeriodId) throw new Error('No se encontró el periodo fiscal del movimiento para regenerar la póliza.');

  const correspondencia: VinculoFlujo[] = (vinculos ?? []).map((l) => ({
    id: String(l.id),
    bankAccountId: String(l.bank_account_id),
    accountId: String(l.account_id),
    validFrom: String(l.valid_from),
    validTo: l.valid_to ? String(l.valid_to) : null,
  }));
  const etiqueta = etiquetaCuentaBancaria(
    banco?.bank_name as string | undefined,
    banco?.account_number as string | undefined
  );

  const matchParaPoliza = {
    id: matchId,
    organization_id: String(match.organization_id),
    legal_entity_id: String(match.legal_entity_id),
    session_id: String(match.session_id ?? ''),
    bank_transaction_id: String(match.bank_transaction_id),
    strategy: String(match.strategy ?? 'exact_1_1'),
    confidence_score: Number(match.confidence_score ?? 100),
    score_breakdown: (match.score_breakdown as ReconciliationMatch['score_breakdown']) ?? { amount: 0, rfc: 0, date: 0, fiscal: 0, history: 0, sat: 0, total: 0 },
    explanation: String(match.explanation ?? ''),
    status: String(match.status),
    cfdi_links: (enlaces ?? []).map((l) => ({
      id: String(l.id),
      organization_id: String(match.organization_id),
      legal_entity_id: String(match.legal_entity_id),
      match_id: matchId,
      cfdi_document_id: String(l.cfdi_document_id),
      allocated_amount: Number(l.allocated_amount ?? 0),
      cfdi: cfdiPorId.get(String(l.cfdi_document_id)) as unknown as CfdiDocument,
    })),
    created_at: String(match.created_at ?? new Date().toISOString()),
  } as unknown as ReconciliationMatch;

  const poliza = construirBorradorRegenerado(
    matchParaPoliza,
    tx as unknown as BankTransaction,
    (catalogo ?? []) as unknown as ChartOfAccount[],
    fiscalPeriodId,
    correspondencia,
    etiqueta
  );

  const entryId = generarUuid();
  const entryType = String(tx.transaction_type) === 'credit' ? 'ingreso' : 'egreso';
  const { data: ultimo } = await sb
    .from('journal_entries')
    .select('entry_number')
    .eq('legal_entity_id', String(match.legal_entity_id))
    .eq('entry_type', entryType)
    .order('entry_number', { ascending: false })
    .limit(1);
  const entryNumber = Number(ultimo?.[0]?.entry_number ?? 0) + 1;

  const payloadEntry = {
    id: entryId,
    organization_id: String(match.organization_id),
    legal_entity_id: String(match.legal_entity_id),
    fiscal_period_id: fiscalPeriodId,
    entry_number: entryNumber,
    entry_date: tx.transaction_date,
    entry_type: entryType,
    sat_poliza_type: entryType === 'ingreso' ? 'I' : 'E',
    concept: poliza.concept ?? 'Conciliación regenerada',
    status: 'draft',
    reconciliation_match_id: matchId,
    created_by: userId,
  };
  const { error: errEntry } = await conCompatSatPolizaType(
    () => sb.from('journal_entries').insert(payloadEntry),
    () => sb.from('journal_entries').insert(sinCampoSatPolizaType(payloadEntry)),
  );
  if (errEntry) throw new Error(`Creando la póliza regenerada: ${errEntry.message}`);

  const filasLinea = (poliza.lines ?? []).map((l, i) => ({
    organization_id: String(match.organization_id),
    legal_entity_id: String(match.legal_entity_id),
    journal_entry_id: entryId,
    account_id: l.account_id,
    concept: l.concept ?? 'Partida',
    debit: Number(l.debit ?? 0),
    credit: Number(l.credit ?? 0),
    line_number: i + 1,
  }));
  const { error: errLineas } = await sb.from('journal_lines').insert(filasLinea);
  if (errLineas) {
    await sb.from('journal_entries').delete().eq('id', entryId);
    throw new Error(`Insertando las partidas regeneradas: ${errLineas.message}`);
  }
  return { creada: true };
}

/**
 * Aprueba (confirma) un match y contabiliza su póliza.
 *
 * @param userId Opcional: si se omite se usa el usuario autenticado.
 * @throws si el match no existe o si no hay sesión.
 */
export async function approveMatch(params: {
  matchId: string;
  userId?: string;
}): Promise<ResultadoAprobacion> {
  if (!params.matchId) throw new Error('Falta el match a aprobar.');

  const sb = getSupabase();
  const userId = params.userId ?? (await sb.auth.getUser()).data.user?.id ?? '';
  if (!userId) throw new Error('No hay usuario autenticado para aprobar el match.');

  const { data: match, error: errMatch } = await sb
    .from('reconciliation_matches')
    .select('id, status, strategy, confidence_score, score_breakdown, explanation, session_id, created_at, bank_transaction_id, organization_id, legal_entity_id')
    .eq('id', params.matchId)
    .single();
  if (errMatch || !match) {
    throw new Error(`No se encontró el match: ${errMatch?.message ?? 'sin datos'}`);
  }

  if (String(match.status) === 'rejected') {
    throw new Error('El match está rechazado: no se puede aprobar. Crea uno nuevo.');
  }

  const advertencias: string[] = [];
  const ahoraPre = new Date().toISOString();

  // --- Invariante: sin borrador no se confirma (y un confirmado sin
  // borrador se repara). Si la cuenta sigue sin vínculo, asegurarBorrador
  // lanza el error de bloqueo y nada se confirma ni se contabiliza.
  const { data: polizasPrevias } = await sb
    .from('journal_entries')
    .select('id, status')
    .eq('reconciliation_match_id', params.matchId);
  let polizaRegenerada = false;
  if (necesitaBorrador(String(match.status), (polizasPrevias ?? []).length)) {
    polizaRegenerada = (await asegurarBorrador(sb, match as FilaMatch, userId)).creada;
  }

  // --- Confirmado sin póliza (heredado): regenerar + contabilizar. --------
  if (String(match.status) === 'confirmed') {
    const { data: borradores } = await sb
      .from('journal_entries')
      .select('id, status')
      .eq('reconciliation_match_id', params.matchId)
      .eq('status', 'draft');
    if ((borradores ?? []).length === 0 && !polizaRegenerada) {
      // Ya confirmado y con póliza contabilizada: idempotente de verdad.
      return {
        match_id: params.matchId,
        ya_estaba_confirmado: true,
        match_actualizado: false,
        transaccion_actualizada: false,
        polizas_actualizadas: 0,
        poliza_regenerada: false,
        advertencias: [],
      };
    }
    const { data: posteadas, error: errPost } = await sb
      .from('journal_entries')
      .update({ status: 'posted', posted_at: ahoraPre, posted_by: userId })
      .eq('reconciliation_match_id', params.matchId)
      .eq('status', 'draft')
      .select('id');
    if (errPost) throw new Error(`Contabilizando la póliza regenerada: ${errPost.message}`);
    let txActualizada = false;
    if (match.bank_transaction_id) {
      const { data: txUpd } = await sb
        .from('bank_transactions')
        .update({ status: 'reconciled' })
        .eq('id', String(match.bank_transaction_id))
        .eq('organization_id', String(match.organization_id))
        .select('id');
      txActualizada = (txUpd ?? []).length > 0;
    }
    await registrarDecisionAudit({
      organizationId: String(match.organization_id),
      legalEntityId: String(match.legal_entity_id),
      eventType: 'match_approved',
      entityType: 'reconciliation_match',
      entityId: params.matchId,
      payload: {
        match_id: params.matchId,
        bank_transaction_id: match.bank_transaction_id,
        polizas_contabilizadas: (posteadas ?? []).length,
        poliza_regenerada: polizaRegenerada,
        reparacion_confirmado_sin_poliza: true,
      },
    });
    return {
      match_id: params.matchId,
      ya_estaba_confirmado: true,
      match_actualizado: false,
      transaccion_actualizada: txActualizada,
      polizas_actualizadas: (posteadas ?? []).length,
      poliza_regenerada: polizaRegenerada,
      advertencias: [],
    };
  }

  const ahora = new Date().toISOString();

  // --- 1. Match ---------------------------------------------------------------
  const { data: actualizados, error: errUpdate } = await sb
    .from('reconciliation_matches')
    .update({ status: 'confirmed', approved_at: ahora, approved_by: userId })
    .eq('id', params.matchId)
    // Condición de carrera: sólo se confirma si sigue sin confirmar. Si otro usuario
    // lo aprobó entre la lectura y la escritura, esta actualización afecta 0 filas.
    .neq('status', 'confirmed')
    .select('id');
  if (errUpdate) throw new Error(`Confirmando el match: ${errUpdate.message}`);

  const matchActualizado = (actualizados ?? []).length > 0;
  if (!matchActualizado) {
    // Otro proceso lo confirmó primero: se reporta como idempotente, no como error.
    return {
      match_id: params.matchId,
      ya_estaba_confirmado: true,
      match_actualizado: false,
      transaccion_actualizada: false,
      polizas_actualizadas: 0,
      poliza_regenerada: polizaRegenerada,
      advertencias: ['El match fue confirmado por otro proceso durante la aprobación.'],
    };
  }

  // --- 2. Movimiento bancario -------------------------------------------------
  // El movimiento sale del propio match, NO de `match_cfdi_links` (esa tabla enlaza
  // CFDI, no movimientos bancarios).
  let transaccionActualizada = false;
  if (match.bank_transaction_id) {
    const { data: txActualizadas, error: errTx } = await sb
      .from('bank_transactions')
      .update({ status: 'reconciled' })
      .eq('id', String(match.bank_transaction_id))
      .eq('organization_id', String(match.organization_id))
      .select('id');
    if (errTx) {
      advertencias.push(`El match se confirmó pero el movimiento no: ${errTx.message}`);
    } else {
      transaccionActualizada = (txActualizadas ?? []).length > 0;
      if (!transaccionActualizada) {
        advertencias.push('El movimiento bancario del match no existe o no es accesible.');
      }
    }
  }

  // --- 3. Póliza contable -----------------------------------------------------
  const { data: polizasActualizadas, error: errPolizas } = await sb
    .from('journal_entries')
    .update({ status: 'posted', posted_at: ahora, posted_by: userId })
    .eq('reconciliation_match_id', params.matchId)
    .eq('status', 'draft')
    .select('id');
  if (errPolizas) {
    advertencias.push(`El match se confirmó pero la póliza no se contabilizó: ${errPolizas.message}`);
  }
  const polizas = (polizasActualizadas ?? []).length;
  if (polizas === 0) {
    advertencias.push('El match no tiene póliza en borrador que contabilizar.');
  }

  // --- 4. Auditoría -----------------------------------------------------------
  // Una aprobación sin evento en `audit_events` no se puede probar después. Si la
  // cadena falla, la aprobación YA está hecha: se informa como advertencia en lugar
  // de lanzar, pero nunca se oculta.
  const auditoria = await registrarDecisionAudit({
    organizationId: String(match.organization_id),
    legalEntityId: String(match.legal_entity_id),
    eventType: 'match_approved',
    entityType: 'reconciliation_match',
    entityId: params.matchId,
    payload: {
      match_id: params.matchId,
      bank_transaction_id: match.bank_transaction_id,
      polizas_contabilizadas: polizas,
      transaccion_actualizada: transaccionActualizada,
    },
  });
  if (!auditoria.ok) {
    advertencias.push(`La aprobación no se pudo auditar: ${auditoria.error}`);
  }

  return {
    match_id: params.matchId,
    ya_estaba_confirmado: false,
    match_actualizado: true,
    transaccion_actualizada: transaccionActualizada,
    polizas_actualizadas: polizas,
    poliza_regenerada: polizaRegenerada,
    advertencias,
  };
}

/** Acción explícita de reparación: regenera y contabiliza la póliza de un match sin borrador. */
export async function regenerarPolizaMatch(params: {
  matchId: string;
  userId?: string;
}): Promise<ResultadoAprobacion> {
  return approveMatch(params);
}

/** Revierte la contabilización de un match (para correcciones). No borra nada. */
export async function revertirAprobacion(params: {
  matchId: string;
  userId?: string;
}): Promise<{ match_revertido: boolean; polizas_revertidas: number; advertencias: string[] }> {
  const sb = getSupabase();
  const userId = params.userId ?? (await sb.auth.getUser()).data.user?.id ?? '';
  const advertencias: string[] = [];

  const { data: match } = await sb
    .from('reconciliation_matches')
    .select('id, status, strategy, bank_transaction_id, organization_id, legal_entity_id')
    .eq('id', params.matchId)
    .maybeSingle();
  if (!match) throw new Error('No se encontró el match.');

  // Al revertir hay que devolver el match a SU estado original, no siempre a
  // 'proposed'. Un match MANUAL nació como `manual_override`; dejarlo en 'proposed'
  // le quitaría el marcador que el motor automático respeta y una re-ejecución de la
  // conciliación podría sobrescribir una decisión humana. Medido por el candado.
  const estadoPrevio = String(match.strategy) === 'manual' ? 'manual_override' : 'proposed';

  const { data: revertidos, error } = await sb
    .from('reconciliation_matches')
    .update({ status: estadoPrevio, approved_at: null, approved_by: null })
    .eq('id', params.matchId)
    .eq('status', 'confirmed')
    .select('id');
  if (error) throw new Error(`Revirtiendo el match: ${error.message}`);

  if (match.bank_transaction_id) {
    const { error: errTx } = await sb
      .from('bank_transactions')
      .update({ status: 'pending' })
      .eq('id', String(match.bank_transaction_id))
      .eq('organization_id', String(match.organization_id));
    if (errTx) advertencias.push(`El movimiento no se revirtió: ${errTx.message}`);
  }

  const { data: polizas, error: errPol } = await sb
    .from('journal_entries')
    .update({ status: 'draft', posted_at: null, posted_by: null })
    .eq('reconciliation_match_id', params.matchId)
    .eq('status', 'posted')
    .select('id');
  if (errPol) advertencias.push(`Las pólizas no se revirtieron: ${errPol.message}`);

  const auditoria = await registrarDecisionAudit({
    organizationId: String(match.organization_id),
    legalEntityId: String(match.legal_entity_id ?? '') || null,
    eventType: 'journal_reversed',
    entityType: 'reconciliation_match',
    entityId: params.matchId,
    payload: {
      match_id: params.matchId,
      polizas_revertidas: (polizas ?? []).length,
      motivo: 'Reversión de la aprobación',
    },
  });
  if (!auditoria.ok) advertencias.push(`La reversión no se pudo auditar: ${auditoria.error}`);

  return {
    match_revertido: (revertidos ?? []).length > 0,
    polizas_revertidas: (polizas ?? []).length,
    advertencias,
  };
}

// ---------------------------------------------------------------------------
// Desvincular (persistente)
// ---------------------------------------------------------------------------
/**
 * Deshace un match propuesto.
 *
 * DEFECTO QUE CORRIGE
 *
 * `handleUnlinkMatch` sólo hacía `setState`: la UI quitaba el match y el movimiento
 * volvía a «pendiente», pero al recargar el vínculo seguía. Mismo patrón que tenía
 * «Aprobar».
 *
 * QUÉ HACE
 *
 *   1. Elimina `match_cfdi_links` → el CFDI recupera su remanente y vuelve a ser
 *      candidato en `buscarCandidatos`.
 *   2. Marca el match como `rejected` (NO lo borra: la decisión de descartarlo también
 *      es auditable).
 *   3. Devuelve el movimiento a `pending`.
 *   4. Elimina la póliza en `draft`. Una póliza que nunca se contabilizó no tiene
 *      efecto contable; si estuviera contabilizada se rechaza la operación, porque
 *      primero hay que revertir la aprobación.
 */
export async function unlinkMatch(params: {
  matchId: string;
  userId?: string;
}): Promise<{
  match_id: string;
  estado_anterior: string;
  cfdis_liberados: number;
  polizas_eliminadas: number;
  transaccion_actualizada: boolean;
}> {
  const sb = getSupabase();
  const userId = params.userId ?? (await sb.auth.getUser()).data.user?.id ?? '';

  const { data: match, error: errMatch } = await sb
    .from('reconciliation_matches')
    .select('id, status, strategy, bank_transaction_id, organization_id, legal_entity_id')
    .eq('id', params.matchId)
    .single();
  if (errMatch || !match) {
    throw new Error(`No se encontró el match: ${errMatch?.message ?? 'sin datos'}`);
  }

  const estadoAnterior = String(match.status);
  if (estadoAnterior === 'confirmed') {
    throw new Error(
      'El match está aprobado y su póliza contabilizada. Revierte la aprobación antes ' +
        'de desvincularlo.'
    );
  }
  if (estadoAnterior === 'rejected') {
    throw new Error('El match ya está desvinculado.');
  }

  // 1. Liberar los CFDI.
  const { data: liberados, error: errLinks } = await sb
    .from('match_cfdi_links')
    .delete()
    .eq('match_id', params.matchId)
    .select('id');
  if (errLinks) throw new Error(`Liberando los CFDI: ${errLinks.message}`);

  // 2. Marcar el match como rechazado (no se borra).
  const { error: errMatchUpd } = await sb
    .from('reconciliation_matches')
    .update({ status: 'rejected' })
    .eq('id', params.matchId);
  if (errMatchUpd) throw new Error(`Marcando el match como rechazado: ${errMatchUpd.message}`);

  // 3. Movimiento a pendiente.
  let transaccionActualizada = false;
  if (match.bank_transaction_id) {
    const { data: txUpd, error: errTx } = await sb
      .from('bank_transactions')
      .update({ status: 'pending' })
      .eq('id', String(match.bank_transaction_id))
      .eq('organization_id', String(match.organization_id))
      .select('id');
    if (!errTx) transaccionActualizada = (txUpd ?? []).length > 0;
  }

  // 4. Eliminar la póliza en borrador (nunca tuvo efecto contable).
  const { data: polizas } = await sb
    .from('journal_entries')
    .select('id, status')
    .eq('reconciliation_match_id', params.matchId);
  const posteadas = (polizas ?? []).filter((p) => p.status !== 'draft');
  if (posteadas.length > 0) {
    throw new Error(
      'El match tiene pólizas contabilizadas. Revierte la aprobación antes de desvincular.'
    );
  }
  const idsPolizas = (polizas ?? []).map((p) => String(p.id));
  let polizasEliminadas = 0;
  if (idsPolizas.length > 0) {
    await sb.from('journal_lines').delete().in('journal_entry_id', idsPolizas);
    const { data: borradas } = await sb
      .from('journal_entries')
      .delete()
      .in('id', idsPolizas)
      .select('id');
    polizasEliminadas = (borradas ?? []).length;
  }

  // Auditoría del descarte: desvincular también es una decisión.
  await registrarDecisionAudit({
    organizationId: String(match.organization_id),
    legalEntityId: String(match.legal_entity_id ?? '') || null,
    eventType: 'match_rejected',
    entityType: 'reconciliation_match',
    entityId: params.matchId,
    payload: {
      match_id: params.matchId,
      estado_anterior: estadoAnterior,
      cfdis_liberados: (liberados ?? []).length,
      polizas_eliminadas: polizasEliminadas,
    },
  });

  return {
    match_id: params.matchId,
    estado_anterior: estadoAnterior,
    cfdis_liberados: (liberados ?? []).length,
    polizas_eliminadas: polizasEliminadas,
    transaccion_actualizada: transaccionActualizada,
  };
}
