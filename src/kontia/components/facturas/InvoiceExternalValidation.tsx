import {useRef,useState} from 'react';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import {useAuth} from '../../contexts/AuthContext';
import {getSupabase} from '../../lib/supabase';
import { generarUuid } from '../../lib/uuid';
import {requestDeadline} from '../../services/requestDeadline';
type Evidence={id:string;environment:string;state:string;requested_at:string;completed_at:string|null;xml_hash:string;error_message:string|null;result:{outcome:string;sat_status:string|null;messages:Array<{section:string;code:string;message:string}>}|null};
export function InvoiceExternalValidation({org,entity,id}:{org:string;entity:string;id:string}){
 const {activeRole}=useAuth(),cache=useQueryClient();const key=useRef<string|null>(null),locked=useRef(false);const [busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const queryKey=['invoice-external-validation',org,entity,id];
 const canValidate=['owner','admin','accountant'].includes(activeRole??'');
 const config=useQuery({queryKey:['invoice-validation-config',org,entity,id],enabled:canValidate,retry:false,staleTime:0,queryFn:async()=>{
  const {data,error}=await requestDeadline(s=>getSupabase().functions.invoke('cfdi-validate',{body:{action:'status',document_id:id},signal:s}),{timeoutMs:15000,timeoutMessage:'No respondió la configuración del proveedor'});
  if(error)throw new Error('No se pudo comprobar SW. Verifica el despliegue de cfdi-validate y los secretos del servidor.');
  if(!['test','production'].includes(data?.environment))throw new Error('Ambiente SW no confirmado');return data as {environment:'test'|'production';configured:boolean};
 }});
 const history=useQuery({queryKey,retry:false,queryFn:async({signal})=>{
  const {data,error}=await requestDeadline(s=>getSupabase().from('cfdi_external_validations').select('id,environment,state,requested_at,completed_at,xml_hash,error_message,result').eq('organization_id',org).eq('legal_entity_id',entity).eq('cfdi_document_id',id).order('requested_at',{ascending:false}).limit(5).abortSignal(s),{signal,timeoutMs:15000,timeoutMessage:'No respondió el historial de validaciones'});
  if(error)throw new Error('Validación externa no disponible. Revisa la migración 0100 y los permisos.');return data as Evidence[];
 }});
 async function validate(){if(locked.current)return;locked.current=true;setBusy(true);setMessage('');key.current??=generarUuid();try{
  const {data,error}=await requestDeadline(s=>getSupabase().functions.invoke('cfdi-validate',{body:{document_id:id,request_key:key.current,environment:config.data?.environment},signal:s}),{timeoutMs:40000,timeoutMessage:'No se recibió confirmación. Actualiza el historial; reintentar con la misma referencia no duplica la consulta.'});
  if(error){let detail='No se confirmó la validación. Revisa el despliegue de cfdi-validate y la configuración SW del servidor.';try{const body=await error.context?.json();if(typeof body?.error==='string')detail=body.error;}catch{/* Non-JSON gateway error. */}throw new Error(detail);}
  setMessage(data.state==='pending'?'Solicitud registrada. Actualiza el historial para comprobar el resultado.':data.state==='error'?'La consulta terminó con error; revisa la evidencia.':'Resultado externo guardado. No se modificaron saldos ni el estado SAT operativo.');
 }catch(e){setMessage((e as Error).message);}finally{await cache.invalidateQueries({queryKey});setBusy(false);locked.current=false;}}
 const pending=history.data?.some(v=>v.state==='pending');
 return <details className="invoice-document-message"><summary>Validación externa y evidencia · SW</summary><div className="space-y-3 py-3"><p>Envía el XML original a SW y conserva la respuesta separada de la revisión local. La consulta puede consumir servicios contratados. El ambiente de pruebas no acredita autenticidad en producción.</p>
 {canValidate&&<><p>{config.data?`Ambiente: ${config.data.environment==='test'?'PRUEBAS':'PRODUCCIÓN'} · ${config.data.configured?'Credenciales configuradas; conexión aún no comprobada':'Faltan credenciales en el servidor'}`:config.isLoading?'Comprobando configuración…':'Configuración no comprobada'}</p>{config.error&&<p role="alert">{config.error.message}</p>}<button className="recon-secondary" disabled={busy||!!history.error||history.isLoading||pending||!config.data?.configured} onClick={()=>void validate()}>{busy?'Consultando SW…':key.current?'Consultar la misma solicitud':'Solicitar validación externa'}</button></>}
 <button className="recon-secondary" disabled={busy||history.isFetching||config.isFetching} onClick={()=>{void history.refetch();if(canValidate)void config.refetch();}}>Actualizar historial y configuración</button>
 {canValidate&&key.current&&!busy&&!pending&&<button className="recon-secondary" onClick={()=>{key.current=null;setMessage('Preparada una nueva solicitud. Revisa el ambiente antes de enviarla; puede consumir otro servicio contratado.');}}>Preparar nueva consulta</button>}
 {pending&&<p>Existe una solicitud pendiente. No se repetirá automáticamente. Si no cambia tras actualizar el historial, un administrador debe revisar su ejecución antes de iniciar otra.</p>}
 {message&&<p role="status">{message}</p>}{history.isLoading&&<p role="status">Consultando evidencia…</p>}{history.error&&<p role="alert">{history.error.message}</p>}
 {history.data?.length===0&&<p>Sin validaciones externas registradas para este comprobante.</p>}
 {!!history.data?.length&&<p>Últimas cinco solicitudes. La evidencia anterior se conserva en el historial del servidor.</p>}
 {history.data?.map(e=><article key={e.id} className="border rounded p-3 space-y-1"><strong>{e.environment==='test'?'PRUEBAS':'PRODUCCIÓN'} · {e.state==='pending'?'Pendiente de confirmación':e.state==='error'?'Error de consulta':e.result?.outcome==='passed'?'Sin observaciones reportadas por SW':e.result?.outcome==='observations'?'Con observaciones':'Resultado inconcluso'}</strong><p>{new Date(e.requested_at).toLocaleString('es-MX')}</p>{e.error_message&&<p>{e.error_message}</p>}{e.result?.sat_status&&<p>Estado informado por SW: {e.result.sat_status}. No cambia el estado operativo almacenado.</p>}{e.result?.messages.map((m,i)=><p key={i}>{m.section}: {m.code} · {m.message}</p>)}<details><summary>Referencia y huella de evidencia</summary><p>{e.id}</p><p className="break-all">SHA-256: {e.xml_hash}</p></details></article>)}
 </div></details>;
}
