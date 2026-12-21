// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
import {InvoiceSummaryScope,InvoiceIdentity} from './facturas/InvoiceIdentity';
import {useEffect,useState} from 'react';
import {Search, UploadCloud, RefreshCw, FileText, FileSpreadsheet, ArrowUpRight, ShieldAlert, ArrowDownLeft, ArrowUpRight as Outgoing, Info, Unlink} from 'lucide-react';
import type {BankAccount,BankTransaction,FiscalPeriod,ReconciliationMatch} from '../types/kontia';
import {useAuth} from '../contexts/AuthContext';
import {filterReconciliation,reconciliationRisk,reconciliationBankBalance,type ReconciliationFilter} from '../services/reconciliationView';
interface Props {
 bankAccount:BankAccount;fiscalPeriod:FiscalPeriod;transactions:BankTransaction[];matches:Record<string,ReconciliationMatch>;isProcessing:boolean;
 onRunEngine:()=>void;onOpenMatchDetail:(tx:BankTransaction)=>void;onQuickApprove:(tx:BankTransaction,match:ReconciliationMatch)=>void;
 onOpenImporter:()=>void;onOpenContpaqiExport:()=>void;onOpenReconciliationAct:()=>void;
 /** Saldo de libros al corte, si existe una sesión de conciliación. */
 ledgerBalance?:number|null;
 /** Solicitud externa para cambiar la pestaña (desde las tarjetas KPI). */
 filterRequest?:{filter:ReconciliationFilter;nonce:number};
 /** true cuando la cuenta bancaria no tiene correspondencia contable activa válida. */
 correspondenciaBloqueada?:boolean;
 /** Explicación del bloqueo para tooltip y mensaje inline. */
 motivoBloqueo?:string;
}
const labels:Record<ReconciliationFilter,string>={pending:'Por revisar',all:'Todos',high:'Alta coincidencia',exceptions:'Otras propuestas',unmatched:'Sin propuesta',transit:'En tránsito',risk:'Alertas fiscales',reconciled:'Conciliados'};
const strategies:Record<string,string>={exact_1_1:'Coincidencia exacta',fuzzy:'Coincidencia aproximada',fx_tolerance:'Tolerancia cambiaria',n_m_global:'Pago global',n_m_partial:'Parcialidad',compositional:'Comisión bancaria'};
export function ReconciliationWorkbench(p:Props){
 const {activeRole}=useAuth();const canOperate=['owner','admin','accountant','treasury'].includes(activeRole??'');
 const [tab,setTab]=useState<ReconciliationFilter>(p.filterRequest?.filter??'pending'),[search,setSearch]=useState(''),[type,setType]=useState('all'),[page,setPage]=useState(0),[pending,setPending]=useState(false),[error,setError]=useState('');
 useEffect(()=>{if(p.filterRequest){setTab(p.filterRequest.filter);setPage(0);}},[p.filterRequest?.nonce]);
 const bank=reconciliationBankBalance(p.bankAccount,p.transactions);
 const money=(n:number|null|undefined)=>typeof n==='number'&&Number.isFinite(n)?n.toLocaleString('es-MX',{style:'currency',currency:p.bankAccount.currency}):'—';
 const rows=filterReconciliation(p.transactions,p.matches,tab,search,type),lastPage=Math.max(0,Math.ceil(rows.length/25)-1),current=Math.min(page,lastPage),visible=rows.slice(current*25,current*25+25);
 const counts=Object.fromEntries(Object.keys(labels).map(k=>[k,filterReconciliation(p.transactions,p.matches,k as ReconciliationFilter,'').length]));
 const locked=p.fiscalPeriod.status!=='open'||!p.fiscalPeriod.id;
 const sinVinculo=Boolean(p.correspondenciaBloqueada);
 async function approve(tx:BankTransaction,match:ReconciliationMatch){setPending(true);setError('');try{await p.onQuickApprove(tx,match);}catch(e){setError((e as Error).message);}finally{setPending(false);}}
 return <InvoiceSummaryScope entity={p.bankAccount.legal_entity_id} ids={visible.flatMap(tx=>(p.matches[tx.id]?.cfdi_links??[]).map(l=>l.cfdi?.id))}><div className="reconciliation-workbench space-y-5">
 <section className="recon-account-strip recon-equation">
  <div><span>SALDO BANCO</span><strong>{money(bank.amount)}</strong><small>{bank.source}</small></div>
  {typeof p.ledgerBalance==='number' ? (
    <>
      <div><span>SALDO EN LIBROS</span><strong>{money(p.ledgerBalance)}</strong><small>Pólizas al corte</small></div>
      <div><span>DIFERENCIA</span><strong className={Math.abs((bank.amount??0)-p.ledgerBalance)>0.005?'text-rose-800':'text-emerald-800'}>{money((bank.amount??0)-p.ledgerBalance)}</strong><small>Banco − libros</small></div>
    </>
  ) : (
    <div className="recon-difference"><Info size={18}/><div><strong>Saldo de libros pendiente</strong><p>No hay una sesión de conciliación cerrada para este período; la diferencia se calculará al generarla.</p></div></div>
  )}
 </section>
 <section className="recon-actions"><div><h2>Revisa las propuestas de conciliación</h2><p>Compara el movimiento con su evidencia antes de aprobar.</p>{locked&&<p className="text-amber-800">Periodo sin apertura válida: las acciones de conciliación están deshabilitadas.</p>}{sinVinculo&&<p className="mt-1 inline-flex items-center gap-1.5 font-medium text-rose-800"><Unlink size={14} aria-hidden="true"/>{p.motivoBloqueo??'Sin correspondencia bancaria-contable activa: conciliación automática y aprobación deshabilitadas.'}</p>}</div><div className="recon-action-buttons"><button className="recon-secondary" onClick={p.onOpenImporter} disabled={!canOperate||p.isProcessing||pending}><UploadCloud size={15}/> Importar extracto</button><button className="portfolio-primary" disabled={!canOperate||locked||sinVinculo||p.isProcessing||pending||!p.transactions.length} title={sinVinculo?p.motivoBloqueo:undefined} onClick={p.onRunEngine}><RefreshCw size={15} className={p.isProcessing?'animate-spin':''}/>{p.isProcessing?'Analizando…':'Buscar coincidencias'}</button></div></section>
 <section className="portfolio-panel"><div className="recon-tabs" aria-label="Filtrar conciliaciones">{Object.entries(labels).map(([key,label])=><button key={key} aria-pressed={tab===key} className={tab===key?'is-selected':''} onClick={()=>{setTab(key as ReconciliationFilter);setPage(0);}}>{label}<span>{counts[key]}</span></button>)}</div>
 <div className="portfolio-toolbar"><label className="portfolio-search"><Search size={17}/><input aria-label="Buscar movimiento o comprobante" placeholder="Descripción, monto, SPEI, RFC o UUID…" value={search} onChange={e=>{setSearch(e.target.value);setPage(0);}}/></label><select aria-label="Tipo de movimiento" className="recon-secondary" value={type} onChange={e=>{setType(e.target.value);setPage(0);}}><option value="all">Entradas y salidas</option><option value="credit">Sólo entradas</option><option value="debit">Sólo salidas</option></select></div>
 {error&&<p role="alert" className="p-4 text-red-800">{error}</p>}
  <div className="overflow-auto"><table className="recon-table"><thead><tr><th>Movimiento bancario</th><th>Propuesta y evidencia</th><th>Revisión</th></tr></thead><tbody>{visible.map(tx=>{const m=p.matches[tx.id],risk=reconciliationRisk(m),done=tx.status==='reconciled';return <tr key={tx.id}><td><div className="recon-tx-heading"><span className={'recon-direction '+tx.transaction_type}>{tx.transaction_type==='credit'?<ArrowDownLeft size={17}/>:<Outgoing size={17}/>}</span><div><strong>{tx.description}</strong><small>{tx.transaction_date} · {tx.transaction_type==='credit'?'Entrada':'Salida'}</small></div></div><div className="recon-tx-bottom"><strong>{money(Math.abs(tx.amount))}</strong><small>Ref. {tx.extracted_spei_reference||tx.reference||'Sin referencia'}</small></div><small>Saldo posterior: {money(tx.balance_after)}</small></td><td>{m?<><div className="recon-badges"><span className="portfolio-pill">{strategies[m.strategy]??m.strategy}</span><span className="recon-score">{m.confidence_score}% coincidencia</span>{risk&&<span className="portfolio-pill review"><ShieldAlert size={12}/> Revisar evidencia fiscal</span>}</div><p className="recon-explanation">{m.explanation}</p><small>{m.cfdi_links.length} comprobante(s) relacionado(s)</small>{m.cfdi_links.slice(0,2).map(l=><InvoiceIdentity key={l.id??l.cfdi?.uuid} id={l.cfdi?.id} uuid={l.cfdi?.uuid} date={l.cfdi?.issue_date} party={tx.transaction_type==='debit'?'issuer':'receiver'} partyName={tx.transaction_type==='debit'?l.cfdi?.issuer_name:l.cfdi?.receiver_name}/>)}</>:<div className="recon-no-match"><strong>{done?'Movimiento conciliado':'Sin propuesta automática'}</strong><p>{done?'Abre el detalle para consultar la evidencia registrada.':'Abre el detalle para revisar o asignar evidencia manualmente.'}</p></div>}</td><td><span className={'portfolio-pill '+(done?'settled':tx.status==='in_transit'?'open':'review')}>{done?'Conciliado':tx.status==='in_transit'?'En tránsito':'Pendiente'}</span><div className="recon-row-actions"><button className="recon-secondary" aria-label={'Revisar movimiento '+tx.description} onClick={()=>p.onOpenMatchDetail(tx)}>Ver detalle <ArrowUpRight size={14}/></button>{m&&!done&&canOperate&&<button className="portfolio-primary" disabled={locked||sinVinculo||risk||pending||p.isProcessing} title={sinVinculo?p.motivoBloqueo:risk?'Revisa las alertas desde el detalle antes de aprobar':undefined} onClick={()=>void approve(tx,m)}>Aprobar</button>}</div></td></tr>;})}</tbody></table></div>
 {!rows.length&&<div className="portfolio-empty"><Search size={28}/><h2>{p.transactions.length?'No hay movimientos en esta vista':'Sin movimientos en este periodo'}</h2><p>{p.transactions.length?'Prueba otro filtro o busca por referencia.':'Selecciona otra cuenta o importa su extracto bancario.'}</p></div>}
 <footer className="portfolio-pagination"><span>{rows.length} movimientos · Página {current+1} de {lastPage+1}</span><div><button className="recon-secondary" disabled={!current} onClick={()=>setPage(current-1)}>Anterior</button><button className="recon-secondary" disabled={current>=lastPage} onClick={()=>setPage(current+1)}>Siguiente</button></div></footer></section>
 <footer className="recon-export-footer"><span>Los filtros sólo afectan la vista. El acta usa la cuenta y periodo seleccionados; la exportación contiene pólizas de la entidad en ese periodo.</span><div><button className="recon-secondary" onClick={p.onOpenReconciliationAct}><FileText size={15}/> Revisar acta</button><button className="recon-secondary" onClick={p.onOpenContpaqiExport}><FileSpreadsheet size={15}/> Exportar pólizas del periodo</button></div></footer>
 </div></InvoiceSummaryScope>;
}
