// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
import {validarArchivos} from './validarArchivos.ts';
import express from 'express';
import { createClient } from '@supabase/supabase-js';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { zipSync, strToU8 } from 'fflate';
import { prepararPaquete, type ArchivoContable } from '../services/contabilidad/paqueteAnexo24.ts';

const sha=(s:string|Uint8Array)=>createHash('sha256').update(s).digest('hex');
export function accountingApi(env:Record<string,string>){
 const router=express();router.disable('x-powered-by');router.use(express.json({limit:'8mb'}));
 router.use((_req,res,next)=>{res.setHeader('Cache-Control','no-store');next();});
 const url=env.VITE_SUPABASE_URL;const key=env.VITE_SUPABASE_PUBLISHABLE_KEY||env.VITE_SUPABASE_ANON_KEY;
 const session=async(token:string)=>{
  if(!url||!key||!env.SUPABASE_SERVICE_ROLE_KEY)throw new Error('Backend contable sin configuración.');
  if(!token.startsWith('Bearer '))throw new Error('Sesión requerida.');
  const sb=createClient(url,key,{global:{headers:{Authorization:token}},auth:{persistSession:false}});
  const auth=await sb.auth.getUser();if(auth.error||!auth.data.user)throw new Error('Sesión inválida.');
  return {sb,user:auth.data.user,admin:createClient(url,env.SUPABASE_SERVICE_ROLE_KEY,{auth:{persistSession:false}})};
 };
 const downloads=(files:ArchivoContable[])=>files.map(f=>{
  const bytes=zipSync({[f.nombre]:[strToU8(f.xml),{mtime:new Date('1980-01-01T00:00:00Z')}]},{level:6});
  return {nombre:f.nombre.replace(/\.xml$/,'.zip'),sha256:sha(bytes),base64:Buffer.from(bytes).toString('base64'),xml:f.xml};
 });
 router.get('/exportaciones/:id',async(req,res)=>{try{
  const {sb}=await session(req.headers.authorization??'');
  const r=await sb.from('accounting_exports').select('id,manifest,files,snapshot_id').eq('id',req.params.id).single();
  if(r.error)throw new Error('Paquete no disponible.');
  res.json({id:r.data.id,snapshotId:r.data.snapshot_id,manifest:r.data.manifest,archivos:downloads(r.data.files)});
 }catch(e){res.status(403).json({error:(e as Error).message});}});
 router.post('/acuse',async(req,res)=>{try{
  const {sb,user,admin}=await session(req.headers.authorization??'');
  const {exportId,base64,status,note}=req.body;
  const r=await sb.from('accounting_exports').select('id,organization_id,legal_entity_id').eq('id',exportId).single();if(r.error)throw new Error('Paquete no disponible.');
  const role=await sb.from('memberships').select('role').eq('organization_id',r.data.organization_id).eq('user_id',user.id).eq('status','active').single();
  if(!['owner','admin','accountant'].includes(role.data?.role??''))throw new Error('Rol sin permiso para registrar acuses.');
  if(!['presented','accepted','rejected'].includes(status)||typeof note!=='string'||note.trim().length<5||typeof base64!=='string'||!/^[A-Za-z0-9+/]*={0,2}$/.test(base64))throw new Error('Estado, nota y archivo requeridos.');
  const bytes=Buffer.from(base64,'base64');if(!bytes.length||bytes.length>5242880)throw new Error('El acuse debe medir entre 1 byte y 5 MB.');
  const pdf=bytes.subarray(0,5).toString()==='%PDF-';const text=bytes.toString('utf8').trimStart();
  if(!pdf&&(!text.startsWith('<?xml')||/<!DOCTYPE|<!ENTITY/i.test(text)))throw new Error('Adjunte un acuse PDF o XML.');
  const hash=sha(bytes),path=`${r.data.organization_id}/${r.data.legal_entity_id}/${exportId}/${hash}.${pdf?'pdf':'xml'}`;
  const up=await admin.storage.from('accounting-evidence').upload(path,bytes,{contentType:pdf?'application/pdf':'application/xml',upsert:false});
  if(up.error&&String((up.error as any).statusCode)!=='409'&&(up.error as any).error!=='Duplicate')throw new Error('No se pudo conservar el acuse.');
  const saved=await admin.from('accounting_receipts').upsert({export_id:exportId,organization_id:r.data.organization_id,legal_entity_id:r.data.legal_entity_id,reported_status:status,file_path:path,file_hash:hash,note:note.trim(),created_by:user.id},{onConflict:'export_id,file_hash,reported_status',ignoreDuplicates:true});
  if(saved.error)throw new Error('No se pudo registrar el acuse.');
  res.json({ok:true,status,file_hash:hash,verification:'manual'});
 }catch(e){res.status(422).json({error:(e as Error).message});}});
 router.get('/acuses/:id',async(req,res)=>{try{
  const {sb,admin}=await session(req.headers.authorization??'');
  const r=await sb.from('accounting_receipts').select('file_path').eq('id',req.params.id).single();if(r.error)throw new Error('Acuse no disponible.');
  const signed=await admin.storage.from('accounting-evidence').createSignedUrl(r.data.file_path,60);if(signed.error)throw new Error('No se pudo abrir el acuse.');res.json({url:signed.data.signedUrl});
 }catch(e){res.status(403).json({error:(e as Error).message});}});
 router.post('/generar',async(req,res)=>{
  try {
   const token=req.headers.authorization??'';
   if(!token.startsWith('Bearer ')){res.status(401).json({error:'Sesión requerida.'});return;}
   if(!url||!key||!env.SUPABASE_SERVICE_ROLE_KEY){res.status(503).json({error:'Backend contable sin configuración. No se habilitó la generación.'});return;}
   const sb=createClient(url,key,{global:{headers:{Authorization:token}},auth:{persistSession:false}});
   const {data:auth,error:authError}=await sb.auth.getUser();
   if(authError||!auth.user){res.status(401).json({error:'Sesión inválida.'});return;}
   const {entityId,period,snapshotId,opciones}=req.body;
   let snapshot;
   if(snapshotId){const r=await sb.from('accounting_snapshots').select('id,payload,organization_id').eq('id',snapshotId).single();if(r.error)throw new Error('Snapshot no disponible.');snapshot=r.data;
    const role=await sb.from('memberships').select('role').eq('organization_id',snapshot.organization_id).eq('user_id',auth.user.id).eq('status','active').single();if(!['owner','admin','accountant'].includes(role.data?.role??'')){res.status(403).json({error:'Rol sin permiso para generar.'});return;}
   }else{const r=await sb.rpc('create_accounting_snapshot',{p_entity:entityId,p_period:period});if(r.error)throw new Error(r.error.message);snapshot=r.data;}
   const paquete=prepararPaquete(snapshot.payload,opciones);
   if(paquete.errores.length){res.status(422).json({snapshotId:snapshot.id,errores:paquete.errores});return;}
   const validaciones=await validarArchivos(paquete.archivos);
   if(validaciones.some(v=>!v.valido)){res.status(422).json({snapshotId:snapshot.id,errores:validaciones.filter(v=>!v.valido).map(v=>v.nombre+': '+v.error)});return;}
   const files=paquete.archivos.map(a=>({...a,sha256:sha(a.xml)}));
   const schemas=Object.fromEntries(['CatalogoCuentas_1_3.xsd','BalanzaComprobacion_1_3.xsd','PolizasPeriodo_1_3.xsd','AuxiliarCtas_1_3.xsd','AuxiliarFolios_1_3.xsd','CatalogosParaEsqContE.xsd'].map(n=>[n,sha(readFileSync(resolve('docs/anexo24',n)))]));
   const fingerprint=sha(JSON.stringify({payload:snapshot.payload,opciones,schemas,files:files.map(f=>({nombre:f.nombre,sha256:f.sha256}))}));
   const manifest={version:'anexo24.1',snapshotId:snapshot.id,createdBy:auth.user.id,opciones,status:'validated',presentacion:'manual',fingerprint,schemas,files:files.map(f=>({nombre:f.nombre,sha256:f.sha256,advertencias:f.advertencias}))};
   const admin=createClient(url,env.SUPABASE_SERVICE_ROLE_KEY,{auth:{persistSession:false}});
   const row={snapshot_id:snapshot.id,organization_id:snapshot.payload.entity.organization_id,legal_entity_id:snapshot.payload.entity.id,fingerprint,manifest,files,created_by:auth.user.id};
   const saved=await admin.from('accounting_exports').upsert(row,{onConflict:'organization_id,fingerprint',ignoreDuplicates:true});
   if(saved.error)throw new Error('No se pudo conservar la evidencia; descarga bloqueada.');
   const stored=await sb.from('accounting_exports').select('id,manifest').eq('organization_id',row.organization_id).eq('fingerprint',fingerprint).single();if(stored.error)throw new Error('No se pudo recuperar la evidencia persistida.');
   const artifacts=downloads(files);
   res.json({id:stored.data.id,snapshotId:stored.data.manifest.snapshotId,manifest:stored.data.manifest,archivos:artifacts});
  }catch(e){res.status(422).json({errores:[(e as Error).message]});}
 });
 router.use((error: any,_req: express.Request,res: express.Response,_next: express.NextFunction)=>{res.status(error?.status===413?413:400).json({error:'Cuerpo de solicitud inválido o demasiado grande.'});});
 return router;
}
