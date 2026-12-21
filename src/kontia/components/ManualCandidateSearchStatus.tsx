export function ManualCandidateSearchStatus({searched,loading,error,count,amount}:{searched:boolean;loading:boolean;error:boolean;count:number;amount:number}){
 if(error||count>0)return null;
 const money=(n:number)=>new Intl.NumberFormat('es-MX',{style:'currency',currency:'MXN'}).format(n);
 return <p role="status" className="text-xs text-violet-900 p-2">{loading?'Buscando facturas candidatas…':searched?`Búsqueda completada: no se encontraron facturas con saldo disponible dentro de ±2 % de ${money(amount)} (${money(amount*0.98)} a ${money(amount*1.02)}) y del sentido de este movimiento. Revisa CFDI recibidos si es una salida o emitidos si es una entrada. No se registró ninguna conciliación.`:'Sin búsqueda. Pulsa «Buscar candidatos» para consultar facturas del mismo sentido y con importe cercano.'}</p>;
}
