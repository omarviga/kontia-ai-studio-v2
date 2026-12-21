import {useEffect,useState} from 'react';
import {useAuth} from '../contexts/AuthContext';
import {cargarEmpresasYActiva} from '@/kontia/hooks/useActiveEntity';
import {SalesReceiptWorkspace} from '../components/tesoreria/SalesReceiptWorkspace';
import { CobranzaTabs } from '../components/cobranza/CobranzaTabs';
export default function SalesReceiptsPage(){
 const {activeOrganization}=useAuth();const org=activeOrganization?.id;
 const [entities,setEntities]=useState<Array<{id:string;rfc:string}>>([]),[entity,setEntity]=useState(''),[error,setError]=useState(''),[loadedOrg,setLoadedOrg]=useState('');
 useEffect(()=>{let live=true;setEntities([]);setEntity('');setLoadedOrg('');setError('');if(org)void cargarEmpresasYActiva(org).then(({entities,activa})=>{if(!live)return;setLoadedOrg(org);setEntities(entities);setEntity(activa??entities[0]?.id??'');}).catch(e=>{if(live)setError((e as Error).message);});return()=>{live=false;};},[org]);
 return <main className="p-4"><CobranzaTabs /><label>Empresa<select value={entity} onChange={e=>setEntity(e.target.value)} className="border rounded-lg p-2">{entities.map(e=><option key={e.id} value={e.id}>{e.rfc}</option>)}</select></label>{error&&<p role="alert">{error}</p>}{org&&org===loadedOrg&&entity&&<SalesReceiptWorkspace key={`${org}:${entity}`} org={org} entity={entity}/>}</main>;
}
