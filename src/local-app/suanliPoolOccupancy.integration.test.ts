// @vitest-environment node
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,mkdirSync,realpathSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Client} from 'pg';
import {afterAll,beforeAll,expect,it} from 'vitest';
import {freshSchemaTransaction,loadSchemaCatalog} from './schemaMigrations';

const bin=process.env.LOOP_TEST_POSTGRES_BIN;
let root:string|undefined,db:Client,worker:Client,started=false;
const run=(tool:string,args:string[])=>execFileSync(join(bin!,tool),args,{env:{PATH:process.env.PATH,HOME:root,LC_ALL:'C'},stdio:'pipe'});
beforeAll(async()=>{
 if(!bin)return;
 root=mkdtempSync(join(realpathSync(tmpdir()),'loop-h3-hold-'));
 const data=join(root,'db'),socket=join(root,'sock');mkdirSync(socket,{mode:0o700});
 run('initdb',['-D',data,'-U','postgres','-A','trust','--no-locale','-E','UTF8']);
 run('pg_ctl',['-D',data,'-l',join(root,'pg.log'),'-o',`-k ${socket} -p 5432 -h ''`,'-w','start']);started=true;
 db=new Client({host:socket,port:5432,user:'postgres',database:'postgres'});await db.connect();
 await db.query('CREATE ROLE loop_app LOGIN; CREATE ROLE loop_worker LOGIN; CREATE ROLE loop_owner NOLOGIN; CREATE ROLE loop_anonymous NOLOGIN; GRANT loop_owner TO loop_app');
 const catalog=loadSchemaCatalog(process.cwd());
 await db.query(freshSchemaTransaction({...catalog,current:catalog.current.filter(m=>m.version.slice(0,3)<='240')}));
 await db.query(`INSERT INTO public.worker_scheduler_settings(singleton,capacity) VALUES(true,4) ON CONFLICT(singleton) DO UPDATE SET capacity=4;
  INSERT INTO public.worker_generation_routes(provider,adapter,kind,capacity) VALUES('suanli','suanli_h3_video','video',4)`);
 worker=new Client({host:socket,port:5432,user:'loop_worker',database:'postgres'});await worker.connect();
},30_000);
afterAll(async()=>{
 await worker?.end();await db?.end();
 if(root){
  if(realpathSync(root)!==root||!root.startsWith(join(realpathSync(tmpdir()),'loop-h3-hold-')))throw Error('Unexpected isolated PostgreSQL fixture path');
  if(started)run('pg_ctl',['-D',join(root,'db'),'-m','fast','-w','stop']);
  rmSync(root,{recursive:true});
 }
});

it.skipIf(!bin)('installs the bounded endpoint occupancy seam without granting a worker raw access',async()=>{
 const {rows:[row]}=await db.query(`SELECT to_regprocedure('local_identity.suanli_h3_endpoint_held(text,uuid)')::text fn,
  to_regclass('local_identity.suanli_h3_endpoint_holds')::text relation`);
 expect(row).toEqual({fn:'local_identity.suanli_h3_endpoint_held(text,uuid)',relation:'local_identity.suanli_h3_endpoint_holds'});
 await expect(worker.query('SELECT * FROM local_identity.suanli_h3_endpoint_holds')).rejects.toMatchObject({code:'42501'});
});

