// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
import type { FiscalDocument } from './dfn';
/**
 * Persistencia DFN (Fase B): Storage → DFN → Bandeja.
 * El Ingestion Service escribe SOLO en las 13 tablas DFN + cfdi_ingestion_jobs
 * (migración 0209). Nunca escribe en cfdi_documents (coexistencia, sin doble
 * escritura) y ningún consumidor posterior lee XML: todos leen DFN de aquí.
 * Idempotencia por uuid_cfdi: reingerir el mismo XML actualiza el mismo
 * fiscal_documents y deja evento en workflow_events, sin duplicar.
 */
export interface IngestionJobRow {
  id: string; tenantId: string; source: string; bucketPath: string | null;
  xmlCount: number; processedCount: number; failedCount: number;
  status: 'RUNNING' | 'COMPLETED' | 'FAILED' | 'PARTIAL';
  errors: { indice: number; motivo: string }[];
  startedAt: string; finishedAt: string | null;
}

export interface GuardarDfnOpts {
  rawXmlPath?: string | null;
  bucketPath?: string | null;
  legalEntityId?: string | null;
  cfdiDocumentId?: string | null;
}

export interface DfnRepository {
  crearJob(job: Omit<IngestionJobRow, 'id'>): Promise<IngestionJobRow>;
  cerrarJob(id: string, cierre: Pick<IngestionJobRow, 'processedCount' | 'failedCount' | 'status' | 'errors' | 'finishedAt'>): Promise<void>;
  /** Devuelve 'insertado' o 'actualizado' (mismo uuid_cfdi ya existía para la empresa). */
  guardarDfn(dfn: FiscalDocument, opts: GuardarDfnOpts): Promise<'insertado' | 'actualizado'>;
  buscarPorUuid(tenantId: string, uuid: string, legalEntityId?: string | null): Promise<FiscalDocument | null>;
  /** Soft-cancel strictly scoped to one legal entity without touching counterparty rows. */
  cancelarPorEmpresa?(params: {
    tenantId: string;
    legalEntityId: string;
    uuid: string;
    actorId: string;
    reason?: string;
  }): Promise<{ cancelled: boolean; fiscalDocumentId: string | null }>;
}

/** Cliente mínimo compatible con @supabase/supabase-js (inyectable en tests). */
export interface SupabaseLike {
  from(tabla: string): {
    insert(fila: Record<string, unknown>): { select(cols: string): { single(): Promise<{ data: Record<string, unknown> | null; error: { message: string } | null }> } };
    upsert(fila: Record<string, unknown>, opts: { onConflict: string }): Promise<{ error: { message: string } | null }>;
    update(fila: Record<string, unknown>): { eq(col: string, val: string): any };
    delete(): { eq(col: string, val: string): Promise<{ error: { message: string } | null }> };
    select(cols: string): { eq(col: string, val: string): any };
  };
}

function exigir(error: { message: string } | null, ctx: string): void {
  if (error) throw new Error(ctx + ': ' + error.message);
}

