/**
 * KONTIA — Ejecución y persistencia del motor 601 (Hito 4)
 * Carga el período, ejecuta el motor determinista y guarda corridas + snapshots inmutables.
 * No presenta declaraciones; `listo_para_declarar` significa listo para revisión/exportación.
 */
import { getSupabase } from '@/kontia/lib/supabase';
import { diaSiguiente } from '@/kontia/lib/periodo';
import { registrarDecisionAudit } from '@/kontia/services/auditDecision';
import { calcular601, type ResultadoMotor601 } from '@/kontia/services/fiscal/motor601';
import { calcularHashesSnapshot } from '@/kontia/services/fiscal/snapshotHash';
import { evaluarCoberturaClasificacion } from '@/kontia/services/fiscal/coberturaClasificacion';
import type { LineaFiscal } from '@/kontia/services/fiscal/actividadAtribucion';

export interface ResultadoEjecucion601 {
  resultado: ResultadoMotor601;
  runs: Array<{ id: string; taxCode: string; runKind: string; status: string }>;
}

const aCentavos = (n: number | string | null | undefined): number => Math.round(Number(n ?? 0) * 100);
const fecha = (year: number, month: number) => {
  const desde = `${year}-${String(month).padStart(2, '0')}-01`;
  const ultimo = new Date(year, month, 0).getDate();
  return { desde, hasta: `${year}-${String(month).padStart(2, '0')}-${String(ultimo).padStart(2, '0')}` };
};