const sha='a'.repeat(64);
async function workspace(label:string){
 const [owner,account,blueprint,episode,script,prep,work]=Array.from({length:7},()=>randomUUID());
 await db.query('INSERT INTO local_identity.owners(id,email) VALUES($1,$2)',[owner,label+'@example.invalid']);
 await db.query("INSERT INTO public.accounts(id,slug,name,timezone) VALUES($1,$2,$2,'UTC')",[account,label]);
 await db.query("INSERT INTO public.account_blueprint_versions(id,account_id,version,policy,is_active) VALUES($1,$2,1,'{}',true)",[blueprint,account]);
 await db.query("INSERT INTO public.account_memberships(account_id,user_id,role) VALUES($1,$2,'owner')",[account,owner]);
 await db.query("INSERT INTO public.episodes(id,account_id,blueprint_version_id,title,stage) VALUES($1,$2,$3,$4,'script_approved')",[episode,account,blueprint,label]);
 await db.query(`INSERT INTO public.production_material_revisions(id,episode_id,revision_number,material_type,source_kind,source_path,storage_path,mime_type,sha256,file_size,is_main_script,created_by,material_purpose)
  VALUES($1,$2,1,'script','paste','script.md','script.md','text/markdown',$3,1,true,$4,'main_script')`,[script,episode,sha,owner]);
 await db.query('UPDATE public.episodes SET main_script_revision_id=$1 WHERE id=$2',[script,episode]);
 await db.query('INSERT INTO local_identity.input_episodes(episode_id,owner_id,enabled,media_enabled) VALUES($1,$2,true,true)',[episode,owner]);
 await db.query(`INSERT INTO local_identity.production_preparation_revisions(id,episode_id,script_revision_id,script_sha256,revision_number,origin,source_format,manifest,content_sha256,created_by)
  VALUES($1,$2,$3,$4,1,'script','production-preparation/v1','{"version":"production-preparation/v1"}',$4,$5)`,[prep,episode,script,sha,owner]);
 await db.query(`INSERT INTO local_identity.production_workspaces(id,episode_id,script_revision_id,bindings,project_path,project_sha256,content_sha256,project_size,preparation_revision_id)
  VALUES($1,$2,$3,'[]','project.json',$4,$4,1,$5)`,[work,episode,script,sha,prep]);
 await db.query(`INSERT INTO local_identity.script_productions(episode_id,owner_id,script_revision_id,script_sha256,plan,enabled,authorization_hash,authorized_at)
  VALUES($1,$2,$3,$4,'{}',true,$4,now())`,[episode,owner,script,sha]);
 return {owner,account,episode,script,prep,work};
}
async function version(owner:string,label:string,endpoint:string){
 const id=randomUUID(),connection=randomUUID();
 await db.query('BEGIN');
 try{
  await db.query(`INSERT INTO public.external_connections(id,provider,adapter,name,created_by,current_version_id,endpoint)
   VALUES($1,'suanli','suanli_h3_video',$2,$3,$4,$5)`,[connection,label,owner,id,endpoint]);
  await db.query(`INSERT INTO public.external_connection_versions(id,connection_id,version,provider,adapter,endpoint,vault_secret_id)
   VALUES($1,$2,1,'suanli','suanli_h3_video',$3,$4)`,[id,connection,endpoint,randomUUID()]);
  await db.query('COMMIT');
 }catch(error){await db.query('ROLLBACK');throw error;}
 return id;
}
async function queue(f:Awaited<ReturnType<typeof workspace>>,credential:string,queuedBudget=false){
 const id=randomUUID(),candidate=randomUUID(),shot='shot-'+id;
 await db.query('INSERT INTO local_identity.production_shots(episode_id,shot_id) VALUES($1,$2)',[f.episode,shot]);
 await db.query(`INSERT INTO local_identity.production_shot_versions(preparation_revision_id,episode_id,shot_id,position,origin,baseline_text,snapshot)
  VALUES($1,$2,$3,(SELECT count(*)+1 FROM local_identity.production_shot_versions WHERE preparation_revision_id=$1),'script','test','{}')`,[f.prep,f.episode,shot]);
 const snapshot={requested_by:f.owner,provider:'suanli',executor:{provider:'suanli',adapter:'suanli_h3_video'},credential_ref:credential,shot:{id:shot},
  workspace_visual_request_id:candidate,output:{relative_path:`episodes/${f.episode}/${id}.mp4`,required_artifact_types:['shot_video']},
  production_preparation:{version:'production-preparation-ref/v1',workspace_id:f.work,preparation_revision_id:f.prep,script_revision_id:f.script,shot_id:shot}};
 await db.query(`INSERT INTO public.tasks(id,episode_id,task_type,input_snapshot,budget_limit_cents,max_attempts,provider,model)
  VALUES($1,$2,'generate_shot_video',$3,33,3,'suanli','MiniMax-H3-Turbo')`,[id,f.episode,snapshot]);
 await db.query(`INSERT INTO local_identity.workspace_visual_candidates(id,workspace_id,episode_id,clip_id,shot_id,target_item_id,input_fingerprint,target_snapshot,request_snapshot,task_id)
  VALUES($1,$2,$3,$1,$4,$4,$5,'{}',$6,$7)`,[candidate,f.work,f.episode,shot,sha,{kind:'video',authorizationHash:sha,...(queuedBudget?{batchId:randomUUID()}:{})},id]);
 if(queuedBudget)await db.query("INSERT INTO public.paid_generation_reservations(task_id,account_id,kind,reserved_cents,request_state) VALUES($1,$2,'video',33,'queued')",[id,f.account]);
 return id;
}
const claim=async(task:string)=>(await worker.query('SELECT * FROM local_identity.claim_managed_worker_task($1,4)',[task])).rows;
type Claim={task_id:string;attempt:number;lease_token:string;input_snapshot:{output:{relative_path:string}}};
const fence=(task:Claim)=>[task.task_id,task.attempt,task.lease_token] as const;
const reserve=async(task:Parameters<typeof fence>[0])=>(await worker.query('SELECT local_identity.reserve_workspace_configured_video($1,$2,$3) result',[...fence(task)])).rows[0].result;
const record=(task:Parameters<typeof fence>[0],providerId:string)=>worker.query('SELECT local_identity.record_wan_submission($1,$2,$3,$4)',[...fence(task),providerId]);
const report=(task:Claim,options:{code?:string;retry?:boolean;success?:boolean;blocked?:boolean}={})=>{
 const [p_task_id,p_attempt,p_lease_token]=fence(task),success=!!options.success;
 const p_result={version:'worker-result/v1',taskId:p_task_id,status:success?'completed':options.blocked?'blocked':'failed',actualCostCents:0,nextStep:'test',
  validation:{passed:success,checks:[]},retry:{shouldRetry:!!options.retry,reason:'test'},blockers:options.code?[{code:options.code,detail:'test'}]:[],
  artifacts:success?[{artifactType:'shot_video',relativePath:task.input_snapshot.output.relative_path,sha256:sha,fileSize:1}]:[]};
 return worker.query("SELECT local_identity.execute_managed_worker_command('report_worker_result',$1)",[{p_task_id,p_attempt,p_lease_token,p_result}]);
};
const expire=(id:string)=>db.query("UPDATE public.tasks SET claimed_at=clock_timestamp()-interval '31 minutes' WHERE id=$1",[id]);

