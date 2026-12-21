// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
import type { FiscalDocument } from './dfn';
import { parseCfdiXmlToDfn } from './parserDfn';
import { clasificarDocumento, evaluarDeducibilidad, construirPolizaDraft, cablearExpedienteNomina } from './motores';
import type { ContextoClasificacionDfn } from './clasificacionCanonica';
export interface IngestionJob { id: string; tenantId: string; source: string; bucketPath: string; xmlCount: number; processedCount: number; failedCount: number; status: 'RUNNING'|'COMPLETED'|'FAILED'|'PARTIAL'; startedAt: string; finishedAt?: string; errores: { indice: number; motivo: string }[] }
let secuenciaJob = 0;
/** HU-001: Storage (lista de XML) → DFN → motores → bandeja. Trazabilidad por job. */
export function ingerirXmls(xmls: string[], opts: { tenantId: string; bucketPath?: string; source?: string; clasificacion?: ContextoClasificacionDfn | null }): { job: IngestionJob; documentos: FiscalDocument[] } {
  const job: IngestionJob = { id: 'job_' + (++secuenciaJob), tenantId: opts.tenantId, source: opts.source ?? 'SAT', bucketPath: opts.bucketPath ?? '', xmlCount: xmls.length, processedCount: 0, failedCount: 0, status: 'RUNNING', startedAt: new Date().toISOString(), errores: [] };
  const documentos: FiscalDocument[] = []; const vistos = new Set<string>();
  xmls.forEach((xml, indice) => {
    try {
      const dfn = parseCfdiXmlToDfn(xml, { tenantId: opts.tenantId, source: opts.source });
      if (!dfn.uuid) throw new Error('XML sin UUID de timbre');
      if (vistos.has(dfn.uuid)) throw new Error('UUID duplicado en el lote: ' + dfn.uuid);
      vistos.add(dfn.uuid);
      cablearExpedienteNomina(dfn);
      clasificarDocumento(dfn, opts.clasificacion ?? null);
      evaluarDeducibilidad(dfn); construirPolizaDraft(dfn);
      documentos.push(dfn); job.processedCount++;
    } catch (e) { job.failedCount++; job.errores.push({ indice, motivo: e instanceof Error ? e.message : 'Error de ingesta' }); }
  });
  job.finishedAt = new Date().toISOString();
  job.status = job.failedCount === 0 ? 'COMPLETED' : job.processedCount === 0 ? 'FAILED' : 'PARTIAL';
  return { job, documentos };
}
import type { DfnRepository, IngestionJobRow } from './dfnRepository';
/**
 * Fase B — Ingestion Service persistente: Storage → DFN → Bandeja.
 * Crea cfdi_ingestion_jobs, parsea cada XML (única frontera con XML), guarda
 * el DFN en NEW vía repositorio (idempotente por UUID) y cierra el job con
 * conteos. Un XML corrupto cuenta como fallido y NO detiene el lote.
 * No clasifica ni contabiliza: eso es de los motores y exige humano después.
 */
export async function ingerirXmlsPersistente(
  xmls: string[],
  repo: DfnRepository,
  opts: { tenantId: string; bucketPath?: string; source?: string; rawXmlPathPorIndice?: (indice: number) => string | null }
): Promise<{ job: IngestionJobRow; documentos: FiscalDocument[]; duplicados: number }> {
  const job = await repo.crearJob({
    tenantId: opts.tenantId, source: opts.source ?? 'SAT', bucketPath: opts.bucketPath ?? null,
    xmlCount: xmls.length, processedCount: 0, failedCount: 0, status: 'RUNNING',
    errors: [], startedAt: new Date().toISOString(), finishedAt: null,
  });
  const documentos: FiscalDocument[] = [];
  let duplicados = 0;
  const vistosEnLote = new Set<string>();
  for (let indice = 0; indice < xmls.length; indice++) {
    try {
      const dfn = parseCfdiXmlToDfn(xmls[indice], { tenantId: opts.tenantId, source: opts.source });
      if (!dfn.uuid) throw new Error('XML sin UUID de timbre');
      if (vistosEnLote.has(dfn.uuid)) throw new Error('UUID duplicado en el lote: ' + dfn.uuid);
      vistosEnLote.add(dfn.uuid);
      cablearExpedienteNomina(dfn);
      const resultado = await repo.guardarDfn(dfn, { rawXmlPath: opts.rawXmlPathPorIndice?.(indice) ?? null, bucketPath: opts.bucketPath ?? null });
      if (resultado === 'actualizado') duplicados++;
      documentos.push(dfn);
      job.processedCount++;
    } catch (e) {
      job.failedCount++;
      job.errors.push({ indice, motivo: e instanceof Error ? e.message : 'Error de ingesta' });
    }
  }
  job.finishedAt = new Date().toISOString();
  job.status = job.failedCount === 0 ? 'COMPLETED' : job.processedCount === 0 ? 'FAILED' : 'PARTIAL';
  await repo.cerrarJob(job.id, { processedCount: job.processedCount, failedCount: job.failedCount, status: job.status, errors: job.errors, finishedAt: job.finishedAt });
  return { job, documentos, duplicados };
}

/** Procesa un solo XML (descarga SAT o subida manual) hasta borrador de póliza. */
export function ingerirXml(xml: string, tenantId: string, clasificacion: ContextoClasificacionDfn | null = null): FiscalDocument {
  const { documentos, job } = ingerirXmls([xml], { tenantId, clasificacion });
  if (!documentos[0]) throw new Error(job.errores[0]?.motivo ?? 'No se pudo ingerir el XML');
  return documentos[0];
}
