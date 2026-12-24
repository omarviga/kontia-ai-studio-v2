/**
 * KONTIA — Conciliación MANUAL
 * ---------------------------------------------------------------------------
 * El motor automático se niega a adivinar cuando hay ambigüedad, y hace bien. Pero
 * hay casos donde un humano SÍ puede decidir con la información del banco.
 *
 * CASO REAL QUE LO MOTIVA
 *
 * Movimiento: `N06 PAGO CUENTA DE TERCERO BNET 0106941001 moto honda` por $289,000.00.
 * Existen TRES CFDI de POWER MOTO por exactamente $289,000.00: el anticipo (tipo I), la
 * aplicación del anticipo (tipo E) y la factura del vehículo (tipo I). Cualquier
 * empate por importe es ambiguo por construcción; el motor no propone match y lo deja
 * a revisión.
 *
 * Este servicio:
 *   1. BUSCA candidatos para un movimiento (por importe, tipo y contraparte).
 *   2. Registra la elección humana como match `manual` con confianza 100, enlaza los
 *      CFDI y genera la póliza en `draft`.
 *
 * La decisión queda atribuida al usuario que la tomó: no es un match automático.
 */
import { getSupabase } from '@/kontia/lib/supabase';
import { generarUuid } from '@/kontia/lib/uuid';
import {
  buildProposedJournalEntry,
  type MatchingContext,
} from '@/kontia/services/reconciliationEngine';
import {
  etiquetaCuentaBancaria,
  verificarVinculoParaFecha,
} from '@/kontia/services/contabilidad/bloqueoSinVinculo';
import type { VinculoFlujo } from '@/kontia/services/contabilidad/resolverCorrespondencia';
import {
  conCompatSatPolizaType,
  sinCampoSatPolizaType,
} from '@/kontia/services/contabilidad/journalPolizaCompat';
import type {
  BankTransaction,
  CfdiDocument,
  ChartOfAccount,
  FiscalPeriod,
  ReconciliationMatch,
} from '@/kontia/types/kontia';

export interface CandidatoCfdi {
  cfdi_document_id: string;
  uuid: string;
  cfdi_type: string;
  issue_date: string;
  issuer_rfc: string;
  issuer_name: string;
  total_amount: number;
  subtotal_amount: number;
  /** Lo que falta por conciliar del comprobante. */
  remanente: number;
  /** Descripción del primer concepto, para reconocer la operación. */
  descripcion: string | null;
  clave_prodserv: string | null;
  /** Diferencia absoluta contra el importe del movimiento. 0 = exacto. */
  diferencia: number;
}

/**
 * Busca CFDI candidatos para un movimiento.
 *
 * Criterio:
 *   · mismo sentido: `credit` (depósito) → CFDI EMITIDOS por la entidad;
 *     `debit` (pago) → CFDI RECIBIDOS por la entidad.
 *   · importe dentro de la tolerancia (por omisión 2 %), ordenados por cercanía.
 *   · se excluyen los comprobantes ya conciliados por completo.
 *
 * NO decide: devuelve la lista para que el humano elija.
 */