it.skipIf(!bin)('keeps a possibly sent batch occupied across lease expiry and generic rejection, without blocking a distinct gateway',async()=>{
 const a=await workspace('unknown-a'),b=await workspace('unknown-b'),origin='https://deployment-unknown-8765.550w.link';
 const first=await version(a.owner,'first',origin),alias=await version(b.owner,'alias',origin+':443/'),other=await version(b.owner,'other','https://deployment-other-8765.550w.link');
 const id=await queue(a,first,true),blocked=await queue(b,alias),free=await queue(b,other);
 const [initial]=await claim(id);expect(initial).toBeDefined();
 expect(await reserve(initial)).toMatchObject({new:true,provider_task_id:null,request_state:'submitting'});
 await expire(id);
 expect(await claim(blocked)).toEqual([]);
 await expect(record(initial,'stale-id')).rejects.toMatchObject({code:'42501'});
 // Advance past the normal retry backoff without sleeping.
 await db.query("UPDATE public.tasks SET available_at=clock_timestamp() WHERE id=$1",[id]);
 const [recovered]=await claim(id);expect(recovered).toBeDefined();
 expect(recovered.lease_token).not.toBe(initial.lease_token);
 expect(await reserve(recovered)).toMatchObject({new:false,provider_task_id:null,request_state:'submitting'});
 await report(recovered,{code:'VIDEO_PROVIDER_REJECTED',retry:true});
 expect(await claim(blocked)).toEqual([]);
 await db.query("UPDATE public.tasks SET available_at=clock_timestamp() WHERE id=$1",[id]);
 const [withoutReceipt]=await claim(id);expect(withoutReceipt).toBeDefined();
 await report(withoutReceipt,{code:'VIDEO_GENERATION_FAILED',blocked:true});
 expect(await claim(blocked)).toEqual([]); // The blocked unknown result cannot release it either.
 const [independent]=await claim(free);expect(independent.task_id).toBe(free);
 await report(independent);
});

it.skipIf(!bin).each(['terminal','success'] as const)('resumes the original saved ID and frees only after fenced %s evidence',async(outcome)=>{
 const a=await workspace('receipt-'+outcome),origin=`https://deployment-${outcome}-8765.550w.link`;
 const credential=await version(a.owner,'first',origin),alias=await version(a.owner,'alias',origin+'/');
 const preDispatch=await queue(a,alias,true),id=await queue(a,credential),waiting=await queue(a,alias);
 const [leased]=await claim(preDispatch);expect(leased).toBeDefined();
 expect(await claim(id)).toEqual([]); // Live lease covers pre-dispatch work.
 await expire(preDispatch);
 const [initial]=await claim(id);expect(initial).toBeDefined(); // Queued-only reservation never held a slot.
 expect(await reserve(initial)).toMatchObject({new:true,request_state:'submitting'});
 await record(initial,'original-id');
 await report(initial,{retry:true});
 expect(await claim(waiting)).toEqual([]);
 // Advance normal retry backoff and claim the saved request, not another POST.
 await db.query("UPDATE public.tasks SET available_at=clock_timestamp() WHERE id=$1",[id]);
 const [resumed]=await claim(id);expect(resumed).toBeDefined();
 expect(await reserve(resumed)).toMatchObject({new:false,provider_task_id:'original-id'});
 await expect(report(initial,{code:'VIDEO_PROVIDER_TERMINAL_FAILURE'})).rejects.toMatchObject({code:'42501'});
 expect(await claim(waiting)).toEqual([]);
 await report(resumed,outcome==='terminal'?{code:'VIDEO_PROVIDER_TERMINAL_FAILURE'}:{success:true});
 const [next]=await claim(waiting);expect(next?.task_id).toBe(waiting);
 await report(next);
});
