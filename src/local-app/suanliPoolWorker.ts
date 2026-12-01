import {selectSuanliPoolHealth} from './suanliPoolHealth.js';
import {suanliVideoCredential} from '../worker/suanliVideoEndpoint.js';
import type {MediaFetcher} from '../worker/mediaProviders.js';
import type {Pool} from 'pg';

/** Decorate the native claim port. The DB remains the only authority that leases a task. */
export function withSuanliPoolClaim<T extends {rpc(name:string,args:Record<string,unknown>):Promise<unknown>}>(
  port:T,pool:Pick<Pool,'query'>,store:{get(ref:string):Promise<string>},fetcher?:MediaFetcher,
):T {
  return {...port,async rpc(name:string,args:Record<string,unknown>){
    if(name!=='claim_next_worker_task'||args.p_task_id!=null)return port.rpc(name,args);
    const {rows:[pending]}=await pool.query('SELECT local_identity.suanli_pool_has_waiting_work() waiting');
    if(!pending?.waiting)return port.rpc(name,args);
    const {rows}=await pool.query('SELECT version_id,endpoint,secret_ref FROM local_identity.suanli_pool_probe_candidates() LIMIT 65');
    if(rows.length>64)return port.rpc(name,args);
    const endpoints=new Set<string>(),aliases=new Set<string>();
    for(const {endpoint} of rows){if(endpoints.has(endpoint))aliases.add(endpoint);endpoints.add(endpoint);}
    const credentials=await Promise.all(rows.filter(row=>!aliases.has(row.endpoint)).map(async row=>{
      try {
        const secret=await store.get(row.secret_ref);
        if(suanliVideoCredential(secret).origin!==row.endpoint)return null;
        return {versionId:String(row.version_id),secret};
      }catch{return null;}
    }));
    const {eligibleVersionIds}=await selectSuanliPoolHealth(credentials.filter(x=>x!==null),{fetcher});
    if(!eligibleVersionIds.length)return port.rpc(name,args);
    return (await pool.query('SELECT * FROM public.claim_next_worker_task_with_suanli_pool($1,$2::uuid[])',[
      args.p_worker_capacity,eligibleVersionIds,
    ])).rows;
  }} as T;
}
