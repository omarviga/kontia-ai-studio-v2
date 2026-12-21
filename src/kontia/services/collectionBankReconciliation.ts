// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
import {getSupabase} from '../lib/supabase';
import {requestDeadline} from './requestDeadline';
export interface CollectionBankEvidence{workspace?:boolean;collection_id:string;collection_number:string;customer_name:string;collection_status:string;amount_cents:number;journal_entry_id:string|null;entry_number:number|null;entry_date:string|null;reversed:boolean;invoice_id:string|null;invoice_uuid:string|null;invoice_label:string|null;reconciled:boolean;bank_status:string}
export async function loadCollectionBankEvidence(org:string,entity:string,bank:string,signal?:AbortSignal):Promise<CollectionBankEvidence|null>{
 const {data,error}=await requestDeadline(s=>getSupabase().rpc('collection_bank_evidence',{p_org:org,p_entity:entity,p_bank:bank}).abortSignal(s),{timeoutMs:15000,signal,timeoutMessage:'No se pudo comprobar la póliza existente a tiempo. Reintenta la consulta.'});
 if(error)throw new Error(error.message+' · Comprueba la migración 0105.');return data as CollectionBankEvidence|null;
}
export async function reconcileCollectionBank(org:string,entity:string,bank:string,evidence:CollectionBankEvidence){
 const {data,error}=await requestDeadline(s=>getSupabase().rpc('reconcile_collection_bank',{p_org:org,p_entity:entity,p_bank:bank,p_collection:evidence.collection_id,p_entry:evidence.journal_entry_id}).abortSignal(s),{timeoutMs:30000,timeoutMessage:'No llegó la confirmación. Actualiza el estado antes de reintentar; la conciliación puede haber quedado registrada.'});
 if(error)throw new Error(error.message);if(data?.status!=='reconciled')throw new Error('Respuesta de conciliación incompleta; actualiza el estado.');return data;
}
