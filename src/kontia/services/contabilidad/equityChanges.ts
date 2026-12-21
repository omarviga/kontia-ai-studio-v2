// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
export const EQUITY_COMPONENTS={contributed:'Capital contribuido',reserves:'Reservas',retained:'Resultados acumulados',oci:'Otros resultados integrales',other:'Otros componentes',pending:'Componente pendiente',result:'Resultado por transferir'};
export const EQUITY_MOVEMENTS={contribution:'Aportaciones',withdrawal:'Retiros o reducciones',dividend:'Dividendos',transfer:'Traspasos internos',closing_transfer:'Transferencia del resultado al cierre',prior_adjustment:'Ajustes de ejercicios anteriores',oci:'Otros resultados integrales',other:'Otros movimientos',pending:'Movimiento pendiente'};
type Component=keyof typeof EQUITY_COMPONENTS;type Movement=keyof typeof EQUITY_MOVEMENTS;
export type EquityPayload={version:string;from:string;to:string;entity:{id:string;organization_id:string;rfc:string;name:string};accounts:Array<{id:string;code:string;name:string;type:string}>;entries:Array<{id:string;date:string;kind:string|null;number:number;concept:string}>;lines:Array<{id:string;entry_id:string;account_id:string;debit:string;credit:string;concept:string|null;uuid_cfdi:string|null}>;account_rules:Array<{id:string;account_id:string;component:string;reason:string}>;movement_rules:Array<{id:string;line_id:string;movement:string;reason:string}>};
export type EquitySnapshot={id:string;fingerprint:string;created_at:string;payload:EquityPayload};
export type EquityVector=Record<Component,string>;
const components=Object.keys(EQUITY_COMPONENTS) as Component[];
const blank=()=>Object.fromEntries(components.map(k=>[k,0n])) as Record<Component,bigint>;
export function equityCents(value:string){if(!/^[0-9]+([.][0-9]{1,4})?$/.test(value))throw new Error('Importe contable inválido: '+value);const [w,f='']=value.split('.');if(/[^0]/.test(f.slice(2)))throw new Error('Partida con fracciones menores a centavos: '+value);return BigInt(w)*100n+BigInt(f.padEnd(2,'0').slice(0,2));}
export function equityMoney(value:bigint){const sign=value<0n?'-':'';const abs=value<0n?-value:value;return sign+(abs/100n).toString()+'.'+(abs%100n).toString().padStart(2,'0');}
export function equityDisplay(value:string){const negative=value.startsWith('-');const n=equityCents(negative?value.slice(1):value);return (negative?'-':'')+'$'+(n/100n).toLocaleString('es-MX')+'.'+(n%100n).toString().padStart(2,'0');}
function sum(v:Record<Component,bigint>){return components.reduce((a,c)=>a+v[c],0n);}
function serialized(v:Record<Component,bigint>):EquityVector{return Object.fromEntries(components.map(k=>[k,equityMoney(v[k])])) as EquityVector;}
function unique<T>(rows:T[],key:(r:T)=>string){const map=new Map<string,T>();for(const row of rows){const id=key(row);if(map.has(id))throw new Error('Fuente duplicada: '+id);map.set(id,row);}return map;}
export function calculateEquityChanges(p:EquityPayload){
 if(p.version!=='equity.1'||!/^\d{4}-\d{2}-\d{2}$/.test(p.from)||!/^\d{4}-\d{2}-\d{2}$/.test(p.to)||p.from>p.to)throw new Error('Snapshot o rango incompatible');
 const accounts=unique(p.accounts,a=>a.id),entries=unique(p.entries,e=>e.id),accountRules=unique(p.account_rules,r=>r.account_id),movementRules=unique(p.movement_rules,r=>r.line_id);unique(p.lines,l=>l.id);
 const issues:Array<{code:string;message:string;source_id?:string}>=[];
 const issueKeys=new Set<string>();const addIssue=(code:string,message:string,source_id?:string)=>{const key=code+':'+(source_id??'');if(!issueKeys.has(key)){issueKeys.add(key);issues.push({code,message,source_id});}};
 const previous=p.entries.filter(e=>e.date<p.from);const initial=p.entries.filter(e=>e.date===p.from&&e.kind==='A');
 if(initial.length&&previous.length)addIssue('OVERLAPPING_OPENING','Hay apertura al inicio y pólizas anteriores; revisar duplicación de saldos.');
 if(!previous.length&&!initial.length)addIssue('MISSING_OPENING','No hay apertura inicial ni historial anterior que sustente el saldo inicial.');
 const earliest=p.entries.map(e=>e.date).sort()[0];for(const e of p.entries)if(e.kind==='A'&&earliest&&e.date>earliest)addIssue('OPENING_OVER_HISTORY','Hay una apertura posterior al inicio del historial; revisar el alcance para evitar saldos duplicados.',e.id);
 if(!p.entries.length)addIssue('NO_POSTED_ENTRIES','No hay pólizas contabilizadas al corte.');
 const basis=new Set([...previous,...initial].map(e=>e.id));const opening=blank(),closing=blank();let openingAssets=0n,closingAssets=0n,openingLiabilities=0n,closingLiabilities=0n;
 const rows=new Map<string,{label:string;values:Record<Component,bigint>;source_ids:string[]}>();
 const add=(key:string,label:string,component:Component,amount:bigint,id:string)=>{let row=rows.get(key);if(!row){row={label,values:blank(),source_ids:[]};rows.set(key,row);}row.values[component]+=amount;row.source_ids.push(id);};
 const pendingAccounts=new Map<string,{code:string;opening:bigint;period:boolean}>();
 const entrySums=new Map<string,{debit:bigint;credit:bigint;count:number;closure:bigint;transfer:bigint}>();
 const details:Array<{line_id:string;entry_id:string;date:string;number:number;account_id:string;account:string;component:Component;movement:string;amount:string;concept:string|null;uuid_cfdi:string|null}>=[];
 for(const l of p.lines){
 const entry=entries.get(l.entry_id),account=accounts.get(l.account_id);if(!entry||!account||entry.date>p.to)throw new Error('Partida con fuente o cuenta fuera del snapshot: '+l.id);
 if(!['asset','liability','equity','revenue','expense','cost'].includes(account.type))throw new Error('Tipo contable no soportado: '+account.code);
 const debit=equityCents(l.debit),credit=equityCents(l.credit);if((debit>0n)===(credit>0n))throw new Error('Partida sin un único lado positivo: '+l.id);
 const es=entrySums.get(entry.id)??{debit:0n,credit:0n,count:0,closure:0n,transfer:0n};es.debit+=debit;es.credit+=credit;es.count++;entrySums.set(entry.id,es);
 const isOpening=basis.has(entry.id),delta=credit-debit;
 if(account.type==='asset'){closingAssets+=debit-credit;if(isOpening)openingAssets+=debit-credit;continue;}
 if(account.type==='liability'){closingLiabilities+=delta;if(isOpening)openingLiabilities+=delta;continue;}
 let component:Component='result';let movement='period_result';
 if(account.type==='equity'){
 const rule=accountRules.get(account.id);if(rule&&(!Object.hasOwn(EQUITY_COMPONENTS,rule.component)||rule.component==='result'))throw new Error('Componente no soportado');component=(rule?.component??'pending') as Component;
 if(component==='pending'){const state=pendingAccounts.get(account.id)??{code:account.code,opening:0n,period:false};if(isOpening)state.opening+=delta;else state.period=true;pendingAccounts.set(account.id,state);}
 if(!isOpening){const rule=movementRules.get(l.id);if(rule&&!Object.hasOwn(EQUITY_MOVEMENTS,rule.movement))throw new Error('Movimiento no soportado');movement=rule?.movement??'pending';if(movement==='pending')addIssue('MOVEMENT_PENDING','Clasifica el movimiento de capital de la partida.',l.id);if(entry.kind==='C'&&movement!=='closing_transfer')addIssue('CLOSING_CLASSIFICATION','Una partida de capital en cierre debe clasificarse como transferencia de cierre.',l.id);if(entry.kind!=='C'&&movement==='closing_transfer')addIssue('INVALID_CLOSING_TRANSFER','La partida no pertenece a una póliza de cierre.',l.id);}
 }else if(entry.kind==='C')movement='closing_transfer';
 closing[component]+=delta;if(isOpening)opening[component]+=delta;
 else {
 if(entry.kind==='A')addIssue('OPENING_INSIDE_PERIOD','Hay una apertura dentro del periodo que requiere revisar la base inicial.',entry.id);
 const rowKey=movement==='closing_transfer'?'transfer':movement;
 if(rowKey==='transfer')es.transfer+=delta;
 add(rowKey,rowKey==='period_result'?'Resultado reconocido en el periodo':EQUITY_MOVEMENTS[rowKey as Movement],component,delta,l.id);
 if(entry.kind==='C')es.closure+=delta;
 details.push({line_id:l.id,entry_id:entry.id,date:entry.date,number:entry.number,account_id:account.id,account:account.code+' · '+account.name,component,movement,amount:equityMoney(delta),concept:l.concept??entry.concept,uuid_cfdi:l.uuid_cfdi});
 }
 }
 for(const [id,a] of pendingAccounts)if(a.opening!==0n||a.period)addIssue('ACCOUNT_COMPONENT_PENDING','Clasifica el componente de la cuenta '+a.code,id);
 for(const e of p.entries){const balance=entrySums.get(e.id);if(balance&&balance.transfer!==0n)addIssue('ENTRY_TRANSFER_NOT_NEUTRAL','El traspaso clasificado no conserva el capital dentro de esta póliza.',e.id);if(!balance||balance.count<2||balance.debit!==balance.credit)addIssue('UNBALANCED_ENTRY','Póliza vacía o descuadrada exactamente.',e.id);if(e.kind==='C'&&balance&&balance.closure!==0n&&!basis.has(e.id))addIssue('CLOSING_NOT_NEUTRAL','El cierre no conserva el capital total entre resultados y cuentas de capital.',e.id);}
 const transfers=rows.get('transfer');if(transfers&&sum(transfers.values)!==0n)addIssue('TRANSFER_NOT_NEUTRAL','Los traspasos internos clasificados no conservan el capital total.');
 const bridge=blank();for(const c of components){bridge[c]=opening[c];for(const row of rows.values())bridge[c]+=row.values[c];if(bridge[c]!==closing[c])addIssue('BRIDGE_MISMATCH','El puente no coincide con el saldo final de '+EQUITY_COMPONENTS[c],c);}
 if(openingAssets-openingLiabilities!==sum(opening))addIssue('OPENING_BALANCE_MISMATCH','El capital inicial no concilia con activo menos pasivo.');
 if(closingAssets-closingLiabilities!==sum(closing))addIssue('CLOSING_BALANCE_MISMATCH','El capital final no concilia con activo menos pasivo.');
 const order=['contribution','withdrawal','dividend','prior_adjustment','period_result','oci','transfer','other','pending'];
 const outputRows=[...rows.entries()].sort(([a],[b])=>order.indexOf(a)-order.indexOf(b)).map(([code,r])=>({code,label:r.label,values:serialized(r.values),total:equityMoney(sum(r.values)),source_ids:[...new Set(r.source_ids)].sort()}));
 return {version:'equity.report.1',from:p.from,to:p.to,opening:serialized(opening),closing:serialized(closing),openingTotal:equityMoney(sum(opening)),closingTotal:equityMoney(sum(closing)),closingAssetsMinusLiabilities:equityMoney(closingAssets-closingLiabilities),rows:outputRows,details:details.sort((a,b)=>a.date.localeCompare(b.date)||a.line_id.localeCompare(b.line_id)),issues,ready:issues.length===0,entryCount:p.entries.length};
}
export function equityExportRows(snapshot:EquitySnapshot,report:ReturnType<typeof calculateEquityChanges>):Array<Array<string|number>>{
 if(!report.ready)throw new Error('El estado tiene pendientes; no se permite exportarlo como revisado técnicamente.');
 const header=['Concepto',...components.map(k=>EQUITY_COMPONENTS[k]),'Total MXN'];
 return [['Estado de cambios en el capital contable',/^[\s]*[=+@-]/.test(snapshot.payload.entity.name)?"'"+snapshot.payload.entity.name:snapshot.payload.entity.name],['Periodo',report.from,report.to],['Versión cálculo',report.version],['Snapshot',snapshot.id],['SHA-256 de fuente',snapshot.fingerprint],['Alcance','MXN. Revisión técnica; sin aprobación normativa automática.'],header,['Saldo inicial',...components.map(k=>report.opening[k]),report.openingTotal],...report.rows.map(r=>[r.label,...components.map(k=>r.values[k]),r.total]),['Saldo final',...components.map(k=>report.closing[k]),report.closingTotal],['Control: activo menos pasivo al corte',report.closingAssetsMinusLiabilities]];
}
