// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
import {SalesReceiptDialog} from './tesoreria/SalesReceiptWorkspace';
import {ManualCandidateSearchStatus} from './ManualCandidateSearchStatus';
import {requestDeadline} from '../services/requestDeadline';
import {InvoiceSummaryScope,InvoiceIdentity} from './facturas/InvoiceIdentity';
import { money as fmtMoney } from '@/kontia/lib/format';
import {CollectionBankDrawer} from './tesoreria/CollectionBankDrawer';
import {loadCollectionBankEvidence,type CollectionBankEvidence} from '../services/collectionBankReconciliation';
import React, { useState,useEffect,useRef } from 'react';
import {
  BankTransaction,
  ReconciliationMatch,
  ChartOfAccount,
  FiscalPeriod,
  AccountingDimension
} from '../types/kontia';
import {
  buscarCandidatos,
  crearMatchManual,
  type CandidatoCfdi,
} from '@/kontia/services/manualMatch';
import {
  X,
  CheckCircle2,
  AlertTriangle,
  ShieldAlert,
  ArrowRight,
  BookOpen,
  Calendar,
  Layers,
  FileCheck2,
  Unlink,
  Search,
  Hand
} from 'lucide-react';

interface Props {
  isOpen: boolean;
  approvalBusy?:boolean;
  onClose: () => void;
  transaction: BankTransaction | null;
  match: ReconciliationMatch | null;
  accounts: ChartOfAccount[];
  dimensions: AccountingDimension[];
  fiscalPeriod: FiscalPeriod;
  onApproveMatch: (tx: BankTransaction, match: ReconciliationMatch) => void;
  onUnlinkMatch: (tx: BankTransaction) => void;
  onMarkInTransit: (tx: BankTransaction) => void;
  onOpenJournalEditor: (tx: BankTransaction, match: ReconciliationMatch) => void;
  /** Contexto necesario para la conciliación manual. */
  organizationId?: string;
  legalEntityId?: string;
  /** Se llama tras crear un match manual para que la página refresque. */
  onManualMatchCreated?: () => void;
}

