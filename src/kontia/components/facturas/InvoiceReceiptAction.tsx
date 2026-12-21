// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
import {useState} from 'react';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import {useAuth} from '../../contexts/AuthContext';
import {getSupabase} from '../../lib/supabase';
import {SalesReceiptDialog} from '../tesoreria/SalesReceiptWorkspace';
export function InvoiceReceiptAction({org,doc}:{org:string;doc:Record<string,any>}){
 const {activeOrganization,activeRole}=useAuth();const [open,setOpen]=useState(false);const cache=useQueryClient();
 const entity=useQuery({queryKey:['receipt-entity',org,doc.legal_entity_id],queryFn:async()=>{const r=await getSupabase().from('legal_entities').select('rfc').eq('organization_id',org).eq('id',doc.legal_entity_id).single();if(r.error)throw r.error;return r.data;},retry:false});
 if(activeOrganization?.id!==org||!['owner','admin','accountant'].includes(activeRole??'')||!entity.data||doc.cfdi_type!=='I'||doc.currency!=='MXN'||!/^(PUE|PPD)$/.test(doc.payment_method??'')||String(doc.issuer_rfc).trim().toUpperCase()!==entity.data.rfc.trim().toUpperCase()||/cancel/i.test(doc.sat_status??''))return null;
 return <><button className="recon-secondary" onClick={()=>setOpen(true)}>Registrar pago</button>{open&&<SalesReceiptDialog key={`${org}:${doc.id}`} org={org} entity={doc.legal_entity_id} invoiceId={doc.id} onClose={()=>setOpen(false)} onChanged={()=>{void cache.invalidateQueries({queryKey:['invoice-document',org]});}}/>}</>;
}