export function crearRepositorioSupabase(supabase: SupabaseLike): DfnRepository {
  async function buscarFilaFiscal(tenantId: string, uuid: string, legalEntityId?: string | null) {
    const uuidNorm = uuid.toUpperCase();
    let query = supabase.from('fiscal_documents').select('id,uuid_cfdi,legal_entity_id,workflow_status').eq('uuid_cfdi', uuidNorm);
    if (tenantId && typeof query.eq === 'function') query = query.eq('tenant_id', tenantId);
    if (legalEntityId && typeof query.eq === 'function') query = query.eq('legal_entity_id', legalEntityId);
    const { data } = await query.maybeSingle();
    return data as Record<string, unknown> | null;
  }

  return {
    async crearJob(job) {
      const { data, error } = await supabase.from('cfdi_ingestion_jobs').insert({
        tenant_id: job.tenantId, source: job.source, bucket_path: job.bucketPath,
        xml_count: job.xmlCount, processed_count: 0, failed_count: 0, status: 'RUNNING',
        errors: [], started_at: job.startedAt, finished_at: null,
      }).select('id').single();
      exigir(error, 'cfdi_ingestion_jobs');
      return { ...job, id: String(data?.id ?? ''), processedCount: 0, failedCount: 0, status: 'RUNNING', errors: [], finishedAt: null };
    },
    async cerrarJob(id, cierre) {
      const { error } = await supabase.from('cfdi_ingestion_jobs').update({
        processed_count: cierre.processedCount, failed_count: cierre.failedCount,
        status: cierre.status, errors: cierre.errors, finished_at: cierre.finishedAt,
      }).eq('id', id);
      exigir(error, 'cfdi_ingestion_jobs');
    },
    async buscarPorUuid(tenantId, uuid, legalEntityId) {
      const data = await buscarFilaFiscal(tenantId, uuid, legalEntityId);
      return data ? ({ id: String(data.id ?? ''), uuid: uuid.toUpperCase(), legalEntityId: data.legal_entity_id ? String(data.legal_entity_id) : undefined } as FiscalDocument) : null;
    },
    async cancelarPorEmpresa({ tenantId, legalEntityId, uuid, actorId, reason }) {
      const row = await buscarFilaFiscal(tenantId, uuid, legalEntityId);
      if (!row?.id) return { cancelled: false, fiscalDocumentId: null };
      const fiscalId = String(row.id);
      const previousStatus = row.workflow_status ? String(row.workflow_status) : null;
      const now = new Date().toISOString();
      const { error: eDoc } = await supabase
        .from('fiscal_documents')
        .update({ workflow_status: 'REJECTED', updated_at: now })
        .eq('id', fiscalId)
        .eq('tenant_id', tenantId)
        .eq('legal_entity_id', legalEntityId);
      exigir(eDoc, 'fiscal_documents (cancelación por empresa)');
      const { error: eMeta } = await supabase
        .from('sat_metadata')
        .update({ sat_status: 'CANCELADO', cancelled: true })
        .eq('fiscal_document_id', fiscalId);
      if (eMeta) {
        await supabase.from('sat_metadata').upsert({
          fiscal_document_id: fiscalId,
          sat_status: 'CANCELADO',
          cancelled: true,
        }, { onConflict: 'fiscal_document_id' });
      }
      const { error: eEv } = await supabase.from('workflow_events').insert({
        fiscal_document_id: fiscalId,
        previous_status: previousStatus,
        new_status: 'REJECTED',
        performed_by: actorId,
        comments: reason?.trim() || 'Cancelación lógica por empresa (contraparte conservada).',
      }).select('id').single();
      exigir(eEv, 'workflow_events (cancelación)');
      return { cancelled: true, fiscalDocumentId: fiscalId };
    },
    async guardarDfn(dfn, opts) {
      const legalEntityId = opts.legalEntityId ?? dfn.legalEntityId ?? null;
      const previo = await this.buscarPorUuid(dfn.tenantId, dfn.uuid, legalEntityId);
      const baseRow: Record<string, unknown> = {
        tenant_id: dfn.tenantId,
        ...(legalEntityId ? { legal_entity_id: legalEntityId } : {}),
        ...(opts.cfdiDocumentId ? { cfdi_document_id: opts.cfdiDocumentId } : {}),
        uuid_cfdi: dfn.uuid, document_type: dfn.documentType,
        cfdi_type: dfn.cfdiType, source: dfn.source, issue_date: dfn.issueDate || null,
        currency: dfn.amounts.currency, exchange_rate: dfn.amounts.exchangeRate,
        subtotal: dfn.amounts.subtotal, discount: dfn.amounts.discount,
        taxes_transferred: dfn.amounts.taxesTransferred, taxes_withheld: dfn.amounts.taxesWithheld,
        total: dfn.amounts.total, payment_method: dfn.payment.paymentMethod || null,
        payment_form: dfn.payment.paymentForm || null,
        raw_xml_path: opts.rawXmlPath ?? null, storage_bucket_path: opts.bucketPath ?? null,
        workflow_status: dfn.workflow.currentStatus, updated_at: new Date().toISOString(),
      };
      const conflictKey = legalEntityId ? 'tenant_id,legal_entity_id,uuid_cfdi' : 'uuid_cfdi';
      let upsertRes = await supabase.from('fiscal_documents').upsert(baseRow, { onConflict: conflictKey });
      if (upsertRes.error && legalEntityId && /on conflict|no unique|cfdi_document_id/i.test(upsertRes.error.message)) {
        const legacyRow = { ...baseRow };
        if (/cfdi_document_id/i.test(upsertRes.error.message)) delete legacyRow.cfdi_document_id;
        upsertRes = await supabase.from('fiscal_documents').upsert(legacyRow, { onConflict: 'uuid_cfdi' });
      }
      exigir(upsertRes.error, 'fiscal_documents');
      const fila = await buscarFilaFiscal(dfn.tenantId, dfn.uuid, legalEntityId)
        ?? await buscarFilaFiscal(dfn.tenantId, dfn.uuid, null);
      const fiscalId = String(fila?.id ?? '');
      if (fiscalId) {
        for (const [rol, p] of [['ISSUER', dfn.issuer], ['RECEIVER', dfn.receiver]] as const) {
          const { error: e } = await supabase.from('fiscal_document_parties').upsert({
            fiscal_document_id: fiscalId, role: rol, rfc: p.rfc, business_name: p.name,
            tax_regime: 'taxRegime' in p ? p.taxRegime : null,
            zip_code: 'zipCode' in p ? p.zipCode : null, cfdi_use: 'cfdiUse' in p ? p.cfdiUse : null,
          }, { onConflict: 'fiscal_document_id,role' });
          exigir(e, 'fiscal_document_parties');
        }
        const { error: eSat } = await supabase.from('sat_metadata').upsert({
          fiscal_document_id: fiscalId, sat_status: dfn.satMetadata.satStatus,
          download_source: dfn.satMetadata.downloadSource, download_date: dfn.satMetadata.downloadDate,
          xml_hash: dfn.satMetadata.xmlHash, replacement_uuid: dfn.satMetadata.replacementUuid,
          cancelled: dfn.satMetadata.isCancelled,
        }, { onConflict: 'fiscal_document_id' });
        exigir(eSat, 'sat_metadata');
        const { error: eComp } = await supabase.from('document_complements').upsert({
          fiscal_document_id: fiscalId, payload: dfn.complements,
        }, { onConflict: 'fiscal_document_id' });
        exigir(eComp, 'document_complements');
        // Snapshot completo del DFN: se borra el detalle previo (cascade limpia
        // rule_results y entries) y se inserta el actual, sin duplicar en reingesta.
        for (const tabla of ['fiscal_document_concepts', 'fiscal_document_taxes', 'business_classifications', 'deductibility_evaluations', 'accounting_policy_drafts', 'document_attachments']) {
          const { error: eDel } = await supabase.from(tabla).delete().eq('fiscal_document_id', fiscalId);
          exigir(eDel, tabla + ' (limpieza)');
        }
        for (const c of dfn.concepts) {
          const { error: e } = await supabase.from('fiscal_document_concepts').insert({
            fiscal_document_id: fiscalId, product_service_code: c.productServiceCode, unit_code: c.unitCode ?? null,
            quantity: c.quantity, description: c.description, unit_price: c.unitPrice, amount: c.amount,
          }).select('id').single();
          exigir(e, 'fiscal_document_concepts');
        }
        for (const [flow, lista] of [['TRANSFERRED', dfn.taxes.transferred], ['WITHHELD', dfn.taxes.withheld]] as const) {
          for (const t of lista) {
            const { error: e } = await supabase.from('fiscal_document_taxes').insert({
              fiscal_document_id: fiscalId, tax_type: t.tax, factor_type: 'Tasa', rate: t.rate, amount: t.amount, flow,
            }).select('id').single();
            exigir(e, 'fiscal_document_taxes');
          }
        }
        // BI-04: `business_classifications` ya NO guarda una categoría
        // independiente. La decisión vive en el motor único y se lee por el
        // adaptador (`decidirClasificacionDocumento`). La limpieza de arriba
        // borra proyecciones viejas sin escribir una nueva.
        if (dfn.deductibility.status) {
          const { data: ev, error: e } = await supabase.from('deductibility_evaluations').insert({
            fiscal_document_id: fiscalId, status: dfn.deductibility.status,
            deductible_amount: dfn.deductibility.deductibleAmount, non_deductible_amount: dfn.deductibility.nonDeductibleAmount,
            iva_accreditable: dfn.deductibility.ivaAccreditable, iva_non_accreditable: dfn.deductibility.ivaNonAccreditable,
            observations: dfn.deductibility.observations,
          }).select('id').single();
          exigir(e, 'deductibility_evaluations');
          const evaluationId = String(ev?.id ?? '');
          if (evaluationId) {
            for (const r of dfn.deductibility.rulesApplied) {
              const { error: eR } = await supabase.from('deductibility_rule_results').insert({
                evaluation_id: evaluationId, fiscal_document_id: fiscalId,
                rule_code: r.ruleCode, result: r.result, message: r.message,
              }).select('id').single();
              exigir(eR, 'deductibility_rule_results');
            }
          }
        }
        if (dfn.policyDraft.status) {
          const { data: dr, error: e } = await supabase.from('accounting_policy_drafts').insert({
            fiscal_document_id: fiscalId, status: dfn.policyDraft.status, template_code: dfn.policyDraft.templateCode,
            approved_at: dfn.policyDraft.status === 'APPROVED' || dfn.policyDraft.status === 'POSTED' ? new Date().toISOString() : null,
            approved_by: dfn.policyDraft.status === 'APPROVED' || dfn.policyDraft.status === 'POSTED' ? 'usuario' : null,
          }).select('id').single();
          exigir(e, 'accounting_policy_drafts');
          const draftId = String(dr?.id ?? '');
          if (draftId) {
            for (const en of dfn.policyDraft.entries) {
              const { error: eEn } = await supabase.from('accounting_policy_entries').insert({
                draft_id: draftId, account_number: en.account, account_name: en.accountName,
                debit: en.debit, credit: en.credit, description: en.description,
              }).select('id').single();
              exigir(eEn, 'accounting_policy_entries');
            }
          }
        }
        if (opts.rawXmlPath) {
          const { error: e } = await supabase.from('document_attachments').insert({
            fiscal_document_id: fiscalId, file_type: 'XML', bucket_path: opts.rawXmlPath, checksum: dfn.satMetadata.xmlHash || null,
          }).select('id').single();
          exigir(e, 'document_attachments');
        }
        const { data: _ev, error: eEv } = await supabase.from('workflow_events').insert({
          fiscal_document_id: fiscalId, previous_status: previo ? dfn.workflow.currentStatus : null,
          new_status: dfn.workflow.currentStatus, performed_by: 'ingestion-service',
          comments: previo ? 'Reingesta idempotente por UUID' : 'Ingesta Storage→DFN',
        }).select('id').single();
        exigir(eEv, 'workflow_events');
      }
      return previo ? 'actualizado' : 'insertado';
    },
  };
}

