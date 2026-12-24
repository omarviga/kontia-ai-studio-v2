// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
import {parseInvoicePaperXml,type InvoicePaperData} from './invoicePaper';
import {parseCFDI} from './importer/parsers/cfdi';
import {getSupabase} from '../lib/supabase';
import {importCfdi,persistirConceptos,persistirRelacionesCfdi} from './importService';
import {issuedCents} from './issuedInvoicesView';
import {validarRetenciones} from './fiscalValidation';
import {proyectarDfnDesdeCfdi} from './xml/proyectarDfn';
import {crearRepositorioSupabase,type SupabaseLike} from './bandejaInteligente/dfnRepository';
import type {CanonicalCfdi} from '../types/importer';
export type InvoiceImportContext={
  organizationId:string;
  legalEntityId:string;
  userId:string;
  rfc:string;
  direction:'issued'|'received';
  /** Optimización de lote: evita consultar `legal_entities` en cada XML cuando ya se validó la entidad. */
  prefetchedEntityRfc?:string;
  /** Optimización de lote: mapa RFC -> entidad hermana de la misma organización. */
  prefetchedSiblingByRfc?:Record<string,{id:string;rfc:string}>;
};
export type PreparedInvoice={name:string;xml:string;cfdi:CanonicalCfdi;paper?:InvoicePaperData;advertencias?:string[]};
export type SaveInvoiceResult={
  id:string;
  status:'imported'|'existing'|'repaired'|'imported_with_pending';
  dfnProjected?:boolean;
  dfnWarning?:string;
  dualProjected?:boolean;
  counterpartyEntityId?:string;
  pendingWarning?:string;
};
const MAX_BYTES=2*1024*1024;
const DECODER_UTF8=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
const ENCODER_UTF8=new TextEncoder();
export async function readInvoiceXml(file:File){return DECODER_UTF8.decode(await file.arrayBuffer());}
/**
 * Centavos de un importe de concepto. El SAT permite hasta 6 decimales en `Importe`
 * (p. ej. `3189.655100`); se redondea a centavos (medio hacia arriba) en vez de rechazarlo.
 * Los totales del comprobante sí deben venir en centavos exactos.
 */
