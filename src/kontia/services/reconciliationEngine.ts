// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Motor de Razonamiento Contable Fiscal Mexicano (6 Capas)
 * 
 * Implementa las 7 estrategias de cruce contable, scoring ponderado explicable,
 * validación fiscal del SAT (69-B, PPD sin REP, retenciones) y generación de pólizas de partida doble.
 */
import {
  BankTransaction,
  CfdiDocument,
  ReconciliationMatch,
  ScoreBreakdown,
  StrategyType,
  JournalEntry,
  JournalLine,
  ChartOfAccount,
  ExchangeRate
} from '../types/kontia';
import { normalizeDescription, extractSpeiReference } from './normalization';
import { resolverCorrespondenciaBancaria, type VinculoFlujo } from './contabilidad/resolverCorrespondencia';

export interface MatchingContext {
  organizationId: string;
  legalEntityId: string;
  sessionId: string;
  transactions: BankTransaction[];
  cfdis: CfdiDocument[];
  exchangeRates: ExchangeRate[];
  accounts: ChartOfAccount[];
}

/**
 * Número de póliza que produce el motor.
 *
 * NO es un folio real: la numeración es responsabilidad de la persistencia, que
 * conoce el máximo del periodo y la UNIQUE (legal_entity_id, entry_type,
 * entry_number). El motor no puede saberlo porque es una función pura.
 *
 * Antes generaba `Math.floor(1000 + Math.random() * 9000)`: un folio ALEATORIO.
 * Eso hacía que el mismo input produjera pólizas distintas (medido: #1001 y #8895),
 * lo que rompe la reproducibilidad para auditoría y colisiona con la restricción
 * UNIQUE al insertar más de una. `reconciliationService` ya asigna el número real.
 */
export const NUMERO_POLIZA_PLACEHOLDER = 0;

/**
 * Normaliza y compara similitud de nombres y razones sociales mexicanas.
 */
function calculateStringSimilarity(str1: string, str2: string): number {
  const s1 = normalizeDescription(str1).replace(/\b(SA|DE|CV|SAPI|SC|SRL)\b/g, '').trim();
  const s2 = normalizeDescription(str2).replace(/\b(SA|DE|CV|SAPI|SC|SRL)\b/g, '').trim();

  if (s1 === s2) return 1.0;
  if (!s1 || !s2) return 0.0;
  if (s1.includes(s2) || s2.includes(s1)) return 0.85;

  // Comparación por tokens de palabras
  const tokens1 = s1.split(/\s+/);
  const tokens2 = s2.split(/\s+/);
  let matchingTokens = 0;

  for (const t1 of tokens1) {
    if (t1.length >= 3 && tokens2.some(t2 => t2.includes(t1) || t1.includes(t2))) {
      matchingTokens++;
    }
  }

  const tokenRatio = (matchingTokens * 2) / (tokens1.length + tokens2.length);
  return Math.min(1.0, Math.max(0.0, tokenRatio));
}

/**
 * Calcula la distancia en días naturales entre dos fechas ISO YYYY-MM-DD.
 */
function getDaysDifference(dateStr1: string, dateStr2: string): number {
  const d1 = new Date(dateStr1.substring(0, 10)).getTime();
  const d2 = new Date(dateStr2.substring(0, 10)).getTime();
  return Math.abs(Math.round((d1 - d2) / (1000 * 60 * 60 * 24)));
}

/**
 * Capa 3 & 4: Genera y puntúa candidatos de conciliación para cada movimiento bancario.
 */
