import {useState} from 'react';
import {Link} from 'react-router-dom';
import {useQuery} from '@tanstack/react-query';
import {useAuth} from '../contexts/AuthContext';
import {cargarEmpresasYActiva} from '@/kontia/hooks/useActiveEntity';
import {loadOperationReadiness,OPERATION_STEPS,operationCheckLabel,type OperationCheck} from '../services/operationReadiness';
export default function OperationGuidePage(){
 const {activeOrganization}=useAuth();const org=activeOrganization?.id;const [selected,setSelected]=useState('');
 const entities=useQuery({queryKey:['operation-guide-entities',org],enabled:!!org,retry:false,queryFn:async()=>{
   const {entities:all,activa}=await cargarEmpresasYActiva(org!);return {lista:all.map(e=>({id:e.id,rfc:e.rfc,legal_name:e.legal_name??''})),activa};
 }});
 const lista=entities.data?.lista??[];
 const activa=entities.data?.activa??null;
 const entity=lista.find(e=>e.id===selected)??lista.find(e=>e.id===activa)??lista[0];
 return <main className="portfolio-page space-y-5"><header className="portfolio-heading"><div><p className="report-eyebrow">RECORRIDO OPERATIVO</p><h1>De la factura al reporte</h1><p>Revisa qué datos hay disponibles y continúa con el siguiente paso.</p></div><label>Empresa<select className="recon-secondary" value={entity?.id??''} onChange={e=>setSelected(e.target.value)}>{lista.map(e=><option key={e.id} value={e.id}>{e.legal_name} · {e.rfc}</option>)}</select></label></header>
 <section className="portfolio-panel p-5 space-y-2"><h2 className="font-bold">Un recorrido que puedes comprobar</h2><p>Importa XML → revisa el documento → registra el pago real → concilia el banco → revisa y contabiliza → consulta balanza y estados financieros.</p><p>Para demostrarlo a un prospecto utiliza una organización de pruebas y documentos ficticios. Esta guía consulta los datos de la empresa seleccionada; no crea operaciones ni marca procesos como aprobados.</p></section>
 {entities.isLoading&&<p role="status">Consultando empresas…</p>}{entities.error&&<p role="alert">{entities.error.message}</p>}{lista.length===0&&<p>Registra una empresa para iniciar el recorrido.</p>}
 {org&&entity&&<OperationGuide key={`${org}:${entity.id}`} org={org} entity={entity}/>}
 <section className="portfolio-panel p-5 space-y-3">
   <h2 className="font-bold">Preguntas frecuentes</h2>
   {[
    ['¿Necesito mi e.firma para comenzar?','No para empezar: puedes cargar tus CFDI (XML/ZIP) y revisar tu contabilidad sin conectarte. Para descargar documentos del SAT sí se requieren tus credenciales (CIEC/e.firma), configuradas en Conexiones SAT.'],
    ['¿Se guardan mis comprobantes?','Sí. Los comprobantes se conservan en tu cuenta y quedan asociados a la empresa (RFC) que seleccionaste; puedes consultarlos en la Facturas.'],
    ['¿Qué significa marcar una factura como revisada?','Es una marca de control interno para tu flujo de trabajo. No comprueba la vigencia ante el SAT ni confirma un cobro, pago o registro contable; eso lo validas aparte.'],
    ['¿Kontia presenta declaraciones o timbra?','Kontia prepara cálculos, DIOT, Anexo 24 y el paquete mensual, pero no presenta declaraciones ni timbra comprobantes ante el SAT: el contador o contribuyente es quien presenta y valida.'],
   ].map(([q,a])=><details key={q} className="border-b border-outline-variant pb-2"><summary className="cursor-pointer font-label-md font-semibold text-on-surface">{q}</summary><p className="mt-2 font-body-sm text-on-surface-variant">{a}</p></details>)}
  </section>
  <aside className="report-notice"><div><strong>Atención del despacho</strong><p>¿Tienes dudas sobre tu operación? Contacta a tu despacho contable. Antes de pedir ayuda: identifica la empresa y el periodo, conserva el XML original y no compartas contraseñas ni claves privadas.</p><Link to="/inicio/onboarding" className="portfolio-link">Volver a primeros pasos</Link></div></aside>
  </main>;
}
export function OperationGuideCards({checks}:{checks:OperationCheck[]}){return <div className="grid gap-4 md:grid-cols-2">{OPERATION_STEPS.map(step=>{const check=checks.find(c=>c.id===step.id)??{id:step.id,count:null};return <article className="portfolio-panel p-5 space-y-3" key={step.id}><h2 className="font-bold">{step.title}</h2><p className={'portfolio-pill '+(check.count===null?'review':'')}>{operationCheckLabel(check)}</p>{check.error&&<p role="alert" className="text-red-800">No se pudo comprobar: {check.error}</p>}<p>{step.detail}</p><Link className="portfolio-link" to={step.route}>{step.action} →</Link></article>;})}</div>;}
function OperationGuide({org,entity}:{org:string;entity:{id:string;rfc:string;legal_name:string}}){
 const query=useQuery({queryKey:['operation-readiness',org,entity.id,entity.rfc],queryFn:({signal})=>loadOperationReadiness(org,entity.id,entity.rfc,signal),retry:false});
 function download(){if(!query.data)return;const url=URL.createObjectURL(new Blob([JSON.stringify({organization_id:org,entity,checked_at:new Date(query.dataUpdatedAt).toISOString(),checks:query.data,scope:'Conteos independientes de sólo lectura; no es un snapshot transaccional ni aprobación del flujo.',limits:['No comprueba saldos cruzados, autenticidad fiscal, acceso a archivos ni cierre contable.','Existencia de registros no acredita operación completa ni certificación.']},null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download=`recorrido-${entity.rfc}.json`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
 return <><div className="flex flex-wrap gap-3"><button className="recon-secondary" disabled={query.isFetching} onClick={()=>void query.refetch()}>{query.isFetching?'Consultando…':'Actualizar disponibilidad'}</button><button className="recon-secondary" disabled={!query.data||query.isFetching} onClick={download}>Descargar diagnóstico</button></div>{query.isLoading?<p role="status">Comprobando datos por empresa…</p>:query.error?<p role="alert">{query.error.message}</p>:query.data&&<OperationGuideCards checks={query.data}/>}
 <section className="portfolio-panel p-5 space-y-3"><h2 className="font-bold">Comprueba el resultado</h2><div className="flex flex-wrap gap-4"><Link to="/ventas/clientes" className="portfolio-link">Cartera y pagos</Link><Link to="/contabilidad/balanza" className="portfolio-link">Balanza</Link><Link to="/contabilidad/estado-resultados" className="portfolio-link">Estado de resultados</Link><Link to="/contabilidad/balance-general" className="portfolio-link">Balance general</Link><Link to="/contabilidad/diagnostico-cierre" className="portfolio-link">Diagnóstico de cierre</Link></div><p>Selecciona la misma empresa y periodo al abrir cada módulo. La existencia de registros no confirma el cuadre de saldos ni sustituye la revisión contable.</p></section>
 <aside className="report-notice">La validación local, el estado SAT registrado y una validación externa son evidencias distintas. El timbrado y la presentación ante el SAT siguen fuera de este recorrido.</aside></>;
}