function centavosImporte(valor:string|null|undefined):bigint|null{
  if(valor===null||valor===undefined)return null;
  const s=String(valor).trim();
  if(!/^\d+(?:\.\d+)?$/.test(s))return null;
  const [entero,decimal='']=s.split('.');
  const base=BigInt(entero)*100n+BigInt((decimal+'00').slice(0,2));
  const tercero=decimal.length>2?Number(decimal[2]):0;
  return tercero>=5?base+1n:base;
}
/** Preflight is read-only. Namespace, actual party and document type precede storage. */
export async function prepareInvoiceXml(name:string,xml:string,rfc:string,direction:'issued'|'received',knownByteLength?:number):Promise<PreparedInvoice>{
 const byteLen=knownByteLength??ENCODER_UTF8.encode(xml).length;
 if(!/\.xml$/i.test(name)||byteLen>MAX_BYTES)throw new Error('Selecciona XML de hasta 2 MB por archivo.');
 const paper=parseInvoicePaperXml(xml);
 if(!['I','E'].includes(paper.type))throw new Error(paper.type==='P'?'Es un complemento de pago (REP, tipo P): impórtalo desde el detalle del cobro, no en el listado de facturas.':paper.type==='N'?'Es un recibo de nómina (tipo N): no es una factura de venta; su lugar es el módulo de Nómina.':paper.type==='T'?'Es un CFDI de traslado (tipo T): no es una factura de venta ni de compra.':`Tipo de comprobante ${paper.type||'sin tipo'} no admitido en este listado: solo facturas (I) y notas de crédito (E).`);
 if((direction==='issued'?paper.issuer.rfc:paper.receiver.rfc).trim().toUpperCase()!==rfc.trim().toUpperCase())throw new Error(`El RFC ${direction==='issued'?'emisor':'receptor'} no corresponde a la empresa seleccionada.`);
 if(!/^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(paper.uuid)||!paper.lines.length)throw new Error('El XML requiere UUID válido y conceptos.');
 if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(paper.date)||!Number.isFinite(Date.parse(paper.date)))throw new Error('Fecha de emisión inválida.');
 for(const value of [paper.subtotal,paper.discount,paper.total,paper.iva,paper.ieps,paper.retIsr,paper.retIva]){const cents=issuedCents(value);if(cents===null||cents<0n||cents>900719925474099n)throw new Error('Importe inválido, con subcentavos o fuera del rango operativo exacto; requiere revisión especializada.');}
 for(const line of paper.lines){if(!/^\d{8}$/.test(line.code)||!line.description||!/^\d+(\.\d{1,6})?$/.test(line.quantity??'')||!/^\d+(\.\d{1,6})?$/.test(line.price??''))throw new Error('Concepto incompleto o cantidad/precio inválido.');const cents=centavosImporte(line.amount);if(cents===null||cents<0n||cents>900719925474099n)throw new Error('Importe de concepto con precisión no soportada; requiere revisión especializada.');}
 const cfdi=await parseCFDI(xml);
 if(!cfdi.payment_method)throw new Error('El XML no declara un método PUE/PPD soportado por este importador. Requiere revisión antes de almacenarlo.');
 // The canonical importer must describe the exact document shown in preview.
 if(cfdi.uuid.toUpperCase()!==paper.uuid||cfdi.issuer_rfc!==paper.issuer.rfc||cfdi.receiver_rfc!==paper.receiver.rfc)throw new Error('Los datos del XML son ambiguos; requiere revisión.');
 // Advertencias fiscales al importar: retenciones de persona física (recibidas)
 // con el importe exacto por regla, y método de pago en globales (emitidas).
 const advertencias:string[]=[];
 if(direction==='received'){
  for(const h of validarRetenciones(cfdi,{rfcPropio:rfc}))advertencias.push(`[${h.regla}] ${h.mensaje} Base legal: ${h.base_legal}`);
 }
 if(direction==='issued'&&cfdi.receiver_rfc.trim().toUpperCase()==='XAXX010101000'){
  if(cfdi.informacion_global&&cfdi.payment_method!=='PUE')advertencias.push('[GLOBAL_PUE] CFDI global a público en general con método distinto de PUE: la Guía de llenado del CFDI global 4.0 exige registrar siempre PUE.');
  else if(!cfdi.informacion_global&&cfdi.payment_method==='PPD')advertencias.push('[GLOBAL_PUE] Factura a público en general con método PPD: si es CFDI global, la Guía de llenado del CFDI global 4.0 exige registrar siempre PUE; si es venta individual, confirma que el método sea correcto.');
 }
 return {name,xml,cfdi,paper,advertencias};
}

