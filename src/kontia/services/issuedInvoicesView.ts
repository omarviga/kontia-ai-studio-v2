// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
import { RIESGO_FORMAL, RIESGO_PUBLICO_GENERAL, RIESGO_REVISAR, type RiesgoFiscal } from './fiscalRisk';

export interface IssuedInvoice {
 legacy_series?:string|null;legacy_folio?:string|null;payment_global?:{periodicidad?:string;meses?:string;anio?:string}|null;payment_global_reviewed?:boolean;
 raw_data?: {series?:string|null;folio?:string|null;informacion_global?:{periodicidad?:string;meses?:string;anio?:string}|null;informacion_global_revisada?:boolean};
 id:string;uuid:string;cfdi_type:string;series:string|null;folio:string|null;issue_date:string;
 issuer_rfc:string;issuer_name:string|null;receiver_rfc:string;receiver_name:string|null;
 subtotal_amount:number|string;iva_amount:number|string;total_amount:number|string;ret_isr:number|string|null;ret_iva:number|string|null;
 currency:string;payment_method:string|null;payment_form:string|null;sat_status:string|null;sello_sat_status:string|null;sello_sat_reason:string|null;
}
export interface IssuedInvoiceFilters {search:string;from:string;to:string;type:string;status:string;method:string;currency:string}
export const defaultIssuedFilters:IssuedInvoiceFilters={search:'',from:'',to:'',type:'I',status:'not_cancelled',method:'all',currency:'all'};
const normalize=(s:string)=>s.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
export function issuedSatStatus(raw:string|null):'cancelled'|'active'|'unknown'{const s=normalize(raw??'');return s.includes('cancel')?'cancelled':['vigente','active','activo'].includes(s)?'active':'unknown';}
export function issuedCents(value:string|number|null):bigint|null {if(value===null)return null;const s=String(value);if(!/^\d+(?:\.\d+)?$/.test(s))return null;const [whole,decimal='']=s.split('.');if(/[1-9]/.test(decimal.slice(2)))return null;const result=BigInt(whole)*100n+BigInt((decimal+'00').slice(0,2));return typeof value==='number'&&!Number.isSafeInteger(Number(whole)*100+Number((decimal+'00').slice(0,2)))?null:result;}
export function issuedAmount(value:string|number|null,currency:string){const cents=issuedCents(value);return cents===null?'Importe por revisar':issuedMoney(cents,currency);}
export function issuedMoney(cents:bigint,currency:string){return `$${(cents/100n).toLocaleString('es-MX')}.${(cents%100n).toString().padStart(2,'0')} ${currency||'Sin moneda'}`;}
export function filterIssuedInvoices(rows:IssuedInvoice[],f:IssuedInvoiceFilters,direction:'issued'|'received'='issued'){if(f.from&&f.to&&f.from>f.to)return [];const q=normalize(f.search.trim());return rows.filter(r=>{const state=issuedSatStatus(r.sat_status),date=r.issue_date.slice(0,10);return (!f.from||date>=f.from)&&(!f.to||date<=f.to)&&(f.type==='all'||r.cfdi_type===f.type)&&(f.status==='all'||f.status==='not_cancelled'&&state!=='cancelled'||f.status===state)&&(f.method==='all'||r.payment_method===f.method)&&(f.currency==='all'||r.currency===f.currency)&&(!q||normalize([r.uuid,direction==='received'?r.issuer_name:r.receiver_name,direction==='received'?r.issuer_rfc:r.receiver_rfc,r.series,r.folio,`${r.series??''}${r.folio??''}`].join(' ')).includes(q));});}
export function summarizeIssuedInvoices(rows:IssuedInvoice[]){const totals=new Map<string,{invoices:bigint;credits:bigint}>();let invoices=0,credits=0,cancelled=0,review=0;for(const r of rows){if(issuedSatStatus(r.sat_status)==='cancelled'){cancelled++;continue;}if(r.cfdi_type==='I')invoices++;else if(r.cfdi_type==='E')credits++;else continue;const cents=issuedCents(r.total_amount);if(cents===null||!r.currency){review++;continue;}const value=totals.get(r.currency)??{invoices:0n,credits:0n};if(r.cfdi_type==='I')value.invoices+=cents;else value.credits+=cents;totals.set(r.currency,value);}return {invoices,credits,cancelled,review,totals:[...totals.entries()].sort(([a],[b])=>a.localeCompare(b))};}
export function issuedExportRows(rows:IssuedInvoice[],direction:'issued'|'received'='issued'){const safe=(s:unknown)=>/^[\s]*[=+@-]/.test(String(s??''))?"'"+String(s):String(s??'');return [['UUID','Tipo CFDI','Serie','Folio','Fecha','RFC emisor','RFC receptor',direction==='received'?'Proveedor':'Cliente','Moneda','Subtotal','IVA','Ret. ISR','Ret. IVA','Total','Método de pago','Forma de pago','Estado SAT registrado','Sello SAT','Razón sello','Observaciones método/forma','Impacto fiscal','Multa potencial','Fundamento legal','Acción sugerida'],...rows.map(r=>[r.uuid,r.cfdi_type,r.series,r.folio,r.issue_date,r.issuer_rfc,r.receiver_rfc,direction==='received'?r.issuer_name:r.receiver_name,r.currency,r.subtotal_amount,r.iva_amount,r.ret_isr??'',r.ret_iva??'',r.total_amount,r.payment_method,r.payment_form,r.sat_status,r.sello_sat_status??'no_revisado',r.sello_sat_reason,issuedPaymentFindings(r).map(f=>f.code+': '+f.message).join(' | '),issuedPaymentFindings(r).find(f=>f.risk)?.risk?.impacto??'',issuedPaymentFindings(r).find(f=>f.risk)?.risk?.multaExpedicion??'',issuedPaymentFindings(r).find(f=>f.risk)?.risk?.fundamento.join(' | ')??'',issuedPaymentFindings(r).find(f=>f.risk)?.risk?.accion??''].map(safe))];}

