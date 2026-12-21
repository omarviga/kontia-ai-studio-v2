// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
import {parseInvoicePaperXml,persistedInvoicePaper} from './invoicePaper';
import {getSupabase} from '../lib/supabase';
import {requestDeadline} from './requestDeadline';
export async function loadInvoiceDocument(org:string,id:string,entity?:string|null,signal?:AbortSignal){
 let query=getSupabase().from('cfdi_documents').select('*').eq('organization_id',org).eq('id',id);if(entity)query=query.eq('legal_entity_id',entity);
 const {data:doc,error}=await requestDeadline(s=>query.abortSignal(s).single(),{signal,timeoutMs:20000,timeoutMessage:'No respondió la factura'});if(error||!doc)throw new Error(error?.message??'Factura no disponible');
 const concepts:Array<Record<string,any>>=[];for(let start=0;;start+=500){const {data,error}=await requestDeadline(s=>getSupabase().from('cfdi_conceptos').select('numero,descripcion_cfdi,clave_prodserv,importe,iva_importe').eq('organization_id',org).eq('legal_entity_id',doc.legal_entity_id).eq('cfdi_document_id',id).order('numero').range(start,start+499).abortSignal(s),{signal,timeoutMs:20000,timeoutMessage:'No respondieron los conceptos'});if(error)throw error;concepts.push(...data);if(data.length<500)break;}
 const normalized={...doc,series:doc.series??doc.raw_data?.series??null,folio:doc.folio??doc.raw_data?.folio??null};return {doc:normalized as Record<string,any>,paper:persistedInvoicePaper(normalized,concepts)};
}
export async function verifyInvoiceXml(xml:string,doc:Record<string,any>){const paper=parseInvoicePaperXml(xml);if(paper.uuid.toUpperCase()!==String(doc.uuid).toUpperCase())throw new Error('El XML corresponde a otro UUID');if(doc.xml_hash){const bytes=new TextEncoder().encode(xml);const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))).map(b=>b.toString(16).padStart(2,'0')).join('');if(digest!==String(doc.xml_hash).toLowerCase())throw new Error('La huella del XML no coincide con la importación. No se sustituyó la factura');}return paper;}
/**
 * Persiste la representación verificada de un XML local en raw_data
 * (`invoice_presentation_v1`), para que la ficha deje de mostrarse parcial.
 * No toca importes, saldos, estado SAT ni pólizas: solo la presentación.
 */
export async function guardarRepresentacionVerificada(org:string,doc:Record<string,any>,paper:ReturnType<typeof parseInvoicePaperXml>){
 const raw=(doc.raw_data??{}) as Record<string,any>;
 const {error}=await requestDeadline(s=>getSupabase().from('cfdi_documents').update({raw_data:{...raw,invoice_presentation_v1:paper}}).eq('organization_id',org).eq('id',String(doc.id)).abortSignal(s),{timeoutMs:20000,timeoutMessage:'No se pudo guardar la representación verificada'});
 if(error)throw new Error(error.message);
}