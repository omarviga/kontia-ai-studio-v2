// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
import {useState} from 'react';
import {Link} from 'react-router-dom';
import {ArrowUpRight, BarChart3, FileText, Search, Info} from 'lucide-react';
import {useAuth} from '@/kontia/contexts/AuthContext';
import {reportesVisibles} from '@/kontia/services/reportes/reportRegistry';
import {ResumenComprobantesPanel} from '@/kontia/components/reportes/ResumenComprobantesPanel';

export default function ReportesPage() {
 const {activeRole}=useAuth();
 const [filter,setFilter]=useState('all');
 const [search,setSearch]=useState('');
 const reports=reportesVisibles(activeRole);
 const normalize=(s:string)=>s.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
 const visible=reports.filter(r=>(filter==='all'||(filter==='cfdi'?r.id.startsWith('cfdi-'):!r.id.startsWith('cfdi-')))&&normalize(r.titulo+' '+r.descripcion).includes(normalize(search)));
 return <div className="report-hub">
  <div className="report-eyebrow">INFORMACIÓN PARA DECIDIR</div>
  <header className="report-heading"><div><h1>Centro de reportes</h1><p>Una vista clara de tus finanzas, tu operación y tus comprobantes.</p></div><span className="report-count"><BarChart3 size={15}/>{reports.length} reportes para tu rol</span></header>
  <ResumenComprobantesPanel />
   <div className="report-toolbar"><div className="report-tabs" aria-label="Filtrar reportes">{[['all','Todos'],['financial','Contabilidad'],['cfdi','Comprobantes CFDI']].map(([id,label])=><button key={id} aria-pressed={filter===id} className={filter===id?'is-selected':''} onClick={()=>setFilter(id)}>{label}</button>)}</div><label className="report-filter"><Search size={16}/><input aria-label="Buscar reporte" placeholder="Buscar reporte…" value={search} onChange={e=>setSearch(e.target.value)}/></label></div>
  <section className="report-grid" aria-label="Reportes disponibles">
   {visible.map((r,index)=>{const Icon=r.id.startsWith('cfdi-')?FileText:BarChart3;const content=<article className="report-card"><div className="report-card-top"><span className={`report-icon ${r.id.startsWith('cfdi-')?'is-blue':''}`}><Icon size={21}/></span><span className="report-index">{String(index+1).padStart(2,'0')}</span></div><h2>{r.titulo}</h2><p>{r.descripcion}</p><div className="report-card-bottom"><span>{r.estado==='disponible'?'Consultar reporte':'Próximamente'}</span><ArrowUpRight size={17}/></div></article>;return r.estado==='disponible'?<Link key={r.id} to={r.ruta} className="report-card-link">{content}</Link>:<div key={r.id} aria-disabled="true">{content}</div>;})}
  </section>
  {!visible.length&&<div className="report-empty"><Search size={28}/><h2>No hay reportes para esta selección</h2><p>Prueba otro nombre o cambia el filtro.</p></div>}
  <aside className="report-notice"><Info size={18}/><div><strong>Alcance de la información</strong><p>Los reportes no acreditan presentación ante el SAT. El motor 601 está técnicamente cerrado, no certificado fiscalmente; siguen pendientes firmas humanas, restore real y benchmark de producción. La exportación CSV/XLSX depende de cada reporte y sus validaciones.</p></div></aside>
 </div>;
}
