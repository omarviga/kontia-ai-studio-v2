// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
import type {BankTransaction,ReconciliationMatch,BankAccount,FiscalPeriod} from '../types/kontia';
import { resolverSaldoUnicoCuenta } from './bankOverviewService';
export type ReconciliationFilter='pending'|'all'|'high'|'exceptions'|'unmatched'|'transit'|'risk'|'reconciled';
export function scopeReconciliation(transactions:BankTransaction[],account:BankAccount,period:FiscalPeriod){return transactions.filter(t=>t.organization_id===account.organization_id&&t.legal_entity_id===account.legal_entity_id&&t.bank_account_id===account.id&&t.transaction_date.slice(0,7)===`${period.fiscal_year}-${String(period.month).padStart(2,'0')}`);}
export function reconciliationRisk(match?:ReconciliationMatch){return Boolean(match?.cfdi_links?.some(l=>l.cfdi?.is_69b_risk||l.cfdi?.rep_status==='pending'));}
export function filterReconciliation(transactions:BankTransaction[],matches:Record<string,ReconciliationMatch>,filter:ReconciliationFilter,search:string,type='all'){
 const normalize=(s:string)=>s.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();const q=normalize(search.trim());
 return transactions.filter(t=>{const m=matches[t.id],score=m?.confidence_score??0,done=t.status==='reconciled',risk=reconciliationRisk(m);
 if(type!=='all'&&t.transaction_type!==type)return false;
 if(filter==='pending'&&done||filter==='reconciled'&&!done||filter==='transit'&&t.status!=='in_transit'||filter==='risk'&&!risk||filter==='unmatched'&&(m||done)||filter==='high'&&(!m||score<85||done)||filter==='exceptions'&&(!m||score>=85||done))return false;
 return !q||normalize([t.description,t.reference,t.extracted_spei_reference,String(t.amount),m?.explanation,...(m?.cfdi_links??[]).flatMap(l=>[l.cfdi?.uuid,l.cfdi?.issuer_rfc,l.cfdi?.receiver_rfc])].filter(Boolean).join(' ')).includes(q);
 }).sort((a,b)=>b.transaction_date.localeCompare(a.transaction_date)||a.id.localeCompare(b.id));
}
export function reconciliationBankBalance(account:BankAccount,transactions:BankTransaction[]){
 const res=resolverSaldoUnicoCuenta(account,transactions);
 if(res.fuente==='current_balance'){
  if(res.saldoReportado!==0)return {amount:res.saldo,source:'Saldo registrado de la cuenta'};
  return {amount:0,source:'Sin saldo bancario registrado'};
 }
 if(res.fuente==='balance_after'){
  return {amount:res.saldo,source:`Último balance_after del extracto${res.fechaCorte?` (${res.fechaCorte})`:''}`};
 }
 return {amount:res.saldo,source:'Flujo neto de movimientos (sin saldo inicial en extracto)'};
}
