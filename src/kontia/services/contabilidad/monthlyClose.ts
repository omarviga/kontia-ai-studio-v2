export type CloseCheck={code:string;severity:'blocking'|'review';count:number;sample_ids:string[]};
export type CloseDiagnostic={version:string;entity_id:string;period:string;checked_at:string;period_status:string|null;entry_count:number;posted_count:number;checks:CloseCheck[]};
export const CLOSE_CHECKS:Record<string,{title:string;detail:string;route:string}>={
 draft_entries:{title:'Pólizas en borrador',detail:'Revisar y contabilizar las pólizas del mes.',route:'/polizas'},
 draft_proposals:{title:'Propuestas sin contabilizar',detail:'Revisar las partidas y aprobar las propuestas que correspondan.',route:'/contabilidad/electronica'},
 unbalanced_entries:{title:'Pólizas contabilizadas sin cuadre exacto',detail:'Incluye pólizas vacías o con menos de dos partidas. Corregir mediante el flujo contable autorizado.',route:'/polizas'},
 invalid_accounts:{title:'Pólizas con cuentas ajenas o inexistentes',detail:'Revisar integridad por entidad. Una cuenta desactivada no invalida por sí sola un asiento histórico.',route:'/contabilidad/electronica'},
 bank_pending:{title:'Movimientos sin estado conciliado',detail:'Incluye matches y partidas en tránsito o disputa; revisar si corresponde mantenerlos pendientes.',route:'/conciliacion'},
 xml_metadata_missing:{title:'CFDI sin ruta XML o huella registrada',detail:'Comprueba metadatos; no verifica existencia del objeto, contenido ni autenticidad fiscal.',route:'/reportes/cfdi-recibidos'},
 rep_marked_pending:{title:'CFDI marcados con REP pendiente',detail:'Indicador registrado en CFDI del mes de emisión UTC. No determina obligación vencida ni sustituye revisar cobros.',route:'/rep'},
};
export function summarizeClose(d:CloseDiagnostic){
 if(d.version!=='monthly-close.1'||!Array.isArray(d.checks))throw new Error('Versión de diagnóstico no compatible');
 const expected=Object.keys(CLOSE_CHECKS);
 if(!Number.isSafeInteger(d.entry_count)||d.entry_count<0||!Number.isSafeInteger(d.posted_count)||d.posted_count<0||d.posted_count>d.entry_count)throw new Error('Conteos de pólizas inválidos');if(d.checks.length!==expected.length||new Set(d.checks.map(c=>c.code)).size!==expected.length||d.checks.some(c=>!expected.includes(c.code)||!Number.isSafeInteger(c.count)||c.count<0||c.severity!==(c.code.startsWith('draft_')||['unbalanced_entries','invalid_accounts'].includes(c.code)?'blocking':'review')||!Array.isArray(c.sample_ids)||c.sample_ids.length>20||c.sample_ids.length>c.count))throw new Error('Diagnóstico incompleto o inválido');
 return {blocking:d.checks.filter(c=>c.severity==='blocking').reduce((n,c)=>n+c.count,0),review:d.checks.filter(c=>c.severity==='review').reduce((n,c)=>n+c.count,0)};
}
