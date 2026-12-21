// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Clasificación fiscal persistida y revisión por CFDI (Hito 3)
 * ---------------------------------------------------------------------------
 * Ejecuta las 10 reglas sobre CFDI recibidos, guarda resultados provisionales y expone la
 * cola de revisión. La aprobación es por CFDI: no se propaga a otros CFDI.
 */
import { getSupabase } from '@/kontia/lib/supabase';
import { registrarDecisionAudit } from '@/kontia/services/auditDecision';
import {
  RULE_SET_VERSION,
  evaluarCfdi,
  type CfdiClasificable,
  type ResultadoClasificacion,
} from '@/kontia/services/fiscal/reglasClasificacion';

export interface FilaClasificacion {
  id: string;
  cfdiId: string;
  uuid: string;
  issuerName: string;
  issuerRfc: string;
  total: number;
  ruleCode: string;
  ruleName: string;
  result: string;
  severity: string;
  legalBasis: string;
  reason: string;
  status: string;
  ruleVersion: string;
  reviewedAt: string | null;
}

export async function ejecutarClasificacion(
  organizationId: string,
  legalEntityId: string,
  limite = 200
): Promise<{ cfdis: number; reglas: number; guardadas: number; aprobadas: number }> {
  const sb = getSupabase();
  const { data: entidad, error: errEnt } = await sb
    .from('legal_entities')
    .select('rfc')
    .eq('id', legalEntityId)
    .maybeSingle();
  if (errEnt) throw new Error(errEnt.message);
  const rfcEntidad = String(entidad?.rfc ?? '');

  const { data: docs, error: errDocs } = await sb
    .from('cfdi_documents')
    .select(
      'id, uuid, cfdi_type, issuer_rfc, issuer_name, receiver_rfc, subtotal_amount, total_amount, iva_amount, ret_isr, ret_iva, payment_form, payment_method, receiver_uso_cfdi'
    )
    .eq('organization_id', organizationId)
    .eq('legal_entity_id', legalEntityId)
    .eq('cfdi_type', 'I')
    .eq('receiver_rfc', rfcEntidad)
    .neq('issuer_rfc', rfcEntidad)
    .order('issue_date', { ascending: false })
    .limit(limite);
  if (errDocs) throw new Error(errDocs.message);
  if (!docs?.length) return { cfdis: 0, reglas: 0, guardadas: 0, aprobadas: 0 };

  const ids = docs.map((d) => String(d.id));
  const { data: conceptos } = await sb
    .from('cfdi_conceptos')
    .select('cfdi_document_id, descripcion_cfdi, clave_prodserv, importe, iva_importe')
    .in('cfdi_document_id', ids);
  const conceptosPorCfdi = new Map<string, CfdiClasificable['conceptos']>();
  for (const c of conceptos ?? []) {
    const lista = conceptosPorCfdi.get(String(c.cfdi_document_id)) ?? [];
    lista.push({
      descripcion: String(c.descripcion_cfdi ?? ''),
      claveProdServ: c.clave_prodserv === null ? undefined : String(c.clave_prodserv),
      importe: Number(c.importe ?? 0),
      ivaImporte: Number(c.iva_importe ?? 0),
    });
    conceptosPorCfdi.set(String(c.cfdi_document_id), lista);
  }

  const rfcs = [...new Set(docs.map((d) => String(d.issuer_rfc ?? '')))];
  const { data: listas } = await sb.from('sat_listas_69b').select('rfc, lista_type').in('rfc', rfcs);
  const listas69b = new Map<string, string[]>();
  for (const fila of listas ?? []) {
    const rfc = String(fila.rfc);
    listas69b.set(rfc, [...(listas69b.get(rfc) ?? []), String(fila.lista_type)]);
  }

  const { data: existentes } = await sb
    .from('tax_classifications')
    .select('cfdi_document_id, rule_code, status')
    .eq('organization_id', organizationId)
    .eq('rule_version', RULE_SET_VERSION)
    .in('cfdi_document_id', ids);
  const bloqueadas = new Set(
    (existentes ?? [])
      .filter((e) => e.status === 'approved' || e.status === 'rejected')
      .map((e) => `${e.cfdi_document_id}:${e.rule_code}`)
  );

  const filas: Array<Record<string, unknown>> = [];
  let aprobadas = 0;
  let totalReglas = 0;
  for (const doc of docs) {
    const cfdi: CfdiClasificable = {
      uuid: String(doc.uuid),
      tipo: String(doc.cfdi_type),
      issuerRfc: String(doc.issuer_rfc ?? ''),
      issuerName: String(doc.issuer_name ?? ''),
      receiverRfc: String(doc.receiver_rfc ?? ''),
      subtotal: Number(doc.subtotal_amount ?? 0),
      total: Number(doc.total_amount ?? 0),
      iva: Number(doc.iva_amount ?? 0),
      retIsr: Number(doc.ret_isr ?? 0),
      retIva: Number(doc.ret_iva ?? 0),
      paymentForm: doc.payment_form === null ? null : String(doc.payment_form),
      paymentMethod: doc.payment_method === null ? null : String(doc.payment_method),
      usoCfdi: doc.receiver_uso_cfdi === null ? null : String(doc.receiver_uso_cfdi),
      conceptos: conceptosPorCfdi.get(String(doc.id)) ?? [],
    };
    const resultados: ResultadoClasificacion[] = evaluarCfdi(cfdi, { listas69b });
    totalReglas += resultados.length;
    for (const r of resultados) {
      if (bloqueadas.has(`${doc.id}:${r.ruleCode}`)) {
        aprobadas += 1;
        continue;
      }
      filas.push({
        organization_id: organizationId,
        legal_entity_id: legalEntityId,
        cfdi_document_id: doc.id,
        rule_code: r.ruleCode,
        rule_version: r.ruleVersion,
        result: r.result,
        confidence: r.confidence,
        legal_basis: r.legalBasis,
        status: 'provisional',
        metadata: { rule_name: r.ruleName, severity: r.severity, reason: r.reason, evidence: r.evidence },
      });
    }
  }

  let guardadas = 0;
  if (filas.length) {
    const { error } = await sb
      .from('tax_classifications')
      .upsert(filas, { onConflict: 'cfdi_document_id,rule_code,rule_version' });
    if (error) throw new Error(error.message);
    guardadas = filas.length;
  }

  await registrarDecisionAudit({
    organizationId,
    legalEntityId,
    eventType: 'cfdi_classified',
    entityType: 'legal_entity',
    entityId: legalEntityId,
    payload: {
      cfdis: docs.length,
      reglas: totalReglas,
      guardadas,
      rule_set_version: RULE_SET_VERSION,
    },
  });
  return { cfdis: docs.length, reglas: totalReglas, guardadas, aprobadas };
}