async function proyectarDfnSeguro(
  sb: ReturnType<typeof getSupabase>,
  cfdi: CanonicalCfdi,
  paper: InvoicePaperData | undefined,
  opts: {
    organizationId: string;
    legalEntityId: string;
    cfdiDocumentId: string;
    direction: 'issued' | 'received';
    rawXmlPath: string;
  },
): Promise<{ ok: boolean; warning?: string }> {
  try {
    const repo = crearRepositorioSupabase(sb as unknown as SupabaseLike);
    const dfn = proyectarDfnDesdeCfdi(cfdi, {
      tenantId: opts.organizationId,
      legalEntityId: opts.legalEntityId,
      cfdiDocumentId: opts.cfdiDocumentId,
      direction: opts.direction,
      source: 'FACTURAS_IMPORT',
      downloadSource: 'FACTURAS_IMPORT',
      paper,
    });
    await repo.guardarDfn(dfn, {
      rawXmlPath: opts.rawXmlPath,
      legalEntityId: opts.legalEntityId,
      cfdiDocumentId: opts.cfdiDocumentId,
    });
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      warning: `DFN pendiente de sincronizar en Buzón Inteligente: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

async function buscarEntidadContraparte(
  sb: ReturnType<typeof getSupabase>,
  organizationId: string,
  currentEntityId: string,
  counterpartyRfc: string,
): Promise<{ id: string; rfc: string } | null> {
  const rfcNorm = counterpartyRfc.trim().toUpperCase();
  if (!rfcNorm || rfcNorm === 'XAXX010101000' || rfcNorm === 'XEXX010101000') return null;
  const { data } = await sb
    .from('legal_entities')
    .select('id,rfc')
    .eq('organization_id', organizationId)
    .eq('rfc', rfcNorm)
    .neq('id', currentEntityId)
    .maybeSingle();
  if (!data?.id) return null;
  return { id: String(data.id), rfc: String(data.rfc ?? rfcNorm).toUpperCase() };
}

/** Insert-only: never resets SAT, accounting, payment or review state on reimport. */
export async function savePreparedInvoice(prepared:PreparedInvoice,ctx:InvoiceImportContext):Promise<SaveInvoiceResult>{
 // Reutiliza el parseo de la preparación (un solo parseo por XML). Solo si un
 // llamador construyó el PreparedInvoice a mano se repite el preflight.
 const reutilizado=prepared.paper&&prepared.cfdi.uuid.toUpperCase()===prepared.paper.uuid&&(ctx.direction==='issued'?prepared.paper.issuer.rfc:prepared.paper.receiver.rfc).trim().toUpperCase()===ctx.rfc.trim().toUpperCase()&&['I','E'].includes(prepared.paper.type);
 const {cfdi,xml,paper}=reutilizado?prepared:await prepareInvoiceXml(prepared.name,prepared.xml,ctx.rfc,ctx.direction);
 const sb=getSupabase();
 if(ctx.prefetchedEntityRfc!==undefined){
  if(ctx.prefetchedEntityRfc.trim().toUpperCase()!==ctx.rfc.trim().toUpperCase())throw new Error('La empresa cambió o ya no está disponible; vuelve a abrir la importación.');
 }else{
  const {data:entity,error:entityError}=await sb.from('legal_entities').select('id,rfc').eq('organization_id',ctx.organizationId).eq('id',ctx.legalEntityId).single();
  if(entityError||entity?.rfc!==ctx.rfc)throw new Error('La empresa cambió o ya no está disponible; vuelve a abrir la importación.');
 }
 const lookupForEntity=async(entityId:string)=>{
  let query=sb.from('cfdi_documents').select('id,legal_entity_id,xml_hash').eq('organization_id',ctx.organizationId).eq('legal_entity_id',entityId).eq('uuid',cfdi.uuid);
  const {data,error}=await query.maybeSingle();
  if(error)throw error;
  if(data&&data.xml_hash!==cfdi.xml_hash)throw new Error('UUID registrado con otra huella. No se sustituyó el documento.');
  return data;
 };
 const lookupLegacy=async()=>{
  const {data,error}=await sb.from('cfdi_documents').select('id,legal_entity_id,xml_hash').eq('organization_id',ctx.organizationId).eq('uuid',cfdi.uuid).maybeSingle();
  if(error)throw error;
  if(data&&(data.legal_entity_id!==ctx.legalEntityId||data.xml_hash!==cfdi.xml_hash))throw new Error('UUID registrado con otra entidad o huella. No se sustituyó el documento.');
  return data;
 };
 const lookup=async()=>{
  const scoped=await lookupForEntity(ctx.legalEntityId);
  if(scoped)return scoped;
  return lookupLegacy();
 };

 const path=`${ctx.organizationId}/${ctx.legalEntityId}/${cfdi.xml_hash}.xml`;
 const ensureUpload=async(targetPath:string)=>{
  const {error:uploadError}=await sb.storage.from('expense-documents').upload(targetPath,new Blob([xml],{type:'application/xml'}),{contentType:'application/xml',upsert:false});
  if(uploadError&&String((uploadError as {statusCode?:string}).statusCode)!=='409')throw new Error('No se guardó el XML privado: '+uploadError.message);
 };

 let primaryId='';
 let primaryStatus:SaveInvoiceResult['status']='imported';
 let pendingWarning:string|undefined;
 const existing=await lookup();
 if(existing){
  primaryId=existing.id;
  const {count,error}=await sb.from('cfdi_conceptos').select('id',{count:'exact',head:true}).eq('organization_id',ctx.organizationId).eq('legal_entity_id',ctx.legalEntityId).eq('cfdi_document_id',existing.id);
  if(error)throw error;
  const {data:links,error:linksError}=await sb.from('cfdi_relations').select('related_cfdi_uuid,relation_type').eq('organization_id',ctx.organizationId).eq('legal_entity_id',ctx.legalEntityId).eq('source_cfdi_id',existing.id);
  if(linksError)throw linksError;
  const pair=(type:string,id:string)=>`${type}:${id.toUpperCase()}`;const expected=new Set((cfdi.relaciones??[]).map(r=>pair(r.tipoRelacion,r.uuid)));const actual=new Set((links??[]).map(r=>pair(r.relation_type,r.related_cfdi_uuid)));
  const linksMissing=[...expected].some(p=>!actual.has(p));
  if(count!==(cfdi.conceptos??[]).length||linksMissing){
   const repaired=await persistirConceptos([cfdi],{...ctx,bankAccountId:''});if(repaired.fallidos)throw new Error('No se completaron los conceptos: '+repaired.detalle.map(d=>d.mensaje).join('; '));
   const relations=await persistirRelacionesCfdi([cfdi],{...ctx,bankAccountId:''},new Map([[cfdi.uuid,existing.id]]));if(relations.fallidas)throw new Error('Conceptos recuperados; relaciones pendientes: '+relations.error);
   const confirmation=await sb.from('cfdi_conceptos').select('id',{count:'exact',head:true}).eq('organization_id',ctx.organizationId).eq('legal_entity_id',ctx.legalEntityId).eq('cfdi_document_id',existing.id);
   if(confirmation.error||confirmation.count!==(cfdi.conceptos??[]).length)throw new Error('No se pudo confirmar la recuperación completa de conceptos. No se considera una importación terminada.');
   primaryStatus='repaired';
  }else{
   primaryStatus='existing';
  }
 }else{
  await ensureUpload(path);
  try{
   primaryId=await importCfdi(cfdi,{...ctx,bankAccountId:''},path,{insertOnly:true,unverifiedSat:true});
   primaryStatus='imported';
  }catch(error){
   if(String((error as Error).message).includes('23505')){
    const won=await lookup();
    if(won){
     primaryId=won.id;
     primaryStatus='existing';
    }else{
     throw error;
    }
   }else{
    const parcial=await lookup().catch(()=>null);
    if(parcial){
     primaryId=parcial.id;
     primaryStatus='imported_with_pending';
     pendingWarning=error instanceof Error ? error.message : String(error);
    }else{
     throw new Error((error as Error).message+' Revisa el documento antes de reintentar; puede haber quedado registrado.');
    }
   }
  }
 }

 const dfnRes = await proyectarDfnSeguro(sb, cfdi, paper, {
  organizationId: ctx.organizationId,
  legalEntityId: ctx.legalEntityId,
  cfdiDocumentId: primaryId,
  direction: ctx.direction,
  rawXmlPath: path,
 });

 // Inter-company dual projection: if counterparty RFC belongs to another legal
 // entity in the same organization, create its independent canonical row + DFN
 // projection (opposite direction: ingreso <-> gasto).
 let dualProjected=false;
 let counterpartyEntityId:string|undefined;
 const counterpartyRfc = ctx.direction==='issued'?cfdi.receiver_rfc:cfdi.issuer_rfc;
 const rfcContraparteNorm = counterpartyRfc.trim().toUpperCase();
 const sibling = ctx.prefetchedSiblingByRfc
  ? (ctx.prefetchedSiblingByRfc[rfcContraparteNorm] ?? null)
  : await buscarEntidadContraparte(sb,ctx.organizationId,ctx.legalEntityId,counterpartyRfc).catch(()=>null);
 if(sibling){
  const oppositeDir: 'issued'|'received' = ctx.direction==='issued'?'received':'issued';
  const siblingPath = `${ctx.organizationId}/${sibling.id}/${cfdi.xml_hash}.xml`;
  try{
   const existingSibling = await lookupForEntity(sibling.id);
   let siblingDocId = existingSibling?.id ? String(existingSibling.id) : '';
   if(!siblingDocId){
    await ensureUpload(siblingPath);
    siblingDocId = await importCfdi(
     cfdi,
     {organizationId:ctx.organizationId,legalEntityId:sibling.id,bankAccountId:''},
     siblingPath,
     {insertOnly:true,unverifiedSat:true},
    );
   }
   await proyectarDfnSeguro(sb, cfdi, paper, {
    organizationId: ctx.organizationId,
    legalEntityId: sibling.id,
    cfdiDocumentId: siblingDocId,
    direction: oppositeDir,
    rawXmlPath: siblingPath,
   });
   dualProjected = true;
   counterpartyEntityId = sibling.id;
  }catch{
   // If the live DB still enforces global UUID uniqueness on cfdi_documents,
   // keep the primary import clean and let the user know migration SQL is needed.
   dualProjected = false;
  }
 }

 return {
  id: primaryId,
  status: primaryStatus,
  dfnProjected: dfnRes.ok,
  dfnWarning: dfnRes.warning,
  dualProjected,
  counterpartyEntityId,
  pendingWarning,
 };
}

/**
 * Per-company soft-cancel: marks ONLY the active legal entity's canonical
 * `cfdi_documents` row (`sat_status = 'cancelado'`) and linked DFN projection
 * (`workflow_status = 'REJECTED'`, `sat_metadata.cancelled = true`). Never
 * deletes either row and never touches counterparty entity records.
 */
export async function softCancelCfdiPerEntity(params:{
 organizationId:string;
 legalEntityId:string;
 uuid:string;
 actorId:string;
 reason?:string;
}):Promise<{cfdiUpdated:boolean;dfnCancelled:boolean}>{
 const sb=getSupabase();
 const uuidNorm=params.uuid.trim().toUpperCase();
 const reasonText=params.reason?.trim()||'Cancelación lógica por empresa (contraparte conservada).';

 const {data:cfdiRow,error:cfdiErr}=await sb
  .from('cfdi_documents')
  .update({
   sat_status:'cancelado',
   sat_status_source:'manual_entity_cancel',
   sat_status_checked_at:new Date().toISOString(),
  })
  .eq('organization_id',params.organizationId)
  .eq('legal_entity_id',params.legalEntityId)
  .eq('uuid',uuidNorm)
  .select('id');
 if(cfdiErr)throw new Error('No se pudo cancelar el CFDI para la empresa activa: '+cfdiErr.message);

 const repo=crearRepositorioSupabase(sb as unknown as SupabaseLike);
 const dfnRes=repo.cancelarPorEmpresa
  ? await repo.cancelarPorEmpresa({
     tenantId:params.organizationId,
     legalEntityId:params.legalEntityId,
     uuid:uuidNorm,
     actorId:params.actorId,
     reason:reasonText,
    })
  : {cancelled:false,fiscalDocumentId:null};

 return {
  cfdiUpdated: Array.isArray(cfdiRow) && cfdiRow.length > 0,
  dfnCancelled: dfnRes.cancelled,
 };
}
