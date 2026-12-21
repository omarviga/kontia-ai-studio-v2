import type { Connect, Plugin } from 'vite';
import { loadEnv } from 'vite';
import { accountingApi } from './accountingApi.ts';
export function accountingPlugin():Plugin{return {name:'kontia-accounting',apply:'serve',configureServer(server){server.middlewares.use('/api/contabilidad',accountingApi({...loadEnv(server.config.mode,process.cwd(),''),...process.env} as Record<string,string>) as unknown as Connect.NextHandleFunction);}};}