export const MatchDetailDrawer: React.FC<Props> = ({
  isOpen,
  onClose,
  transaction,
  match,
  accounts,
  fiscalPeriod,
  onApproveMatch,
  approvalBusy=false,
  onUnlinkMatch,
  onMarkInTransit,
  onOpenJournalEditor,
  organizationId,
  legalEntityId,
  onManualMatchCreated
}) => {
  // Hooks ANTES del early return: las reglas de hooks exigen orden estable.
  const [candidatos, setCandidatos] = useState<CandidatoCfdi[]>([]);
  const [buscando, setBuscando] = useState(false);
  const [busquedaRealizada,setBusquedaRealizada]=useState(false);
  const searchRequest=useRef<{generation:number;controller?:AbortController}>({generation:0});
  useEffect(()=>{searchRequest.current.controller?.abort();searchRequest.current.generation++;setCandidatos([]);setBuscando(false);setBusquedaRealizada(false);setErrorManual(null);setAvisoManual(null);setSeleccion(null);setMontoTolerancia('');return()=>{searchRequest.current.controller?.abort();searchRequest.current.generation++;};},[transaction?.id,organizationId,legalEntityId,isOpen]);
  const [seleccion, setSeleccion] = useState<string | null>(null);
  const [creandoManual, setCreandoManual] = useState(false);
  const [errorManual, setErrorManual] = useState<string | null>(null);
  const [avisoManual, setAvisoManual] = useState<string | null>(null);
  const [montoTolerancia, setMontoTolerancia] = useState('');

  const [collectionLookup,setCollectionLookup]=useState<{key:string;loading:boolean;error?:string;evidence?:CollectionBankEvidence|null}>({key:'',loading:true});
  const [lookupRevision,setLookupRevision]=useState(0);
  const [receiptOpen,setReceiptOpen]=useState(false);
  useEffect(()=>setReceiptOpen(false),[transaction?.id,organizationId,legalEntityId,isOpen]);
  const collectionKey=`${organizationId}:${legalEntityId}:${transaction?.id}:${isOpen}`;
  useEffect(()=>{if(!isOpen||!transaction||!organizationId||!legalEntityId)return;const controller=new AbortController();let live=true;setCollectionLookup({key:collectionKey,loading:true});void loadCollectionBankEvidence(organizationId,legalEntityId,transaction.id,controller.signal).then(evidence=>{if(live)setCollectionLookup({key:collectionKey,loading:false,evidence});}).catch(e=>{if(live)setCollectionLookup({key:collectionKey,loading:false,error:(e as Error).message});});return()=>{live=false;controller.abort();};},[collectionKey,lookupRevision]);
  if (!isOpen || !transaction) return null;
  if(receiptOpen&&organizationId&&legalEntityId)return <SalesReceiptDialog org={organizationId} entity={legalEntityId} bankId={transaction.id} onClose={()=>{setReceiptOpen(false);setLookupRevision(n=>n+1);onManualMatchCreated?.();}}/>;
  if(organizationId&&legalEntityId&&(collectionLookup.key!==collectionKey||collectionLookup.loading||collectionLookup.error||collectionLookup.evidence))return <CollectionBankDrawer key={collectionKey} org={organizationId} entity={legalEntityId} bank={transaction.id} description={transaction.description} amount={transaction.amount} evidence={collectionLookup.key===collectionKey?collectionLookup.evidence:undefined} error={collectionLookup.key===collectionKey?collectionLookup.error:undefined} loading={collectionLookup.key!==collectionKey||collectionLookup.loading} periodOpen={['open','reopened'].includes(fiscalPeriod.status)} onRetry={()=>setLookupRevision(n=>n+1)} onClose={onClose} onReconciled={onManualMatchCreated}/>;


  const puedeManual = Boolean(organizationId && legalEntityId);

  const buscar = async () => {
    if (!legalEntityId || !transaction) return;
    searchRequest.current.controller?.abort();
    const generation=++searchRequest.current.generation;const controller=new AbortController();searchRequest.current.controller=controller;
    setBuscando(true);setBusquedaRealizada(false);setCandidatos([]);setErrorManual(null);setAvisoManual(null);setSeleccion(null);
    try {
      const result=await requestDeadline(signal=>buscarCandidatos({legalEntityId,transactionId:String(transaction.id),signal}),{timeoutMs:20000,signal:controller.signal,timeoutMessage:'La búsqueda no respondió en 20 segundos. Pulsa Buscar candidatos para reintentar.'});
      if(generation!==searchRequest.current.generation)return;
      setCandidatos(result);setBusquedaRealizada(true);
    } catch(e){if(generation===searchRequest.current.generation)setErrorManual((e as Error).message);}
    finally{if(generation===searchRequest.current.generation)setBuscando(false);}
  };

  const conciliar = async () => {
    if (!puedeManual || !seleccion || !transaction) return;
    setCreandoManual(true);
    setErrorManual(null);
    setAvisoManual(null);
    try {
      const res = await crearMatchManual({
        organizationId: String(organizationId),
        legalEntityId: String(legalEntityId),
        transactionId: String(transaction.id),
        cfdiIds: [seleccion],
        explicacion: montoTolerancia.trim() || undefined,
      });
      setAvisoManual(
        `Conciliación manual registrada por $${fmtMoney(res.importe_asignado)}${
          res.poliza_creada ? ' · póliza draft creada' : ' · sin póliza'
        }.`
      );
      setCandidatos([]);
      setSeleccion(null);
      onManualMatchCreated?.();
    } catch (e) {
      setErrorManual((e as Error).message);
    } finally {
      setCreandoManual(false);
    }
  };

  const score = match?.confidence_score || 0;
  const isHighConfidence = score >= 85;
  const isModerate = score >= 60 && score < 85;
  const is69bRisk = match?.cfdi_links?.some(l => l.cfdi?.is_69b_risk) || false;
  const hasPendingRep = match?.cfdi_links?.some(l => l.cfdi?.rep_status === 'pending') || false;

  const getStrategyLabel = (strat: string) => {
    switch (strat) {
      case 'exact_1_1': return 'Exacto 1:1';
      case 'fuzzy': return 'Fuzzy Semántico';
      case 'fx_tolerance': return 'Tolerancia TC DOF';
      case 'n_m_global': return 'N:M Pago Global';
      case 'n_m_partial': return 'N:M Parcialidad PPD';
      case 'contextual': return 'Contextual Histórico';
      case 'compositional': return 'Composición Bancaria';
      default: return strat;
    }
  };

  return (
    <InvoiceSummaryScope organization={organizationId} entity={legalEntityId} ids={[...(match?.cfdi_links??[]).map(l=>l.cfdi?.id),...candidatos.map(c=>c.cfdi_document_id)]}>
      {/* Backdrop */}
      <div 
        onClick={onClose} 
        className="fixed inset-0 z-[120] bg-slate-900/50 backdrop-blur-xs transition-opacity" 
      />

      {/* Drawer Panel */}
      <div className="fixed right-0 top-0 h-full w-full max-w-2xl bg-white z-[121] shadow-2xl flex flex-col border-l border-slate-200">
        
        {/* Header */}
        <div className="h-16 px-6 border-b border-slate-200 flex items-center justify-between bg-slate-50 flex-shrink-0">
          <div className="flex items-center gap-3">
            <span className={`w-3 h-3 rounded-full ${
              is69bRisk ? 'bg-rose-600 animate-ping' : isHighConfidence ? 'bg-emerald-500' : 'bg-amber-500'
            }`} />
            <div>
              <h2 className="text-sm font-bold text-slate-900 font-display">
                Detalle del Razonamiento Contable KONTIA
              </h2>
              <p className="text-xs text-slate-500 font-mono-data">
                ID Movimiento: {transaction.id} · Ref: {transaction.extracted_spei_reference || 'N/A'}
              </p>
            </div>
          </div>
          <button 
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg hover:bg-slate-200 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Banner de Riesgo Fiscal Crítico 69-B */}
        {is69bRisk && (
          <div className="px-6 py-3 bg-rose-50 border-b border-rose-200 flex items-start gap-3 flex-shrink-0">
            <ShieldAlert className="w-5 h-5 text-rose-600 flex-shrink-0 mt-0.5" />
            <div className="text-xs text-rose-900">
              <strong className="font-bold text-rose-950 uppercase tracking-wide block">
                Alerta Crítica SAT Art. 69-B (Proveedor en Listado Definitivo de EFOS)
              </strong>
              <span>
                Este movimiento coincide con una factura de un contribuyente considerado inexistente por el SAT.
                Las deducciones e IVA acreditable quedan bloqueados legalmente para proteger tu empresa.
              </span>
            </div>
          </div>
        )}

        {/* Banner de Advertencia REP PPD */}
        {!is69bRisk && hasPendingRep && (
          <div className="px-6 py-2.5 bg-amber-50 border-b border-amber-200 flex items-start gap-3 flex-shrink-0">
            <AlertTriangle className="w-4 h-4 text-amber-600 flex-shrink-0 mt-0.5" />
            <div className="text-xs text-amber-900">
              <strong className="font-bold block">CFDI PPD con Complemento de Pago (REP) Vencido</strong>
              <span>
                La factura fue emitida con método PPD pero no cuenta con el comprobante de pago emitido por el proveedor.
              </span>
            </div>
          </div>
        )}

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          
          {/* Tarjeta del Movimiento Bancario */}
          <div className="p-4 bg-slate-50 rounded-xl border border-slate-200 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                Movimiento del Extracto Bancario
              </span>
              <span className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider ${
                transaction.transaction_type === 'credit' ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-200 text-slate-800'
              }`}>
                {transaction.transaction_type === 'credit' ? 'Abono (Depósito)' : 'Cargo (Retiro)'}
              </span>
            </div>

            <div className="flex items-baseline justify-between">
              <div>
                <p className="text-xs font-semibold text-slate-900 leading-tight">
                  {transaction.description}
                </p>
                <div className="flex items-center gap-3 text-xs text-slate-500 mt-1 font-mono-data">
                  <span>Fecha: {transaction.transaction_date}</span>
                  <span>·</span>
                  <span>SPEI: {transaction.extracted_spei_reference || 'S/N'}</span>
                </div>
              </div>
              <div className="text-right">
                <p className={`text-lg font-bold font-mono-data ${
                  transaction.transaction_type === 'credit' ? 'text-emerald-700' : 'text-slate-950'
                }`}>
                  {transaction.transaction_type === 'credit' ? '+' : '-'}${fmtMoney(transaction.amount)}
                </p>
                <span className="text-[10px] text-slate-400 font-mono-data">
                  Saldo Post: ${fmtMoney(transaction.balance_after)}
                </span>
              </div>
            </div>
          </div>

          {/* Calificación y Scoring del Motor */}
          {match ? (
            <div className="space-y-4">
              <div className="p-4 bg-blue-50/50 rounded-xl border border-blue-100 space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <span className="text-[11px] font-bold uppercase tracking-wider text-blue-900">
                      Nivel de Confianza del Razonamiento
                    </span>
                    <div className="flex items-center gap-2 mt-0.5">
                      <span className="text-2xl font-bold font-mono-data text-blue-900">
                        {score}%
                      </span>
                      <span className="text-xs font-medium text-blue-700 px-2 py-0.5 bg-blue-100 rounded">
                        Estrategia: {getStrategyLabel(match.strategy)}
                      </span>
                    </div>
                  </div>
                  <div className="w-12 h-12 rounded-full border-4 border-blue-600 flex items-center justify-center font-bold text-xs text-blue-900 font-mono-data bg-white">
                    {score}
                  </div>
                </div>

                {/* Desglose ponderado de los 6 factores.
                    Se OCULTA en matches manuales: un humano no «puntúa» montos ni
                    fechas. Mostrar 30/30 · 25/25 · 15/15 para una decisión humana es
                    ruido que aparenta un razonamiento automático que no ocurrió. */}
                {match.strategy !== 'manual' && (
                  <div className="grid grid-cols-3 gap-2 pt-2 border-t border-blue-100 text-[11px]">
                    <div>
                      <span className="text-slate-500 block">Monto (30%)</span>
                    <strong className="text-slate-900 font-mono-data">{match.score_breakdown.amount} / 30</strong>
                  </div>
                  <div>
                    <span className="text-slate-500 block">RFC/Nombre (25%)</span>
                    <strong className="text-slate-900 font-mono-data">{match.score_breakdown.rfc} / 25</strong>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Fecha ±72h (15%)</span>
                    <strong className="text-slate-900 font-mono-data">{match.score_breakdown.date} / 15</strong>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Fiscal PUE/PPD (15%)</span>
                    <strong className="text-slate-900 font-mono-data">{match.score_breakdown.fiscal} / 15</strong>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Historial (10%)</span>
                    <strong className="text-slate-900 font-mono-data">{match.score_breakdown.history} / 10</strong>
                  </div>
                  <div>
                    <span className="text-slate-500 block">SAT 69-B (5%)</span>
                    <strong className="text-slate-900 font-mono-data">{match.score_breakdown.sat} / 5</strong>
                    </div>
                  </div>
                )}
              </div>

              {/* Explicación en lenguaje natural */}
              <div className="p-4 bg-slate-900 text-slate-100 rounded-xl space-y-2">
                <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-400 flex items-center gap-1.5">
                  <FileCheck2 className="w-3.5 h-3.5" />
                  Dictamen Explicable del Motor KONTIA
                </span>
                <p className="text-xs leading-relaxed text-slate-200">
                  {match.explanation}
                </p>
              </div>

              {/* CFDI Vinculados */}
              {match.cfdi_links.length > 0 && (
                <div className="space-y-2">
                  <h4 className="text-xs font-bold text-slate-900 uppercase tracking-wider flex items-center gap-1.5">
                    <Layers className="w-4 h-4 text-blue-600" />
                    Documentos CFDI 4.0 Asociados ({match.cfdi_links.length})
                  </h4>

                  <div className="space-y-2">
                    {match.cfdi_links.map(link => {
                      const c = link.cfdi;
                      if (!c) return null;
                      return (
                        <div key={link.id} className="p-3 bg-white rounded-lg border border-slate-200 space-y-2 text-xs">
                          <div className="flex items-center justify-between">
                            <span className="font-semibold text-slate-900">
                              {c.issuer_name || c.receiver_name}
                            </span>
                            <span className="font-mono-data font-bold text-slate-900">
                              ${fmtMoney(c.total_amount)} {c.currency}
                            </span>
                          </div>
                          <div className="flex items-center gap-2 text-[11px] text-slate-500 font-mono-data">
                            <InvoiceIdentity id={c.id} uuid={c.uuid} date={c.issue_date}/>
                            <span>·</span>
                            <span>Método: {c.payment_method}</span>
                            <span>·</span>
                            <span className={c.sat_status === 'vigente' ? 'text-emerald-600' : 'text-rose-600'}>
                              SAT: {c.sat_status.toUpperCase()}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="p-6 bg-slate-50 rounded-xl border border-dashed border-slate-300 text-center space-y-2">
              <p className="text-xs text-slate-600 font-medium">
                No se ha generado coincidencia automática para este movimiento.
              </p>
              <p className="text-[11px] text-slate-400">
                Puedes clasificarlo como partida en tránsito o asignarlo manualmente a una cuenta contable.
              </p>
            </div>
          )}

          {transaction.transaction_type==='credit'&&organizationId&&legalEntityId&&<section className="rounded-xl border border-teal-300 p-4 space-y-2"><h3 className="font-bold">Pago de cliente</h3><p>Registra el pago aplicado a facturas o vincula uno existente, conservando sus partidas.</p><button className="rounded-lg bg-teal-700 text-white px-4 py-2" onClick={()=>setReceiptOpen(true)}>Registrar o vincular pago</button></section>}
          {/* ------------------------------------------------ Conciliación manual */}
          {puedeManual && (
            <div className="mt-4 p-4 bg-violet-50/60 rounded-xl border border-violet-200 space-y-3">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-bold text-violet-900 uppercase tracking-wider flex items-center gap-1.5">
                  <Hand className="w-4 h-4" />
                  Conciliación manual
                </h4>
                <button
                  type="button"
                  onClick={() => void buscar()}
                  disabled={buscando}
                  className="flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-white bg-violet-600 hover:bg-violet-700 rounded-lg disabled:opacity-40"
                >
                  <Search className="w-3.5 h-3.5" />
                  {buscando ? 'Buscando…' : 'Buscar candidatos'}
                </button>
              </div>
              <p className="text-[11px] text-violet-900/70">
                Para cuando el motor no propone porque hay ambigüedad real. Aquí el humano
                decide y la decisión queda atribuida.
              </p>

              {errorManual && (
                <p className="text-[11px] text-red-700 bg-red-50 border border-red-200 rounded p-2">
                  {errorManual}
                </p>
              )}
              {avisoManual && (
                <p className="text-[11px] text-emerald-800 bg-emerald-50 border border-emerald-200 rounded p-2">
                  {avisoManual}
                </p>
              )}

              <ManualCandidateSearchStatus searched={busquedaRealizada} loading={buscando} error={!!errorManual} count={candidatos.length} amount={Math.abs(transaction.amount)}/>

              {candidatos.length > 0 && (
                <div className="space-y-2">
                  {candidatos.map((c) => (
                    <div
                      key={c.cfdi_document_id}
                      className={`flex items-start gap-2 p-2 rounded-lg border cursor-pointer text-xs ${
                        seleccion === c.cfdi_document_id
                          ? 'border-violet-500 bg-white'
                          : 'border-violet-200 bg-white/60 hover:bg-white'
                      }`}
                    >
                      <input
                        type="radio"
                        aria-label={'Seleccionar factura de '+c.issuer_name+' emitida '+c.issue_date.slice(0,10)}
                        name={`cand-${transaction.id}`}
                        className="mt-0.5"
                        checked={seleccion === c.cfdi_document_id}
                        onChange={() => setSeleccion(c.cfdi_document_id)}
                      />
                      <div className="flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <div className="font-mono-data text-[11px] text-slate-500">
                            <InvoiceIdentity id={c.cfdi_document_id} uuid={c.uuid} date={c.issue_date}/>
                          </div>
                          <div className="font-mono-data font-bold text-slate-900">
                            ${fmtMoney(c.total_amount)}
                          </div>
                        </div>
                        <div className="block text-slate-700 mt-0.5">
                          {c.issuer_name}
                          {c.diferencia > 0.01 ? ` · difiere $${c.diferencia.toFixed(2)}` : ''}
                        </div>
                        <div className="block text-[11px] text-slate-500">
                          {c.clave_prodserv ?? ''} · {(c.descripcion ?? '').slice(0, 60)}
                        </div>
                      </div>
                    </div>
                  ))}

                  <label className="flex flex-col gap-1">
                    <span className="text-[11px] font-medium text-violet-900">
                      Motivo de la elección (queda en la explicación)
                    </span>
                    <input
                      value={montoTolerancia}
                      onChange={(e) => setMontoTolerancia(e.target.value)}
                      placeholder="Ej. se elige la factura del bien, no el anticipo"
                      className="px-2 py-1.5 text-xs rounded-lg border border-violet-300 bg-white"
                    />
                  </label>
                  <button
                    type="button"
                    onClick={() => void conciliar()}
                    disabled={!seleccion || creandoManual}
                    className="w-full px-3 py-2 text-xs font-bold text-white bg-violet-600 hover:bg-violet-700 rounded-lg disabled:opacity-40"
                  >
                    {creandoManual ? 'Registrando…' : 'Conciliar con el CFDI elegido'}
                  </button>
                  <p className="text-[10px] text-violet-900/60">
                    Crea el match (estrategia «manual», confianza 100) y la póliza en draft.
                    No modifica el XML ni aprueba nada por sí solo.
                  </p>
                </div>
              )}
            </div>
          )}

        </div>

        {/* Footer Actions */}
        <div className="p-4 border-t border-slate-200 bg-slate-50 flex items-center justify-between gap-2 flex-shrink-0">
          <div className="flex items-center gap-2">
            {match && (
              <button
                type="button"
                onClick={() => onUnlinkMatch(transaction)}
                className="flex items-center gap-1 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-200 rounded-lg transition-colors"
                title="Desvincular candidato"
              >
                <Unlink className="w-3.5 h-3.5" />
                Desvincular
              </button>
            )}
            <button
              type="button"
              onClick={() => onMarkInTransit(transaction)}
              className="px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-200 rounded-lg transition-colors"
            >
              Partida en Tránsito
            </button>
          </div>

          <div className="flex items-center gap-2">
            {match && (
              <button
                type="button"
                onClick={() => onOpenJournalEditor(transaction, match)}
                className="flex items-center gap-1 px-3 py-2 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-lg border border-blue-200 transition-colors"
              >
                <BookOpen className="w-3.5 h-3.5" />
                Ver / Editar Póliza
              </button>
            )}
            {match && (
              <button
                type="button"
                disabled={is69bRisk||approvalBusy}
                onClick={() => onApproveMatch(transaction, match)}
                className="flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-50 disabled:cursor-not-allowed rounded-lg transition-colors shadow-sm"
              >
                <CheckCircle2 className="w-4 h-4" />
                {approvalBusy?'Confirmando…':match.status==='confirmed'?'Regenerar y contabilizar póliza':'Aprobar y Contabilizar'}
              </button>
            )}
          </div>
        </div>

      </div>
    </InvoiceSummaryScope>
  );
};
