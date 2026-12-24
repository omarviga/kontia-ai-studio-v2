/**
 * KONTIA — Servicio de conciliación con persistencia
 * ---------------------------------------------------------------------------
 * Conecta el motor de razonamiento (`reconciliationEngine.ts`) con la base de
 * datos. Antes de esto el motor era una función pura: calculaba matches y pólizas
 * en memoria y nada llegaba a `reconciliation_matches`, `match_cfdi_links`,
 * `journal_entries` ni `journal_lines`. Las cuatro tablas estaban en 0 filas.
 *
 * QUÉ RESUELVE AL PERSISTIR
 *
 *  1. IDs. El motor genera IDs de TEXTO (`match-comp-<tx>`, `je-<tx>`,
 *     `link-<tx>-<cfdi>`), pero las columnas son `uuid`. Se generan UUIDs reales y
 *     se conservan las correspondencias en memoria.
 *
 *  2. `cfdi_links` anidados. El motor los devuelve DENTRO del match; la base los
 *     normaliza en `match_cfdi_links`. Se insertan por separado, con el
 *     `match_id` ya resuelto.
 *
 *  3. Prerrequisitos. El motor necesita `chart_of_accounts` y `fiscal_period_id`,
 *     y ninguna entidad los tenía. Se aseguran antes de empezar mediante las
 *     funciones de la migración 0019.
 *
 *  4. El CHECK de `journal_lines`. Exige `debit > 0 XOR credit > 0`. Una línea con
 *     ambos en 0 es rechazada, así que se valida ANTES de insertar en lugar de
 *     dejar que el lote falle con un error de constraint opaco.
 *
 * IDEMPOTENCIA
 *
 * Reejecutar la conciliación del mismo periodo no duplica: se borran los matches
 * `proposed` de la sesión y se recrean. Los matches `confirmed` o
 * `manual_override` NO se tocan — son decisiones humanas y no debe sobrescribirlas
 * un recálculo automático.
 */
import { getSupabase } from '@/kontia/lib/supabase';
import { generarUuid } from '@/kontia/lib/uuid';
import {
  buildProposedJournalEntry,
  evaluateTransactionMatch,
  type MatchingContext,
} from './reconciliationEngine';
import {
  evaluarBloqueoPorFechas,
  esErrorSinCorrespondencia,
  etiquetaCuentaBancaria,
} from './contabilidad/bloqueoSinVinculo';
import {
  conCompatSatPolizaType,
  sinCampoSatPolizaType,
} from './contabilidad/journalPolizaCompat';
import type {
  BankTransaction,
  CfdiDocument,
  ChartOfAccount,
  ExchangeRate,
  JournalEntry,
  ReconciliationMatch,
} from '@/kontia/types/kontia';

export interface ReconciliationRequest {
  organizationId: string;
  legalEntityId: string;
  bankAccountId: string;
  desde: string; // YYYY-MM-DD
  hasta: string; // YYYY-MM-DD
  userId: string;
}

export interface ReconciliationSummary {
  sessionId: string;
  transactions: number;
  cfdis: number;
  matches: number;
  /** Matches no persistidos por no tener candidato. */
  sinCandidato: number;
  /** Pólizas creadas en estado `draft`. */
  journalEntries: number;
  journalLines: number;
  /**
   * Matches cuyo catálogo contable no permitía construir la póliza (falta la
   * cuenta que exige la estrategia). El match queda registrado; sólo se omite el
   * asiento, con el motivo en `lineasDescartadas`.
   */
  polizasSinCuenta: number;
  /** Líneas descartadas por el CHECK de partida doble (debit/credit en 0). */
  lineasDescartadas: Array<{ match: string; motivo: string }>;
  /** Matches que ya existían como `confirmed` y no se tocaron. */
  matchesConfirmadosPreservados: number;
  cuentasSembradas: number;
  /** true si algún movimiento quedó bloqueado por falta de vínculo. */
  cuentaBloqueada: boolean;
  /** Mensaje accionable de bloqueo (vincular en /cuentas), si aplica. */
  mensajeBloqueo: string | null;
  /** Movimientos no conciliados por falta de vínculo vigente en su fecha. */
  movimientosBloqueadosSinVinculo: number;
}