/** Repositorio en memoria: mismo contrato, para candados sin base de datos. */
export function crearRepositorioMemoria(): DfnRepository & { documentos: Map<string, FiscalDocument>; jobs: IngestionJobRow[] } {
  const documentos = new Map<string, FiscalDocument>();
  const jobs: IngestionJobRow[] = [];
  let seq = 0;
  const keyOf = (tenantId: string, uuid: string, legalEntityId?: string | null) =>
    `${tenantId}:${legalEntityId ?? '_'}:${uuid.toUpperCase()}`;
  return {
    documentos, jobs,
    async crearJob(job) {
      const row = { ...job, id: 'job_' + (++seq) };
      jobs.push(row);
      return row;
    },
    async cerrarJob(id, cierre) {
      const j = jobs.find((x) => x.id === id);
      if (j) Object.assign(j, cierre);
    },
    async buscarPorUuid(tenantId, uuid, legalEntityId) {
      return documentos.get(keyOf(tenantId, uuid, legalEntityId)) ?? null;
    },
    async cancelarPorEmpresa({ tenantId, legalEntityId, uuid, actorId, reason }) {
      const clave = keyOf(tenantId, uuid, legalEntityId);
      const doc = documentos.get(clave);
      if (!doc) return { cancelled: false, fiscalDocumentId: null };
      const now = new Date().toISOString();
      const updated: FiscalDocument = {
        ...doc,
        satMetadata: { ...doc.satMetadata, satStatus: 'CANCELADO', isCancelled: true },
        workflow: {
          currentStatus: 'REJECTED',
          history: [
            ...doc.workflow.history,
            {
              status: 'REJECTED',
              timestamp: now,
              by: actorId,
              comments: reason?.trim() || 'Cancelación lógica por empresa (contraparte conservada).',
            },
          ],
        },
      };
      documentos.set(clave, updated);
      return { cancelled: true, fiscalDocumentId: updated.id };
    },
    async guardarDfn(dfn, opts) {
      const entityId = opts?.legalEntityId ?? dfn.legalEntityId ?? null;
      const clave = keyOf(dfn.tenantId, dfn.uuid, entityId);
      const previo = documentos.has(clave);
      documentos.set(clave, { ...dfn, legalEntityId: entityId ?? undefined });
      return previo ? 'actualizado' : 'insertado';
    },
  };
}