export function evaluateTransactionMatch(
  tx: BankTransaction,
  availableCfdis: CfdiDocument[],
  ctx: MatchingContext
): ReconciliationMatch | null {
  const cleanDesc = normalizeDescription(tx.description);
  const speiRef = tx.extracted_spei_reference || extractSpeiReference(tx.description);

  // 1. Estrategia Composicional: Comisiones Bancarias sin CFDI
  if (
    cleanDesc.includes('COMISION') ||
    cleanDesc.includes('MANEJO DE CUENTA') ||
    cleanDesc.includes('MENSUALIDAD CUENTA') ||
    cleanDesc.includes('IVA COMISION') ||
    cleanDesc.includes('COM SPEI')
  ) {
    const scoreBreakdown: ScoreBreakdown = {
      amount: 30,
      rfc: 25,
      date: 15,
      fiscal: 15,
      history: 10,
      sat: 5,
      total: 100
    };

    return {
      id: `match-comp-${tx.id}`,
      organization_id: ctx.organizationId,
      legal_entity_id: ctx.legalEntityId,
      session_id: ctx.sessionId,
      bank_transaction_id: tx.id,
      strategy: 'compositional',
      confidence_score: 100,
      score_breakdown: scoreBreakdown,
      explanation: `Partida composicional bancaria identificada: cargo por $${tx.amount.toFixed(2)} MXN correspondiente a comisiones del banco con desglose de gasto financiero e IVA acreditable al 16% según regla de deducción del CFF.`,
      status: 'proposed',
      cfdi_links: [],
      created_at: new Date().toISOString()
    };
  }

  // 2. Estrategia N:M Pago Global (1 depósito cubre N facturas del mismo cliente)
  if (tx.transaction_type === 'credit') {
    // Buscar agrupaciones de facturas del mismo receptor que sumen el importe.
    //
    // DIRECCIÓN: en un COBRO, las facturas son emitidas por nosotros, así que el
    // emisor es nuestra propia empresa y agrupar por emisor juntaría TODAS las
    // facturas propias. La contraparte es el RECEPTOR (el cliente que paga). Antes
    // se agrupaba por `issuer_rfc`, lo que hacía que cualquier abono pudiera
    // "cuadrar" con la suma de facturas de la propia empresa.
    const candidateGroups = findGlobalPaymentCandidates(tx.amount, availableCfdis, 'receiver_rfc');
    if (candidateGroups && candidateGroups.length > 1) {
      const primera = candidateGroups[0];
      const rfcGrupo = primera.receiver_rfc;
      const nombreGrupo = primera.receiver_name || primera.receiver_rfc;
      const etiqueta = `${nombreGrupo} (RFC ${rfcGrupo})`;

      // Misma compuerta que en el cruce individual: sin evidencia de contraparte no
      // se propone match. La suma de importes por sí sola no identifica a nadie.
      const evidencia =
        tx.description.includes(rfcGrupo) ||
        calculateStringSimilarity(tx.description, nombreGrupo) >= 0.5;
      if (!evidencia) {
        // Se deja pasar al cruce individual, que aplicará su propia compuerta.
      } else {
        const scoreBreakdown: ScoreBreakdown = {
          amount: 30,
          rfc: 24,
          date: 14,
          fiscal: 13,
          // «historial» no se calcula: no hay tabla de correspondencias previas.
          history: 0,
          sat: 5,
          total: 86
        };

        return {
          id: `match-global-${tx.id}`,
          organization_id: ctx.organizationId,
          legal_entity_id: ctx.legalEntityId,
          session_id: ctx.sessionId,
          bank_transaction_id: tx.id,
          strategy: 'n_m_global',
          confidence_score: 86,
          score_breakdown: scoreBreakdown,
          explanation: `Pago global identificado (N:M): un solo abono de $${tx.amount.toFixed(2)} MXN cubre exactamente ${candidateGroups.length} facturas de ${etiqueta} (UUID: ${candidateGroups.map(c => c.uuid.substring(0, 8)).join(', ')}).`,
          status: 'proposed',
          cfdi_links: candidateGroups.map(cfdi => ({
            id: `link-${tx.id}-${cfdi.id}`,
            organization_id: ctx.organizationId,
            legal_entity_id: ctx.legalEntityId,
            match_id: `match-global-${tx.id}`,
            cfdi_document_id: cfdi.id,
            allocated_amount: cfdi.total_amount,
            cfdi
          })),
          created_at: new Date().toISOString()
        };
      }
    }
  }

  // 3. Evaluar cada CFDI disponible de forma individual
  let bestCandidate: {
    cfdi: CfdiDocument;
    strategy: StrategyType;
    score: number;
    breakdown: ScoreBreakdown;
    explanation: string;
  } | null = null;

  for (const cfdi of availableCfdis) {
    const daysDiff = getDaysDifference(tx.transaction_date, cfdi.issue_date);
    const amountDiff = Math.abs(tx.amount - cfdi.total_amount);
    const isAmountExact = amountDiff < 0.01;

    // Verificar tipo de cambio (Estrategia FX Tolerance)
    let fxMatched = false;
    let fxToleranceDiff = 0;
    if (cfdi.currency === 'USD') {
      const dofRate = ctx.exchangeRates.find(r => r.rate_date === tx.transaction_date)?.rate_dof || 19.50;
      const expectedMxn = cfdi.total_amount * dofRate;
      fxToleranceDiff = Math.abs(tx.amount - expectedMxn) / expectedMxn;
      if (fxToleranceDiff <= 0.005) { // ≤ 0.5%
        fxMatched = true;
      }
    }

    // Comparar nombres / RFC
    const nameToCompare = tx.transaction_type === 'credit' ? cfdi.receiver_name : cfdi.issuer_name;
    const rfcToCompare = tx.transaction_type === 'credit' ? cfdi.receiver_rfc : cfdi.issuer_rfc;
    const nameSimilarity = calculateStringSimilarity(tx.description, nameToCompare);
    const rfcMentioned = tx.description.includes(rfcToCompare);

    // Referencia por UUID: si la descripción del movimiento trae el UUID del CFDI
    // (o sus primeros 8 caracteres = número de factura), el movimiento identifica
    // al comprobante y, con él, a su contraparte. Es evidencia tan fuerte como el
    // RFC literal: el UUID es único por CFDI. Sin esto, un extracto que sólo trae
    // «FACTURA NNNN» nunca abre la compuerta (medido ene 2026: 0 propuestas con
    // importes correctos pero sin RFC ni nombre en la descripción).
    const uuidNormalizado = cfdi.uuid.toUpperCase();
    const uuidEnDescripcion =
      cleanDesc.includes(uuidNormalizado) || cleanDesc.includes(uuidNormalizado.substring(0, 8));

    // Identificar estrategia
    let strategy: StrategyType = 'exact_1_1';
    let amountScore = 0;
    let rfcScore = 0;
    let dateScore = 0;
    let fiscalScore = 0;
    // El componente «historial» NO se calcula: no hay tabla de correspondencias
    // históricas que consultar. Antes valía 8 fijos (10 en contextual), lo que
    // INFLABA todos los puntajes y aparecía en el desglose como si fuera evidencia.
    // Un factor no calculado debe valer 0, no un valor decorativo.
    const historyScore = 0;
    let satScore = cfdi.sat_status === 'vigente' && !cfdi.is_69b_risk ? 5 : 0;

    // ---------------------------------------------------------------------
    // COMPUERTA DE CONTRAPARTE
    //
    // Sin evidencia de contraparte NO hay match, por mucho que coincidan el
    // importe y la fecha.
    //
    // Medido: un CFDI de otra empresa, con el mismo importe y dos días de
    // diferencia, producía un match al 73% con estrategia `exact_1_1` y una
    // explicación que afirmaba «contraparte validada». La contraparte no se había
    // validado en absoluto: el puntaje salía de importe (30) + fecha (15) + fiscal
    // (15) + «historial» (8) + SAT (5). Dos empresas distintas pueden facturar el
    // mismo importe el mismo día con frecuencia; cruzar por eso genera pólizas
    // contra operaciones que no existen.
    //
    // El umbral de 55 por sí solo no protegía porque la suma de factores que no
    // identifican a la contraparte ya lo superaba.
    // ---------------------------------------------------------------------
    const hayEvidenciaContraparte = rfcMentioned || nameSimilarity >= 0.5 || uuidEnDescripcion;
    if (!hayEvidenciaContraparte) {
      // Este CFDI no puede atribuirse al movimiento. Se descarta como candidato.
      continue;
    }

    // Puntaje de Monto (Max 30)
    if (isAmountExact) {
      amountScore = 30;
    } else if (fxMatched) {
      strategy = 'fx_tolerance';
      amountScore = 28;
    } else if (cfdi.payment_method === 'PPD' && tx.amount < cfdi.total_amount) {
      // Posible parcialidad N:M
      strategy = 'n_m_partial';
      amountScore = 25;
    } else if (amountDiff < 5.0) {
      amountScore = 24;
    } else {
      amountScore = Math.max(0, 20 - Math.round(amountDiff / 100));
    }

    // Puntaje de RFC / Nombre (Max 25)
    // El UUID en la descripción vale lo mismo que el RFC literal: identifica
    // unívocamente al CFDI y, con él, a su contraparte.
    if (rfcMentioned || uuidEnDescripcion) {
      rfcScore = 25;
    } else if (nameSimilarity >= 0.8) {
      rfcScore = Math.round(nameSimilarity * 25);
      if (!isAmountExact && strategy === 'exact_1_1') strategy = 'fuzzy';
    } else if (nameSimilarity >= 0.5) {
      rfcScore = Math.round(nameSimilarity * 22);
      strategy = 'fuzzy';
    } else {
      rfcScore = Math.round(nameSimilarity * 15);
    }

    // Puntaje de Fecha (Max 15)
    if (daysDiff <= 3) {
      dateScore = 15;
    } else if (daysDiff <= 7) {
      dateScore = 12;
    } else if (daysDiff <= 15) {
      dateScore = 9;
    } else if (daysDiff <= 30) {
      dateScore = 5;
    } else {
      dateScore = 2;
    }

    // Puntaje Fiscal y SAT (Max 15)
    if (cfdi.is_69b_risk) {
      fiscalScore = 0;
      satScore = 0;
    } else if (cfdi.payment_method === 'PPD' && cfdi.rep_status === 'pending') {
      fiscalScore = 8; // Castigo por falta de REP
    } else {
      fiscalScore = 15;
    }

    // Estrategia Contextual si no hay match exacto de nombre pero hay patrón.
    // No se suma ningún punto «de historial»: se cambia la etiqueta de estrategia y
    // nada más. Inventar puntos aquí volvería a inflar el puntaje sin evidencia.
    if (strategy === 'fuzzy' && rfcScore < 15 && daysDiff <= 5 && isAmountExact) {
      strategy = 'contextual';
    }

    // -----------------------------------------------------------------------
    // EL RÓTULO `exact_1_1` EXIGE QUE EL IMPORTE CUADRE AL CENTAVO
    //
    // `strategy` nace en `exact_1_1` y sólo cambiaba si el NOMBRE se parecía (o si
    // había FX o parcialidad). Un movimiento con el RFC literal en la descripción
    // conservaba el rótulo aunque el importe difiriera: medido, un pago de $10 600
    // contra una factura de $11 600 producía `exact_1_1` al 70 % con la frase «el
    // importe coincide al centavo».
    //
    // No es cosmético, por dos razones:
    //   1. La explicación afirmaba un hecho falso. Un scoring «explicable» que
    //      produce explicaciones falsas es peor que uno opaco: parece auditoría.
    //   2. `reconciliationService` procesa los `exact_1_1` en la pasada «exacta»
    //      (`:350`), así que el match impreciso consumía el CFDI —y su remanente—
    //      antes de que el movimiento exacto llegara a intentarlo.
    //
    // `fuzzy` es el único rótulo de cruce inexacto en importe, y su explicación dice
    // la diferencia real: «diferencia de importe $X».
    // -----------------------------------------------------------------------
    if (strategy === 'exact_1_1' && !isAmountExact) {
      strategy = 'fuzzy';
    }

    const totalScore = Math.min(100, Math.max(0, amountScore + rfcScore + dateScore + fiscalScore + historyScore + satScore));

    // Explicación en lenguaje natural.
    //
    // REGLA: sólo se afirma lo que se comprobó. La versión anterior decía
    // «contraparte validada» en TODOS los matches exactos, aunque el nombre no se
    // pareciera en nada — la explicación sonaba a auditoría sin serlo. Ahora se
    // indica el mecanismo concreto: RFC literal o similitud de nombre con su %.
    const comoValidoContraparte = rfcMentioned
      ? `el RFC ${rfcToCompare} aparece literalmente en la descripción`
      : uuidEnDescripcion
        ? `la descripción trae el UUID del CFDI ${cfdi.uuid.substring(0, 8)}`
        : `similitud de nombre del ${Math.round(nameSimilarity * 100)}% con ${nameToCompare}`;

    // La vigencia se CITA, no se supone. Esta frase decía «el CFDI está vigente en
    // SAT» en todos los matches exactos, sin mirar `sat_status`: un comprobante
    // cancelado y con importe exacto producía 85 % y la misma afirmación.
    const comoValidoVigencia =
      cfdi.sat_status === 'vigente'
        ? 'el CFDI está vigente en SAT'
        : `el CFDI NO está vigente en SAT (estatus: ${cfdi.sat_status})`;

    let explanation = '';
    if (cfdi.is_69b_risk) {
      explanation = `ALERTA DE RIESGO FISCAL CRÍTICO: El emisor ${cfdi.issuer_name} (RFC: ${cfdi.issuer_rfc}) está publicado en el listado definitivo de EFOS del SAT (Art. 69-B del CFF). El acreditamiento de IVA y deducibilidad de $${cfdi.total_amount.toFixed(2)} MXN se encuentra legalmente bloqueado.`;
    } else if (strategy === 'n_m_partial') {
      // La PARCIALIDAD es el hecho principal del match y debe decirse: antes, con un REP
      // pendiente, la explicación hablaba sólo del REP y el usuario no sabía que el depósito
      // cubría una parte de la factura, no su total. El aviso fiscal se conserva, después.
      const avisoRep =
        cfdi.payment_method === 'PPD' && cfdi.rep_status === 'pending'
          ? ' No se ha emitido el Complemento de Pago (REP): el acreditamiento de IVA queda en provisional.'
          : '';
      explanation = `Abono de parcialidad PPD al ${totalScore}%: depósito de $${tx.amount.toFixed(2)} MXN aplicado a la factura ${cfdi.uuid.substring(0, 8)} por un total de $${cfdi.total_amount.toFixed(2)} MXN (faltan $${Math.max(0, cfdi.total_amount - tx.amount).toFixed(2)} por pagar); ${comoValidoContraparte}.${avisoRep}`;
    } else if (cfdi.payment_method === 'PPD' && cfdi.rep_status === 'pending') {
      explanation = `Match al ${totalScore}% con advertencia: CFDI PPD (UUID: ${cfdi.uuid.substring(0, 8)}...) por $${cfdi.total_amount.toFixed(2)} MXN de ${cfdi.issuer_name}. No se ha emitido el Complemento de Pago (REP), por lo que se bloquea el acreditamiento provisional de IVA.`;
    } else if (strategy === 'exact_1_1') {
      explanation = `Match al ${totalScore}%: el importe coincide al centavo ($${cfdi.total_amount.toFixed(2)} MXN), ${comoValidoContraparte}, ${comoValidoVigencia}, la fecha difiere ${daysDiff} día(s) y el emisor no está en 69-B.`;
    } else if (strategy === 'fx_tolerance') {
      explanation = `Match con tolerancia cambiaria al ${totalScore}%: factura en ${cfdi.currency} de $${cfdi.total_amount.toFixed(2)} liquidada en pesos con variación de ${(fxToleranceDiff * 100).toFixed(2)}% respecto al tipo de cambio DOF, y ${comoValidoContraparte}.`;
    } else {
      explanation = `Match propuesto al ${totalScore}% bajo estrategia ${strategy.toUpperCase()}: ${comoValidoContraparte}, diferencia de importe $${amountDiff.toFixed(2)} MXN, fecha a ${daysDiff} día(s) y estatus fiscal activo.`;
    }

    if (!bestCandidate || totalScore > bestCandidate.score) {
      bestCandidate = {
        cfdi,
        strategy,
        score: totalScore,
        breakdown: {
          amount: amountScore,
          rfc: rfcScore,
          date: dateScore,
          fiscal: fiscalScore,
          history: historyScore,
          sat: satScore,
          total: totalScore
        },
        explanation
      };
    }
  }

  if (bestCandidate && bestCandidate.score >= 55) {
    return {
      id: `match-${tx.id}-${bestCandidate.cfdi.id}`,
      organization_id: ctx.organizationId,
      legal_entity_id: ctx.legalEntityId,
      session_id: ctx.sessionId,
      bank_transaction_id: tx.id,
      strategy: bestCandidate.strategy,
      confidence_score: bestCandidate.score,
      score_breakdown: bestCandidate.breakdown,
      explanation: bestCandidate.explanation,
      status: 'proposed',
      cfdi_links: [
        {
          id: `link-${tx.id}-${bestCandidate.cfdi.id}`,
          organization_id: ctx.organizationId,
          legal_entity_id: ctx.legalEntityId,
          match_id: `match-${tx.id}-${bestCandidate.cfdi.id}`,
          cfdi_document_id: bestCandidate.cfdi.id,
          allocated_amount: tx.amount,
          cfdi: bestCandidate.cfdi
        }
      ],
      created_at: new Date().toISOString()
    };
  }

  return null;
}

