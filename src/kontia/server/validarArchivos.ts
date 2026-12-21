// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
import {spawn} from 'node:child_process';
import {resolve} from 'node:path';
import type {ArchivoContable} from '../services/contabilidad/paqueteAnexo24.ts';
export function validarArchivos(archivos:ArchivoContable[]):Promise<Array<{nombre:string;valido:boolean;error?:string}>> {
 return new Promise((resolveResult,reject)=>{
  const child=spawn(process.env.KONTIA_PYTHON??'python',[resolve('scripts/validar-anexo24.py')],{windowsHide:true,stdio:['pipe','pipe','pipe']});
  let output='';
  const timer=setTimeout(()=>{child.kill();reject(new Error('La validación XSD excedió su tiempo límite.'));},60000);
  child.stdout.on('data',d=>{output+=d;if(output.length>1000000)child.kill();});child.stderr.on('data',()=>{});
  child.on('error',()=>{clearTimeout(timer);reject(new Error('Validador XSD no disponible. Instale Python y lxml.'));});
  child.on('close',code=>{clearTimeout(timer);try{const data=JSON.parse(output);if(code!==0||!Array.isArray(data.resultados)||data.resultados.length!==archivos.length||data.resultados.some((v:any,i:number)=>v.nombre!==archivos[i].nombre||typeof v.valido!=='boolean'))throw new Error();resolveResult(data.resultados);}catch{reject(new Error('Validación XSD no disponible; no se generó paquete final.'));}});
  child.stdin.on('error',()=>{});child.stdin.end(JSON.stringify({archivos}));
 });
}
