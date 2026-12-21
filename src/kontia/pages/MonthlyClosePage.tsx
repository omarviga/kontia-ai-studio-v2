// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
import {useState} from 'react';
import {useQuery} from '@tanstack/react-query';
import {Link} from 'react-router-dom';
import {AlertTriangle, CheckCircle2, ChevronRight, Circle, RefreshCw, ShieldAlert, Download} from 'lucide-react';
import {useAuth} from '../contexts/AuthContext';
import {getSupabase} from '../lib/supabase';
import {cargarEmpresasYActiva} from '@/kontia/hooks/useActiveEntity';
import {CLOSE_CHECKS,summarizeClose,type CloseDiagnostic} from '../services/contabilidad/monthlyClose';
import {Button} from '@/kontia/components/ui/button';
import {Badge} from '@/kontia/components/ui/badge';
export function MonthlyClosePage(){
 const {activeOrganization,activeRole}=useAuth();const [entity,setEntity]=useState('');
 const [month,setMonth]=useState(new Date().toISOString().slice(0,7));
 const allowed=['owner','admin','accountant'].includes(activeRole??'');
 const entities=useQuery({queryKey:['monthly-close-entities',activeOrganization?.id],enabled:allowed&&!!activeOrganization,queryFn:async()=>{const {entities:all,activa}=await cargarEmpresasYActiva(activeOrganization!.id);return {lista:all.map(e=>({id:e.id,legal_name:e.legal_name??''})),activa};}});
 const lista=entities.data?.lista??[];
 const activa=entities.data?.activa??null;
 const selected=lista.some(e=>e.id===entity)?entity:(lista.find(e=>e.id===activa)?.id??lista[0]?.id??'');
 if(!allowed)return <main className="mx-auto max-w-6xl p-6"><h1 className="font-headline-md font-bold">Diagnóstico de cierre mensual</h1><p className="mt-1 font-body-sm text-on-surface-variant">Se requiere rol owner, admin o accountant.</p></main>;
 return <main className="mx-auto max-w-6xl space-y-5">
  <header>
   <p className="font-label-xs font-semibold uppercase tracking-wider text-secondary">Cumplir</p>
   <h1 className="font-headline-xl font-bold">Cierre mensual</h1>
   <p className="mt-1 font-body-sm text-on-surface-variant">Un cierre claro comienza con información completa. Consulta de sólo lectura por entidad y mes; los conteos comparten un mismo instante de consulta.</p>
  </header>
  <div className="flex flex-wrap items-end gap-3">
   <label className="flex flex-col gap-1 font-label-xs text-on-surface-variant">Entidad legal <select value={selected} onChange={e=>setEntity(e.target.value)} className="rounded-lg border border-outline-variant bg-surface-container-lowest px-2.5 py-1.5 font-body-sm text-on-surface focus:outline-none focus:ring-1 focus:ring-secondary"><option value="">Selecciona una entidad</option>{lista.map(e=><option key={e.id} value={e.id}>{e.legal_name}</option>)}</select></label>
   <label className="flex flex-col gap-1 font-label-xs text-on-surface-variant">Periodo <input type="month" required value={month} onChange={e=>setMonth(e.target.value)} className="rounded-lg border border-outline-variant bg-surface-container-lowest px-2.5 py-1.5 font-body-sm text-on-surface focus:outline-none focus:ring-1 focus:ring-secondary"/></label>
  </div>
  {entities.isLoading&&<p className="font-body-sm text-on-surface-variant">Cargando entidades…</p>}{entities.error&&<p role="alert" className="font-body-sm text-error">No se pudieron cargar las entidades: {entities.error.message}</p>}{lista.length===0&&<p className="font-body-sm text-on-surface-variant">No hay entidades legales disponibles.</p>}
  {selected&&/^\d{4}-(0[1-9]|1[0-2])$/.test(month)&&<Diagnostic key={`${activeOrganization?.id}:${selected}:${month}`} organization={activeOrganization!.id} entity={selected} month={month}/>}
 </main>;
}
function Diagnostic({organization,entity,month}:{organization:string;entity:string;month:string}){
 const query=useQuery({queryKey:['monthly-close',organization,entity,month],staleTime:0,queryFn:async()=>{const {data,error}=await getSupabase().rpc('monthly_close_diagnostic',{p_entity:entity,p_period:`${month}-01`});if(error)throw new Error(error.message);const result=data as CloseDiagnostic;if(result.entity_id!==entity||result.period!==`${month}-01`)throw new Error('El diagnóstico no corresponde al contexto seleccionado');summarizeClose(result);return result;}});
 const d=query.data;
 const resumen=d?summarizeClose(d):null;
 function download(){if(!d)return;const url=URL.createObjectURL(new Blob([JSON.stringify({...d,limitations:['Diagnóstico informativo; no autoriza ni bloquea el cierre.','No verifica completitud de importaciones, objetos privados ni autenticidad SAT.','Muestras limitadas a 20 IDs por control. Los controles pueden contar el mismo registro.']},null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download=`diagnostico-cierre-${entity}-${month}.json`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
 return <section className="space-y-5">
  <div className="flex flex-wrap items-center gap-2">
   <Button size="sm" variant="secondary" disabled={query.isFetching} onClick={()=>void query.refetch()}><RefreshCw size={14} className={query.isFetching?'animate-spin':''}/>{query.isFetching?'Actualizando…':'Actualizar diagnóstico'}</Button>
   <Button size="sm" variant="ghost" disabled={!d||query.isFetching||!!query.error} onClick={download}><Download size={14}/>Descargar JSON</Button>
  </div>
  {query.isFetching&&!d&&<p role="status" className="font-body-sm text-on-surface-variant">Consultando datos del periodo…</p>}
  {query.error&&<div role="alert" className="flex gap-2 rounded-xl border-l-4 border-error bg-error-container/40 p-3"><ShieldAlert size={18} className="mt-0.5 shrink-0 text-error"/><p className="font-body-sm text-on-error-container">No se pudo comprobar el periodo: {query.error.message}. Verifica tus permisos; si persiste, contacta a soporte con el código K-0092. No se interpreta como un periodo sin pendientes.</p></div>}
  {d&&!query.error&&<>
   <div className="flex flex-wrap items-center gap-x-6 gap-y-2 border-y border-outline-variant py-4">
    <span className="flex items-center gap-2 font-body-sm text-on-surface"><Badge variant="neutral" size="sm">{month}</Badge><span className="text-on-surface-variant">{d.period_status??'Periodo no registrado'}</span></span>
    <span className="flex items-center gap-2 font-body-sm text-on-surface"><strong className="font-headline-sm">{d.entry_count}</strong> pólizas del mes</span>
    <span className="flex items-center gap-2 font-body-sm text-on-surface"><strong className="font-headline-sm">{d.posted_count}</strong> contabilizadas</span>
    <span className="flex items-center gap-2 font-body-sm text-on-surface"><AlertTriangle size={15} className={resumen&&resumen.blocking>0?'text-error':'text-on-surface-variant'}/><strong className="font-headline-sm">{resumen?.blocking??0}</strong> hallazgos contables</span>
    <span className="flex items-center gap-2 font-body-sm text-on-surface"><Circle size={15} className={resumen&&resumen.review>0?'text-warning':'text-on-surface-variant'}/><strong className="font-headline-sm">{resumen?.review??0}</strong> para revisión</span>
   </div>
   {d.entry_count===0&&<p className="font-body-sm text-on-surface-variant">No hay pólizas registradas en este mes. Esto no acredita ausencia de operaciones.</p>}
   <div>
    <div className="mb-3 flex items-center justify-between"><h2 className="font-headline-sm">Preparación del periodo</h2><span className="font-label-xs text-on-surface-variant">{query.isFetching?'Actualización en curso; mostrando la consulta anterior.':'Consulta: '+d.checked_at}</span></div>
    <div className="divide-y divide-outline-variant overflow-hidden rounded-xl border border-outline-variant bg-surface-container-lowest">
     {d.checks.map(c=>{const definition=CLOSE_CHECKS[c.code];const limpio=c.count===0;const blocking=c.severity==='blocking';return <div key={c.code} className="flex flex-wrap items-center gap-3 px-4 py-3.5">
       <span className={`shrink-0 ${limpio?'text-emerald-700':blocking?'text-error':'text-warning'}`}>{limpio?<CheckCircle2 size={18}/>:blocking?<AlertTriangle size={18}/>:<Circle size={18}/>}</span>
       <div className="min-w-0 flex-1"><strong className="block font-body-sm text-on-surface">{definition.title}</strong><p className="font-body-sm text-on-surface-variant">{definition.detail}</p></div>
       <span className="flex items-center gap-2">
        <Badge variant={limpio?'neutral':blocking?'danger':'warning'} size="sm">{limpio?'Sin hallazgos':`${c.count} ${blocking?'pendiente(s)':'a revisar'}`}</Badge>
        <Link className="flex shrink-0 items-center gap-1 font-label-sm font-semibold text-secondary hover:underline" to={definition.route}>Abrir módulo<ChevronRight size={14}/></Link>
       </span>
       {c.sample_ids.length>0&&<details className="w-full border-t border-outline-variant pt-2"><summary className="cursor-pointer font-label-xs text-on-surface-variant">Referencias de muestra ({c.sample_ids.length} de {c.count})</summary><ul className="mt-2 space-y-1">{c.sample_ids.map(id=><li key={id}><code className="font-data-mono-sm text-on-surface-variant">{id}</code></li>)}</ul></details>}
      </div>;})}
    </div>
   </div>
   <div className="flex gap-2 rounded-xl border-l-4 border-secondary bg-surface-container-low p-3"><ShieldAlert size={18} className="mt-0.5 shrink-0 text-secondary"/><p className="font-body-sm text-on-surface-variant">Este diagnóstico no autoriza el cierre ni agrega bloqueos al servidor. Faltan controles de completitud de importaciones, cuentas transitorias configuradas, existencia de archivos y revisión por responsable. Cero hallazgos no significa cierre aprobado. CFDI se filtra por mes de emisión en UTC.</p></div>
   <Link to="/contabilidad/cierre" className="inline-flex items-center gap-1 font-label-sm font-semibold text-secondary hover:underline">Abrir controles y operación de cierre existentes<ChevronRight size={14}/></Link>
  </>}
 </section>;
}