export async function buscarCandidatos(params: {
  legalEntityId: string;
  transactionId: string;
  tolerancia?: number;
  signal?: AbortSignal;
}): Promise<CandidatoCfdi[]> {
  const sb = getSupabase();
  const signal=params.signal??new AbortController().signal;
  const tolerancia = params.tolerancia ?? 0.02;

  const { data: tx, error: errTx } = await sb
    .from('bank_transactions')
    .select('id, amount, transaction_type, transaction_date, description, legal_entity_id')
    .eq('id', params.transactionId)
    .eq('legal_entity_id', params.legalEntityId)
    .abortSignal(signal).single();
  if (errTx || !tx) throw new Error(`No se encontró el movimiento: ${errTx?.message ?? ''}`);

  const { data: entidad, error: errEnt } = await sb
    .from('legal_entities')
    .select('rfc')
    .eq('id', params.legalEntityId)
    .abortSignal(signal).single();
  if (errEnt || !entidad) throw new Error(`No se encontró la entidad: ${errEnt?.message ?? ''}`);

  const importe = Number(tx.amount ?? 0);
  const margen = importe * tolerancia;
  const esDeposito = String(tx.transaction_type) === 'credit';

  let consulta = sb
    .from('cfdi_documents')
    .select('id, uuid, cfdi_type, issue_date, issuer_rfc, issuer_name, total_amount, subtotal_amount')
    .eq('legal_entity_id', params.legalEntityId)
    .gte('total_amount', importe - margen)
    .lte('total_amount', importe + margen);

  // Sentido del movimiento: un depósito cobra lo que EMITIMOS; un pago liquida lo
  // que RECIBIMOS.
  consulta = esDeposito
    ? consulta.eq('issuer_rfc', String(entidad.rfc))
    : consulta.eq('receiver_rfc', String(entidad.rfc));

  const { data: cfdis, error: errCfdi } = await consulta.abortSignal(signal);
  if (errCfdi) throw new Error(`Buscando CFDI candidatos: ${errCfdi.message}`);
  if (!cfdis || cfdis.length === 0) return [];

  // Remanente: lo ya asignado por otros matches no puede reutilizarse.
  const ids = cfdis.map((c) => String(c.id));
  const { data: enlaces,error:errEnlaces } = await sb
    .from('match_cfdi_links')
    .select('cfdi_document_id, allocated_amount')
    .in('cfdi_document_id', ids).abortSignal(signal);
  if(errEnlaces)throw new Error('No se pudieron verificar los importes ya asignados: '+errEnlaces.message);
  const asignado = new Map<string, number>();
  for (const e of enlaces ?? []) {
    const id = String(e.cfdi_document_id);
    asignado.set(id, (asignado.get(id) ?? 0) + Number(e.allocated_amount ?? 0));
  }

  const { data: conceptos,error:errConceptos } = await sb
    .from('cfdi_conceptos')
    .select('cfdi_document_id, clave_prodserv, descripcion_cfdi')
    .in('cfdi_document_id', ids).abortSignal(signal);
  if(errConceptos)throw new Error('No se pudieron consultar los conceptos de las facturas: '+errConceptos.message);
  const primerConcepto = new Map<string, { clave: string; descripcion: string }>();
  for (const c of conceptos ?? []) {
    const id = String(c.cfdi_document_id);
    if (!primerConcepto.has(id)) {
      primerConcepto.set(id, {
        clave: String(c.clave_prodserv ?? ''),
        descripcion: String(c.descripcion_cfdi ?? ''),
      });
    }
  }

  return cfdis
    .map((c) => {
      const id = String(c.id);
      const total = Number(c.total_amount ?? 0);
      const remanente = Math.max(0, total - (asignado.get(id) ?? 0));
      const concepto = primerConcepto.get(id);
      return {
        cfdi_document_id: id,
        uuid: String(c.uuid),
        cfdi_type: String(c.cfdi_type),
        issue_date: String(c.issue_date ?? '').slice(0, 10),
        issuer_rfc: String(c.issuer_rfc ?? ''),
        issuer_name: String(c.issuer_name ?? ''),
        total_amount: total,
        subtotal_amount: Number(c.subtotal_amount ?? 0),
        remanente,
        descripcion: concepto?.descripcion ?? null,
        clave_prodserv: concepto?.clave ?? null,
        diferencia: Math.abs(total - importe),
      };
    })
    // Un comprobante ya conciliado por completo no es candidato.
    .filter((c) => c.remanente > 0.01)
    .sort((a, b) => a.diferencia - b.diferencia || a.issue_date.localeCompare(b.issue_date));
}

export interface ResultadoMatchManual {
  match_id: string;
  journal_entry_id: string | null;
  cfdis_enlazados: number;
  importe_asignado: number;
  poliza_creada: boolean;
  motivo_sin_poliza: string | null;
}

/**
 * Registra una conciliación manual: el humano eligió el o los CFDI.
 *
 * Escribe el match con `strategy = 'manual'` y confianza 100 (la decisión no es una
 * estimación), enlaza los comprobantes y genera la póliza en `draft`.
 *
 * La asignación se reparte en orden y CAPEADA al remanente de cada CFDI: nunca se
 * enlaza más dinero del que vale un comprobante.
 */