export interface AprobarDfnsResult {
  approvedIds: string[];
  skippedIds: string[];
  errors: string[];
}

/**
 * Batch-approve fiscal documents strictly scoped to one tenant and legal entity.
 * Skips already APPROVED, POSTED, or REJECTED (cancelled) documents and logs workflow_events.
 */
export async function aprobarDfnsPorEmpresa(
  supabase: SupabaseLike,
  opts: {
    tenantId: string;
    legalEntityId: string;
    ids: string[];
    actorId: string;
    comments?: string;
  },
): Promise<AprobarDfnsResult> {
  const uniqueIds = [...new Set(opts.ids.map((id) => id.trim()).filter(Boolean))];
  const approvedIds: string[] = [];
  const skippedIds: string[] = [];
  const errors: string[] = [];
  const now = new Date().toISOString();
  const commentText = opts.comments?.trim() || 'Aprobado desde Bandeja Inteligente DFN.';

  for (const id of uniqueIds) {
    try {
      const { data: row, error: eRead } = await supabase
        .from('fiscal_documents')
        .select('id,workflow_status')
        .eq('id', id)
        .eq('tenant_id', opts.tenantId)
        .eq('legal_entity_id', opts.legalEntityId)
        .maybeSingle();

      if (eRead) {
        errors.push(`${id}: ${eRead.message}`);
        continue;
      }
      if (!row?.id) {
        skippedIds.push(id);
        continue;
      }

      const previousStatus = String(row.workflow_status ?? 'NEW');
      if (previousStatus === 'APPROVED' || previousStatus === 'POSTED' || previousStatus === 'REJECTED') {
        skippedIds.push(id);
        continue;
      }

      const { error: eUpd } = await supabase
        .from('fiscal_documents')
        .update({ workflow_status: 'APPROVED', updated_at: now })
        .eq('id', id)
        .eq('tenant_id', opts.tenantId)
        .eq('legal_entity_id', opts.legalEntityId);

      if (eUpd) {
        errors.push(`${id}: ${eUpd.message}`);
        continue;
      }

      const { error: eEvt } = await supabase
        .from('workflow_events')
        .insert({
          fiscal_document_id: id,
          previous_status: previousStatus,
          new_status: 'APPROVED',
          performed_by: opts.actorId,
          comments: commentText,
          created_at: now,
        })
        .select('id')
        .single();

      if (eEvt) {
        errors.push(`${id} (evento): ${eEvt.message}`);
      }
      approvedIds.push(id);
    } catch (err) {
      errors.push(`${id}: ${err instanceof Error ? err.message : 'Error al aprobar'}`);
    }
  }

  return { approvedIds, skippedIds, errors };
}

