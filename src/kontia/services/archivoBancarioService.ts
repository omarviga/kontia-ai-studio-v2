import { getSupabase } from '@/kontia/lib/supabase';
export function csvCampo(valor: unknown): string {
  const texto = String(valor ?? '').replace(/\r?\n/g, ' ');
  return /[",;]/.test(texto) ? '"' + texto.replace(/"/g, '""') + '"' : texto;
}
export function lineaCsv(campos: unknown[], separador = ','): string { return campos.map(csvCampo).join(separador); }
async function datosRun(organizationId: string, runId: string, tipo: 'ap'|'ar') {
  const sb = getSupabase();
  if (tipo === 'ap') {
    const { data: run, error } = await sb.from('supplier_payment_runs').select('id,run_number,scheduled_date,total_cents').eq('organization_id', organizationId).eq('id', runId).single();
    if (error) throw new Error('Lote AP no encontrado: ' + error.message);
    const { data: items, error: e2 } = await sb.from('supplier_payment_run_items').select('supplier_payment_id,amount_cents').eq('run_id', runId);
    if (e2) throw new Error('Partidas AP: ' + e2.message);
    const payIds = (items ?? []).map((x) => String(x.supplier_payment_id));
    const { data: pagos, error: e3 } = payIds.length ? await sb.from('supplier_payments').select('id,cfdi_document_id').in('id', payIds) : { data: [], error: null };
    if (e3) throw new Error('Pagos AP: ' + e3.message);
    const cfdiIds = (pagos ?? []).map((x) => String(x.cfdi_document_id));
    const { data: docs, error: e4 } = cfdiIds.length ? await sb.from('cfdi_documents').select('id,uuid,issuer_name,issuer_rfc,total_amount').in('id', cfdiIds) : { data: [], error: null };
    if (e4) throw new Error('Facturas AP: ' + e4.message);
    const docMap = new Map((docs ?? []).map((d) => [String(d.id), d])); const pagoMap = new Map((pagos ?? []).map((p) => [String(p.id), p]));
    return { run, rows: (items ?? []).map((i) => { const p = pagoMap.get(String(i.supplier_payment_id)); const d = docMap.get(String(p?.cfdi_document_id)); return { uuid: String(d?.uuid ?? ''), nombre: String(d?.issuer_name ?? ''), rfc: String(d?.issuer_rfc ?? ''), amount: Number(i.amount_cents) }; }) };
  }
  const { data: run, error } = await sb.from('collection_runs').select('id,run_number,scheduled_date,total_cents').eq('organization_id', organizationId).eq('id', runId).single();
  if (error) throw new Error('Lote AR no encontrado: ' + error.message);
  const { data: items, error: e2 } = await sb.from('collection_run_items').select('cfdi_document_id,amount_cents').eq('run_id', runId);
  if (e2) throw new Error('Partidas AR: ' + e2.message);
  const ids = (items ?? []).map((x) => String(x.cfdi_document_id));
  const { data: docs, error: e3 } = ids.length ? await sb.from('cfdi_documents').select('id,uuid,receiver_name,receiver_rfc').in('id', ids) : { data: [], error: null };
  if (e3) throw new Error('Facturas AR: ' + e3.message);
  const map = new Map((docs ?? []).map((d) => [String(d.id), d]));
  return { run, rows: (items ?? []).map((i) => { const d = map.get(String(i.cfdi_document_id)); return { uuid: String(d?.uuid ?? ''), nombre: String(d?.receiver_name ?? ''), rfc: String(d?.receiver_rfc ?? ''), amount: Number(i.amount_cents) }; }) };
}
export async function generarArchivoBancario(organizationId: string, runId: string, tipo: 'ap'|'ar'): Promise<string> {
  const data = await datosRun(organizationId, runId, tipo);
  const lineas = [lineaCsv(['Lote', 'Fecha', 'Referencia', 'Contraparte', 'RFC', 'Importe', 'Moneda', 'Tipo'])];
  for (const r of data.rows) lineas.push(lineaCsv([data.run.run_number, data.run.scheduled_date, r.uuid, r.nombre, r.rfc, (r.amount / 100).toFixed(2), 'MXN', tipo === 'ap' ? 'PAGO' : 'COBRO']));
  lineas.push(lineaCsv(['TOTAL', '', '', '', '', (Number(data.run.total_cents) / 100).toFixed(2), 'MXN', '']));
  return lineas.join('\n');
}
