// @vitest-environment node
import {randomBytes,randomUUID} from 'node:crypto';
import {Pool} from 'pg';
import {expect,it} from 'vitest';
import {freshSchemaTransaction,loadSchemaCatalog,migrationTransaction} from './schemaMigrations';

const contextPath=process.env.LOOP_TEST_CONTEXT_MODULE;
const migration='239-suanli-pool-capacity.sql';

it.skipIf(!contextPath)('claims one Suanli task per deployment, across connection rotations and aliases',async()=>{
 const {runtimeContext}=await import(contextPath!);
 const c=runtimeContext();
 if(c.dailyRuntime!==false||c.isolatedFixtureNative!==true||!c.nativeConnection)throw Error('An owned isolated native fixture is required');
 c.assertDatabase();
 const database='loop_suanli_capacity_'+randomBytes(6).toString('hex');
 const catalog=loadSchemaCatalog(process.cwd());
 c.sql('CREATE DATABASE '+database+' TEMPLATE template0','postgres');
 const admin=new Pool({...c.nativeConnection,database,user:'postgres'});
 const worker=new Pool({...c.nativeConnection,database,user:'loop_worker'});
 try{
  c.sql(freshSchemaTransaction({...catalog,current:catalog.current.filter(m=>m.version<'239-')}),database);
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
  const endpointA='https://deployment-abc-8765.550w.link';
  const version=async(endpoint:string,connection=randomUUID(),revision=1,provider='suanli',adapter='suanli_h3_video')=>{
   const id=randomUUID(),secret=randomUUID();
   c.sql(`BEGIN;
    INSERT INTO public.external_connections(id,provider,adapter,name,created_by,current_version_id,endpoint)
      VALUES('${connection}','${provider}','${adapter}','Fixture','${owner}','${id}','${endpoint}')
      ON CONFLICT(id) DO UPDATE SET current_version_id=excluded.current_version_id,endpoint=excluded.endpoint;
    INSERT INTO public.external_connection_versions(id,connection_id,version,provider,adapter,endpoint,vault_secret_id)
      VALUES('${id}','${connection}',${revision},'${provider}','${adapter}','${endpoint}','${secret}'); COMMIT;`,database);
   return id;
  };
  const queue=async(credential:string|null,provider='suanli',adapter='suanli_h3_video')=>{
   const id=randomUUID(),candidate=randomUUID(),snapshot={credential_ref:credential,executor:{provider,adapter},prompt_context:{},output:{relative_path:`episodes/${episode}/fixture.mp4`},workspace_visual_request_id:candidate,production_preparation:{version:'production-preparation-ref/v1',workspace_id:workspace,preparation_revision_id:preparation,script_revision_id:script,shot_id:'fixture'}};
   await admin.query(`INSERT INTO public.tasks(id,episode_id,task_type,provider,input_snapshot)
     VALUES($1,$2,'generate_shot_video',$3,$4)`,[id,episode,provider,snapshot]);
   c.sql(`BEGIN; SET LOCAL session_replication_role=replica;
    INSERT INTO local_identity.workspace_visual_candidates(id,workspace_id,episode_id,clip_id,shot_id,target_item_id,input_fingerprint,target_snapshot,request_snapshot,task_id)
      VALUES('${candidate}','${workspace}','${episode}','${randomUUID()}','fixture','item','${sha}','{}','{"kind":"video"}','${id}'); COMMIT;`,database);
   return id;
  };
  const claim=(id:string,capacity=8)=>worker.query('SELECT task_id,input_snapshot FROM local_identity.claim_managed_worker_task($1,$2)',[id,capacity]);
  const claimedIds=async(id:string,capacity=8)=>(await claim(id,capacity)).rows.map(t=>t.task_id);
  const connection=randomUUID(),original=await version(endpointA,connection);
  const first=await queue(original);
  // Begin with a manual task already running on the old code. The migration
  // must count it by its immutable version, not by the old runtime snapshot.
  expect(await claimedIds(first)).toEqual([first]);
  const forward=catalog.current.find(m=>m.version===migration);
  if(!forward)throw Error('Missing migration: '+migration);
  c.sql(migrationTransaction([forward]),database);
  const rotated=await version(endpointA,connection,2);
  // Both the connection record and its current generation now point to a
  // different origin; the running task must still occupy the original origin.
  await version('https://deployment-other-8765.550w.link',connection,3);
  await admin.query('UPDATE public.external_connection_versions SET revoked_at=now() WHERE id=$1',[original]);
  const alias=await version('HTTPS://DEPLOYMENT-ABC-8765.550W.LINK:443/');
  const second=await queue(await version('https://deployment-def-8765.550w.link'));
  const repeat=await queue(rotated),aliased=await queue(alias);
  expect(await claimedIds(repeat)).toEqual([]);
  expect(await claimedIds(aliased)).toEqual([]);
  const foreignVersion=await version(endpointA,randomUUID(),1,'minimax','minimax_video');
  for(const invalid of [null,'suanli-pool','not-a-uuid',randomUUID(),connection,foreignVersion,await version(endpointA+'/invalid')]){
   expect(await claimedIds(await queue(invalid)),String(invalid)).toEqual([]);
  }
  const {rows:[secondTask]}=await claim(second);
  expect(secondTask).toMatchObject({task_id:second,input_snapshot:{runtime_constraints:{resource_limits:expect.arrayContaining([
   {key:'adapter:suanli:suanli_h3_video',limit:3},
   {key:'generation:video',limit:3},
   {key:'connection:suanli:h3:https://deployment-def-8765.550w.link',limit:1},
  ])}}});
  const third=await queue(await version('https://deployment-ghi-8765.550w.link'));
  await admin.query("UPDATE public.worker_generation_routes SET capacity=2 WHERE provider='suanli'");
  expect(await claimedIds(third)).toEqual([]);
  await admin.query("UPDATE public.worker_generation_routes SET capacity=3 WHERE provider='suanli'");
  const other=await queue(randomUUID(),'minimax','minimax_video');
  expect(await claimedIds(other,2)).toEqual([]);
  const {rows:[otherTask]}=await claim(other);
  expect(otherTask.input_snapshot.runtime_constraints.resource_limits).toEqual([
   {key:'adapter:minimax:minimax_video',limit:2},
   {key:`connection:${otherTask.input_snapshot.credential_ref}`,limit:2},
   {key:'generation:video',limit:3},
   {key:'provider:minimax',limit:2},
  ]);
  expect(await claimedIds(third)).toEqual([]); // three video slots shared across providers
  await admin.query("UPDATE public.tasks SET status='completed' WHERE id=$1",[first]);
  // After A's lease is released, both spellings compete for one deployment.
  const raced=(await Promise.all([claimedIds(repeat),claimedIds(aliased)])).flat();
  expect(raced).toHaveLength(1);
  expect([repeat,aliased]).toContain(raced[0]);
  // Allow a spare global slot to distinguish endpoint exclusion from aggregate limits.
  await admin.query("UPDATE public.tasks SET status='completed' WHERE id=$1",[other]);
  expect(await claimedIds(raced[0]===repeat?aliased:repeat)).toEqual([]);
  expect(await claimedIds(third)).toEqual([third]);
  const excess=await queue(await version('https://deployment-jkl-8765.550w.link'));
  expect(await claimedIds(excess)).toEqual([]);
  await expect(worker.query('SELECT public.suanli_h3_endpoint_key($1)',[rotated])).rejects.toMatchObject({code:'42501'});
 }finally{await Promise.all([admin.end(),worker.end()]);c.sql('DROP DATABASE '+database+' WITH (FORCE)','postgres');}
},60_000);
