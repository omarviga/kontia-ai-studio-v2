// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
import type {BankTransaction,ReconciliationMatch,BankAccount,FiscalPeriod} from '../types/kontia';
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
 if(typeof account.current_balance==='number'&&Number.isFinite(account.current_balance))return {amount:account.current_balance,source:'Saldo registrado de la cuenta; sin corte verificado'};
 const rows=transactions.filter(t=>typeof t.balance_after==='number'&&Number.isFinite(t.balance_after)).sort((a,b)=>b.transaction_date.localeCompare(a.transaction_date));
 if(!rows.length)return {amount:null,source:'Sin saldo bancario disponible'};
 const latest=rows.filter(t=>t.transaction_date===rows[0].transaction_date);
 if(new Set(latest.map(t=>t.balance_after)).size>1)return {amount:null,source:'Varios saldos en la última fecha; revisar orden del extracto'};
 return {amount:rows[0].balance_after,source:`Saldo del extracto al ${rows[0].transaction_date}`};
}
