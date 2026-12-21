// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
import {getSupabase} from '../lib/supabase';
import {requestDeadline} from './requestDeadline';
export const OPERATION_STEPS=[
 {id:'issued',title:'1. Facturas de venta',table:'cfdi_documents',route:'/reportes/cfdi-emitidos',action:'Importar o revisar facturas emitidas',detail:'Comprueba conceptos, fecha, importes y observaciones. Un XML importado no acredita cobro.'},
 {id:'received',title:'2. Facturas de compra',table:'cfdi_documents',route:'/reportes/cfdi-recibidos',action:'Importar o revisar facturas recibidas',detail:'Conserva el XML y revisa el estado fiscal antes de clasificar y pagar.'},
 {id:'accounts',title:'3. Catálogo contable',table:'chart_of_accounts',route:'/contabilidad/electronica',action:'Revisar cuentas y reglas',detail:'Las cuentas deben existir y estar activas. Las propuestas requieren revisión del contador.'},
 {id:'bank',title:'4. Movimientos bancarios',table:'bank_transactions',route:'/conciliacion',action:'Importar extracto y conciliar',detail:'Revisa coincidencias y diferencias. Confirmar un pago no equivale a conciliar el banco.'},
 {id:'payments',title:'5. Pagos a proveedores',table:'supplier_payments',route:'/compras/pagos',action:'Revisar y registrar pagos',detail:'Programa, aprueba y registra la salida real por banco o caja. No vuelvas a reembolsar el mismo gasto.'},
 {id:'posted',title:'6. Pólizas contabilizadas',table:'journal_entries',route:'/contabilidad/electronica',action:'Revisar y contabilizar propuestas',detail:'Sólo los asientos contabilizados alimentan la contabilidad. Verifica periodo, cuentas y cuadre.'},
] as const;
export type OperationCheck={id:string;count:number|null;error?:string};
export async function loadOperationReadiness(org:string,entity:string,rfc:string,signal?:AbortSignal):Promise<OperationCheck[]>{
 const results=await Promise.allSettled(OPERATION_STEPS.map(async step=>{
  let query=getSupabase().from(step.table).select('id',{count:'exact',head:true}).eq('organization_id',org).eq('legal_entity_id',entity);
  if(step.id==='issued'||step.id==='received')query=query.eq(step.id==='issued'?'issuer_rfc':'receiver_rfc',rfc).eq('cfdi_type','I');
  if(step.id==='accounts')query=query.eq('is_active',true);
  if(step.id==='posted')query=query.eq('status','posted');
  const {count,error}=await requestDeadline(s=>query.abortSignal(s),{signal,timeoutMs:15000,timeoutMessage:'La consulta no respondió; reintenta sin modificar tus datos.'});
  if(error)throw new Error(error.message);if(count===null)throw new Error('No se pudo confirmar el conteo.');return count;
 }));
 return results.map((result,i)=>result.status==='fulfilled'?{id:OPERATION_STEPS[i].id,count:result.value}:{id:OPERATION_STEPS[i].id,count:null,error:result.reason instanceof Error?result.reason.message:String(result.reason)});
}
export function operationCheckLabel(check:OperationCheck){return check.count===null?'No comprobado':check.count===0?'Sin registros':`${check.count} registro(s) disponibles`;}
