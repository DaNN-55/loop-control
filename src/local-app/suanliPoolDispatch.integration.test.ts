// @vitest-environment node
import {randomBytes,randomUUID} from 'node:crypto';
import {Pool} from 'pg';
import {expect,it} from 'vitest';
import {freshSchemaTransaction,loadSchemaCatalog} from './schemaMigrations';

const contextPath=process.env.LOOP_TEST_CONTEXT_MODULE;

it.skipIf(!contextPath)('assigns fresh pool candidates only and preserves a frozen binding',async()=>{
 const {runtimeContext}=await import(contextPath!);
 const c=runtimeContext();
 if(c.dailyRuntime!==false||c.isolatedFixtureNative!==true||!c.nativeConnection)throw Error('An owned isolated native fixture is required');
 c.assertDatabase();
 const database='loop_suanli_dispatch_'+randomBytes(6).toString('hex');
 const catalog=loadSchemaCatalog(process.cwd());
 c.sql('CREATE DATABASE '+database+' TEMPLATE template0','postgres');
 const admin=new Pool({...c.nativeConnection,database,user:'postgres'});
 const worker=new Pool({...c.nativeConnection,database,user:'loop_worker'});
 try{
  c.sql(freshSchemaTransaction({...catalog,current:catalog.current}),database);
  const owner=randomUUID(),account=randomUUID(),episode=randomUUID(),script=randomUUID(),preparation=randomUUID(),workspace=randomUUID(),sha='a'.repeat(64);
  c.sql(`BEGIN; SET LOCAL session_replication_role=replica;
   INSERT INTO local_identity.owners(id,email) VALUES('${owner}','${owner}@example.invalid');
   INSERT INTO public.accounts(id,slug,name,timezone) VALUES('${account}','capacity-fixture','Capacity fixture','UTC');
   INSERT INTO public.account_memberships(account_id,user_id,role) VALUES('${account}','${owner}','owner');
   INSERT INTO public.account_blueprint_versions(id,account_id,version,policy,is_active) VALUES('${account}','${account}',1,'{}',true);
   INSERT INTO public.episodes(id,account_id,blueprint_version_id,title,stage) VALUES('${episode}','${account}','${account}','Scheduler fixture','qc_review');
   INSERT INTO public.production_material_revisions(id,episode_id,revision_number,material_type,source_kind,source_path,storage_path,mime_type,sha256,file_size,is_main_script,created_by,material_purpose)
    VALUES('${script}','${episode}',1,'script','paste','script.md','script.md','text/markdown','${sha}',1,true,'${owner}','main_script');
   UPDATE public.episodes SET main_script_revision_id='${script}' WHERE id='${episode}';
   INSERT INTO local_identity.production_preparation_revisions(id,episode_id,script_revision_id,script_sha256,revision_number,origin,source_format,manifest,content_sha256,created_by)
    VALUES('${preparation}','${episode}','${script}','${sha}',1,'script','production-preparation/v1','{"version":"production-preparation/v1"}','${sha}','${owner}');
   INSERT INTO local_identity.production_workspaces(id,episode_id,script_revision_id,bindings,project_path,project_sha256,content_sha256,project_size,preparation_revision_id)
    VALUES('${workspace}','${episode}','${script}','[]','fixture.json','${sha}','${sha}',1,'${preparation}');
   INSERT INTO local_identity.production_shots(episode_id,shot_id) VALUES('${episode}','fixture');
   INSERT INTO local_identity.production_shot_versions(preparation_revision_id,episode_id,shot_id,position,origin,baseline_text,snapshot)
    VALUES('${preparation}','${episode}','fixture',1,'script','Fixture','{}');
   INSERT INTO local_identity.input_episodes(episode_id,owner_id,enabled,media_enabled) VALUES('${episode}','${owner}',true,true);
   INSERT INTO public.worker_scheduler_settings(singleton,capacity) VALUES(true,8) ON CONFLICT(singleton) DO UPDATE SET capacity=8;
   INSERT INTO public.worker_generation_routes(provider,adapter,kind,capacity) VALUES('suanli','suanli_h3_video','video',3),('minimax','minimax_video','video',2);
   INSERT INTO public.worker_resource_ceilings(resource_key,capacity) VALUES('generation:video',3) ON CONFLICT(resource_key) DO UPDATE SET capacity=3;
   COMMIT;`,database);
  const versions:string[]=[];
  for(const suffix of ['abc','def','ghi']){
   const connection=randomUUID(),version=randomUUID(),secret=randomUUID(),endpoint=`https://deployment-${suffix}-8765.550w.link`;
   c.sql(`BEGIN;
    INSERT INTO public.external_connections(id,provider,adapter,name,created_by,current_version_id,endpoint) VALUES('${connection}','suanli','suanli_h3_video','Fixture','${owner}','${version}','${endpoint}');
    INSERT INTO public.external_connection_versions(id,connection_id,version,provider,adapter,endpoint,vault_secret_id) VALUES('${version}','${connection}',1,'suanli','suanli_h3_video','${endpoint}','${secret}');
    INSERT INTO local_identity.suanli_pool_members(connection_id) VALUES('${connection}');
    COMMIT;`,database);
   versions.push(version);
  }
  expect((await worker.query('SELECT * FROM local_identity.suanli_pool_probe_candidates()')).rows).toEqual([]);
  expect((await worker.query('SELECT * FROM public.claim_next_worker_task_with_suanli_pool($1,$2)',[3,versions])).rows).toEqual([]);
  for(const v of versions){
   await admin.query("INSERT INTO local_identity.connection_bindings(version_id,owner_id,secret_ref,store_mode) VALUES($1,$2,$3,'keychain')",[v,owner,randomUUID()]);
   await admin.query('INSERT INTO local_identity.connection_qualifications(version_id,owner_id,qualified) VALUES($1,$2,true)',[v,owner]);
   await admin.query("INSERT INTO local_identity.connection_probe_evidence(version_id,owner_id,mode,outcome) VALUES($1,$2,'live','verified')",[v,owner]);
  }
  const tasks:string[]=[];
  for(let i=0;i<4;i++){
   const id=randomUUID(),candidate=randomUUID();
   const snapshot={suanli_routing:'pool-v1',credential_ref:null,requested_by:owner,executor:{provider:'suanli',adapter:'suanli_h3_video'},prompt_context:{},output:{relative_path:`episodes/${episode}/${id}.mp4`},workspace_visual_request_id:candidate,production_preparation:{version:'production-preparation-ref/v1',workspace_id:workspace,preparation_revision_id:preparation,script_revision_id:script,shot_id:'fixture'}};
   await admin.query("INSERT INTO public.tasks(id,episode_id,task_type,provider,model,input_snapshot) VALUES($1,$2,'generate_shot_video','suanli','MiniMax-H3-Turbo',$3)",[id,episode,snapshot]);
   c.sql(`BEGIN;SET LOCAL session_replication_role=replica;
    INSERT INTO local_identity.workspace_visual_candidates(id,workspace_id,episode_id,clip_id,shot_id,target_item_id,input_fingerprint,target_snapshot,request_snapshot,task_id) VALUES('${candidate}','${workspace}','${episode}','${randomUUID()}','fixture','item-${i}','${sha}','{}','{"kind":"video"}','${id}');COMMIT;`,database);
   await admin.query("INSERT INTO public.paid_generation_reservations(task_id,account_id,kind,reserved_cents,request_state) VALUES($1,$2,'video',100,'queued')",[id,account]);
   tasks.push(id);
  }
  const claim=async(ready:string[]) => (await worker.query('SELECT * FROM public.claim_next_worker_task_with_suanli_pool($1,$2)',[3,ready])).rows;
  expect(await claim([])).toEqual([]);
  const parallel=(await Promise.all(Array.from({length:4},()=>claim(versions.slice(1))))).flat();
  expect(parallel).toHaveLength(2);
  expect(new Set(parallel.map(row=>row.input_snapshot.credential_ref))).toEqual(new Set(versions.slice(1)));
  expect(new Set(parallel.map(row=>row.task_id)).size).toBe(2);
  const [third]=await claim(versions);
  expect(third.input_snapshot.credential_ref).toBe(versions[0]);
  expect(await claim(versions)).toEqual([]);
  const {rows:[attempt]}=await admin.query("SELECT task_package->'input_snapshot' input_snapshot FROM public.task_runs WHERE task_id=$1",[third.task_id]);
  expect(attempt.input_snapshot.credential_ref).toBe(versions[0]);
 }finally{await Promise.all([admin.end(),worker.end()]);c.sql('DROP DATABASE '+database+' WITH (FORCE)','postgres');}
},60_000);