/** Traduce errores de PostgREST a mensajes accionables, como en importService. */
function explain(error: { message: string; code?: string }, contexto: string): Error {
  if (error.code === '42501') {
    return new Error(
      `${contexto}: permisos insuficientes (42501). Revisa la membresía y las políticas RLS.`
    );
  }
  if (error.code === '23503') {
    return new Error(
      `${contexto}: referencia inexistente (23503). Probablemente falte el catálogo ` +
        'contable de la entidad: ejecuta seed_standard_chart_of_accounts.'
    );
  }
  if (error.code === '23514') {
    return new Error(
      `${contexto}: violación de CHECK (23514). En journal_lines, exactamente uno de ` +
        'debit/credit debe ser mayor que cero.'
    );
  }
  return new Error(`${contexto}: ${error.message}${error.code ? ` [${error.code}]` : ''}`);
}

/**
 * Ejecuta la conciliación de un periodo y la persiste.
 *
 * No lanza si no hay datos: devuelve un resumen con ceros. Lanza sólo si algo
 * impide el trabajo (permisos, prerrequisitos, error de escritura).
 */
export async function runReconciliation(
  req: ReconciliationRequest
): Promise<ReconciliationSummary> {
  const supabase = getSupabase();

  // -------------------------------------------------------------- 1. Entidades
  // Se leen con el cliente del usuario para que RLS valide la pertenencia.
  const { data: entidad, error: errEnt } = await supabase
    .from('legal_entities')
    .select('id, organization_id')
    .eq('id', req.legalEntityId)
    .eq('organization_id', req.organizationId)
    .maybeSingle();
  if (errEnt) throw explain(errEnt, 'Leyendo la entidad legal');
  if (!entidad) {
    throw new Error(
      `La entidad ${req.legalEntityId} no pertenece a la organización ${req.organizationId}.`
    );
  }

  // --------------------------------------------- 2. Prerrequisitos (migración 0019)
  // Catálogo contable: sin él, journal_lines.account_id viola FK.
  const { data: sembradas, error: errSeed } = await supabase.rpc(
    'seed_standard_chart_of_accounts',
    { p_organization_id: req.organizationId, p_legal_entity_id: req.legalEntityId }
  );
  if (errSeed) throw explain(errSeed, 'Sembrando el catálogo contable');

  // Periodo fiscal del primer día del rango: `fiscal_period_id` es NOT NULL.
  const { data: periodoId, error: errPeriodo } = await supabase.rpc(
    'get_or_create_fiscal_period',
    {
      p_organization_id: req.organizationId,
      p_legal_entity_id: req.legalEntityId,
      p_fecha: req.desde,
    }
  );
  if (errPeriodo) throw explain(errPeriodo, 'Obteniendo el periodo fiscal');
  if (!periodoId) throw new Error('No se pudo obtener ni crear el periodo fiscal.');

  // ------------------------------------------------------------- 3. Datos reales
  const { data: cuentas, error: errCuentas } = await supabase
    .from('chart_of_accounts')
    .select('*')
    .eq('legal_entity_id', req.legalEntityId)
    .eq('is_active', true);
  if (errCuentas) throw explain(errCuentas, 'Leyendo el catálogo contable');

  const { data: vinculos, error: errVinculos } = await supabase
    .from('bank_account_links')
    .select('id, bank_account_id, account_id, valid_from, valid_to')
    .eq('legal_entity_id', req.legalEntityId);
  if (errVinculos) throw explain(errVinculos, 'Leyendo correspondencia bancaria-contable');
  const correspondencia = (vinculos ?? []).map((l) => ({
    id: String(l.id),
    bankAccountId: String(l.bank_account_id),
    accountId: String(l.account_id),
    validFrom: String(l.valid_from),
    validTo: l.valid_to ? String(l.valid_to) : null,
  }));

  const { data: cuentaBancaria } = await supabase
    .from('bank_accounts')
    .select('bank_name, account_number')
    .eq('id', req.bankAccountId)
    .maybeSingle();
  const etiquetaCuenta = etiquetaCuentaBancaria(
    cuentaBancaria?.bank_name as string | undefined,
    cuentaBancaria?.account_number as string | undefined
  );

  const { data: txs, error: errTx } = await supabase
    .from('bank_transactions')
    .select('*')
    .eq('bank_account_id', req.bankAccountId)
    .gte('transaction_date', req.desde)
    .lte('transaction_date', req.hasta)
    .order('transaction_date', { ascending: true });
  if (errTx) throw explain(errTx, 'Leyendo movimientos bancarios');

  // Sólo los CFDI vigentes: un CFDI cancelado no debe conciliarse.
  const { data: cfdis, error: errCfdi } = await supabase
    .from('cfdi_documents')
    .select('*')
    .eq('legal_entity_id', req.legalEntityId)
    .eq('sat_status', 'vigente');
  if (errCfdi) throw explain(errCfdi, 'Leyendo CFDI');

  const { data: tiposCambio } = await supabase.from('exchange_rates').select('*');

  // Collections already own their bank evidence. Their reconciliation reuses the posted entry.
  const reservedBanks=new Set<string>();
  const bankIds=(txs??[]).map(t=>String(t.id));
  for(let offset=0;offset<bankIds.length;offset+=200){const linked=await supabase.from('payment_collection_bank_links').select('bank_transaction_id,payment_collections!inner(collection_kind)').eq('organization_id',req.organizationId).eq('legal_entity_id',req.legalEntityId).eq('status','active').eq('link_type','primary').in('bank_transaction_id',bankIds.slice(offset,offset+200));if(linked.error)throw explain(linked.error,'Comprobando cobros vinculados');for(const l of linked.data??[])reservedBanks.add(String(l.bank_transaction_id));}
  const transacciones = (txs ?? []).filter(t=>!reservedBanks.has(String(t.id))) as unknown as BankTransaction[];
  const documentos = (cfdis ?? []) as unknown as CfdiDocument[];
  const catalogo = (cuentas ?? []) as unknown as ChartOfAccount[];

  // Sin movimientos no hay nada que conciliar. Se devuelve vacío en lugar de
  // fallar: un periodo sin actividad es un caso válido, no un error.
  if (transacciones.length === 0) {
    return {
      sessionId: '',
      transactions: 0,
      cfdis: documentos.length,
      matches: 0,
      sinCandidato: 0,
      journalEntries: 0,
      journalLines: 0,
      polizasSinCuenta: 0,
      lineasDescartadas: [],
      matchesConfirmadosPreservados: 0,
      cuentasSembradas: Number(sembradas ?? 0),
      cuentaBloqueada: false,
      mensajeBloqueo: null,
      movimientosBloqueadosSinVinculo: 0,
    };
  }

  // ------------------------------------------ Bloqueo sin vínculo (prevención)
  // Sin vínculo vigente que cubra las fechas, no se crean matches
  // confirmables sin borrador: es un error visible, no un «0 pólizas».
  const bloqueo = evaluarBloqueoPorFechas(
    correspondencia,
    req.bankAccountId,
    transacciones.map((t) => String(t.transaction_date)),
    etiquetaCuenta
  );
  if (bloqueo.bloqueadaTotal) {
    throw new Error(bloqueo.mensaje ?? 'La cuenta bancaria no está vinculada a una cuenta contable.');
  }
  const fechasBloqueadas = new Set(bloqueo.fechasSinVinculo);
  let movimientosBloqueadosSinVinculo = 0;

  // -------------------------------------------------------- 4. Sesión de conciliación
  // Los saldos salen del propio extracto y de los CFDI: `difference` es NOT NULL
  // sin default (migración 0014), así que se calcula explícitamente y nunca queda
  // en 0 por omisión. Si no cuadra, el valor refleja el descuadre real.
  const saldoExtracto = transacciones[transacciones.length - 1]?.balance_after ?? 0;
  const saldoContable = documentos.reduce(
    (acc, c) => acc + (c.cfdi_type === 'I' ? c.total_amount : -c.total_amount),
    0
  );
  const diferencia = Math.round((saldoExtracto - saldoContable) * 100) / 100;

  const { data: sesion, error: errSesion } = await supabase
    .from('reconciliation_sessions')
    .insert({
      organization_id: req.organizationId,
      legal_entity_id: req.legalEntityId,
      bank_account_id: req.bankAccountId,
      fiscal_period_id: periodoId as string,
      period_start: req.desde,
      period_end: req.hasta,
      bank_statement_balance: saldoExtracto,
      ledger_balance: saldoContable,
      difference: diferencia,
      status: 'in_progress',
    })
    .select('id')
    .single();
  if (errSesion) throw explain(errSesion, 'Creando la sesión de conciliación');
  const sessionId = sesion.id as string;

  // ------------------------------------------- 5. Idempotencia: limpiar propuestos
  // Se preservan `confirmed` y `manual_override`: son decisiones humanas.
  const { data: previos } = await supabase
    .from('reconciliation_matches')
    .select('id, status')
    .eq('session_id', sessionId);
  const preservados = (previos ?? []).filter(
    (m) => m.status === 'confirmed' || m.status === 'manual_override'
  ).length;

  // La sesión es nueva, así que no hay matches previos de ESTA sesión. La
  // idempotencia real es entre ejecuciones del mismo periodo: se borran los
  // matches `proposed` de sesiones anteriores del mismo rango.
  const { data: sesionesPrevias } = await supabase
    .from('reconciliation_sessions')
    .select('id')
    .eq('legal_entity_id', req.legalEntityId)
    .eq('bank_account_id', req.bankAccountId)
    .eq('period_start', req.desde)
    .eq('period_end', req.hasta)
    .neq('id', sessionId);

  const idsPrevios = (sesionesPrevias ?? []).map((s) => s.id);
  if (idsPrevios.length > 0) {
    // Se leen los matches propuestos para borrarlos con sus enlaces y pólizas.
    const { data: aBorrar } = await supabase
      .from('reconciliation_matches')
      .select('id')
      .in('session_id', idsPrevios)
      .eq('status', 'proposed');
    const idsMatches = (aBorrar ?? []).map((m) => m.id);
    if (idsMatches.length > 0) {
      await supabase.from('match_cfdi_links').delete().in('match_id', idsMatches);
      await supabase.from('journal_entries').delete().in('reconciliation_match_id', idsMatches);
      await supabase.from('reconciliation_matches').delete().in('id', idsMatches);
    }
  }

  // ------------------------------------------------------------ 6. Motor de cruce
  const ctx: MatchingContext = {
    organizationId: req.organizationId,
    legalEntityId: req.legalEntityId,
    sessionId,
    transactions: transacciones,
    cfdis: documentos,
    exchangeRates: (tiposCambio ?? []) as unknown as ExchangeRate[],
    accounts: catalogo,
  };

  let matchesCreados = 0;
  let sinCandidato = 0;
  let polizasCreadas = 0;
  let polizasSinCuenta = 0;
  let lineasCreadas = 0;
  const lineasDescartadas: Array<{ match: string; motivo: string }> = [];

  // `entry_number` tiene UNIQUE (legal_entity_id, entry_type, entry_number), así
  // que no puede ser un valor fijo: la segunda póliza del mismo tipo colisionaría.
  // Se parte del máximo existente por tipo y se incrementa en memoria.
  const numerosPorTipo: Record<string, number> = {};
  for (const tipo of ['ingreso', 'egreso', 'diario'] as const) {
    const { data: ultimo } = await supabase
      .from('journal_entries')
      .select('entry_number')
      .eq('legal_entity_id', req.legalEntityId)
      .eq('entry_type', tipo)
      .order('entry_number', { ascending: false })
      .limit(1);
    numerosPorTipo[tipo] = Number(ultimo?.[0]?.entry_number ?? 0);
  }

  // ---------------------------------------------------------------------------
  // Remanente por CFDI
  // ---------------------------------------------------------------------------
  // Un comprobante ya cobrado NO puede volver a usarse como candidato, y la suma de lo
  // asignado no puede exceder su total.
  //
  // Sin este control el motor recibía la lista COMPLETA de CFDI en cada movimiento y
  // podía enlazar el mismo comprobante varias veces. Medido en abril 2024: la factura
  // 81DE72FA (total $7,815.50) quedó enlazada a dos cobros —$7,815.50 y $8,874.00—
  // sumando $16,689.50 asignados a un comprobante de $7,815.50.
  //
  // El remanente permite además el caso legítimo de pago en parcialidades: un CFDI con
  // remanente > 0 sigue disponible para el siguiente abono.
  const remanente = new Map<string, number>();
  for (const d of documentos) {
    remanente.set(String(d.id), Number(d.total_amount ?? d.subtotal_amount ?? 0));
  }
  const cfdisDisponibles = () =>
    documentos.filter((d) => (remanente.get(String(d.id)) ?? 0) > 0.01);

  // ---------------------------------------------------------------------------
  // Dos pasadas: primero los matches EXACTOS, después los difusos
  // ---------------------------------------------------------------------------
  // Sin esto la asignación era codiciosa por orden de llegada, y el orden de las
  // transacciones decidía la calidad del resultado. Medido en abril 2024: el cobro
  // DIFUSO de $8,874.00 consumió la factura 81DE72FA ($7,815.50) y el cobro EXACTO de
  // $7,815.50 se quedó sin match — el peor de los dos resultados posibles.
  //
  // `procesados` evita que una transacción ya conciliada se vuelva a evaluar en la
  // segunda pasada. Se marca en cuanto el match y sus enlaces quedan persistidos, no
  // al final: si la póliza falla, el match ya existe y no debe duplicarse.
  const procesados = new Set<string>();
  for (const fase of ['exacta', 'difusa'] as const) {
    for (const tx of transacciones) {
      if (procesados.has(tx.id)) continue;

      // Sin vínculo para la fecha de este movimiento: no se crea match
      // (quedaría confirmable sin borrador). Se cuenta una sola vez.
      if (fechasBloqueadas.has(String(tx.transaction_date).slice(0, 10))) {
        movimientosBloqueadosSinVinculo++;
        procesados.add(tx.id);
        continue;
      }

      let match: ReconciliationMatch | null = null;
      try {
        match = evaluateTransactionMatch(tx, cfdisDisponibles(), ctx);
      } catch (e) {
        // Un fallo del motor en un movimiento no debe tumbar el periodo completo.
        if (fase === 'difusa') sinCandidato++;
        continue;
      }
      if (!match) {
        // En la fase exacta un «sin match» no es definitivo: puede resolverse en la
        // difusa. Sólo se cuenta al terminar la segunda pasada.
        if (fase === 'difusa') sinCandidato++;
        continue;
      }
      // En la fase exacta sólo se aceptan coincidencias exactas; el resto espera.
      if (fase === 'exacta' && match.strategy !== 'exact_1_1') continue;

      const matchId = generarUuid();
      const { error: errMatch } = await supabase.from('reconciliation_matches').insert({
        id: matchId,
        organization_id: req.organizationId,
        legal_entity_id: req.legalEntityId,
        session_id: sessionId,
        bank_transaction_id: tx.id,
        strategy: match.strategy,
        confidence_score: match.confidence_score,
      score_breakdown: match.score_breakdown,
      explanation: match.explanation,
      status: 'proposed',
    });
    if (errMatch) throw explain(errMatch, `Insertando el match del movimiento ${tx.id}`);
    matchesCreados++;

    const aplicadoParaRemanente: Array<{ id: string; monto: number }> = [];
    const revertirMatchSinPoliza = async () => {
      await supabase.from('match_cfdi_links').delete().eq('match_id', matchId);
      await supabase.from('journal_entries').delete().eq('reconciliation_match_id', matchId);
      await supabase.from('reconciliation_matches').delete().eq('id', matchId);
      matchesCreados = Math.max(0, matchesCreados - 1);
      for (const a of aplicadoParaRemanente) {
        remanente.set(a.id, (remanente.get(a.id) ?? 0) + a.monto);
      }
    };

    // ------------------------------------------- 7. Enlaces a CFDI (normalizados)
    const enlaces = (match.cfdi_links ?? []).filter((l) => l?.cfdi_document_id);
    if (enlaces.length > 0) {
      // La asignación se CAPEA al remanente del comprobante: aunque el motor asigne de
      // más, nunca se enlaza más dinero del que vale la factura.
      const filasEnlace = enlaces
        .map((l) => {
          const id = String(l.cfdi_document_id);
          const disponible = remanente.get(id) ?? 0;
          return {
            organization_id: req.organizationId,
            legal_entity_id: req.legalEntityId,
            match_id: matchId,
            cfdi_document_id: l.cfdi_document_id,
            allocated_amount: Math.min(l.allocated_amount ?? 0, disponible),
          };
        })
        // Un enlace con importe 0 no aporta nada y ensucia la trazabilidad.
        .filter((f) => f.allocated_amount > 0.005);

      if (filasEnlace.length > 0) {
        const { error: errEnlace } = await supabase.from('match_cfdi_links').insert(filasEnlace);
        if (errEnlace) throw explain(errEnlace, `Enlazando CFDI del match ${matchId}`);

        // Descontar lo aplicado: el comprobante deja de estar disponible cuando se
        // cobra por completo, y conserva remanente si el pago fue parcial.
        for (const f of filasEnlace) {
          const id = String(f.cfdi_document_id);
          const restante = (remanente.get(id) ?? 0) - f.allocated_amount;
          remanente.set(id, Math.max(0, restante));
          aplicadoParaRemanente.push({ id, monto: f.allocated_amount });
        }
      }
    }

    procesados.add(tx.id);

    // ---------------------------------------------------------- 8. Póliza contable
    // El motor LANZA si el catálogo contable no tiene la cuenta que la estrategia
    // necesita (en vez de elegir una por posición, que producía pólizas contra
    // cuentas arbitrarias). Ese fallo se registra y se continúa con el siguiente
    // movimiento: una cuenta faltante no debe abortar la conciliación completa.
    let poliza: JournalEntry;
    try {
      poliza = buildProposedJournalEntry(match, tx, catalogo, periodoId as string, correspondencia);
    } catch (e) {
      const mensaje = e instanceof Error ? e.message : String(e);
      lineasDescartadas.push({ match: matchId, motivo: mensaje });
      polizasSinCuenta++;
      // Invariante: sin borrador no hay match confirmable. Se revierte el
      // match (y se restaura el remanente) en lugar de dejarlo propuesto.
      await revertirMatchSinPoliza();
      if (esErrorSinCorrespondencia(e)) movimientosBloqueadosSinVinculo++;
      continue;
    }

    // El CHECK de partida doble exige `debit > 0 XOR credit > 0`. Se valida aquí
    // para no fallar con un 23514 opaco, y se informa qué línea se descartó.
    const lineasValidas = (poliza.lines ?? []).filter((l) => {
      const debe = Number(l.debit ?? 0);
      const haber = Number(l.credit ?? 0);
      const valida = (debe > 0 && haber === 0) || (haber > 0 && debe === 0);
      if (!valida) {
        lineasDescartadas.push({
          match: matchId,
          motivo:
            debe === 0 && haber === 0
              ? 'debit y credit en 0: la partida no tiene importe'
              : `debit=${debe} y credit=${haber}: una partida no puede tener ambos`,
        });
      }
      return valida;
    });

    if (lineasValidas.length < 2) {
      lineasDescartadas.push({
        match: matchId,
        motivo: `sólo ${lineasValidas.length} partida(s) válida(s): una póliza necesita al menos 2`,
      });
      await revertirMatchSinPoliza();
      continue;
    }

    const entryId = generarUuid();
    const entryType =
      tx.transaction_type === 'credit' ? ('ingreso' as const) : ('egreso' as const);
    numerosPorTipo[entryType] = (numerosPorTipo[entryType] ?? 0) + 1;

    const payloadEntry = {
      id: entryId,
      organization_id: req.organizationId,
      legal_entity_id: req.legalEntityId,
      fiscal_period_id: periodoId as string,
      entry_number: numerosPorTipo[entryType],
      entry_date: tx.transaction_date,
      entry_type: entryType,
      sat_poliza_type: entryType === 'ingreso' ? 'I' : 'E',
      concept: poliza.concept ?? `Conciliación ${match.strategy}`,
      status: 'draft',
      reconciliation_match_id: matchId,
      created_by: req.userId,
    };
    const { error: errEntry } = await conCompatSatPolizaType(
      () => supabase.from('journal_entries').insert(payloadEntry),
      () => supabase.from('journal_entries').insert(sinCampoSatPolizaType(payloadEntry)),
    );
    if (errEntry) throw explain(errEntry, `Creando la póliza del match ${matchId}`);

    const filasLinea = lineasValidas.map((l, i) => ({
      organization_id: req.organizationId,
      legal_entity_id: req.legalEntityId,
      journal_entry_id: entryId,
      account_id: l.account_id,
      concept: l.concept ?? 'Partida',
      debit: Number(l.debit ?? 0),
      credit: Number(l.credit ?? 0),
      line_number: i + 1,
    }));

    const { error: errLineas } = await supabase.from('journal_lines').insert(filasLinea);
    if (errLineas) {
      // Se revierte la póliza para no dejarla sin partidas: una póliza vacía es
      // peor que ninguna, porque el trigger de balance la rechazaría al postear.
      await supabase.from('journal_entries').delete().eq('id', entryId);
      throw explain(errLineas, `Insertando las partidas del match ${matchId}`);
    }

    polizasCreadas++;
    lineasCreadas += filasLinea.length;
    }
  }

  return {
    sessionId,
    transactions: transacciones.length,
    cfdis: documentos.length,
    matches: matchesCreados,
    sinCandidato,
    journalEntries: polizasCreadas,
    journalLines: lineasCreadas,
    polizasSinCuenta,
    lineasDescartadas,
    matchesConfirmadosPreservados: preservados,
    cuentasSembradas: Number(sembradas ?? 0),
    cuentaBloqueada: movimientosBloqueadosSinVinculo > 0,
    mensajeBloqueo: movimientosBloqueadosSinVinculo > 0 ? bloqueo.mensaje : null,
    movimientosBloqueadosSinVinculo,
  };
}

/** Cierra una sesión de conciliación. La `difference` ya se guardó al abrirla. */
export async function closeReconciliationSession(
  sessionId: string,
  userId: string
): Promise<void> {
  const supabase = getSupabase();
  const { error } = await supabase
    .from('reconciliation_sessions')
    .update({ status: 'closed', closed_at: new Date().toISOString(), closed_by: userId })
    .eq('id', sessionId);
  if (error) throw explain(error, 'Cerrando la sesión de conciliación');
}
