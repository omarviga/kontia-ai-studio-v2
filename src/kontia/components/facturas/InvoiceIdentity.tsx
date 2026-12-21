// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
import {InvoiceDocumentDialog} from './InvoiceDocumentDialog';
import {createContext,useContext,useState,type ReactNode} from 'react';
import {QueryClientContext,useQuery} from '@tanstack/react-query';
import {useAuth} from '../../contexts/AuthContext';
import {getSupabase} from '../../lib/supabase';
import {requestDeadline} from '../../services/requestDeadline';
import {invoiceDate,invoiceConcept,invoiceOptionLabel,type InvoiceSummary} from '../../services/invoicePresentation';
interface Scope {rows:Map<string,InvoiceSummary>;loading:boolean;open?:(id:string)=>void}
const Context=createContext<Scope>({rows:new Map(),loading:false});
const uuidPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function InvoiceSummaryScope({children,ids=[],uuids=[],entity,organization}:{children:ReactNode;ids?:Array<string|null|undefined>;uuids?:Array<string|null|undefined>;entity?:string|null;organization?:string|null}){
 const {activeOrganization}=useAuth();const client=useContext(QueryClientContext);const org=organization??activeOrganization?.id;
 const valid=(values:Array<string|null|undefined>)=>[...new Set(values.filter((v):v is string=>!!v&&uuidPattern.test(v)).map(v=>v.toLowerCase()))].sort();
 if(organization&&activeOrganization?.id&&organization!==activeOrganization.id)return <Context.Provider value={{rows:new Map(),loading:false}}>{children}</Context.Provider>;
 const documentIds=valid(ids),documentUuids=entity?valid(uuids):[];
 if(!client||!org||(!documentIds.length&&!documentUuids.length))return <>{children}</>;
 return <LoadSummary key={org+':'+(entity??'')} org={org} entity={entity} ids={documentIds} uuids={documentUuids}>{children}</LoadSummary>;
}
function LoadSummary({org,entity,ids,uuids,children}:{org:string;entity?:string|null;ids:string[];uuids:string[];children:ReactNode}){
 const [selected,setSelected]=useState('');
 const query=useQuery({queryKey:['invoice-display',org,entity??'',ids,uuids],staleTime:60000,retry:false,queryFn:async({signal})=>{
 const result:InvoiceSummary[]=[];
 for(const [column,values] of [['id',ids],['uuid',uuids.map(v=>v.toUpperCase())]] as const){for(let start=0;start<values.length;start+=100){
 let request=getSupabase().from('cfdi_documents').select('id,uuid,legal_entity_id,series,folio,legacy_series:raw_data->>series,legacy_folio:raw_data->>folio,issue_date,issuer_name,receiver_name,total_amount,currency,cfdi_conceptos(numero,descripcion_cfdi)').eq('organization_id',org).in(column,values.slice(start,start+100)).order('id').order('numero',{referencedTable:'cfdi_conceptos'}).limit(3,{referencedTable:'cfdi_conceptos'});
 if(entity)request=request.eq('legal_entity_id',entity);
 const {data,error}=await requestDeadline(s=>request.abortSignal(s),{signal,timeoutMs:20000,timeoutMessage:'No respondieron los conceptos de las facturas'});if(error)throw error;
 result.push(...(data as unknown as Array<InvoiceSummary & {legacy_series?:string;legacy_folio?:string}>).map(row=>({...row,series:row.series??row.legacy_series,folio:row.folio??row.legacy_folio})));
 }}return result;
 }});
 const rows=new Map<string,InvoiceSummary>();for(const row of query.data??[]){rows.set(row.id,row);rows.set(row.uuid.toUpperCase(),row);}
 return <Context.Provider value={{rows,loading:query.isLoading,open:setSelected}}>{query.error&&<p role="alert" className="text-sm text-amber-800">No se pudo cargar el detalle descriptivo de las facturas: {query.error.message}. Los importes y operaciones conservan sus fuentes originales.</p>}{children}{selected&&<InvoiceDocumentDialog key={org+':'+selected} org={org} entity={entity} id={selected} navigation={[...new Map((query.data??[]).map(row=>[row.id,row])).values()]} onSelect={setSelected} onClose={()=>setSelected('')}/>}</Context.Provider>;
}
export function useInvoiceSummary(id?:string|null,uuid?:string|null){const context=useContext(Context);return {open:context.open,row:(id?context.rows.get(id):undefined)??(uuid?context.rows.get(uuid.toUpperCase()):undefined),loading:context.loading};}
export function InvoiceIdentity({id,uuid,date,series,folio,concept,party,partyName,showDate=true,showOpen=true}:{id?:string|null;uuid?:string|null;date?:string|null;series?:string|null;folio?:string|null;concept?:string|null;party?:'issuer'|'receiver';partyName?:string|null;showDate?:boolean;showOpen?:boolean}){
 const {row,loading,open}=useInvoiceSummary(id,uuid);const name=partyName??(party==='issuer'?row?.issuer_name:party==='receiver'?row?.receiver_name:undefined);const ref=[row?.series??series,row?.folio??folio].filter(Boolean).join(' · ');
 return <div className="invoice-identity">{name&&<strong className="invoice-party">{name}</strong>}<span className="invoice-concept" title={concept||invoiceConcept(row)}>{concept|| (loading?'Cargando concepto…':invoiceConcept(row))}</span><small>{ref?'Factura '+ref:'Sin serie / folio'}{showDate?' · Emisión: '+invoiceDate(row?.issue_date??date):''}</small>{showOpen&&open&&(row?.id||id)&&<button type="button" className="invoice-open-button" aria-label={'Ver factura '+(ref||invoiceDate(row?.issue_date??date))} onClick={()=>open(row?.id??id!)}>Ver factura</button>}{(row?.uuid||uuid)&&<details className="invoice-fiscal-reference"><summary>Referencia fiscal</summary><code>{row?.uuid??uuid}</code></details>}</div>;
}
export function InvoiceOption({id,uuid,value,party='issuer',fallback,extra}:{id?:string;uuid?:string;value:string;party?:'issuer'|'receiver';fallback?:Partial<InvoiceSummary>;extra?:string}){const {row}=useInvoiceSummary(id,uuid);return <option value={value}>{invoiceOptionLabel(row??fallback,party)}{extra?' · '+extra:''}</option>;}