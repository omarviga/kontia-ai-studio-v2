// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/** UI screening only. The transactional RPC remains authoritative. */
export function pueCents(value:string|number):bigint|null{
 const text=String(value);if(!/^\d+(?:\.\d{1,2}0*)?$/.test(text))return null;
 const [whole,fraction='']=text.split('.');const amount=BigInt(whole)*100n+BigInt((fraction+'00').slice(0,2));
 return amount>0n&&amount<=9007199254740991n?amount:null;
}
export function pueBankMatches(invoice:{total_amount:string|number;issue_date:string},bank:{amount:string|number;transaction_date:string}):boolean{
 const total=pueCents(invoice.total_amount),amount=pueCents(bank.amount);
 return total!==null&&total===amount&&bank.transaction_date>=invoice.issue_date.slice(0,10);
}
export function pueInvoiceAvailable(invoice:{id:string;total_amount:string|number;sat_status:string},portfolio:ReadonlyMap<string,{applied_cents:string|number;precision_supported:boolean}>):boolean{
 const balance=portfolio.get(invoice.id);
 return !!balance&&balance.precision_supported&&/^0(?:\.0+)?$/.test(String(balance.applied_cents))&&pueCents(invoice.total_amount)!==null&&!/cancel/i.test(invoice.sat_status);
}