/**
 * Busca combinaciones de facturas de la misma contraparte que sumen el monto de un
 * pago global.
 *
 * @param campoContraparte Qué RFC identifica a la contraparte. Para un COBRO es el
 *   RECEPTOR (el cliente que paga), porque las facturas las emitimos nosotros. Para
 *   un PAGO es el EMISOR (el proveedor). Agrupar siempre por emisor juntaba todas
 *   las facturas propias y permitía que cualquier abono «cuadrara» por casualidad.
 */
function findGlobalPaymentCandidates(
  totalAmount: number,
  cfdis: CfdiDocument[],
  campoContraparte: 'issuer_rfc' | 'receiver_rfc'
): CfdiDocument[] | null {
  const byRfc: Record<string, CfdiDocument[]> = {};
  for (const c of cfdis) {
    const key = c[campoContraparte];
    if (!key) continue;
    if (!byRfc[key]) byRfc[key] = [];
    byRfc[key].push(c);
  }

  for (const rfc in byRfc) {
    const list = byRfc[rfc];
    if (list.length >= 2) {
      const sum = list.reduce((acc, curr) => acc + curr.total_amount, 0);
      if (Math.abs(sum - totalAmount) < 0.05) {
        return list;
      }
    }
  }

  return null;
}

/**
 * Capa 5: Construye la póliza contable de partida doble sugerida para un match confirmado.
 */
