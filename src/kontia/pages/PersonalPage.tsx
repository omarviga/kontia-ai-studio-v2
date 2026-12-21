// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * Personal y asistencia — etapa 2.
 *
 * Etapa 1 (docs/PERSONAL-ASISTENCIA-ETAPA-1.md) dejó trabajadores y marcajes.
 * Esta etapa agrega lo que faltaba para operar sin salir de Kontia:
 *
 *   · corrección de datos del trabajador (código, nombre, ingreso),
 *   · baja y reingreso con fecha, sin borrar historial,
 *   · resumen de prenómina NO monetaria (días, minutos y marcajes incompletos).
 *
 * Los marcajes y la auditoría siguen siendo inmutables. La edición solo ocurre
 * en el servidor vía `hr_update_employee`, que exige permiso `manage`, bloquea
 * por entidad y guarda el antes/después en `hr_audit_events`.
 *
 * Lo que esta pantalla NO hace: calcular percepciones, deducciones, ISR, cuotas
 * IMSS/INFONAVIT ni timbrar CFDI de nómina. El resumen es un insumo operativo.
 */
import {useState} from 'react';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import {Link} from 'react-router-dom';
import {useAuth} from '../contexts/AuthContext';
import {getSupabase} from '../lib/supabase';
import { generarUuid } from '../lib/uuid';
type Employee={id:string;employee_code:string;full_name:string;last_event:string|null;last_at:string|null};
type Event={id:string;employee_id:string;event_type:string;occurred_at:string;recorded_by:string;event_hash:string;previous_hash:string|null;sequence:number};
type AdminEmployee={id:string;employee_code:string;full_name:string;hired_on:string;left_on:string|null;vigente:boolean};
type PrenominaRow={employee_id:string;employee_code:string;full_name:string;dias:number;minutos:number;marcajes:number;dias_incompletos:number};
const labels:Record<string,string>={IN:'Entrada',OUT:'Salida',BREAK_START:'Inicio de descanso',BREAK_END:'Fin de descanso'};
const TZ_NEGOCIO='America/Mexico_City';
const hoy=()=>new Intl.DateTimeFormat('en-CA',{timeZone:TZ_NEGOCIO}).format(new Date());
const INPUT='border rounded p-2';
async function rpc<T>(name:string,args:Record<string,unknown>):Promise<T>{const {data,error}=await getSupabase().rpc(name,args);if(error)throw new Error(error.message);return data as T;}
function duracion(minutos:number):string{const h=Math.floor(minutos/60),m=minutos%60;return h>0?`${h} h ${m} min`:`${m} min`;}
function descargar(nombre:string,contenido:string,tipo:string){const url=URL.createObjectURL(new Blob([contenido],{type:tipo}));const a=document.createElement('a');a.href=url;a.download=nombre;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
function csvCell(value:string){const raw=String(value??'');const safe=/^[=+\-@\t\r]/.test(raw)?"'"+raw:raw;return '"'+safe.replace(/"/g,'""')+'"';}

export function PersonalPage(){
 const {activeOrganization,activeLegalEntity,activeLegalEntityId,legalEntities}=useAuth();
 const selected=activeLegalEntityId??'';
 return <main className="mx-auto max-w-6xl p-6 space-y-5"><h1 className="text-2xl font-bold">Personal y asistencia</h1><p>Registro operativo dentro de Kontia. Captura realizada por un operador autenticado; la hora se obtiene del servidor.</p><p className="flex flex-wrap gap-4"><Link className="underline" to="/nomina">Abrir dispersión y conciliación de nómina</Link><Link className="underline" to="/configuracion/empresas">Empresas y RFC</Link></p>
 {activeLegalEntity&&<p className="text-sm text-on-surface-variant">Empresa activa: <strong>{activeLegalEntity.legal_name||activeLegalEntity.rfc}</strong>{activeLegalEntity.rfc?` · ${activeLegalEntity.rfc}`:''}</p>}
 {legalEntities.length===0&&<p>Registra una entidad legal en <Link className="underline" to="/configuracion/empresas">Empresas y RFC</Link> para comenzar.</p>}
 {selected&&<Workspace key={`${activeOrganization?.id}:${selected}`} entity={selected}/>}
 </main>;
}

function Workspace({entity}:{entity:string}){
 const qc=useQueryClient();const [busy,setBusy]=useState(false);const [message,setMessage]=useState('');const [employee,setEmployee]=useState('');
 const [pending,setPending]=useState<{employee:string;type:string;key:string}|null>(null);
 const [editing,setEditing]=useState<AdminEmployee|null>(null);
 const [from,setFrom]=useState(hoy());const [to,setTo]=useState(hoy());
 const [rango,setRango]=useState({from:hoy(),to:hoy()});
 const access=useQuery({queryKey:['hr-access',entity],queryFn:async()=>{const [view,manage,clock]=await Promise.all(['view','manage','clock'].map(cap=>rpc<boolean>('hr_can',{p_entity:entity,p_cap:cap})));return {view,manage,clock};}});
 const directory=useQuery({queryKey:['hr-directory',entity],enabled:!!access.data&&(access.data.view||access.data.clock),queryFn:()=>rpc<Employee[]>('hr_clock_directory',{p_entity:entity})});
 const admin=useQuery({queryKey:['hr-admin',entity],enabled:!!access.data?.manage,queryFn:()=>rpc<AdminEmployee[]>('hr_employee_admin_list',{p_entity:entity})});
 const prenomina=useQuery({queryKey:['hr-prenomina',entity,rango.from,rango.to],enabled:!!access.data?.view&&!!rango.from&&!!rango.to&&rango.from<=rango.to,queryFn:()=>rpc<PrenominaRow[]>('hr_prenomina',{p_entity:entity,p_from:rango.from,p_to:rango.to})});
 const history=useQuery({queryKey:['hr-history',entity,from,to],enabled:!!access.data?.view&&!!from&&!!to&&from<=to,queryFn:async()=>{
  const rows:Event[]=[];for(let offset=0;;offset+=500){const {data,error}=await getSupabase().from('hr_attendance_events').select('*').eq('legal_entity_id',entity).gte('occurred_at',`${from}T00:00:00-06:00`).lte('occurred_at',`${to}T23:59:59.999-06:00`).order('occurred_at').order('id').range(offset,offset+499);if(error)throw error;rows.push(...data as Event[]);if(data.length<500)break;}return rows;}});
 async function run(action:()=>Promise<unknown>){setBusy(true);setMessage('');try{await action();setMessage('Operación confirmada en el servidor.');await qc.invalidateQueries({queryKey:['hr-directory',entity]});await qc.invalidateQueries({queryKey:['hr-admin',entity]});await qc.invalidateQueries({queryKey:['hr-prenomina',entity]});await qc.invalidateQueries({queryKey:['hr-history',entity]});}catch(error){setMessage(error instanceof Error?error.message:String(error));}finally{setBusy(false);}}
 function clock(type:string){const op=pending??{employee,type,key:generarUuid()};setPending(op);void run(async()=>{const saved=await rpc<Event>('hr_record_clock',{p_entity:entity,p_employee:op.employee,p_type:op.type,p_key:op.key});setPending(null);setMessage(`Marcaje confirmado: ${saved.occurred_at}`);});}
 function guardarTrabajador(form:HTMLFormElement){const f=new FormData(form);const id=String(f.get('id')??'');const code=String(f.get('code')??'');const name=String(f.get('name')??'');const hired=String(f.get('hired')??'');const left=String(f.get('left')??'')||null;
  void run(async()=>{if(id)await rpc('hr_update_employee',{p_employee:id,p_code:code,p_name:name,p_hired:hired,p_left:left});else await rpc('hr_create_employee',{p_entity:entity,p_code:code,p_name:name,p_hired:hired});setEditing(null);form.reset();});}
 function cambiarVigencia(emp:AdminEmployee,left:string|null){if(left&&!window.confirm(`¿Registrar la baja de ${emp.full_name}? La fecha ${left} será su último día trabajado y el historial de marcajes se conserva.`))return;
  void run(async()=>{await rpc('hr_set_employee_status',{p_employee:emp.id,p_left:left});setEditing(null);});}
 function exportarPrenomina(){const csv=[['codigo','trabajador','dias_con_asistencia','minutos','marcajes','dias_incompletos'],...filas.map(r=>[r.employee_code,r.full_name,String(r.dias),String(r.minutos),String(r.marcajes),String(r.dias_incompletos)])].map(r=>r.map(csvCell).join(',')).join('\r\n');
  descargar(`prenomina-${entity}-${rango.from}-${rango.to}.csv`,'\ufeff'+csv,'text/csv;charset=utf-8');}
 function download(){const payload={version:'kontia.attendance.raw.1',entity_id:entity,range_utc:{from,to},generated_at:new Date().toISOString(),employees:directory.data,events:history.data,limitations:['Registro operativo sin validación de jornada, correcciones o cálculo monetario.','La cadena de hashes no constituye una firma digital ni certificación.']};
  descargar(`asistencia-${entity}-${from}-${to}.json`,JSON.stringify(payload,null,2),'application/json');}
 const filas:PrenominaRow[]=prenomina.data??[];
 const totales=filas.reduce((a,r)=>({dias:a.dias+r.dias,minutos:a.minutos+r.minutos,marcajes:a.marcajes+r.marcajes,incompletos:a.incompletos+r.dias_incompletos}),{dias:0,minutos:0,marcajes:0,incompletos:0});
 if(access.isLoading)return <p>Comprobando permisos…</p>;
 if(access.error)return <p role="alert">Personal no está disponible: {access.error.message}. Contacta a soporte con el código K-0091.</p>;
 if(!access.data?.view&&!access.data?.clock)return <p>Solicita a un propietario o administrador permisos de Personal para esta entidad.</p>;
 return <div className="space-y-6">
 <p className="rounded border p-3">Trabajadores, bajas y resumen de asistencia. Los marcajes y la auditoría no se modifican. Sigue pendiente el cálculo monetario (sueldos, ISR, cuotas IMSS/INFONAVIT y CFDI de nómina).</p>
 {message&&<p role="status" className="border p-3">{message}</p>}
 {access.data.manage&&<section className="border rounded p-4 space-y-3"><div className="flex flex-wrap items-start justify-between gap-2"><div><h2 className="text-xl font-bold">Administrar trabajadores</h2><p>Corrige datos, registra bajas y reingresos. Cada cambio queda en la auditoría de personal con el antes y el después.</p></div>{editing&&<button type="button" className="border rounded p-2" disabled={busy} onClick={()=>setEditing(null)}>Cancelar edición</button>}</div>
  <form key={editing?.id??'nuevo'} className="flex flex-wrap items-end gap-3" onSubmit={e=>{e.preventDefault();guardarTrabajador(e.currentTarget);}}>
   {editing&&<input type="hidden" name="id" value={editing.id}/>}
   <label>Código <input required maxLength={40} name="code" defaultValue={editing?.employee_code??''} className={INPUT}/></label>
   <label>Nombre <input required minLength={3} maxLength={200} name="name" defaultValue={editing?.full_name??''} className={INPUT}/></label>
   <label>Ingreso <input required type="date" name="hired" max={hoy()} defaultValue={editing?.hired_on??hoy()} className={INPUT}/></label>
   <label>Baja (último día) <input type="date" name="left" defaultValue={editing?.left_on??''} className={INPUT}/></label>
   <button disabled={busy} className="border rounded px-4 py-2">{editing?'Guardar cambios':'Guardar trabajador'}</button>
   <p className="w-full text-sm">La fecha de baja es el último día trabajado; se conserva todo el historial. Déjala vacía si el trabajador sigue activo.</p>
  </form>
  {admin.error&&<p role="alert">{admin.error.message}</p>}{admin.isLoading&&<p>Cargando trabajadores…</p>}
  <div className="overflow-auto"><table className="w-full text-left"><thead><tr><th>Código</th><th>Nombre</th><th>Ingreso</th><th>Baja</th><th>Estado</th><th>Acciones</th></tr></thead><tbody>{admin.data?.map(e=><tr key={e.id}><td>{e.employee_code}</td><td>{e.full_name}</td><td>{e.hired_on}</td><td>{e.left_on??'—'}</td><td>{e.left_on===null?'Vigente':e.left_on>hoy()?'Baja programada':e.left_on===hoy()?'Último día':'Baja'}</td><td className="flex flex-wrap gap-2 py-1"><button type="button" className="border rounded px-2 py-1" disabled={busy} onClick={()=>setEditing(e)}>Editar</button>{e.left_on===null?<button type="button" className="border rounded px-2 py-1" disabled={busy} onClick={()=>cambiarVigencia(e,hoy())}>Registrar baja</button>:<button type="button" className="border rounded px-2 py-1" disabled={busy} onClick={()=>cambiarVigencia(e,null)}>Reingresar</button>}</td></tr>)}</tbody></table></div>
  {admin.data?.length===0&&<p>No hay trabajadores registrados en esta entidad.</p>}
 </section>}
 <section className="border rounded p-4"><h2 className="text-xl font-bold">Trabajadores vigentes y último marcaje</h2>{directory.error&&<p role="alert">{directory.error.message}</p>}{directory.isLoading&&<p>Cargando…</p>}{directory.data?.length===0&&<p>No hay trabajadores vigentes registrados.</p>}<div className="overflow-auto"><table className="w-full text-left"><thead><tr><th>Código</th><th>Nombre</th><th>Último evento</th><th>Fecha y hora</th></tr></thead><tbody>{directory.data?.map(e=><tr key={e.id}><td>{e.employee_code}</td><td>{e.full_name}</td><td>{e.last_event?labels[e.last_event]:'Sin marcajes'}</td><td>{e.last_at?new Date(e.last_at).toISOString():'—'}</td></tr>)}</tbody></table></div></section>
 {access.data.clock&&<section className="border rounded p-4 space-y-3"><h2 className="text-xl font-bold">Registrar asistencia</h2><label>Trabajador <select disabled={busy||!!pending} className={INPUT} value={employee} onChange={e=>setEmployee(e.target.value)}><option value="">Selecciona un trabajador</option>{directory.data?.map(e=><option key={e.id} value={e.id}>{e.employee_code} · {e.full_name}</option>)}</select></label><div className="flex flex-wrap gap-2">{Object.entries(labels).map(([type,label])=><button key={type} type="button" className="border rounded p-2" disabled={busy||!employee||!!pending} onClick={()=>clock(type)}>{label}</button>)}</div>{pending&&<div><p>Operación sin confirmar. Reintenta el mismo marcaje antes de iniciar otro.</p><button type="button" disabled={busy} className="border rounded p-2" onClick={()=>clock(pending.type)}>Reintentar {labels[pending.type]}</button><button type="button" disabled={busy} className="border rounded p-2 ml-2" onClick={()=>{setPending(null);void qc.invalidateQueries({queryKey:['hr-directory',entity]});}}>Consultar estado y descartar reintento</button></div>}</section>}
 {access.data.view&&<section className="border rounded p-4 space-y-3"><div><h2 className="text-xl font-bold">Resumen de prenómina (no monetaria)</h2><p>Días con asistencia, tiempo entre la primera entrada y la última salida, marcajes y días con entradas y salidas desparejas. No calcula sueldos, ISR, cuotas IMSS/INFONAVIT ni CFDI.</p></div>
  <div className="flex flex-wrap items-end gap-3"><label>Desde <input type="date" value={from} onChange={e=>setFrom(e.target.value)} className={INPUT}/></label><label>Hasta <input type="date" value={to} onChange={e=>setTo(e.target.value)} className={INPUT}/></label><button type="button" disabled={busy||from>to} className="border rounded p-2" onClick={()=>setRango({from,to})}>Consultar periodo</button><button type="button" disabled={!filas.length} className="border rounded p-2" onClick={exportarPrenomina}>Descargar CSV</button></div>
  {from>to&&<p role="alert">La fecha inicial no puede ser posterior a la final.</p>}
  {prenomina.error&&<p role="alert">{prenomina.error.message}</p>}{prenomina.isFetching&&<p>Calculando resumen…</p>}
  {filas.length===0&&!prenomina.isFetching&&<p>Sin marcajes registrados entre {rango.from} y {rango.to} (UTC).</p>}
  {filas.length>0&&<div className="overflow-auto"><table className="w-full text-left"><thead><tr><th>Código</th><th>Trabajador</th><th>Días</th><th>Tiempo</th><th>Marcajes</th><th>Días incompletos</th></tr></thead><tbody>{filas.map(r=><tr key={r.employee_id}><td>{r.employee_code}</td><td>{r.full_name}</td><td>{r.dias}</td><td>{duracion(r.minutos)}</td><td>{r.marcajes}</td><td>{r.dias_incompletos}</td></tr>)}<tr><td colSpan={2}><strong>Total</strong></td><td><strong>{totales.dias}</strong></td><td><strong>{duracion(totales.minutos)}</strong></td><td><strong>{totales.marcajes}</strong></td><td><strong>{totales.incompletos}</strong></td></tr></tbody></table></div>}
 </section>}
 {access.data.view&&<section className="border rounded p-4 space-y-3"><h2 className="text-xl font-bold">Historial y evidencia operativa</h2><p>Filtro y fechas en UTC. Descarga de registros originales; no es una prenómina aprobada.</p><button type="button" disabled={!history.data||history.isFetching||!!history.error||from>to} onClick={download} className="border rounded p-2">Descargar evidencia JSON</button>{history.error&&<p role="alert">{history.error.message}</p>}{history.isFetching&&<p>Cargando historial…</p>}<p>{history.data?.length??0} marcajes en el periodo.</p><div className="overflow-auto max-h-96"><table className="w-full text-left"><thead><tr><th>Trabajador</th><th>Evento</th><th>Hora UTC</th><th>Huella SHA-256</th></tr></thead><tbody>{history.data?.map(e=><tr key={e.id}><td>{directory.data?.find(x=>x.id===e.employee_id)?.full_name??e.employee_id}</td><td>{labels[e.event_type]}</td><td>{e.occurred_at}</td><td><code className="text-xs">{e.event_hash}</code></td></tr>)}</tbody></table></div></section>}
 <AccessForm entity={entity}/>
 </div>;
}

function AccessForm({entity}:{entity:string}){
 const {activeRole}=useAuth();const [status,setStatus]=useState('');const [busy,setBusy]=useState(false);
 if(!['owner','admin'].includes(activeRole??''))return null;
 return <section className="border rounded p-4"><h2 className="text-xl font-bold">Permisos por entidad</h2><p>Asigna permisos a un usuario con membresía activa. Administrar incluye consulta y captura. Sin permisos, otros roles no acceden al personal.</p><form className="flex flex-wrap gap-3" onSubmit={async e=>{e.preventDefault();const f=new FormData(e.currentTarget);setBusy(true);setStatus('');try{await rpc('hr_grant_access',{p_entity:entity,p_user:f.get('user'),p_caps:f.getAll('caps')});setStatus('Permisos actualizados.');}catch(error){setStatus(error instanceof Error?error.message:String(error));}finally{setBusy(false);}}}><label>UUID del usuario <input required name="user" pattern="[0-9a-fA-F-]{36}" className="border p-2"/></label>{[['view','Consultar'],['clock','Registrar marcajes'],['manage','Administrar']].map(([cap,label])=><label key={cap}><input type="checkbox" name="caps" value={cap}/>{label}</label>)}<button disabled={busy} className="border rounded p-2">Guardar permisos (vacío revoca)</button></form><p role="status">{status}</p></section>;
}
