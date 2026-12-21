import {centavosExactos} from './contabilidad/paqueteAnexo24';

export function portfolioAmountError(value:string):string {
 const text=value.trim();
 if(!text)return 'Captura el importe del pago o de la nota de crédito.';
 if(!/^\d+(?:\.\d{1,2})?$/.test(text))return 'Usa un importe como 67280.00, sin comas ni símbolo $, con máximo dos decimales.';
 try {if(centavosExactos(text)<=0)return 'El importe debe ser mayor que cero.';}
 catch {return 'El importe supera el rango permitido.';}
 return '';
}

export function portfolioAmountText(cents:bigint|null):string {
 if(cents===null||cents<=0n)return '';
 return `${cents/100n}.${(cents%100n).toString().padStart(2,'0')}`;
}
