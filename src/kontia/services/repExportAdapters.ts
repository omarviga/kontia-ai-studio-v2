import type {CobroDetalle} from './paymentCollectionsService';
export interface RepExportAdapter {
 id:string;
 compatibility:'internal-only'|'verified-provider';
 serialize(collection:CobroDetalle):{name:string;content:string;mime:string};
}
/** No afirma compatibilidad con ningún portal ni genera un CFDI fiscal. */
export const resumenInternoRep:RepExportAdapter={
 id:'kontia.internal.v1',compatibility:'internal-only',
 serialize(collection){return {name:`RESUMEN_INTERNO_${collection.collectionNumber}.json`,mime:'application/json',content:JSON.stringify({format:'kontia.internal.v1',documentType:'internal-summary',isFiscalDocument:false,providerCompatibility:null,collection},null,2)};}
};