export async function crearMatchManual(params: {
  organizationId: string;
  legalEntityId: string;
  transactionId: string;
  cfdiIds: string[];
  /** Opcional: si se omite se usa el usuario autenticado de la sesión. */
  userId?: string;
  explicacion?: string;
}): Promise<ResultadoMatchManual> {
  const ids = [...new Set((params.cfdiIds ?? []).filter(Boolean))];
  if (ids.length === 0) throw new Error('Elige al menos un CFDI para conciliar.');

  const sb = getSupabase();
  // El autor de la decisión: el indicado o el usuario de la sesión actual. La UI no
  // necesita pasarlo; el CLI puede forzarlo para pruebas.
  const userId = params.userId ?? (await sb.auth.getUser()).data.user?.id ?? '';

  const { data: tx, error: errTx } = await sb
    .from('bank_transactions')
    .select('*')
    .eq('id', params.transactionId)
    .eq('legal_entity_id', params.legalEntityId)
    .single();
  if (errTx || !tx) throw new Error(`No se encontró el movimiento: ${errTx?.message ?? ''}`);

  const { data: cfdis, error: errCfdi } = await sb
    .from('cfdi_documents')
    .select('*')
    .in('id', ids)
    .eq('legal_entity_id', params.legalEntityId);
  if (errCfdi) throw new Error(`Leyendo los CFDI elegidos: ${errCfdi.message}`);
  if (!cfdis || cfdis.length !== ids.length) {
    throw new Error('Alguno de los CFDI elegidos no pertenece a esta entidad.');
  }

  // Remanente de cada comprobante antes de asignar.
  const { data: enlacesPrevios } = await sb
    .from('match_cfdi_links')
    .select('cfdi_document_id, allocated_amount')
    .in('cfdi_document_id', ids);
  const asignadoPrevio = new Map<string, number>();
  for (const e of enlacesPrevios ?? []) {
    const id = String(e.cfdi_document_id);
    asignadoPrevio.set(id, (asignadoPrevio.get(id) ?? 0) + Number(e.allocated_amount ?? 0));
  }

  const porId = new Map(cfdis.map((c) => [String(c.id), c]));
  const importeMovimiento = Number(tx.amount ?? 0);
  let disponible = importeMovimiento;
  const asignaciones: Array<{ cfdi_document_id: string; allocated_amount: number }> = [];
  let importeAsignado = 0;

  for (const id of ids) {
    const cfdi = porId.get(id);
    if (!cfdi) continue;
    const remanente = Math.max(
      0,
      Number(cfdi.total_amount ?? 0) - (asignadoPrevio.get(id) ?? 0)
    );
    const aAsignar = Math.min(remanente, disponible);
    if (aAsignar <= 0.005) continue;
    asignaciones.push({ cfdi_document_id: id, allocated_amount: aAsignar });
    importeAsignado += aAsignar;
    disponible -= aAsignar;
    if (disponible <= 0.005) break;
  }
  if (asignaciones.length === 0) {
    throw new Error('Los CFDI elegidos no tienen remanente por conciliar.');
  }

  // ------------------------------------------------ Periodo fiscal
  // `reconciliation_sessions.fiscal_period_id` es NOT NULL: se resuelve ANTES de crear
  // la sesión. Sin periodo no hay dónde asentar la operación y se falla temprano.
  const fecha = String(tx.transaction_date ?? '').slice(0, 10);
  const [anio, mes] = fecha.split('-').map((n) => Number(n));
  const { data: periodo } = await sb
    .from('fiscal_periods')
    .select('id, fiscal_year, month, status')
    .eq('legal_entity_id', params.legalEntityId)
    .eq('fiscal_year', anio)
    .eq('month', mes)
    .maybeSingle();
  if (!periodo?.id) {
    throw new Error(`No existe periodo fiscal para ${fecha}: no se puede conciliar.`);
  }

  // Bloqueo sin vínculo: no se crea un match manual confirmable sin borrador.
  const { data: vinculosPrevios, error: errVinculosPrevios } = await sb
    .from('bank_account_links')
    .select('id, bank_account_id, account_id, valid_from, valid_to')
    .eq('legal_entity_id', params.legalEntityId);
  if (errVinculosPrevios) {
    throw new Error(`Leyendo correspondencia bancaria-contable: ${errVinculosPrevios.message}`);
  }
  const correspondenciaPrevia: VinculoFlujo[] = (vinculosPrevios ?? []).map((l) => ({
    id: String(l.id),
    bankAccountId: String(l.bank_account_id),
    accountId: String(l.account_id),
    validFrom: String(l.valid_from),
    validTo: l.valid_to ? String(l.valid_to) : null,
  }));
  const { data: bancoManual } = await sb
    .from('bank_accounts')
    .select('bank_name, account_number')
    .eq('id', String(tx.bank_account_id))
    .maybeSingle();
  const verificacionManual = verificarVinculoParaFecha(
    correspondenciaPrevia,
    String(tx.bank_account_id),
    fecha,
    etiquetaCuentaBancaria(
      bancoManual?.bank_name as string | undefined,
      bancoManual?.account_number as string | undefined
    )
  );
  if (verificacionManual.bloqueado) {
    throw new Error(verificacionManual.mensaje ?? 'La cuenta bancaria no está vinculada a una cuenta contable.');
  }

  // Sesión de conciliación manual.
  //
  // `reconciliation_sessions` representa el cierre de un periodo y exige los saldos
  // del extracto y del mayor (`bank_statement_balance`, `ledger_balance`,
  // `difference`). Un match manual NO es un cierre de periodo: es una decisión dentro
  // de uno. Por eso se REUTILIZA la sesión más reciente del periodo si existe, y sólo
  // si no hay ninguna se crea una con saldos en 0 —declarándolo en el status— en lugar
  // de inventar cifras de conciliación.
  const { data: sesionPrevia } = await sb
    .from('reconciliation_sessions')
    .select('id')
    .eq('legal_entity_id', params.legalEntityId)
    .eq('fiscal_period_id', String(periodo.id))
    .order('created_at', { ascending: false })
    .limit(1);

  let sessionId = sesionPrevia?.[0]?.id ? String(sesionPrevia[0].id) : '';
  if (!sessionId) {
    sessionId = generarUuid();
    const { error: errSesion } = await sb.from('reconciliation_sessions').insert({
      id: sessionId,
      organization_id: params.organizationId,
      legal_entity_id: params.legalEntityId,
      bank_account_id: String(tx.bank_account_id),
      fiscal_period_id: String(periodo.id),
      period_start: fecha,
      period_end: fecha,
      // Saldos en 0 a propósito: esta sesión sólo aloja una decisión manual, no un
      // cierre de periodo. Un 0 explícito es más honesto que una cifra inventada.
      bank_statement_balance: 0,
      ledger_balance: 0,
      difference: 0,
      status: 'in_progress',
    });
    if (errSesion) throw new Error(`Creando la sesión manual: ${errSesion.message}`);
  }

  const matchId = generarUuid();
  const { error: errMatch } = await sb.from('reconciliation_matches').insert({
    id: matchId,
    organization_id: params.organizationId,
    legal_entity_id: params.legalEntityId,
    session_id: sessionId,
    bank_transaction_id: params.transactionId,
    strategy: 'manual',
    confidence_score: 100,
    score_breakdown: { manual: 100 },
    explanation:
      params.explicacion ??
      `Match MANUAL: un usuario eligió ${asignaciones.length} CFDI para un movimiento ` +
        `de $${importeMovimiento.toFixed(2)}. No es una estimación del motor.`,
    // `manual_override` es el estado que el motor automático PRESERVA al re-ejecutar:
    // una decisión humana no debe borrarse por un recálculo.
    status: 'manual_override',
  });
  if (errMatch) throw new Error(`Insertando el match manual: ${errMatch.message}`);

  const { error: errEnlaces } = await sb.from('match_cfdi_links').insert(
    asignaciones.map((a) => ({
      organization_id: params.organizationId,
      legal_entity_id: params.legalEntityId,
      match_id: matchId,
      cfdi_document_id: a.cfdi_document_id,
      allocated_amount: a.allocated_amount,
    }))
  );
  if (errEnlaces) throw new Error(`Enlazando los CFDI: ${errEnlaces.message}`);

  // ------------------------------------------------ Póliza en draft
  // El periodo ya se resolvió arriba (es obligatorio para la sesión).
  const { data: catalogo } = await sb
    .from('chart_of_accounts')
    .select('*')
    .eq('legal_entity_id', params.legalEntityId);

  const { data: vinculos, error: errVinculos } = await sb
    .from('bank_account_links')
    .select('id, bank_account_id, account_id, valid_from, valid_to')
    .eq('legal_entity_id', params.legalEntityId);
  if (errVinculos) {
    throw new Error(`Leyendo correspondencia bancaria-contable: ${errVinculos.message}`);
  }
  const correspondencia = (vinculos ?? []).map((l) => ({
    id: String(l.id),
    bankAccountId: String(l.bank_account_id),
    accountId: String(l.account_id),
    validFrom: String(l.valid_from),
    validTo: l.valid_to ? String(l.valid_to) : null,
  }));

  const matchParaPoliza = {
    id: matchId,
    organization_id: params.organizationId,
    legal_entity_id: params.legalEntityId,
    session_id: sessionId,
    bank_transaction_id: params.transactionId,
    strategy: 'manual',
    confidence_score: 100,
    score_breakdown: { manual: 100 },
    explanation: 'Match manual',
    status: 'proposed',
    cfdi_links: asignaciones.map((a) => ({
      id: generarUuid(),
      organization_id: params.organizationId,
      legal_entity_id: params.legalEntityId,
      match_id: matchId,
      cfdi_document_id: a.cfdi_document_id,
      allocated_amount: a.allocated_amount,
      cfdi: porId.get(a.cfdi_document_id) as unknown as CfdiDocument,
      created_at: new Date().toISOString(),
    })),
    created_at: new Date().toISOString(),
  } as unknown as ReconciliationMatch;

  let poliza;
  try {
    poliza = buildProposedJournalEntry(
      matchParaPoliza,
      tx as unknown as BankTransaction,
      (catalogo ?? []) as unknown as ChartOfAccount[],
      String(periodo.id),
      correspondencia
    );
  } catch (e) {
    return {
      match_id: matchId,
      journal_entry_id: null,
      cfdis_enlazados: asignaciones.length,
      importe_asignado: importeAsignado,
      poliza_creada: false,
      motivo_sin_poliza: e instanceof Error ? e.message : String(e),
    };
  }

  const entryId = generarUuid();
  const entryType = String(tx.transaction_type) === 'credit' ? 'ingreso' : 'egreso';
  const { data: ultimo } = await sb
    .from('journal_entries')
    .select('entry_number')
    .eq('legal_entity_id', params.legalEntityId)
    .eq('entry_type', entryType)
    .order('entry_number', { ascending: false })
    .limit(1);
  const entryNumber = Number(ultimo?.[0]?.entry_number ?? 0) + 1;

  const payloadEntry = {
    id: entryId,
    organization_id: params.organizationId,
    legal_entity_id: params.legalEntityId,
    fiscal_period_id: String(periodo.id),
    entry_number: entryNumber,
    entry_date: tx.transaction_date,
    entry_type: entryType,
    sat_poliza_type: entryType === 'ingreso' ? 'I' : 'E',
    concept: poliza.concept ?? 'Conciliación manual',
    status: 'draft',
    reconciliation_match_id: matchId,
    created_by: userId,
  };
  const { error: errEntry } = await conCompatSatPolizaType(
    () => sb.from('journal_entries').insert(payloadEntry),
    () => sb.from('journal_entries').insert(sinCampoSatPolizaType(payloadEntry)),
  );
  if (errEntry) throw new Error(`Creando la póliza manual: ${errEntry.message}`);

  const lineas = (poliza.lines ?? [])
    .filter((l) => {
      const debe = Number(l.debit ?? 0);
      const haber = Number(l.credit ?? 0);
      return (debe > 0 && haber === 0) || (haber > 0 && debe === 0);
    })
    .map((l, i) => ({
      organization_id: params.organizationId,
      legal_entity_id: params.legalEntityId,
      journal_entry_id: entryId,
      account_id: l.account_id,
      concept: l.concept ?? 'Partida',
      debit: Number(l.debit ?? 0),
      credit: Number(l.credit ?? 0),
      line_number: i + 1,
    }));

  if (lineas.length > 0) {
    const { error: errLineas } = await sb.from('journal_lines').insert(lineas);
    if (errLineas) {
      await sb.from('journal_entries').delete().eq('id', entryId);
      throw new Error(`Insertando las partidas de la póliza manual: ${errLineas.message}`);
    }
  }

  return {
    match_id: matchId,
    journal_entry_id: entryId,
    cfdis_enlazados: asignaciones.length,
    importe_asignado: importeAsignado,
    poliza_creada: lineas.length > 0,
    motivo_sin_poliza: lineas.length > 0 ? null : 'La póliza quedó sin partidas válidas.',
  };
}

/** Contexto mínimo para construir la póliza (no usado aún, reservado). */
export type { MatchingContext, FiscalPeriod };