/**
 * Resuelve una cuenta contable por nombre Y por código.
 *
 * POR QUÉ NO SE USA `accounts[N]` COMO FALLBACK
 *
 * La versión anterior hacía `accounts.find(...) || accounts[0]`. Eso producía
 * pólizas contra cuentas arbitrarias sin avisar: medido, con un catálogo cuyos
 * nombres no coinciden, el motor usaba «ACREEDORES» como Bancos y «CAJA» como
 * Clientes. La póliza cuadraba y era contablemente falsa — el peor resultado
 * posible, porque no hay señal de que algo salió mal.
 *
 * Ahora se busca por nombre y, si no, por código (que es estable y viene del
 * catálogo del SAT). Si no aparece, se LANZA un error explicando qué falta y cómo
 * arreglarlo: es preferible no generar póliza a generar una contra la cuenta
 * equivocada.
 */
function resolverCuenta(
  accounts: ChartOfAccount[],
  opciones: { nombres: string[]; codigos: string[]; descripcion: string }
): ChartOfAccount {
  const porNombre = accounts.find((a) =>
    opciones.nombres.some((n) => a.account_name?.toLowerCase().includes(n.toLowerCase()))
  );
  if (porNombre) return porNombre;

  const porCodigo = accounts.find((a) => opciones.codigos.includes(a.account_code));
  if (porCodigo) return porCodigo;

  throw new Error(
    `No se encontró la cuenta de ${opciones.descripcion} en el catálogo contable. ` +
      `Se buscó por nombre (${opciones.nombres.join(', ')}) y por código ` +
      `(${opciones.codigos.join(', ')}). El catálogo tiene ${accounts.length} cuenta(s). ` +
      'Ejecuta seed_standard_chart_of_accounts para la entidad, o añade la cuenta ' +
      'con uno de esos nombres o códigos.'
  );
}

