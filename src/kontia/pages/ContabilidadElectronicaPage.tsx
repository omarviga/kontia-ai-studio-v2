// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
import {HistorialContablePanel} from '../components/HistorialContablePanel';
import {ReglasContablesPanel} from '../components/ReglasContablesPanel';
import {PreValidadorDiotAnexo24Panel} from '../components/contabilidad/PreValidadorDiotAnexo24Panel';
import {useEffect,useRef,useState} from 'react';
import {Link} from 'react-router-dom';
import {useAuth} from '@/kontia/contexts/AuthContext';
import {getSupabase} from '../lib/supabase';
import { generarUuid } from '../lib/uuid';
import {cargarEmpresasYActiva} from '@/kontia/hooks/useActiveEntity';
import type {TipoArchivoSat} from '../services/contabilidad/paqueteAnexo24';
import {centavosExactos} from '../services/contabilidad/paqueteAnexo24';
import {
  type ConflictoCfdiPosteado,
  type LineaDraft,
  type PropuestaDraftItem,
  descartarDraftPropuesta,
  detectarConflictosDraftsDetallado,
  editarDraftPropuesta,
  formatearCentavos,
  regenerarPropuestaDesdeCfdi,
  validarLineasDraft,
} from '../services/contabilidad/propuestasDraftService';
const input='min-w-0 max-w-full rounded-lg border border-outline-variant bg-surface-container-lowest p-2';
interface Entidad{id:string;rfc:string}
interface Cuenta{id:string;account_code:string;account_name:string;sat_grouping_code?:string|null}
interface Linea{account_id:string;debit:string;credit:string;concept:string;rfc?:string;uuid_cfdi?:string}
type Propuesta=PropuestaDraftItem;
interface Paquete{id:string;snapshotId:string;manifest:Record<string,unknown>;archivos:Array<{nombre:string;base64:string;xml:string}>}
function descargar(nombre:string,contenido:BlobPart,tipo:string){const url=URL.createObjectURL(new Blob([contenido],{type:tipo}));const a=document.createElement('a');a.href=url;a.download=nombre;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
export default function ContabilidadElectronicaPage(){
 const {activeOrganization,activeLegalEntityId,activeRole}=useAuth();const org=activeOrganization?.id;
 const autorizado=['owner','admin','accountant'].includes(activeRole??'');
 const [entidades,setEntidades]=useState<Entidad[]>([]),[entidad,setEntidad]=useState(''),[cuentas,setCuentas]=useState<Cuenta[]>([]);
 const [periodo,setPeriodo]=useState(new Date().toISOString().slice(0,7));
 const [tipos,setTipos]=useState<TipoArchivoSat[]>(['CT','BN']);
 const [solicitud,setSolicitud]=useState('AF'),[orden,setOrden]=useState(''),[tramite,setTramite]=useState(''),[modificacion,setModificacion]=useState('');
 const [error,setError]=useState<string[]>([]),[ocupado,setOcupado]=useState(false),[paquete,setPaquete]=useState<Paquete|null>(null),[preview,setPreview]=useState('');
 const [fecha,setFecha]=useState(new Date().toISOString().slice(0,10)),[concepto,setConcepto]=useState('');
 const [lineas,setLineas]=useState<Linea[]>([{account_id:'',debit:'0.00',credit:'0.00',concept:''},{account_id:'',debit:'0.00',credit:'0.00',concept:''}]);
 const [propuestas,setPropuestas]=useState<Propuesta[]>([]),[pagina,setPagina]=useState(0),[referencia,setReferencia]=useState(generarUuid());
 const [filtroEstado,setFiltroEstado]=useState<'all'|'draft'|'posted'>('all');
 const [conflictosCfdi,setConflictosCfdi]=useState<Record<string,ConflictoCfdiPosteado>>({});
 const [verificandoConflictos,setVerificandoConflictos]=useState(false);
 const [erroresConflictos,setErroresConflictos]=useState<string[]>([]);
 const [motivoReversion,setMotivoReversion]=useState('');
 const [editandoDraft,setEditandoDraft]=useState(false);
 const [draftFecha,setDraftFecha]=useState(''),[draftConcepto,setDraftConcepto]=useState(''),[draftLineas,setDraftLineas]=useState<LineaDraft[]>([]);
 const [confirmandoDescarte,setConfirmandoDescarte]=useState(false),[motivoDescarte,setMotivoDescarte]=useState('');
 const [revision,setRevision]=useState<Propuesta|null>(null),[reload,setReload]=useState(0),[mensaje,setMensaje]=useState('');
 useEffect(()=>setPreview(''),[paquete]);
 const contexto=useRef(0);const abort=useRef<AbortController|null>(null);
 useEffect(()=>{let vivo=true;setEntidades([]);setEntidad('');setCuentas([]);setPaquete(null);setError([]);
  if(org)void cargarEmpresasYActiva(org).then(({entities,activa})=>{if(!vivo)return;setEntidades(entities);const target=activeLegalEntityId&&entities.some(e=>e.id===activeLegalEntityId)?activeLegalEntityId:(activa||entities[0]?.id||'');setEntidad(target);});
  return()=>{vivo=false;contexto.current++;abort.current?.abort();};
 },[org,activeLegalEntityId]);
 useEffect(()=>{let vivo=true;contexto.current++;abort.current?.abort();setOcupado(false);setPaquete(null);setPreview('');setRevision(null);setEditandoDraft(false);setConfirmandoDescarte(false);setConflictosCfdi({});setErroresConflictos([]);setVerificandoConflictos(false);setCuentas([]);setPropuestas([]);setLineas([{account_id:'',debit:'0.00',credit:'0.00',concept:''},{account_id:'',debit:'0.00',credit:'0.00',concept:''}]);setConcepto('');setReferencia(generarUuid());
  if(entidad&&org)void(async()=>{try{const lista:Cuenta[]=[];for(let n=0;;n+=500){const r=await getSupabase().from('chart_of_accounts').select('id,account_code,account_name,sat_grouping_code,is_active').eq('legal_entity_id',entidad).order('account_code').range(n,n+499);if(r.error){if(/column .*(is_active|sat_grouping_code).* does not exist|schema cache/i.test(r.error.message)){const retry=await getSupabase().from('chart_of_accounts').select('id,account_code,account_name').eq('legal_entity_id',entidad).order('account_code').range(n,n+499);if(retry.error)throw retry.error;lista.push(...(retry.data??[]));if((retry.data?.length??0)<500)break;continue;}throw r.error;}lista.push(...(r.data??[]).filter((c:any)=>c.is_active!==false));if((r.data?.length??0)<500)break;}if(vivo)setCuentas(lista);}catch(e){if(vivo)setError([(e as Error).message]);}})();
  return()=>{vivo=false;contexto.current++;abort.current?.abort();};
 },[entidad,org]);
 useEffect(()=>{let vivo=true;if(entidad&&org){
  setVerificandoConflictos(true);
  setErroresConflictos([]);
  let q=getSupabase().from('accounting_proposals').select('id,source_key,source_data,rule_version,concept,status,entry_date,lines,journal_entry_id,created_at').eq('organization_id',org).eq('legal_entity_id',entidad);
  if(filtroEstado!=='all')q=q.eq('status',filtroEstado);
  void q.order('created_at',{ascending:false}).range(pagina*20,pagina*20+19).then(async r=>{
   if(!vivo)return;
   if(r.error){setError([r.error.message]);setVerificandoConflictos(false);return;}
   const rows=(r.data??[]) as Propuesta[];
   setPropuestas(rows);
   setRevision(prev=>prev?rows.find(x=>x.id===prev.id)??null:null);
   try{
    const {conflictos,errores}=await detectarConflictosDraftsDetallado({organizationId:org,legalEntityId:entidad,propuestas:rows});
    if(vivo){setConflictosCfdi(conflictos);setErroresConflictos(errores);}
   }catch(e){
    if(vivo){setConflictosCfdi({});setErroresConflictos([(e as Error).message]);}
   }finally{
    if(vivo)setVerificandoConflictos(false);
   }
  });
 }return()=>{vivo=false;};},[entidad,org,pagina,reload,filtroEstado]);
 function abrirRevision(p:Propuesta){
  setRevision(p);
  setEditandoDraft(false);
  setConfirmandoDescarte(false);
  setMotivoDescarte('');
  setDraftFecha(p.entry_date);
  setDraftConcepto(p.concept);
  setDraftLineas((p.lines??[]).map(l=>({...l,debit:String(l.debit??'0.00'),credit:String(l.credit??'0.00'),concept:String(l.concept??'')})));
 }
 async function generar(){const version=contexto.current;setOcupado(true);setError([]);setPaquete(null);abort.current=new AbortController();try{
  const {data}=await getSupabase().auth.getSession();const r=await fetch('/api/contabilidad/generar',{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${data.session?.access_token??''}`},signal:abort.current.signal,body:JSON.stringify({entityId:entidad,period:periodo+'-01',opciones:{tipos,tipoSolicitud:solicitud,numOrden:orden||undefined,numTramite:tramite||undefined,fechaModificacion:modificacion||undefined}})});
  if(!r.headers.get('content-type')?.includes('application/json'))throw new Error('Backend contable no disponible. Configure el servicio antes de generar.');
  const resultado=await r.json();if(version!==contexto.current)return;if(!r.ok){setError(resultado.errores??[resultado.error??'No se pudo generar.']);return;}setPaquete(resultado);setReload(n=>n+1);
 }catch(e){if(version===contexto.current)setError([(e as Error).message]);}finally{if(version===contexto.current)setOcupado(false);}}
 async function guardar(){const version=contexto.current;setOcupado(true);setError([]);try{
  let debe=0n,haber=0n;for(const l of lineas){debe+=BigInt(centavosExactos(l.debit));haber+=BigInt(centavosExactos(l.credit));}if(debe!==haber||debe<=0n)throw new Error('La propuesta debe cuadrar exactamente.');
  const r=await getSupabase().rpc('save_accounting_proposal',{p_entity:entidad,p_key:referencia,p_date:fecha,p_concept:concepto,p_lines:lineas});if(r.error)throw r.error;
  if(version===contexto.current){setMensaje('Propuesta guardada; pendiente de revisión y aprobación.');setReload(n=>n+1);setReferencia(generarUuid());}
 }catch(e){if(version===contexto.current)setError([(e as Error).message]);}finally{if(version===contexto.current)setOcupado(false);}}
 async function guardarEdicionDraft(){if(!revision)return;const version=contexto.current;setOcupado(true);setError([]);setMensaje('');try{
  const updated=await editarDraftPropuesta({proposalId:revision.id,entryDate:draftFecha,concept:draftConcepto,lines:draftLineas});
  if(version===contexto.current){
   setMensaje('Borrador actualizado y registrado en auditoría. Revisa las partidas antes de aprobar.');
   setEditandoDraft(false);
   setRevision(updated??{...revision,entry_date:draftFecha,concept:draftConcepto.trim(),lines:draftLineas});
   setReload(n=>n+1);
  }
 }catch(e){if(version===contexto.current)setError([(e as Error).message]);}finally{if(version===contexto.current)setOcupado(false);}}
 async function confirmarDescarteDraft(){if(!revision)return;const version=contexto.current;setOcupado(true);setError([]);setMensaje('');try{
  await descartarDraftPropuesta({proposalId:revision.id,reason:motivoDescarte});
  if(version===contexto.current){
   setMensaje(`Borrador descartado con auditoría: ${revision.concept}`);
   setRevision(null);
   setConfirmandoDescarte(false);
   setMotivoDescarte('');
   setReload(n=>n+1);
  }
 }catch(e){if(version===contexto.current)setError([(e as Error).message]);}finally{if(version===contexto.current)setOcupado(false);}}
 async function regenerarDesdeCfdi(){if(!revision||!org||!entidad)return;const version=contexto.current;setOcupado(true);setError([]);setMensaje('');try{
  const res=await regenerarPropuestaDesdeCfdi({organizationId:org,legalEntityId:entidad,proposal:revision});
  if(version===contexto.current){
   setRevision(prev=>prev&&prev.id===revision.id?{...prev,lines:res.lineas}:prev);
   setDraftLineas(res.lineas.map(l=>({...l,debit:String(l.debit??'0.00'),credit:String(l.credit??'0.00'),concept:String(l.concept??'')})));
   setMensaje(`Propuesta regenerada desde CFDI con clasificación actual (Debe/Haber $${res.totalDebe.toFixed(2)}). Revisa antes de aprobar.`);
   setEditandoDraft(false);
   setConfirmandoDescarte(false);
   setReload(n=>n+1);
  }
 }catch(e){if(version===contexto.current)setError([(e as Error).message]);}finally{if(version===contexto.current)setOcupado(false);}}
 async function revertir(){if(!revision?.journal_entry_id)return;setOcupado(true);setError([]);try{const r=await getSupabase().rpc('reverse_accounting_entry',{p_entry:revision.journal_entry_id,p_date:fecha,p_reason:motivoReversion});if(r.error)throw r.error;setMensaje('Reversión contabilizada: '+r.data);setRevision(null);setPaquete(null);setReload(n=>n+1);}catch(e){setError([(e as Error).message]);}finally{setOcupado(false);}}
 async function aprobar(){if(!revision)return;if(verificandoConflictos){setError(['Espera a que termine la verificación de CFDI contabilizados antes de aprobar.']);return;}if(conflictosCfdi[revision.id]){setError([conflictosCfdi[revision.id].motivo]);return;}const version=contexto.current;setOcupado(true);setError([]);try{const r=await getSupabase().rpc('approve_accounting_proposal',{p_id:revision.id});if(r.error)throw r.error;if(version===contexto.current){setMensaje('Póliza contabilizada: '+r.data);setRevision(null);setPaquete(null);setReload(n=>n+1);}}catch(e){if(version===contexto.current){const msg=(e as Error).message;const esEsquema=/created_by|posted_by|sat_poliza_type/i.test(msg)&&/journal_entries|does not exist|no existe|schema cache/i.test(msg);setError([esEsquema?`${msg} — Tu propuesta sigue guardada en draft sin duplicarse. Ejecuta db/kontia/fix_journal_entries_apertura.sql en Supabase y vuelve a pulsar «Aprobar y contabilizar estas partidas».`:msg]);}}finally{if(version===contexto.current)setOcupado(false);}}
 const validacionDraft=validarLineasDraft(draftLineas);
 const conflictoRevision=revision?conflictosCfdi[revision.id]:undefined;
 const esCfdiRevision=Boolean(revision?.source_key?.startsWith('cfdi:'));
 return <main className="p-space-md space-y-5">
  <header><h1 className="font-headline-lg">Contabilidad electrónica</h1><p>Propuestas, pólizas y archivos Anexo 24. Presentación manual ante el SAT.</p><p role="note" className="mt-2 rounded-lg bg-amber-50 p-3 text-amber-900">Validación técnica offline. La generación no acredita presentación, aceptación ni certificación fiscal.</p></header>
  <label className="block">Entidad legal <select className={input} value={entidad} disabled={ocupado} onChange={e=>{setEntidad(e.target.value);setPagina(0);}}><option value="">Seleccione entidad</option>{entidades.map(e=><option key={e.id} value={e.id}>{e.rfc}</option>)}</select></label>
  {!!error.length&&<div role="alert" className="rounded-lg bg-red-50 p-3 text-red-900"><ul>{error.map((e,i)=><li key={i}>{e}</li>)}</ul><div className="mt-1 flex flex-wrap gap-3 text-sm"><Link to="/contabilidad/catalogo" className="underline">Revisar catálogo de cuentas</Link><Link to="/contabilidad/balanza" className="underline">Ver balanza</Link></div></div>}
  {mensaje&&<p role="status" className="rounded-lg bg-emerald-50 p-3 text-emerald-900">{mensaje}</p>}
  <section className="rounded-xl border border-outline-variant p-4 space-y-3"><h2 className="font-headline-sm">Paquete Anexo 24</h2>
   <label>Período <input type="month" className={input} value={periodo} onChange={e=>{setPeriodo(e.target.value);setPaquete(null);}}/></label>
   <p>CT: catálogo · BN/BC: balanza normal/complementaria · PL/XC/XF: pólizas y auxiliares según solicitud.</p>
   <div className="flex flex-wrap gap-4">{(['CT','BN','BC','PL','XC','XF'] as TipoArchivoSat[]).map(t=><label key={t}><input type="checkbox" checked={tipos.includes(t)} onChange={e=>{setTipos(v=>e.target.checked?[...v,t]:v.filter(x=>x!==t));setPaquete(null);}}/> {t}</label>)}</div>
   {tipos.includes('BC')&&<label>Fecha de modificación <input type="date" className={input} value={modificacion} onChange={e=>{setModificacion(e.target.value);setPaquete(null);}}/></label>}
   {tipos.some(t=>['PL','XC','XF'].includes(t))&&<div className="flex flex-wrap gap-3"><label>Solicitud <select className={input} value={solicitud} onChange={e=>{setSolicitud(e.target.value);setPaquete(null);}}>{['AF','FC','DE','CO'].map(t=><option key={t}>{t}</option>)}</select></label><label>{['AF','FC'].includes(solicitud)?'Número de orden':'Número de trámite'}<input className={input} value={['AF','FC'].includes(solicitud)?orden:tramite} onChange={e=>{['AF','FC'].includes(solicitud)?setOrden(e.target.value):setTramite(e.target.value);setPaquete(null);}}/></label></div>}
   <p className="text-xs text-on-surface-variant">
     Nota: la validación XSD oficial en servidor requiere Python y esquemas XSD externos. Para generar los XML de Anexo 24 directamente en tu navegador, usa{' '}
     <Link className="font-semibold text-primary underline" to="/contabilidad/cierre?tab=paquete">
       Paquete mensual
     </Link>
     .
   </p>
   {autorizado?<button className={input} disabled={ocupado||!entidad||!tipos.length||!periodo} onClick={()=>void generar()}>{ocupado?'Procesando…':'Generar y validar XSD'}</button>:<p>Su rol puede consultar; la generación requiere contador o administrador.</p>}
   {paquete&&<div className="space-y-2"><p role="status">Validado técnicamente y persistido. Snapshot {paquete.snapshotId}</p><ul className="text-amber-900">{((paquete.manifest.files??[]) as Array<{nombre:string;advertencias?:string[]}>).flatMap(f=>(f.advertencias??[]).map((a,i)=><li key={f.nombre+i}>{f.nombre}: {a}</li>))}</ul>{paquete.archivos.map(a=><div key={a.nombre} className="flex flex-wrap gap-3"><button className={input} onClick={()=>descargar(a.nombre,Uint8Array.from(atob(a.base64),c=>c.charCodeAt(0)),'application/zip')}>Descargar {a.nombre}</button><button className={input} onClick={()=>setPreview(a.xml)}>Ver XML</button></div>)}<button className={input} onClick={()=>descargar(`evidencia-${paquete.id}.json`,JSON.stringify(paquete.manifest,null,2),'application/json')}>Descargar evidencia separada</button></div>}
   {preview&&<details open><summary>Vista XML</summary><pre className="max-h-80 overflow-auto whitespace-pre-wrap text-xs">{preview}</pre></details>}
  </section>
  {org&&entidad&&<PreValidadorDiotAnexo24Panel organizationId={org} legalEntityId={entidad} entidadRfc={entidades.find(e=>e.id===entidad)?.rfc??''} despachoNombre={activeOrganization?.name} periodo={periodo} tiposAnexo24={tipos} tipoSolicitud={solicitud as 'AF'|'FC'|'DE'|'CO'} numOrden={orden||undefined} numTramite={tramite||undefined} fechaModificacion={modificacion||undefined}/>}
  {entidad&&<HistorialContablePanel key={entidad+'-'+reload} entityId={entidad} canRegister={autorizado} onRecover={setPaquete}/>}
  {autorizado&&entidad&&<ReglasContablesPanel key={entidad} entityId={entidad} rfc={entidades.find(e=>e.id===entidad)?.rfc??''} accounts={cuentas} canManage={['owner','admin'].includes(activeRole??'')} onProposed={()=>setReload(n=>n+1)}/>}
  {autorizado&&<section className="rounded-xl border border-outline-variant p-4 space-y-3"><h2 className="font-headline-sm">Propuesta manual de ajuste</h2><p>Guardar crea un borrador. Revise las partidas antes de contabilizar.</p><div className="flex flex-wrap gap-3"><label>Fecha <input type="date" className={input} value={fecha} onChange={e=>setFecha(e.target.value)}/></label><label>Concepto <input className={input} value={concepto} onChange={e=>setConcepto(e.target.value)}/></label></div>
   {lineas.map((l,i)=><div key={i} className="grid gap-2 md:grid-cols-4"><label>Cuenta <select className={input+' w-full'} value={l.account_id} onChange={e=>setLineas(v=>v.map((x,n)=>n===i?{...x,account_id:e.target.value}:x))}><option value="">Seleccione cuenta</option>{cuentas.map(c=><option key={c.id} value={c.id}>{c.account_code} · {c.account_name}</option>)}</select></label>{(['debit','credit'] as const).map(k=><label key={k}>{k==='debit'?'Debe':'Haber'}<input inputMode="decimal" className={input+' w-full'} value={l[k]} onChange={e=>setLineas(v=>v.map((x,n)=>n===i?{...x,[k]:e.target.value}:x))}/></label>)}<button className={input} disabled={lineas.length<=2} onClick={()=>setLineas(v=>v.filter((_,n)=>n!==i))}>Quitar partida</button></div>)}
   <div className="flex gap-3"><button className={input} onClick={()=>setLineas(v=>[...v,{account_id:'',debit:'0.00',credit:'0.00',concept:''}])}>Añadir partida</button><button className={input} disabled={ocupado||!entidad||!concepto||lineas.some(l=>!l.account_id)} onClick={()=>void guardar()}>Guardar propuesta</button></div>
  </section>}
  <section className="rounded-xl border border-outline-variant p-4 space-y-3">
   <div className="flex flex-wrap items-center justify-between gap-2">
    <h2 className="font-headline-sm">Propuestas guardadas</h2>
    <div className="flex flex-wrap gap-2 text-sm">
     {([['all','Todas'],['draft','Borradores (draft)'],['posted','Contabilizadas']] as const).map(([val,label])=>
      <button key={val} type="button" className={`${input} ${filtroEstado===val?'border-primary bg-primary/10 font-semibold':''}`} onClick={()=>{setFiltroEstado(val);setPagina(0);}}>{label}</button>
     )}
    </div>
   </div>
   {!!erroresConflictos.length&&<div role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950">
    <p className="font-semibold">Aviso al verificar duplicados de CFDI:</p>
    <ul className="list-disc pl-4">{erroresConflictos.map((ec,idx)=><li key={idx}>{ec}</li>)}</ul>
   </div>}
   {!propuestas.length&&<p>Sin propuestas en esta página.</p>}
   {propuestas.map(p=>{
    const conflicto=conflictosCfdi[p.id];
    const esCfdi=Boolean(p.source_key?.startsWith('cfdi:'));
    return <div key={p.id} className="flex flex-wrap items-center justify-between gap-2 border-b p-2">
     <div className="space-y-0.5">
      <div className="flex flex-wrap items-center gap-2">
       <span className="font-medium">{p.entry_date} · {p.concept}</span>
       <span className={`rounded px-2 py-0.5 text-xs font-semibold ${p.status==='posted'?'bg-emerald-100 text-emerald-900':'bg-slate-100 text-slate-800'}`}>{p.status}</span>
       <span className="rounded bg-blue-50 px-2 py-0.5 text-xs text-blue-900">{esCfdi?'CFDI':'Manual'}</span>
       {conflicto&&<span className="rounded bg-red-100 px-2 py-0.5 text-xs font-semibold text-red-900">CFDI ya contabilizado</span>}
      </div>
      {conflicto&&<p className="text-xs text-red-800">{conflicto.motivo}</p>}
     </div>
     <button type="button" className={input} onClick={()=>abrirRevision(p)}>Revisar partidas</button>
    </div>;
   })}
   <div className="flex gap-2">
    <button type="button" className={input} disabled={!pagina} onClick={()=>setPagina(n=>n-1)}>Anterior</button>
    <button type="button" className={input} disabled={propuestas.length<20} onClick={()=>setPagina(n=>n+1)}>Siguiente</button>
   </div>
   {revision&&<div className="space-y-3 rounded-lg border border-outline-variant bg-surface-container-low p-4 overflow-x-auto">
    <div className="flex flex-wrap items-center justify-between gap-2">
     <div>
      <h3 className="font-semibold">Revisión: {revision.concept}</h3>
      <p className="text-xs text-on-surface-variant">{revision.entry_date} · Origen: {revision.source_key??'manual'} · Estado: {revision.status}</p>
     </div>
     <button type="button" className={input+' text-xs'} onClick={()=>{setRevision(null);setEditandoDraft(false);setConfirmandoDescarte(false);}}>Cerrar</button>
    </div>
    {conflictoRevision&&<div role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-900">
     <p className="font-semibold">Aprobación bloqueada: CFDI ya contabilizado</p>
     <p>{conflictoRevision.motivo}</p>
    </div>}
    {!editandoDraft&&<table className="w-full text-sm">
     <thead><tr className="border-b text-left"><th className="py-1 pr-2">Cuenta</th><th className="py-1 pr-2">Concepto</th><th className="py-1 pr-2 text-right">Debe</th><th className="py-1 text-right">Haber</th></tr></thead>
     <tbody>{(revision.lines??[]).map((l,i)=>{
      const cta=cuentas.find(c=>c.id===l.account_id);
      const etiquetaSat=cta?.sat_grouping_code&&cta.sat_grouping_code!==cta.account_code?` [SAT ${cta.sat_grouping_code}]`:'';
      return <tr key={i} className="border-b border-outline-variant/40">
       <td className="py-1 pr-2">{cta?`${cta.account_code} · ${cta.account_name}${etiquetaSat}`:l.account_id}</td>
       <td className="py-1 pr-2 text-on-surface-variant">{l.concept??''}</td>
       <td className="py-1 pr-2 text-right font-mono">{l.debit}</td>
       <td className="py-1 text-right font-mono">{l.credit}</td>
      </tr>;
     })}</tbody>
    </table>}
    {autorizado&&revision.status==='draft'&&editandoDraft&&<div className="space-y-3 rounded-lg border border-outline-variant bg-surface-container-lowest p-3">
     <p className="text-sm font-semibold">Editar borrador (quedará auditado)</p>
     <div className="grid gap-3 md:grid-cols-2">
      <label className="text-sm">Fecha <input type="date" className={input+' w-full'} value={draftFecha} onChange={e=>setDraftFecha(e.target.value)}/></label>
      <label className="text-sm">Concepto <input className={input+' w-full'} value={draftConcepto} onChange={e=>setDraftConcepto(e.target.value)}/></label>
     </div>
     {draftLineas.map((l,i)=><div key={i} className="grid gap-2 md:grid-cols-5 items-end">
      <label className="text-xs md:col-span-2">Cuenta
       <select className={input+' w-full text-sm'} value={l.account_id} onChange={e=>setDraftLineas(v=>v.map((x,n)=>n===i?{...x,account_id:e.target.value}:x))}>
        <option value="">Seleccione cuenta</option>
        {cuentas.map(c=><option key={c.id} value={c.id}>{c.account_code} · {c.account_name}</option>)}
       </select>
      </label>
      <label className="text-xs">Debe
       <input inputMode="decimal" className={input+' w-full font-mono text-sm'} value={l.debit} onChange={e=>setDraftLineas(v=>v.map((x,n)=>n===i?{...x,debit:e.target.value}:x))}/>
      </label>
      <label className="text-xs">Haber
       <input inputMode="decimal" className={input+' w-full font-mono text-sm'} value={l.credit} onChange={e=>setDraftLineas(v=>v.map((x,n)=>n===i?{...x,credit:e.target.value}:x))}/>
      </label>
      <button type="button" className={input+' text-xs'} disabled={draftLineas.length<=2||ocupado} onClick={()=>setDraftLineas(v=>v.filter((_,n)=>n!==i))}>Quitar</button>
     </div>)}
     <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
      <span className={validacionDraft.ok?'text-emerald-800 font-semibold':'text-red-800 font-semibold'}>
       Debe: ${formatearCentavos(validacionDraft.totalDebe)} · Haber: ${formatearCentavos(validacionDraft.totalHaber)}
       {!validacionDraft.ok&&validacionDraft.error?` — ${validacionDraft.error}`:' — Cuadrado'}
      </span>
      <button type="button" className={input+' text-xs'} disabled={ocupado} onClick={()=>setDraftLineas(v=>[...v,{account_id:'',debit:'0.00',credit:'0.00',concept:''}])}>Añadir partida</button>
     </div>
     <div className="flex flex-wrap gap-2">
      <button type="button" className="rounded-lg bg-primary px-3 py-2 text-sm font-medium text-on-primary disabled:opacity-50" disabled={ocupado||!validacionDraft.ok||!draftFecha||!draftConcepto.trim()} onClick={()=>void guardarEdicionDraft()}>Guardar cambios</button>
      <button type="button" className={input+' text-sm'} disabled={ocupado} onClick={()=>setEditandoDraft(false)}>Cancelar</button>
     </div>
    </div>}
    {autorizado&&revision.status==='draft'&&confirmandoDescarte&&<div role="dialog" aria-label="Confirmar descarte de borrador" className="space-y-2 rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-950">
     <p className="font-semibold">Confirmar descarte permanente del borrador</p>
     <p className="text-xs">Esta acción elimina solo el borrador (nunca una póliza contabilizada) y registra el snapshot completo y el motivo en la cadena de auditoría.</p>
     <label className="block text-xs font-medium">Motivo del descarte (mínimo 5 caracteres)
      <input className={input+' mt-1 w-full bg-white text-slate-900'} value={motivoDescarte} placeholder="Ej. Draft duplicado con 602.84; ya se posteó póliza limpia" onChange={e=>setMotivoDescarte(e.target.value)}/>
     </label>
     <div className="flex flex-wrap gap-2">
      <button type="button" className="rounded-lg bg-red-700 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50" disabled={ocupado||motivoDescarte.trim().length<5} onClick={()=>void confirmarDescarteDraft()}>Sí, descartar con auditoría</button>
      <button type="button" className={input+' text-xs bg-white'} disabled={ocupado} onClick={()=>{setConfirmandoDescarte(false);setMotivoDescarte('');}}>Cancelar</button>
     </div>
    </div>}
    {autorizado&&revision.status==='draft'&&<div className="flex flex-wrap gap-2 pt-1">
     <button type="button" className="rounded-lg bg-primary px-3 py-2 text-sm font-medium text-on-primary disabled:opacity-50" disabled={ocupado||verificandoConflictos||Boolean(conflictoRevision)||editandoDraft} onClick={()=>void aprobar()}>
      {verificandoConflictos?'Verificando duplicados…':conflictoRevision?'Bloqueado: CFDI ya contabilizado':'Aprobar y contabilizar estas partidas'}
     </button>
     <button type="button" className={input+' text-sm'} disabled={ocupado} onClick={()=>{
      setDraftFecha(revision.entry_date);
      setDraftConcepto(revision.concept);
      setDraftLineas((revision.lines??[]).map(l=>({...l,debit:String(l.debit??'0.00'),credit:String(l.credit??'0.00'),concept:String(l.concept??'')})));
      setEditandoDraft(v=>!v);
      setConfirmandoDescarte(false);
     }}>{editandoDraft?'Ocultar editor':'Editar partidas'}</button>
     {esCfdiRevision&&<button type="button" className={input+' text-sm'} disabled={ocupado||verificandoConflictos||Boolean(conflictoRevision)} onClick={()=>void regenerarDesdeCfdi()}>Regenerar desde CFDI</button>}
     <button type="button" className="rounded-lg border border-red-300 bg-white px-3 py-2 text-sm font-medium text-red-800 disabled:opacity-50" disabled={ocupado} onClick={()=>{setConfirmandoDescarte(v=>!v);setEditandoDraft(false);}}>Descartar borrador</button>
    </div>}
    {autorizado&&revision.status==='posted'&&<div className="flex flex-wrap items-end gap-2 pt-1"><label className="text-sm">Fecha de reversión <input className={input} type="date" value={fecha} onChange={e=>setFecha(e.target.value)}/></label><label className="text-sm">Motivo <input className={input} value={motivoReversion} onChange={e=>setMotivoReversion(e.target.value)}/></label><button type="button" className={input} disabled={ocupado||motivoReversion.trim().length<10} onClick={()=>void revertir()}>Confirmar reversión con contrapartida</button></div>}
   </div>}
  </section>
 </main>;
}
