// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
import {InvoiceImportPanel} from '../components/facturas/InvoiceImportPanel';
import {invoiceDate} from '../services/invoicePresentation';
import {InvoiceSummaryScope,InvoiceIdentity,InvoiceOption} from '../components/facturas/InvoiceIdentity';
import {Fragment,useState} from 'react';
import {useQuery} from '@tanstack/react-query';
import {Link} from 'react-router-dom';
import {Search,Receipt,FileMinus2,Wallet,RefreshCw,ArrowUpRight,ChevronDown,Info} from 'lucide-react';
import {useAuth} from '../contexts/AuthContext';
import {getSupabase} from '../lib/supabase';
import {useActiveEntity} from '@/kontia/hooks/useActiveEntity';
import {ReporteExport} from '../components/reportes/ReporteExport';
import {Page,PageHeader} from '../components/ui/page';
import {Panel,PanelHeader,PanelFooter} from '../components/ui/panel';
import {issuedPaymentFindings,defaultIssuedFilters,filterIssuedInvoices,summarizeIssuedInvoices,issuedAmount,issuedMoney,issuedSatStatus,issuedExportRows,type IssuedInvoice,type IssuedInvoiceFilters} from '../services/issuedInvoicesView';
import {requestDeadline} from '../services/requestDeadline';
import {descargarCsv,descargarXlsx} from '../services/reportes/exportarReporte';
import {ComprobantesTabs} from '../components/facturas/ComprobantesTabs';
import {MonitorCfdiRecibidosPanel} from '../components/facturas/MonitorCfdiRecibidosPanel';
interface Entity {id:string;rfc:string;legal_name:string}
const field='recon-secondary';
const sealLabels:Record<string,string>={valido:'Validación técnica válida',invalido:'Validación técnica inválida',no_verificable:'No verificable',no_revisado:'Sin revisar'};
export default function FacturasEmitidasPage({direction='issued'}:{direction?:'issued'|'received'}={}){
 const received=direction==='received';
 const {activeOrganization}=useAuth();const org=activeOrganization?.id;
 // Selector único: la empresa activa es la del shell (useActiveEntity compartido);
 // esta página ya no mantiene un select propio que pueda divergir.
 const {entities:lista,entityId:activa,cargando:cargandoEmpresas,error:errorEmpresas}=useActiveEntity(org??null);
 const activaRaw=lista.find(e=>e.id===activa)??lista[0];
 const selected:Entity|undefined=activaRaw?{id:activaRaw.id,rfc:activaRaw.rfc,legal_name:activaRaw.legal_name??''}:undefined;
 return <Page className="issued-invoices">
  <ComprobantesTabs />
  <PageHeader
   eyebrow={received?'Compras · Comprobantes':'Ventas · Comprobantes'}
   title={received?'Facturas recibidas':'Facturas emitidas'}
   description={received?'Consulta los comprobantes de tus proveedores y continúa al registro del gasto o del pago.':'Consulta las facturas y notas de crédito donde tu empresa es el emisor.'}
   actions={selected?<p className="font-label-xs font-medium text-on-surface-variant">Empresa activa<br/><strong className="font-body-sm text-on-surface">{selected.legal_name} · {selected.rfc}</strong><br/>Cámbiala con el selector «Empresa activa» de la barra superior.</p>:undefined}
  />
  {cargandoEmpresas&&<p role="status">Cargando empresas…</p>}{errorEmpresas&&<p role="alert">No se pudieron cargar las empresas: {errorEmpresas}. Reintenta; no significa que no tengas empresa registrada.</p>}{lista.length===0&&!cargandoEmpresas&&!errorEmpresas&&<div className="portfolio-empty"><Receipt size={28}/><h2>Sin empresa registrada</h2><p>Necesitas una entidad legal para consultar sus comprobantes.</p></div>}
  {org&&selected&&<IssuedInvoicesWorkspace key={`${direction}:${org}:${selected.id}`} direction={direction} org={org} entity={selected}/>}
 </Page>;
}
const COLUMNAS_FACTURAS='id,uuid,cfdi_type,series,folio,issue_date,issuer_rfc,issuer_name,receiver_rfc,receiver_name,subtotal_amount,iva_amount,total_amount,ret_isr,ret_iva,currency,payment_method,payment_form,sat_status,sello_sat_status,sello_sat_reason,legacy_series:raw_data->>series,legacy_folio:raw_data->>folio,payment_global:raw_data->informacion_global,payment_global_reviewed:raw_data->informacion_global_revisada';
function mapearFilaFactura(row:IssuedInvoice):IssuedInvoice{return {...row,series:row.series??row.legacy_series??row.raw_data?.series??null,folio:row.folio??row.legacy_folio??row.raw_data?.folio??null,raw_data:row.raw_data??{informacion_global:row.payment_global,informacion_global_revisada:row.payment_global_reviewed===true}};}
/** Consulta base en servidor: organización, entidad, RFC y tipo; el resto de filtros se aplica encima. */
function consultaFacturas(org:string,entity:Entity,received:boolean,columnas:string,exacta=false){
 let q:any=getSupabase().from('cfdi_documents').select(columnas,exacta?{count:'exact'}:undefined).eq('organization_id',org).eq('legal_entity_id',entity.id).eq(received?'receiver_rfc':'issuer_rfc',entity.rfc).in('cfdi_type',['I','E']);
 return q;
}
function aplicarFiltrosServidor(q:any,f:IssuedInvoiceFilters){
 if(f.type!=='all')q=q.eq('cfdi_type',f.type);
 if(f.from)q=q.gte('issue_date',f.from);
 if(f.to)q=q.lte('issue_date',f.to+'T23:59:59');
 if(f.currency!=='all')q=q.eq('currency',f.currency);
 if(f.method!=='all')q=q.eq('payment_method',f.method);
 const busqueda=f.search.trim().replace(/[%_,()]/g,' ').replace(/\s+/g,' ').trim();
 if(busqueda)q=q.or(`uuid.ilike.%${busqueda}%,issuer_name.ilike.%${busqueda}%,receiver_name.ilike.%${busqueda}%,issuer_rfc.ilike.%${busqueda}%,receiver_rfc.ilike.%${busqueda}%,series.ilike.%${busqueda}%,folio.ilike.%${busqueda}%`);
 if(f.status==='cancelled')q=q.ilike('sat_status','%cancel%');
 else if(f.status==='active')q=q.or('sat_status.ilike.%vigente%,sat_status.ilike.%activo%,sat_status.ilike.%active%');
 else if(f.status==='unknown')q=q.or('sat_status.is.null,and(sat_status.not.ilike.%cancel%,sat_status.not.ilike.%vigente%,sat_status.not.ilike.%activo%)');
 else if(f.status==='not_cancelled')q=q.or('sat_status.is.null,sat_status.not.ilike.%cancel%');
 return q;
}
async function conDeadline<T>(signal:AbortSignal,run:(s:AbortSignal)=>PromiseLike<T>):Promise<T>{
 return requestDeadline(run,{signal,timeoutMs:20000,timeoutMessage:'El listado de facturas no respondió en 20 segundos. Reintenta con Actualizar.'});
}
function IssuedInvoicesWorkspace({org,entity,direction}:{org:string;entity:Entity;direction:'issued'|'received'}){
 const received=direction==='received';
 const [filtros,setFiltros]=useState<IssuedInvoiceFilters>({...defaultIssuedFilters});const [pagina,setPagina]=useState(0);const [exportando,setExportando]=useState(false);const [errorExportacion,setErrorExportacion]=useState('');
 const invalido=Boolean(filtros.from&&filtros.to&&filtros.from>filtros.to);
 const paginaQuery=useQuery({queryKey:['cfdi-invoices-page',direction,org,entity.id,entity.rfc,filtros,pagina],enabled:!invalido,queryFn:async({signal})=>{const q=aplicarFiltrosServidor(consultaFacturas(org,entity,received,COLUMNAS_FACTURAS,true),filtros).order('issue_date',{ascending:false}).order('id').range(pagina*25,pagina*25+24);const {data,error,count}=await conDeadline(signal,s=>q.abortSignal(s)) as any;if(error)throw error;return {filas:(data as IssuedInvoice[]).map(mapearFilaFactura),total:count??0};}});
 const resumenQuery=useQuery({queryKey:['cfdi-invoices-resumen',direction,org,entity.id,entity.rfc,filtros],enabled:!invalido,queryFn:async({signal})=>{const ligeras:IssuedInvoice[]=[];const monedas=new Set<string>();const proveedores=new Set<string>();for(let start=0;;start+=1000){const q=aplicarFiltrosServidor(consultaFacturas(org,entity,received,'cfdi_type,total_amount,currency,sat_status,issuer_rfc'),filtros).order('id').range(start,start+999);const {data,error}=await conDeadline(signal,s=>q.abortSignal(s)) as any;if(error)throw error;for(const r of data as IssuedInvoice[]){ligeras.push(r);if(r.currency)monedas.add(r.currency);if(issuedSatStatus(r.sat_status)!=='cancelled')proveedores.add(r.issuer_rfc);}if(data.length<1000)break;}return {resumen:summarizeIssuedInvoices(ligeras),monedas:[...monedas].sort(),proveedores:proveedores.size};}});
 const exportar=async(formato:'csv'|'xlsx')=>{if(exportando||invalido)return;setExportando(true);setErrorExportacion('');try{const todas:IssuedInvoice[]=[];const ctrl=new AbortController();for(let start=0;;start+=500){const q=aplicarFiltrosServidor(consultaFacturas(org,entity,received,COLUMNAS_FACTURAS),filtros).order('issue_date',{ascending:false}).order('id').range(start,start+499);const {data,error}=await conDeadline(ctrl.signal,s=>q.abortSignal(s)) as any;if(error)throw error;todas.push(...(data as IssuedInvoice[]).map(mapearFilaFactura));if(data.length<500)break;}const filas=issuedExportRows(todas,direction);const nombre=`${received?'recibidos':'emitidos'}-${entity.rfc}-${filtros.type}-${filtros.from||'inicio'}-${filtros.to||'corte'}`;if(formato==='csv')descargarCsv(filas,`${nombre}.csv`);else await descargarXlsx(filas,`${nombre}.xlsx`);}catch(e){setErrorExportacion((e as Error).message);}finally{setExportando(false);}};
 const cargando=paginaQuery.isLoading||resumenQuery.isLoading,error=paginaQuery.error??resumenQuery.error,actualizando=paginaQuery.isFetching||resumenQuery.isFetching;
 const recargar=()=>{void paginaQuery.refetch();void resumenQuery.refetch();};
 return <>
  <div className="issued-quick-links"><span>RFC {received?'receptor':'emisor'}: <strong>{entity.rfc}</strong></span><div>{received?<><Link to="/compras/pagos">Cuentas por pagar <ArrowUpRight size={14}/></Link><Link to="/gastos">Gastos <ArrowUpRight size={14}/></Link></>:<><Link to="/ventas/clientes">Clientes y cartera <ArrowUpRight size={14}/></Link><Link to="/cobranza/ppd">Aplicar cobros <ArrowUpRight size={14}/></Link></>}<button className={field} disabled={actualizando} onClick={recargar}><RefreshCw size={14} className={actualizando?'animate-spin':''}/>{actualizando?'Actualizando…':'Actualizar'}</button></div></div>
  <InvoiceImportPanel key={`${org}:${entity.id}:${direction}`} org={org} entity={entity.id} rfc={entity.rfc} direction={direction}/>
  {received && (
    <MonitorCfdiRecibidosPanel
      organizationId={org}
      legalEntityId={entity.id}
      empresaNombre={entity.legal_name}
      empresaRfc={entity.rfc}
      cfdisVisibles={paginaQuery.data?.filas ?? []}
      periodoFiltro={filtros.from && /^\d{4}-\d{2}/.test(filtros.from) ? filtros.from.slice(0, 7) : undefined}
      onUpdated={recargar}
    />
  )}
  {errorExportacion&&<p role="alert" className="rounded-lg bg-red-50 p-4 text-red-800">No se pudo exportar el conjunto completo: {errorExportacion}</p>}
  {error?<p role="alert" className="rounded-lg bg-red-50 p-4 text-red-800">No se pudo cargar el listado: {error.message}. Reintenta con Actualizar; no se interpreta como ausencia de facturas.</p>:cargando?<p role="status">Cargando comprobantes…</p>:<IssuedInvoicesTable direction={direction} key={entity.id} rows={paginaQuery.data?.filas??[]} busy={actualizando} entityRfc={entity.rfc} servidor={{total:paginaQuery.data?.total??0,pagina,onPagina:setPagina,filtros,onFiltros:(f)=>{setFiltros(f);setPagina(0);},resumen:resumenQuery.data?.resumen??summarizeIssuedInvoices([]),proveedores:resumenQuery.data?.proveedores,monedas:resumenQuery.data?.monedas??[],exportar:(formato)=>{void exportar(formato);},exportando}}/>}
 </>;
}
export interface ServidorFacturas {
 total:number;pagina:number;onPagina:(p:number)=>void;
 filtros:IssuedInvoiceFilters;onFiltros:(f:IssuedInvoiceFilters)=>void;
 resumen:ReturnType<typeof summarizeIssuedInvoices>;proveedores?:number;monedas:string[];
 exportar:(formato:'csv'|'xlsx')=>void;exportando:boolean;
}
export function IssuedInvoicesTable({rows,busy=false,entityRfc,direction='issued',servidor}:{rows:IssuedInvoice[];busy?:boolean;entityRfc:string;direction?:'issued'|'received';servidor?:ServidorFacturas}){
 const received=direction==='received';
 const [filtersLocal,setFiltersLocal]=useState<IssuedInvoiceFilters>({...defaultIssuedFilters});const [pageLocal,setPageLocal]=useState(0);const [expanded,setExpanded]=useState('');const [onlyFindings,setOnlyFindings]=useState(false);
 const filters=servidor?.filtros??filtersLocal,page=servidor?.pagina??pageLocal;
 const setFilters=(up:(f:IssuedInvoiceFilters)=>IssuedInvoiceFilters)=>{if(servidor)servidor.onFiltros(up(servidor.filtros));else setFiltersLocal(up);};
 const setPage=(p:number)=>{if(servidor)servidor.onPagina(p);else setPageLocal(p);};
 function change<K extends keyof IssuedInvoiceFilters>(key:K,value:IssuedInvoiceFilters[K]){setFilters(f=>({...f,[key]:value}));setPage(0);setExpanded('');}
 const invalid=Boolean(filters.from&&filters.to&&filters.from>filters.to),baseFiltered=servidor?rows:filterIssuedInvoices(rows,filters,direction),observed=baseFiltered.filter(r=>issuedPaymentFindings(r).length>0),filtered=onlyFindings?observed:baseFiltered,summary=servidor?.resumen??summarizeIssuedInvoices(filtered),lastPage=Math.max(0,Math.ceil((servidor?servidor.total:filtered.length)/25)-1),current=servidor?Math.min(page,lastPage):Math.min(page,lastPage);
 const filasPagina=servidor?filtered:filtered.slice(current*25,current*25+25);
 const currencies=servidor?.monedas??[...new Set(rows.map(r=>r.currency).filter(Boolean))].sort();
 return <InvoiceSummaryScope ids={filasPagina.map(r=>r.id)}>
  <Panel>
   <div className="issued-type-tabs" aria-label="Tipo de comprobante">{[['I','Facturas'],['E','Notas de crédito'],['all','Ambos tipos']].map(([key,label])=><button key={key} aria-pressed={filters.type===key} className={filters.type===key?'is-selected':''} onClick={()=>change('type',key)}>{label}</button>)}</div>
   <div className="issued-filters"><label className="portfolio-search"><Search size={17}/><input aria-label={received?'Buscar factura recibida':'Buscar factura emitida'} placeholder={received?'Proveedor, RFC, folio o UUID…':'Cliente, RFC, folio o UUID…'} value={filters.search} onChange={e=>change('search',e.target.value)}/></label><label>Desde<input className={field} type="date" value={filters.from} onChange={e=>change('from',e.target.value)}/></label><label>Hasta<input className={field} type="date" value={filters.to} onChange={e=>change('to',e.target.value)}/></label><label>Estado SAT registrado<select className={field} value={filters.status} onChange={e=>change('status',e.target.value)}><option value="not_cancelled">Sin cancelados (incluye sin verificar)</option><option value="all">Todos, incluidos cancelados</option><option value="active">Vigente registrado</option><option value="cancelled">Cancelado registrado</option><option value="unknown">Sin estado reconocido</option></select></label><label>Método<select className={field} value={filters.method} onChange={e=>change('method',e.target.value)}><option value="all">PUE y PPD</option><option value="PUE">PUE · Una exhibición</option><option value="PPD">PPD · Parcialidades o diferido</option></select></label><label>Moneda<select className={field} value={filters.currency} onChange={e=>change('currency',e.target.value)}><option value="all">Todas (sin convertir)</option>{currencies.map(c=><option key={c}>{c}</option>)}</select></label><button className={field} onClick={()=>{setFilters(()=>({...defaultIssuedFilters}));setOnlyFindings(false);setPage(0);setExpanded('');}}>Restablecer</button></div>
  </Panel>
  {invalid&&<p role="alert" className="text-red-800">La fecha inicial debe ser anterior o igual a la final.</p>}
  <section className={`portfolio-metrics issued-metrics ${received?'issued-metrics--3':'issued-metrics--4'}`} aria-label="Indicadores de los filtros actuales"><article><div><span>{received?'Comprobantes no cancelados':'Facturas no canceladas'}</span><Receipt size={18}/></div><strong>{summary.invoices+(received?summary.credits:0)}</strong><small>{received?'Facturas y notas según los filtros':'CFDI de ingreso en esta selección'}</small></article><article><div><span>{received&&filters.type==='E'?'Importe de notas':'Importe facturado'}</span><Wallet size={18}/></div>{summary.totals.length?summary.totals.map(([currency,t])=><strong key={currency}>{issuedMoney(received&&filters.type==='E'?t.credits:t.invoices,currency)}</strong>):<strong>—</strong>}<small>No representa saldo {received?'por pagar':'por cobrar'}</small></article>{received?<article><div><span>Proveedores</span><Receipt size={18}/></div><strong>{servidor?.proveedores??new Set(filtered.filter(r=>issuedSatStatus(r.sat_status)!=='cancelled').map(r=>r.issuer_rfc)).size}</strong><small>En los comprobantes seleccionados · Notas: {summary.totals.map(([c,t])=>issuedMoney(t.credits,c)).join(' · ')||'Sin importes'}</small></article>:<><article><div><span>Notas de crédito no canceladas</span><FileMinus2 size={18}/></div><strong>{summary.credits}</strong><small>{summary.totals.map(([c,t])=>issuedMoney(t.credits,c)).join(' · ')||'Sin importes'} · No se restan de facturas aquí</small></article><article><div><span>Cancelados en la selección</span><Receipt size={18}/></div><strong>{summary.cancelled}</strong><small>Excluidos de los importes anteriores</small></article></>}</section>
  {(observed.length>0||onlyFindings)&&<section role="status" className="issued-findings space-y-2"><p><strong>{observed.length} comprobante(s) con observaciones de método/forma</strong> en los filtros actuales. Estas alertas no cambian el estado SAT ni confirman pagos.</p>{observed.some(r=>issuedPaymentFindings(r).some(f=>f.severity==='error'))&&<p className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900"><strong>Riesgo fiscal:</strong> hay comprobantes con posibles efectos de no deducción o acreditamiento y multas potenciales. Abre «Revisión fiscal» para ver el fundamento y la acción sugerida; no es una sanción automática.</p>}{observed.length===1&&<div><p><strong>{(received?observed[0].issuer_name:observed[0].receiver_name)||'Sin nombre registrado'}</strong> · {invoiceDate(observed[0].issue_date)} · {issuedAmount(observed[0].total_amount,observed[0].currency)}</p>{issuedPaymentFindings(observed[0]).map(f=><p key={f.code}>{f.message}</p>)}</div>}<button className={field} aria-pressed={onlyFindings} onClick={()=>{setOnlyFindings(!onlyFindings);setPage(0);setExpanded(!onlyFindings&&observed.length===1?observed[0].id:'');}}>{onlyFindings?'Mostrar todos los comprobantes':observed.length===1?'Ver comprobante con observaciones':'Ver sólo comprobantes con observaciones'}</button><p className="text-xs">Los datos originales se conservan. La revisión compara el método y la forma registrados; no equivale a una validación fiscal completa.</p></section>}
  {summary.review>0&&<p role="alert" className="issued-review-note">{summary.review} comprobante(s) con moneda o precisión por revisar, excluidos de los importes agregados.</p>}
  <Panel>
   <PanelHeader
    title={filters.type==='E'?'Notas de crédito':filters.type==='all'?'Comprobantes':'Listado de facturas'}
    description={`${servidor?servidor.total:filtered.length} resultado(s) · Totales y exportación usan estos mismos filtros`}
    actions={servidor?<div className="flex flex-wrap items-center gap-2"><button type="button" disabled={busy||invalid||servidor.exportando||!servidor.total} onClick={()=>servidor.exportar('csv')} className="font-label-xs px-3 py-1.5 rounded-lg bg-surface-container-high border border-outline-variant disabled:opacity-40">{servidor.exportando?'Exportando…':'Exportar CSV'}</button><button type="button" disabled={busy||invalid||servidor.exportando||!servidor.total} onClick={()=>servidor.exportar('xlsx')} className="font-label-xs px-3 py-1.5 rounded-lg bg-surface-container-high border border-outline-variant disabled:opacity-40">Exportar XLSX</button></div>:<ReporteExport disabled={busy||invalid||!filtered.length} filas={issuedExportRows(filtered,direction)} nombre={`${received?'recibidos':'emitidos'}-${entityRfc}-${filters.type}-${filters.from||'inicio'}-${filters.to||'corte'}`}/>}
   />
   <div className="overflow-auto"><table className="portfolio-table issued-table"><thead><tr><th>Concepto / factura / emisión</th><th>{received?'Proveedor':'Cliente'}</th><th>Total / moneda</th><th>Método</th><th>Estado SAT registrado</th><th>Sello SAT</th><th>Revisión</th></tr></thead><tbody>{filasPagina.map(r=>{const state=issuedSatStatus(r.sat_status),open=expanded===r.id,findings=issuedPaymentFindings(r);return <Fragment key={r.id}><tr><td><InvoiceIdentity id={r.id} uuid={r.uuid} series={r.series} folio={r.folio} date={r.issue_date}/></td><td><strong>{(received?r.issuer_name:r.receiver_name)||'Sin nombre registrado'}</strong><small>{received?r.issuer_rfc:r.receiver_rfc}</small></td><td className="portfolio-amount">{issuedAmount(r.total_amount,r.currency)}</td><td><span className="portfolio-pill">{r.payment_method||'Sin método'}</span><small>Forma: {r.payment_form||'Sin registro'}</small>{!!findings.length&&<button className="portfolio-link" onClick={()=>setExpanded(r.id)} aria-label={'Revisar método y forma de '+r.uuid}>{findings.some(f=>f.severity==='error')?'Inconsistencia':'Revisar'} · {findings.length}</button>}</td><td><span className={'portfolio-pill '+(state==='active'?'settled':state==='cancelled'?'overdue':'review')}>{state==='active'?'Vigente registrado':state==='cancelled'?'Cancelado registrado':'Sin verificar'}</span></td><td><span className={'portfolio-pill '+(r.sello_sat_status==='invalido'?'overdue':r.sello_sat_status==='valido'?'settled':'review')}>{sealLabels[r.sello_sat_status??'no_revisado']??r.sello_sat_status}</span></td><td><button aria-expanded={open} aria-controls={`invoice-detail-${r.id}`} className={field} onClick={()=>setExpanded(open?'':r.id)}>Revisión fiscal <ChevronDown size={14}/></button>{received&&r.cfdi_type==='I'&&state!=='cancelled'&&<Link className="portfolio-link" to={'/gastos?cfdi='+encodeURIComponent(r.uuid)}>Clasificar gasto</Link>}</td></tr>{open&&<tr id={`invoice-detail-${r.id}`} className="issued-detail-row"><td colSpan={7}><div className="issued-detail-grid"><div><h3>Identificación</h3><p>UUID: {r.uuid}</p><p>Emisor: {r.issuer_rfc} · {r.issuer_name}</p><p>Receptor: {r.receiver_rfc} · {r.receiver_name}</p><p>Fecha de emisión: {r.issue_date}</p></div><div><h3>Desglose del comprobante</h3><p>Subtotal: {issuedAmount(r.subtotal_amount,r.currency)}</p><p>IVA: {issuedAmount(r.iva_amount,r.currency)}</p><p>Retención ISR: {r.ret_isr===null?'No registrada':issuedAmount(r.ret_isr,r.currency)}</p><p>Retención IVA: {r.ret_iva===null?'No registrada':issuedAmount(r.ret_iva,r.currency)}</p><p>Total: {issuedAmount(r.total_amount,r.currency)}</p></div><div><h3>Estado y revisión</h3>{findings.map(f=><p key={f.code} className={f.severity==='error'?'text-red-800':'text-amber-800'}><strong>{f.severity==='error'?'Inconsistencia':'Revisión requerida'}:</strong> {f.message}</p>)}{!findings.length&&<p>Sin observaciones en la revisión local de método y forma. No equivale a validación fiscal completa.</p>}<p>Valor SAT almacenado: {r.sat_status||'Sin registro'}</p><p>Sello SAT: {sealLabels[r.sello_sat_status??'no_revisado']??r.sello_sat_status}</p><p>{r.sello_sat_reason||'Sin observación de sello registrada.'}</p><p>Método: {r.payment_method||'Sin registro'} · Forma: {r.payment_form||'Sin registro'}</p></div></div></td></tr>}</Fragment>;})}</tbody></table></div>
   {!filtered.length&&<div className="portfolio-empty"><Receipt size={28}/><h2>{(servidor?servidor.total:rows.length)?'Sin facturas para estos filtros':(received?'Sin comprobantes recibidos importados':'Sin comprobantes emitidos importados')}</h2><p>{(servidor?servidor.total:rows.length)?'Revisa las fechas, el tipo de documento o incluye los cancelados.':`Se muestran sólo CFDI importados con el RFC de esta empresa como ${received?'receptor':'emisor'}.`}</p></div>}
   <PanelFooter><span className="font-label-xs text-on-surface-variant">Página {current+1} de {lastPage+1} · Hasta 25 filas por página · Exportación completa</span><div className="flex gap-2"><button className={field} disabled={!current} onClick={()=>setPage(current-1)}>Anterior</button><button className={field} disabled={current>=lastPage} onClick={()=>setPage(current+1)}>Siguiente</button></div></PanelFooter>
  </Panel>
  <aside className="report-notice"><Info size={18}/><div><strong>Consulta documental</strong><p>PUE y PPD son datos de la factura; no confirman un pago. Los saldos se consultan en {received?'Cuentas por pagar':'Clientes y cartera'}. Los estados SAT son los almacenados; la revisión del sello es técnica.</p></div></aside>
 </InvoiceSummaryScope>;
}