export interface IssuedPaymentFinding {code:string;severity:'error'|'warning';message:string;risk?:RiesgoFiscal}
/** Revisión local acotada; no sustituye XSD, firma, estado SAT ni revisión fiscal. */
export function issuedPaymentFindings(r:IssuedInvoice):IssuedPaymentFinding[]{
 if(r.cfdi_type!=='I')return [];
 const findings:IssuedPaymentFinding[]=[];
 const method=(r.payment_method??'').trim().toUpperCase();
 const form=(r.payment_form??'').trim();
 const global=r.raw_data?.informacion_global;
 const generic=r.receiver_rfc.trim().toUpperCase()==='XAXX010101000';
 const globalReviewed=r.raw_data?.informacion_global_revisada===true;
 const normalizedName=(r.receiver_name??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/\s+/g,' ').trim().toUpperCase();
 const publicName=normalizedName==='PUBLICO EN GENERAL';

 if(generic){
  // El RFC genérico nacional sólo ampara operaciones con el público en general.
  // La factura global documenta ventas ya cobradas: PUE y una forma concreta.
  if(method!=='PUE')findings.push({code:'GENERIC_METHOD',severity:'error',message:'RFC genérico XAXX010101000 con método distinto de PUE. Una factura al público en general documenta ventas ya cobradas; corrige el método en el XML.'});
  if(!form||form==='99')findings.push({code:'GENERIC_FORM',severity:'error',message:'RFC genérico XAXX010101000 con forma de pago 99 o vacía. La factura global debe registrar la forma concreta con la que se cobró (01, 03, 04, 28, etc.).'});
  if(!publicName)findings.push({code:'GENERIC_NAME',severity:'error',message:'El RFC genérico XAXX010101000 debe llevar el nombre exacto «PUBLICO EN GENERAL». El archivo registra «'+(r.receiver_name||'sin nombre')+'».'});
  if(globalReviewed&&!global)findings.push({code:'GLOBAL_MISSING',severity:'error',message:'La importación revisó el XML y no encontró el nodo InformaciónGlobal; el SAT lo exige para el RFC genérico con nombre PUBLICO EN GENERAL.'});
  if(!globalReviewed)findings.push({code:'GLOBAL_UNKNOWN',severity:'warning',message:'El detalle de InformaciónGlobal no se conservó en esta importación histórica. Revisa el XML original; no se asume ausencia del nodo.'});
 } else {
  if(!['PUE','PPD'].includes(method))findings.push({code:'METHOD_MISSING',severity:'error',message:'Falta un método de pago PUE/PPD reconocido. Revisa el XML.'});
  if(method==='PPD'&&form!=='99')findings.push({code:'PPD_FORM',severity:'error',message:'PPD requiere forma de pago 99 (por definir). Revisa los datos del XML.'});
  if(method==='PUE'&&(!form||form==='99'))findings.push({code:'PUE_FORM',severity:'error',message:'PUE requiere una forma de pago concreta; no 99 ni vacía.'});
 }
 if(global&&method!=='PUE')findings.push({code:'GLOBAL_PUE',severity:'error',message:'El XML declara InformaciónGlobal y método distinto de PUE. La Guía de llenado del CFDI global 4.0 exige registrar siempre MetodoPago=PUE.'});
 if(global&&!generic)findings.push({code:'GLOBAL_RFC',severity:'error',message:'InformaciónGlobal con RFC receptor distinto del genérico nacional. Revisa el XML.'});
 if(global&&(!global.periodicidad||!global.meses||!global.anio))findings.push({code:'GLOBAL_INCOMPLETE',severity:'error',message:'InformaciónGlobal incompleta en los metadatos; revisa periodicidad, meses y año del XML.'});
 if(global&&(!form||form==='99'))findings.push({code:'GLOBAL_FORM',severity:'error',message:'Una factura global no puede llevar forma de pago 99 o vacía; registra la forma concreta del cobro.'});
 return findings.map((f) => {
  if (f.risk) return f;
  if (f.code === 'GLOBAL_UNKNOWN') return { ...f, risk: RIESGO_REVISAR };
  if (f.code.startsWith('GENERIC_') || f.code.startsWith('GLOBAL_')) return { ...f, risk: RIESGO_PUBLICO_GENERAL };
  if (f.severity === 'error') return { ...f, risk: RIESGO_FORMAL };
  return f;
});
}