export async function cargarClasificaciones(
  organizationId: string,
  legalEntityId: string,
  limite = 400
): Promise<FilaClasificacion[]> {
  const sb = getSupabase();
  const { data: filas, error } = await sb
    .from('tax_classifications')
    .select(
      'id, cfdi_document_id, rule_code, rule_version, result, legal_basis, status, reviewed_at, metadata, created_at'
    )
    .eq('organization_id', organizationId)
    .eq('legal_entity_id', legalEntityId)
    .eq('rule_version', RULE_SET_VERSION)
    .order('created_at', { ascending: false })
    .limit(limite);
  if (error) throw new Error(error.message);
  const ids = [...new Set((filas ?? []).map((f) => String(f.cfdi_document_id)))];
  const { data: docs } = ids.length
    ? await sb.from('cfdi_documents').select('id, uuid, issuer_name, issuer_rfc, total_amount').in('id', ids)
    : { data: [] };
  const docPorId = new Map((docs ?? []).map((d) => [String(d.id), d]));
  return (filas ?? []).map((f) => {
    const doc = docPorId.get(String(f.cfdi_document_id));
    const meta = (f.metadata ?? {}) as { rule_name?: string; severity?: string; reason?: string };
    return {
      id: String(f.id),
      cfdiId: String(f.cfdi_document_id),
      uuid: String(doc?.uuid ?? ''),
      issuerName: String(doc?.issuer_name ?? ''),
      issuerRfc: String(doc?.issuer_rfc ?? ''),
      total: Number(doc?.total_amount ?? 0),
      ruleCode: String(f.rule_code),
      ruleName: meta.rule_name ?? String(f.rule_code),
      result: String(f.result),
      severity: meta.severity ?? 'media',
      legalBasis: String(f.legal_basis ?? ''),
      reason: meta.reason ?? '',
      status: String(f.status),
      ruleVersion: String(f.rule_version),
      reviewedAt: f.reviewed_at === null ? null : String(f.reviewed_at),
    };
  });
}

export async function revisarClasificacionCfdi(entrada: {
  organizationId: string;
  legalEntityId: string;
  cfdiId: string;
  decision: 'approved' | 'rejected';
  reason?: string;
}): Promise<{ ok: boolean; error?: string; updated?: number }> {
  const sb = getSupabase();
  const { data, error } = await sb.rpc('review_cfdi_classifications', {
    p_cfdi_id: entrada.cfdiId,
    p_decision: entrada.decision,
    p_reason: entrada.reason?.trim() || null,
    p_rule_version: RULE_SET_VERSION,
  });
  if (error) return { ok: false, error: error.message };
  const audit = await registrarDecisionAudit({
    organizationId: entrada.organizationId,
    legalEntityId: entrada.legalEntityId,
    eventType: entrada.decision === 'approved' ? 'cfdi_classification_approved' : 'cfdi_classification_rejected',
    entityType: 'cfdi_document',
    entityId: entrada.cfdiId,
    payload: { decision: entrada.decision, reason: entrada.reason ?? null, result: data },
  });
  return { ok: true, updated: Number((data as { classifications_updated?: number })?.classifications_updated ?? 0), error: audit.ok ? undefined : audit.error };
}
