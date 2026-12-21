import {useLayoutEffect,useState} from 'react';
import {Outlet} from 'react-router-dom';
import {useQueryClient} from '@tanstack/react-query';
import {useAuth} from '../contexts/AuthContext';
/** Clear the old tenant before mounting queries for the next one. Shell mounts never clear this cache. */
export function OrganizationQueryBoundary(){
 const {activeOrganization}=useAuth();const org=activeOrganization?.id??null;
 const queryClient=useQueryClient();const [cacheOrg,setCacheOrg]=useState<string|null|undefined>(undefined);
 useLayoutEffect(()=>{if(cacheOrg===org)return;void queryClient.cancelQueries();queryClient.clear();setCacheOrg(org);},[org,cacheOrg,queryClient]);
 if(cacheOrg!==org)return <p role="status" className="p-8">Preparando tu espacio de trabajo…</p>;
 return <Outlet key={org??'sin-organizacion'}/>;
}
