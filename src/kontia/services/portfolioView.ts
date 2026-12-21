export interface PortfolioInvoice {id:string;uuid:string;rfc:string;name:string;date:string;due_date:string;total_cents:number;applied_cents:number;currency:string;precision_supported:boolean}
export interface PortfolioCustomer {id:string;rfc:string;legal_name:string;payment_terms_days:number;contact_email:string|null}
export type PortfolioStatus='all'|'open'|'overdue'|'settled'|'review';
export function invoiceBalance(f:PortfolioInvoice):bigint|null {
 if(f.currency!=='MXN'||!f.precision_supported||!Number.isSafeInteger(Number(f.total_cents))||!Number.isSafeInteger(Number(f.applied_cents)))return null;
 return BigInt(f.total_cents)-BigInt(f.applied_cents);
}
export function daysOverdue(f:PortfolioInvoice,today:string){return Math.max(0,Math.floor((Date.parse(today+'T00:00:00Z')-Date.parse(f.due_date.slice(0,10)+'T00:00:00Z'))/86400000));}
export function invoiceStatus(f:PortfolioInvoice,today:string):Exclude<PortfolioStatus,'all'> {const b=invoiceBalance(f);return b===null||b<0n?'review':b===0n?'settled':f.due_date<today?'overdue':'open';}
export function portfolioMoney(c:bigint){const negative=c<0n;const abs=negative?-c:c;return `${negative?'-':''}$${(abs/100n).toLocaleString('es-MX')}.${(abs%100n).toString().padStart(2,'0')}`;}
export function buildPortfolio(invoices:PortfolioInvoice[],customers:PortfolioCustomer[],today:string){
 const groups=new Map<string,{rfc:string;name:string;customer?:PortfolioCustomer;invoices:PortfolioInvoice[];balance:bigint;overdue:bigint;review:number}>();
 for(const c of customers)groups.set(c.rfc,{rfc:c.rfc,name:c.legal_name,customer:c,invoices:[],balance:0n,overdue:0n,review:0});
 for(const f of invoices){let group=groups.get(f.rfc);if(!group){group={rfc:f.rfc,name:f.name||f.rfc,invoices:[],balance:0n,overdue:0n,review:0};groups.set(f.rfc,group);}group.invoices.push(f);const b=invoiceBalance(f);if(b===null||b<0n)group.review++;else{group.balance+=b;if(f.due_date<today)group.overdue+=b;}}
 return [...groups.values()].sort((a,b)=>a.overdue===b.overdue?a.name.localeCompare(b.name,'es'):a.overdue>b.overdue?-1:1);
}