export async function ejecutarMotor601(entrada: {
  organizationId: string;
  legalEntityId: string;
  year: number;
  month: number;
  coeficienteAnual?: number | null;
  saldoFavorIvaAnteriorCentavos?: number;
}): Promise<ResultadoEjecucion601> {
  const sb = getSupabase();
  const { data: entidad } = await sb
    .from('legal_entities')
    .select('rfc')
    .eq('id', entrada.legalEntityId)
    .maybeSingle();
  if (!entidad) throw new Error('Entidad legal no encontrada.');

  const { data: registro } = await sb
    .from('tax_registrations')
    .select('id, regime_code, review_status')
    .eq('organization_id', entrada.organizationId)
    .eq('legal_entity_id', entrada.legalEntityId)
    .eq('regime_code', '601')
    .order('valid_from', { ascending: false })
    .limit(1)
    .maybeSingle();

  const { desde, hasta } = fecha(entrada.year, entrada.month);
  const { data: asientos } = await sb
    .from('journal_entries')
    .select('id')
    .eq('organization_id', entrada.organizationId)
    .eq('legal_entity_id', entrada.legalEntityId)
    .gte('entry_date', desde)
    .lte('entry_date', hasta)
    .eq('status', 'posted');
  const entryIds = (asientos ?? []).map((a) => String(a.id));
  const { data: lineasDb } = entryIds.length
    ? await sb
        .from('journal_lines')
        .select('id, journal_entry_id, account_id, debit, credit, activity_id')
        .in('journal_entry_id', entryIds)
    : { data: [] };
  const { data: cuentas } = await sb
    .from('chart_of_accounts')
    .select('id, account_type')
    .eq('legal_entity_id', entrada.legalEntityId);
  const tipoCuenta = new Map((cuentas ?? []).map((c) => [String(c.id), String(c.account_type)]));
  const lineas: LineaFiscal[] = (lineasDb ?? []).map((l) => ({
    id: String(l.id),
    entryId: String(l.journal_entry_id),
    accountType: tipoCuenta.get(String(l.account_id)) ?? 'asset',
    debit: aCentavos(l.debit),
    credit: aCentavos(l.credit),
    activityId: l.activity_id === null ? null : String(l.activity_id),
  }));

  const { data: cfdis } = await sb
    .from('cfdi_documents')
    .select('id, cfdi_type, issuer_rfc, receiver_rfc, iva_amount, ret_isr, ret_iva, total_amount')
    .eq('organization_id', entrada.organizationId)
    .eq('legal_entity_id', entrada.legalEntityId)
    .gte('issue_date', desde)
    // `hasta` es fecha sola e `issue_date` es timestamptz: `<=` dejaría fuera los CFDI
    // emitidos el último día del mes durante el día. Límite exclusivo del día siguiente.
    // (`entry_date` de arriba sí queda con `<=`: es columna `date`, no timestamptz.)
    .lt('issue_date', diaSiguiente(hasta))
    .eq('sat_status', 'vigente');
  const emitidos = (cfdis ?? []).filter((c) => c.issuer_rfc === entidad.rfc && c.cfdi_type === 'I');
  const recibidos = (cfdis ?? []).filter((c) => c.receiver_rfc === entidad.rfc && c.cfdi_type === 'I');
  const ivaTrasladado = emitidos.reduce((n, c) => n + aCentavos(c.iva_amount), 0);
  const ivaAcreditable = recibidos.reduce((n, c) => n + aCentavos(c.iva_amount), 0);
  const retIsr = recibidos.reduce((n, c) => n + aCentavos(c.ret_isr), 0);
  const retIva = recibidos.reduce((n, c) => n + aCentavos(c.ret_iva), 0);

  const idsRecibidos = recibidos.map((c) => String(c.id));
  const { data: clasificaciones } = idsRecibidos.length
    ? await sb
        .from('tax_classifications')
        .select('cfdi_document_id, rule_code, result, status')
        .eq('organization_id', entrada.organizationId)
        .eq('rule_version', '2026.1')
        .in('cfdi_document_id', idsRecibidos)
    : { data: [] };
  const coberturaClasificacion = evaluarCoberturaClasificacion(idsRecibidos, clasificaciones ?? []);
  const pendientes = coberturaClasificacion.provisionales;
  const aprobadas = (clasificaciones ?? []).filter((c) => c.status === 'approved');
  const docsNoDeducibles = new Set(
    aprobadas.filter((c) => c.result === 'no_deducible').map((c) => String(c.cfdi_document_id))
  );
  const docsIvaNoAcreditable = new Set(
    aprobadas.filter((c) => c.result === 'iva_no_acreditable').map((c) => String(c.cfdi_document_id))
  );
  const docs69b = new Set(
    aprobadas.filter((c) => c.rule_code === 'lista_69b_definitivo').map((c) => String(c.cfdi_document_id))
  );
  const recibidosPorId = new Map(recibidos.map((c) => [String(c.id), c]));
  let noDeducibles = 0;
  let ivaNoAcreditable = 0;
  let monto69b = 0;
  let iva69b = 0;
  for (const id of docsNoDeducibles) noDeducibles += aCentavos(recibidosPorId.get(id)?.total_amount);
  for (const id of docsIvaNoAcreditable) ivaNoAcreditable += aCentavos(recibidosPorId.get(id)?.iva_amount);
  for (const id of docs69b) {
    monto69b += aCentavos(recibidosPorId.get(id)?.total_amount);
    iva69b += aCentavos(recibidosPorId.get(id)?.iva_amount);
  }

  const resultado = calcular601({
    regimeCode: registro?.regime_code ?? '601',
    registroConfirmado: registro?.review_status === 'confirmada',
    periodo: { year: entrada.year, month: entrada.month },
    lineas,
    ivaTrasladadoCentavos: ivaTrasladado,
    ivaAcreditableCentavos: ivaAcreditable,
    ivaRetenidoCentavos: retIva,
    saldoFavorIvaAnteriorCentavos: entrada.saldoFavorIvaAnteriorCentavos ?? 0,
    retencionesIsrCentavos: retIsr,
    retencionesIvaCentavos: retIva,
    deduccionesNoDeduciblesCentavos: noDeducibles,
    ivaNoAcreditableCentavos: ivaNoAcreditable,
    monto69bDefinitivoCentavos: monto69b,
    iva69bDefinitivoCentavos: iva69b,
    coeficienteAnual: entrada.coeficienteAnual ?? null,
    clasificacionesPendientes: pendientes,
    cfdisSinClasificar: coberturaClasificacion.sinClasificar,
  });

  await sb
    .from('tax_calculation_runs')
    .update({ status: 'stale' })
    .eq('organization_id', entrada.organizationId)
    .eq('legal_entity_id', entrada.legalEntityId)
    .eq('period_year', entrada.year)
    .eq('period_month', entrada.month)
    .neq('status', 'stale');

  const runs: ResultadoEjecucion601['runs'] = [];
  for (const taxCode of ['ISR', 'IVA'] as const) {
    const totals = taxCode === 'ISR'
      ? { consolidado: resultado.consolidado, isr: resultado.isr, retenciones: resultado.retenciones }
      : { iva: resultado.iva, retenciones: resultado.retenciones };
    const { data: run, error } = await sb
      .from('tax_calculation_runs')
      .insert({
        organization_id: entrada.organizationId,
        legal_entity_id: entrada.legalEntityId,
        registration_id: registro?.id ?? null,
        period_year: entrada.year,
        period_month: entrada.month,
        tax_code: taxCode,
        run_kind: 'consolidated',
        status: resultado.status,
        rule_set_version: resultado.ruleSetVersion,
        coverage: resultado.coverage,
        totals,
        blocked_reasons: resultado.blockedReasons,
        input_hash: resultado.inputHash,
        motor_version: resultado.version,
        created_by: (await sb.auth.getUser()).data.user?.id ?? null,
      })
      .select('id, tax_code, run_kind, status')
      .single();
    if (error) throw new Error(error.message);
    const hashes = await calcularHashesSnapshot({
      ruleSetVersion: resultado.ruleSetVersion,
      inputsHash: resultado.inputHash,
      outputs: totals,
      result: resultado,
    });
    await sb.from('tax_calculation_snapshots').insert({
      organization_id: entrada.organizationId,
      run_id: run.id,
      rule_set_version: resultado.ruleSetVersion,
      inputs: {
        period: { year: entrada.year, month: entrada.month },
        partidas: lineas.length,
        cfdis_emitidos: emitidos.length,
        cfdis_recibidos: recibidos.length,
        coeficiente: entrada.coeficienteAnual ?? null,
        saldo_favor_iva: entrada.saldoFavorIvaAnteriorCentavos ?? 0,
      },
      outputs: resultado,
      input_hash: hashes.inputsHash,
      outputs_hash: hashes.outputsHash,
      result_hash: hashes.resultHash,
      snapshot_hash: hashes.snapshotHash,
    });
    runs.push({ id: String(run.id), taxCode, runKind: 'consolidated', status: String(run.status) });
  }

  await registrarDecisionAudit({
    organizationId: entrada.organizationId,
    legalEntityId: entrada.legalEntityId,
    eventType: 'tax_calculation_registered',
    entityType: 'legal_entity',
    entityId: entrada.legalEntityId,
    payload: {
      period: { year: entrada.year, month: entrada.month },
      status: resultado.status,
      blocked: resultado.blockedReasons,
      input_hash: resultado.inputHash,
      motor: resultado.version,
    },
  });

  return { resultado, runs };
}