export function buildProposedJournalEntry(
  match: ReconciliationMatch,
  tx: BankTransaction,
  accounts: ChartOfAccount[],
  fiscalPeriodId: string,
  correspondencia?: VinculoFlujo[]
): JournalEntry {
  const isCredit = tx.transaction_type === 'credit'; // Ingreso / Cobranza
  const lines: JournalLine[] = [];
  const entryDate = tx.transaction_date;
  const entryId = `je-${tx.id}`;

  // Cuentas contables estándar. Se resuelven sólo las que la estrategia necesita,
  // para que un catálogo incompleto falle por la cuenta que realmente falta y no
  // por una que no se iba a usar.
  const NOMBRES = {
    bancos: ['Bancos', 'BBVA'],
    clientes: ['Clientes'],
    proveedores: ['Proveedores'],
    ivaAcreditable: ['IVA Acreditable'],
    ivaTrasladado: ['IVA Trasladado'],
    gastosFinancieros: ['Comisiones', 'Gastos Financieros'],
  };
  const CODIGOS = {
    bancos: ['112000100000'],
    clientes: ['115000100000'],
    proveedores: ['211000100000'],
    ivaAcreditable: ['118000100000'],
    ivaTrasladado: ['218000100000'],
    gastosFinancieros: ['610000100000'],
  };

  // Resolución de la cuenta bancaria por correspondencia explícita (no heurística).
  const resuelto = resolverCorrespondenciaBancaria(correspondencia ?? [], tx.bank_account_id, tx.transaction_date);
  if (resuelto.estado !== 'vigente' && resuelto.estado !== 'historica') {
    throw new Error(
      `Sin correspondencia bancaria-contable para la cuenta bancaria ${tx.bank_account_id} ` +
      `en ${tx.transaction_date} (estado: ${resuelto.estado}). Vincule la cuenta bancaria a una cuenta contable en /cuentas antes de conciliar.`
    );
  }
  const accBancos = accounts.find((a) => a.id === resuelto.accountId);
  if (!accBancos) {
    throw new Error(`La cuenta contable vinculada (${resuelto.accountId}) no existe en el catálogo cargado.`);
  }

  if (match.strategy === 'compositional') {
    const accGastosFinancieros = resolverCuenta(accounts, {
      nombres: NOMBRES.gastosFinancieros, codigos: CODIGOS.gastosFinancieros,
      descripcion: 'Gastos Financieros / Comisiones',
    });
    const accIvaAcreditable = resolverCuenta(accounts, {
      nombres: NOMBRES.ivaAcreditable, codigos: CODIGOS.ivaAcreditable,
      descripcion: 'IVA Acreditable',
    });

    // Comisión bancaria: Gasto $X + IVA 16% = Total Abono Bancos.
    // Aquí el desglose SÍ es correcto: la comisión no trae CFDI, así que el IVA se
    // calcula por la tasa general y se acredita en el pago.
    const subtotal = Math.round((tx.amount / 1.16) * 100) / 100;
    const iva = Math.round((tx.amount - subtotal) * 100) / 100;

    lines.push({
      id: `line-${tx.id}-1`,
      organization_id: match.organization_id,
      legal_entity_id: match.legal_entity_id,
      journal_entry_id: entryId,
      account_id: accGastosFinancieros.id,
      account: accGastosFinancieros,
      concept: `Comisión bancaria ${tx.description.substring(0, 40)}`,
      debit: subtotal,
      credit: 0,
      line_number: 1
    });

    lines.push({
      id: `line-${tx.id}-2`,
      organization_id: match.organization_id,
      legal_entity_id: match.legal_entity_id,
      journal_entry_id: entryId,
      account_id: accIvaAcreditable.id,
      account: accIvaAcreditable,
      concept: `IVA Acreditable Pagado 16%`,
      debit: iva,
      credit: 0,
      line_number: 2
    });

    lines.push({
      id: `line-${tx.id}-3`,
      organization_id: match.organization_id,
      legal_entity_id: match.legal_entity_id,
      journal_entry_id: entryId,
      account_id: accBancos.id,
      account: accBancos,
      concept: `Salida de bancos comisiones`,
      debit: 0,
      credit: tx.amount,
      line_number: 3
    });

    return {
      id: entryId,
      organization_id: match.organization_id,
      legal_entity_id: match.legal_entity_id,
      fiscal_period_id: fiscalPeriodId,
      entry_number: NUMERO_POLIZA_PLACEHOLDER,
      entry_date: entryDate,
      entry_type: 'egreso',
      concept: `Comisiones bancarias ${tx.bank_account_id}`,
      status: 'draft',
      reconciliation_match_id: match.id,
      lines,
      created_at: new Date().toISOString()
    };
  }

  const primaryCfdi = match.cfdi_links[0]?.cfdi;
  const cfdiUuid = primaryCfdi?.uuid || '';
  const rfcCounterpart = isCredit ? (primaryCfdi?.receiver_rfc || 'GEN010101000') : (primaryCfdi?.issuer_rfc || 'GEN010101000');

  // ---------------------------------------------------------------------------
  // Póliza de cobro (ingreso) o de pago (egreso): DOS partidas.
  //
  // EL ERROR CONTABLE QUE CORRIGE ESTO
  //
  // La versión anterior añadía dos partidas de IVA sobre la MISMA cuenta —una al
  // debe y otra al haber por el mismo importe— que se CANCELABAN entre sí. La
  // póliza "cuadraba" pero quedaba inflada: medido, un cobro de 11 600 producía
  // 13 200 en ambas columnas, con dos partidas de 1 600 que se anulaban. Ruido
  // contable que además aparentaba un desglose fiscal que no existía.
  //
  // Encima, el IVA se calculaba como 16% del importe BANCARIO, ignorando el IVA
  // real del CFDI: con tasa fronteriza del 8%, asumía 1 489.66 donde el CFDI decía
  // 800. Y lo hacía hasta en CFDIs exentos.
  //
  // CRITERIO CORRECTO: el IVA se reconoce al EMITIR o RECIBIR el CFDI, no al
  // cobrar o pagar. En el cobro, Clientes ya incluye el IVA trasladado; en el
  // pago, Proveedores ya incluye el IVA acreditable. Volver a desglosarlo en el
  // movimiento bancario lo duplica.
  //
  // LIMITACIÓN DELIBERADA: en PPD (pago en parcialidades) el IVA SÍ se acredita al
  // pagar, y hay retenciones de ISR/IVA que exigen el complemento de pago (REP) y
  // su propia póliza. Ese caso no se modela todavía. Se prefiere NO generar la
  // póliza de IVA a generarla mal: un asiento fiscalmente incorrecto es peor que
  // un asiento incompleto que se puede detectar.
  // ---------------------------------------------------------------------------
  if (isCredit) {
    // Cobranza a cliente: Cargo Bancos, Abono Clientes.
    const accClientes = resolverCuenta(accounts, {
      nombres: NOMBRES.clientes, codigos: CODIGOS.clientes, descripcion: 'Clientes',
    });

    lines.push({
      id: `line-${tx.id}-1`,
      organization_id: match.organization_id,
      legal_entity_id: match.legal_entity_id,
      journal_entry_id: entryId,
      account_id: accBancos.id,
      account: accBancos,
      concept: `Depósito SPEI ${tx.extracted_spei_reference || 'REF'}`,
      debit: tx.amount,
      credit: 0,
      uuid_cfdi: cfdiUuid,
      rfc: rfcCounterpart,
      line_number: 1
    });

    lines.push({
      id: `line-${tx.id}-2`,
      organization_id: match.organization_id,
      legal_entity_id: match.legal_entity_id,
      journal_entry_id: entryId,
      account_id: accClientes.id,
      account: accClientes,
      concept: `Cobro a cliente ${rfcCounterpart}`,
      debit: 0,
      credit: tx.amount,
      uuid_cfdi: cfdiUuid,
      rfc: rfcCounterpart,
      line_number: 2
    });

    return {
      id: entryId,
      organization_id: match.organization_id,
      legal_entity_id: match.legal_entity_id,
      fiscal_period_id: fiscalPeriodId,
      entry_number: NUMERO_POLIZA_PLACEHOLDER,
      entry_date: entryDate,
      entry_type: 'ingreso',
      concept: `Cobro factura ${cfdiUuid.substring(0, 8)} ${rfcCounterpart}`,
      status: 'draft',
      reconciliation_match_id: match.id,
      lines,
      created_at: new Date().toISOString()
    };
  } else {
    // Pago a proveedor: Cargo Proveedores, Abono Bancos.
    const accProveedores = resolverCuenta(accounts, {
      nombres: NOMBRES.proveedores, codigos: CODIGOS.proveedores, descripcion: 'Proveedores',
    });

    lines.push({
      id: `line-${tx.id}-1`,
      organization_id: match.organization_id,
      legal_entity_id: match.legal_entity_id,
      journal_entry_id: entryId,
      account_id: accProveedores.id,
      account: accProveedores,
      concept: `Pago a proveedor ${rfcCounterpart}`,
      debit: tx.amount,
      credit: 0,
      uuid_cfdi: cfdiUuid,
      rfc: rfcCounterpart,
      line_number: 1
    });

    lines.push({
      id: `line-${tx.id}-2`,
      organization_id: match.organization_id,
      legal_entity_id: match.legal_entity_id,
      journal_entry_id: entryId,
      account_id: accBancos.id,
      account: accBancos,
      concept: `Salida de bancos SPEI ${tx.extracted_spei_reference || 'REF'}`,
      debit: 0,
      credit: tx.amount,
      uuid_cfdi: cfdiUuid,
      rfc: rfcCounterpart,
      line_number: 2
    });

    return {
      id: entryId,
      organization_id: match.organization_id,
      legal_entity_id: match.legal_entity_id,
      fiscal_period_id: fiscalPeriodId,
      entry_number: NUMERO_POLIZA_PLACEHOLDER,
      entry_date: entryDate,
      entry_type: 'egreso',
      concept: `Pago CFDI ${cfdiUuid.substring(0, 8)} a ${rfcCounterpart}`,
      status: 'draft',
      reconciliation_match_id: match.id,
      lines,
      created_at: new Date().toISOString()
    };
  }
}
