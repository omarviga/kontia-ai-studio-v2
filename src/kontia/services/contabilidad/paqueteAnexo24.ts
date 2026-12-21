// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
import * as xml from '../anexo24Service.ts';
import { calcularBalanza } from './calcularBalanza.ts';
import { construirAuxiliarCuentas, numeroPoliza } from './construirAuxiliarCuentas.ts';
import { construirAuxiliarFolios } from './construirAuxiliarFolios.ts';
import type { DatosContables } from './tipos.ts';

export type TipoArchivoSat = 'CT' | 'BN' | 'BC' | 'PL' | 'XC' | 'XF';
export interface OpcionesPaquete {
 tipos: TipoArchivoSat[]; tipoSolicitud?: xml.TipoSolicitud;
 numOrden?: string; numTramite?: string; fechaModificacion?: string;
}
export interface ArchivoContable { nombre: string; tipo: TipoArchivoSat; xml: string; advertencias: string[] }
export interface SnapshotContable {
 entity: { id: string; organization_id: string; rfc: string };
 period: string; version: string;
 accounts: Array<{ id: string; account_code: string; account_name: string; account_type: string; sat_grouping_code: string; parent_account_id?: string | null }>;
 entries: Array<{ id: string; entry_date: string; entry_number: number; sat_poliza_type: string; concept: string; status: string }>;
 lines: Array<{ journal_entry_id: string; line_number: number; account_id: string; debit: string | number; credit: string | number; concept?: string; uuid_cfdi?: string; rfc?: string }>;
 cfdis: Array<{ uuid: string; total_amount: string | number; issuer_rfc: string; receiver_rfc: string; payment_form?: string; currency: string }>;
}
export function centavosExactos(valor: string | number): number {
 const texto = String(valor);
 if (!/^-?\d+(?:\.\d{1,2}0*)?$/.test(texto)) throw new Error('Importe fuera de precisión MXN: '+texto);
 const negativo = texto.startsWith('-');
 const [entero, decimal=''] = texto.replace(/^-/, '').split('.');
 const n = BigInt(entero)*100n+BigInt((decimal+'00').slice(0,2));
 if (n>BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Importe fuera del rango exacto.');
 return Number(negativo ? -n : n);
}
export function prepararPaquete(s: SnapshotContable, opciones: OpcionesPaquete): { archivos: ArchivoContable[]; errores: string[] } {
 const errores: string[]=[]; const archivos: ArchivoContable[]=[];
 const tipos=[...new Set(opciones.tipos)];
 const requiereContabilidad=tipos.some(t=>t!=='CT');
 if (!tipos.length || tipos.some(t=>!['CT','BN','BC','PL','XC','XF'].includes(t))) return {archivos,errores:['Seleccione archivos válidos.']};
 if (!/^\d{4}-\d{2}-01$/.test(s.period)) return {archivos,errores:['Período inválido.']};
 const anio=Number(s.period.slice(0,4)), mes=s.period.slice(5,7);
 if (Number(mes)<1 || Number(mes)>12) return {archivos,errores:['Mes inválido.']};
 const hasta=new Date(Date.UTC(anio,Number(mes),0)).toISOString().slice(0,10);
 const rfc=s.entity.rfc.toUpperCase();
 const porCuenta=new Map(s.accounts.map(c=>[c.id,c]));
 const porEntrada=new Map(s.entries.map(e=>[e.id,e]));
 const porUuid=new Map(s.cfdis.map(c=>[c.uuid.toUpperCase(),c]));
 const lines=new Map<string, SnapshotContable['lines']>();
 let totalCents=0n;
 for(const cfdi of s.cfdis)if(requiereContabilidad)try{if(cfdi.currency!=='MXN')throw new Error('CFDI en moneda fuera del alcance operativo: '+cfdi.uuid);centavosExactos(cfdi.total_amount);}catch(e){errores.push((e as Error).message);}
 for (const l of s.lines) {
  const grupo=lines.get(l.journal_entry_id)??[]; grupo.push(l); lines.set(l.journal_entry_id,grupo);
  if(!requiereContabilidad)continue;
  if (!porCuenta.has(l.account_id)||!porEntrada.has(l.journal_entry_id)) errores.push('Partida con cuenta o póliza inexistente.');
  try { const d=centavosExactos(l.debit),h=centavosExactos(l.credit); totalCents+=BigInt(Math.abs(d))+BigInt(Math.abs(h)); if(d<0||h<0||(d>0)===(h>0)) errores.push('Partida inválida en póliza '+l.journal_entry_id); } catch(e){ errores.push((e as Error).message); }
  if(l.uuid_cfdi && !porUuid.has(l.uuid_cfdi.toUpperCase())) errores.push('CFDI soporte ausente: '+l.uuid_cfdi);
 }
 if(totalCents>BigInt(Number.MAX_SAFE_INTEGER)) errores.push('El acumulado excede el rango monetario exacto soportado.');
 const datos: DatosContables={cuentas:s.accounts.map(c=>({id:c.id,code:c.account_code,name:c.account_name,accountType:c.account_type,satGroupingCode:c.sat_grouping_code})),polizas:s.entries.map(e=>({id:e.id,date:e.entry_date,status:e.status,entryNumber:e.entry_number,satPolizaType:e.sat_poliza_type,concept:e.concept,lines:(lines.get(e.id)??[]).map(l=>({accountId:l.account_id,debit:Number(l.debit),credit:Number(l.credit),concept:l.concept,uuidCfdi:l.uuid_cfdi,rfc:l.rfc}))}))};
 for(const e of s.entries){
  if(!requiereContabilidad)continue;
  try {const partidas=lines.get(e.id)??[];const d=partidas.reduce((n,l)=>n+BigInt(centavosExactos(l.debit)),0n),h=partidas.reduce((n,l)=>n+BigInt(centavosExactos(l.credit)),0n); if(partidas.length<2||d!==h) errores.push('Póliza descuadrada: '+e.id);} catch(e){errores.push((e as Error).message);}
 }
 const periodo={desde:s.period,hasta};
 const solicitud={tipoSolicitud:opciones.tipoSolicitud,numOrden:opciones.numOrden,numTramite:opciones.numTramite};
 const comun={rfc,anio,mes};
 if(tipos.some(t=>['PL','XC','XF'].includes(t))){
  if(!opciones.tipoSolicitud) errores.push('Seleccione el tipo de solicitud del SAT.');
  else if(['AF','FC'].includes(opciones.tipoSolicitud)&&!opciones.numOrden) errores.push('Capture el número de orden de la solicitud.');
  else if(['DE','CO'].includes(opciones.tipoSolicitud)&&!opciones.numTramite) errores.push('Capture el número de trámite de la solicitud.');
 }
 if(tipos.includes('BC')&&!opciones.fechaModificacion) errores.push('La balanza complementaria requiere fecha de modificación.');
 const nivel=(id:string,visitados=new Set<string>()):number=>{
  if(visitados.has(id)) throw new Error('Ciclo en la jerarquía contable.');
  visitados.add(id);const c=porCuenta.get(id);if(!c) throw new Error('Cuenta padre inexistente.');
  return c.parent_account_id?1+nivel(c.parent_account_id,visitados):1;
 };
 if(errores.length) return {archivos,errores:[...new Set(errores)]};
 for(const tipo of tipos) try {
  let resultado:xml.ResultadoXml;
  if(tipo==='CT') resultado=xml.generarCatalogoCuentasXml({...comun,cuentas:s.accounts.map(c=>{
   if(!xml.NATURALEZA_POR_TIPO[c.account_type]) throw new Error('Naturaleza sin configurar: '+c.account_code);
   return {codigo:c.account_code,nombre:c.account_name,tipo:c.account_type,codigoAgrupador:c.sat_grouping_code,nivel:nivel(c.id),subcuentaDe:c.parent_account_id?porCuenta.get(c.parent_account_id)?.account_code:null};
  })});
  else if(tipo==='BN'||tipo==='BC') {
   const b=calcularBalanza(datos,periodo);if(!b.cuadra)throw new Error('Balanza descuadrada.');
   resultado=xml.generarBalanzaXml({...comun,tipoEnvio:tipo==='BC'?'C':'N',fechaModificacion:tipo==='BC'?opciones.fechaModificacion:undefined,cuentas:xml.mapearBalanzaAXml(b.filas)});
  } else if(tipo==='PL') resultado=xml.generarPolizasXml({...comun,...solicitud,polizas:datos.polizas.filter(p=>p.date.slice(0,10)>=s.period&&p.date.slice(0,10)<=hasta).map(p=>({numUnIdenPol:numeroPoliza(p),fecha:p.date.slice(0,10),concepto:p.concept??'',transacciones:p.lines.map(l=>({numCta:porCuenta.get(l.accountId)!.account_code,desCta:porCuenta.get(l.accountId)!.account_name,concepto:l.concept||p.concept||'',debe:l.debit,haber:l.credit,comprobantes:l.uuidCfdi?[{uuidCfdi:l.uuidCfdi,rfc:l.rfc||((porUuid.get(l.uuidCfdi.toUpperCase())!.issuer_rfc===rfc)?porUuid.get(l.uuidCfdi.toUpperCase())!.receiver_rfc:porUuid.get(l.uuidCfdi.toUpperCase())!.issuer_rfc),montoTotal:Number(porUuid.get(l.uuidCfdi.toUpperCase())!.total_amount)}]:[]}))}))});
  else if(tipo==='XC') {const a=construirAuxiliarCuentas(datos,periodo);if(a.errores.length)throw new Error(a.errores.join(' · '));resultado=xml.generarAuxiliarCuentasXml({...comun,...solicitud,cuentas:a.cuentas});}
  else {const f=construirAuxiliarFolios(datos,s.cfdis.map(c=>({uuid:c.uuid,totalAmount:Number(c.total_amount),issuerRfc:c.issuer_rfc===rfc?c.receiver_rfc:c.issuer_rfc,paymentForm:c.payment_form})),periodo);if(f.errores.length)throw new Error(f.errores.join(' · '));resultado=xml.generarAuxiliarFoliosXml({...comun,...solicitud,folios:f.folios});}
  if(tipo==='PL')resultado.advertencias.push('Este archivo incorpora soporte CFDI nacional, transferencias y otros métodos de pago cuando la póliza los declara; la firma (e.firma) sigue siendo requisito del SAT para presentar.');
  archivos.push({nombre:`${rfc}${anio}${mes}${tipo}.xml`,tipo,...resultado});
 }catch(e){errores.push(tipo+': '+(e as Error).message);}
 return {archivos,errores};
}
