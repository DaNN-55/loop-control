// @vitest-environment node
import {expect,it} from 'vitest';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {createWorkerTaskConsumer,type ClaimedTaskRow} from '../orchestration/workerDispatch';
import {runWorkspaceDeliveryProcess} from './workspaceDelivery.fixture';
import {storyE2eFixture} from './storyE2e.fixture';
import {nativeWorkerPort} from './workerDatabase';

const enabled=!!process.env.LOOP_TEST_CONTEXT_MODULE;
const migrations=[
 'db/current/228-storyboard-batch-video.sql','db/current/229-storyboard-batch-queued-reservations.sql',
 'db/current/230-storyboard-batch-images.sql','db/current/231-storyboard-batch-image-dispatch-target.sql',
 'db/current/232-worker-generation-scheduling.sql',
 'db/current/233-worker-video-capacity.sql',
 'db/current/234-worker-image-capacity.sql',
];
type Fixture=Awaited<ReturnType<typeof storyE2eFixture>>;

async function enableRoutes(f:Fixture){
 await f.c.query(`INSERT INTO public.worker_generation_routes(provider,adapter,kind,capacity) VALUES
  ('volcengine','seedance_video','video',2),('kling','kling_video','video',2),
  ('bailian','wan_video','video',2),('minimax','minimax_video','video',2),
  ('openai','openai_images','image',2),('volcengine_tts','volcengine_tts','speech',2)`);
}
const providers={
 seedance:{provider:'volcengine',adapter:'seedance_video',model:'doubao-seedance-2-0-260128',endpoint:'https://ark.cn-beijing.volces.com/api/v3'},
 kling:{provider:'kling',adapter:'kling_video',model:'kling-v3',endpoint:'https://api-singapore.klingai.com'},
 wan:{provider:'bailian',adapter:'wan_video',model:'wan2.6-i2v-flash',endpoint:'https://dashscope.aliyuncs.com'},
 minimax:{provider:'minimax',adapter:'minimax_video',model:'MiniMax-H3-Lite',endpoint:'https://api.minimax.io'},
};
async function addControlledVideo(f:Fixture,name:keyof typeof providers){
 const {provider,adapter,model,endpoint}=providers[name];
 const connection=randomUUID(),version=randomUUID(),secret=randomUUID();
 await f.c.query('BEGIN');
 try{
  await f.c.query("SELECT set_config('loop.owner_id',$1,true)",[f.owner]);
  await f.c.query('INSERT INTO public.external_connections(id,provider,adapter,name,created_by,current_version_id,endpoint) VALUES($1,$2,$3,$4,$5,$6,$7)',[connection,provider,adapter,name+' scheduler fixture',f.owner,version,endpoint]);
  await f.c.query('INSERT INTO public.external_connection_versions(id,connection_id,version,provider,adapter,endpoint,vault_secret_id) VALUES($1,$2,1,$3,$4,$5,$6)',[version,connection,provider,adapter,endpoint,secret]);
  await f.c.query("INSERT INTO local_identity.connection_bindings(version_id,owner_id,secret_ref,store_mode) VALUES($1,$2,$3,'keychain')",[version,f.owner,secret]);
  await f.c.query('INSERT INTO local_identity.connection_qualifications(version_id,owner_id,qualified) VALUES($1,$2,true)',[version,f.owner]);
  await f.c.query("INSERT INTO local_identity.connection_probe_evidence(version_id,owner_id,mode,outcome) VALUES($1,$2,'live','verified')",[version,f.owner]);
  await f.c.query('COMMIT');
 }catch(error){await f.c.query('ROLLBACK');throw error;}
 return {capability:'video',provider,adapter,model,connectionVersionId:version};
}

async function submit(f:Fixture,kind:string,shotIds:string[],common:Record<string,unknown>,drafts:unknown[]=[]):Promise<string[]>{
 const w=await f.read();
 const review=await f.ok(f.send('prepareStoryboardBatch',{kind,shotIds,common,drafts}));
 expect(review.items.map((i:{state:string;reason?:string})=>[i.state,i.reason])).toEqual(shotIds.map(()=>['ready',undefined]));
 const receipt=await f.ok(f.post('episode-commands','confirmStoryboardBatch',{episodeId:f.episode,workspaceId:w.id,confirmationId:review.confirmationId,shotIds}));
 expect(receipt.status).toBe('submitted');
 return receipt.items.map((i:{taskId:string})=>i.taskId);
}
const speech=(f:Fixture)=>({selection:f.selections.speech,voice:'zh_female_vv_uranus_bigtts',languageCode:'zh-CN',speakingRate:1});
const claim=(worker:ReturnType<Fixture['workerPool']>)=>nativeWorkerPort(worker).rpc('claim_next_worker_task',{p_task_id:null,p_worker_capacity:4}) as Promise<ClaimedTaskRow[]>;

it.skipIf(!enabled)('runs five GPT Image tasks, queues the sixth, and fills the freed slot',async()=>{
 const f=await storyE2eFixture({migrations});
 const worker=f.workerPool();
 try{
  await f.c.query('UPDATE public.worker_scheduler_settings SET capacity=8');
  await enableRoutes(f);
  await f.c.query("UPDATE public.worker_generation_routes SET capacity=5 WHERE provider='openai'");
  let w=await f.read();
  while(w.clips.length<6)w=await f.ok(f.send('editWorkspaceStructure',{operation:{kind:'insert',afterShotId:w.clips.at(-1)!.shotId,text:'晨光从窗户照进安静的房间'}}));
  const images=await submit(f,'image',w.clips.map(clip=>clip.shotId),{selection:f.selections.image},w.clips.map(clip=>({
   shotId:clip.shotId,targetItemId:clip.itemId,preparationRevisionId:w.preparationRevisionId,
   prompt:'晨光从窗户照进安静的房间',
  })));
  const poll=()=>nativeWorkerPort(worker).rpc('claim_next_worker_task',{p_task_id:null,p_worker_capacity:8}) as Promise<ClaimedTaskRow[]>;
  const initial=(await Promise.all(Array.from({length:6},poll))).flat();
  expect(initial).toHaveLength(2);
  await f.c.query("INSERT INTO public.worker_resource_ceilings(resource_key,capacity) VALUES('generation:image',5)");
  const additional=(await Promise.all(Array.from({length:6},poll))).flat();
  const active=[...initial,...additional];
  expect(active).toHaveLength(5);
  expect(active.every(task=>images.includes(task.task_id)&&task.provider==='openai')).toBe(true);
  expect(await poll()).toEqual([]);
  const execute=(task:ClaimedTaskRow)=>runWorkspaceDeliveryProcess(f,task,{mountPath:f.volume.mountPath,media:{mode:'controlled',modulePath:join(f.root,'story-provider.mjs')}});
  const [finished,...remaining]=active;
  const result=await execute(finished);
  expect(result.status).toBe('completed');
  const waiting=images.find(id=>!active.some(task=>task.task_id===id));
  const replacement=await poll();
  expect(replacement.map(task=>task.task_id)).toEqual([waiting]);
  const completed=await Promise.all([...remaining,...replacement].map(execute));
  expect(completed.map(task=>task.status)).toEqual(Array(5).fill('completed'));
  const submissions=(await readFile(f.submissions,'utf8')).trim().split('\n');
  expect(submissions).toHaveLength(6);
  expect(submissions.every(line=>new URL(JSON.parse(line).url).hostname==='api.openai.com')).toBe(true);
 }finally{await worker.end();await f.close();}
},90000);

it.skipIf(!enabled).each(['wan-only','mixed'] as const)('shares five video slots in %s mode and keeps two image slots available',async mode=>{
 const f=await storyE2eFixture({migrations});
 const worker=f.workerPool();
 const claimed:ClaimedTaskRow[]=[];
 let finish=()=>{};
 const execution=new Promise<void>(resolve=>{finish=resolve;});
 const consumer=createWorkerTaskConsumer({projectRoot:process.cwd(),database:nativeWorkerPort(worker),concurrency:8,environment:{}},{
  prepare:async()=>{},execute:async task=>{claimed.push(task);await execution;},
 },()=>{});
 try{
  await f.c.query('UPDATE public.worker_scheduler_settings SET capacity=8');
  await enableRoutes(f);
  await f.c.query("UPDATE public.worker_generation_routes SET capacity=5 WHERE provider IN ('bailian','minimax')");
  let w=await f.read();
  while(w.clips.length<6)w=await f.ok(f.send('editWorkspaceStructure',{operation:{kind:'insert',afterShotId:w.clips.at(-1)!.shotId,text:'并发测试镜头'}}));
  for(const clip of w.clips)await f.ok(f.send('setWorkspaceNarrationEnabled',{clipId:clip.id,enabled:false,voiceMode:'none'}));
  const enqueue=async(name:'wan'|'minimax',start:number,end?:number)=>{
   const selection=await addControlledVideo(f,name);
   const current=await f.read(),picked=current.clips.slice(start,end);
   return submit(f,'video',picked.map(clip=>clip.shotId),{selection,durationSeconds:5},picked.map(clip=>({
    shotId:clip.shotId,targetItemId:clip.itemId,preparationRevisionId:current.preparationRevisionId,
    inputs:{firstFrameMaterialRevisionId:f.materials.first.id,prompt:'测试并发，固定首帧'},
   })));
  };
  const video=mode==='wan-only'?await enqueue('wan',0):[...await enqueue('wan',0,3),...await enqueue('minimax',3)];
  const images=await submit(f,'image',w.clips.slice(0,2).map(clip=>clip.shotId),{selection:f.selections.image});
  await consumer.scan();
  expect(claimed.filter(task=>video.includes(task.task_id))).toHaveLength(2);
  expect(claimed.filter(task=>images.includes(task.task_id))).toHaveLength(2);
  await f.c.query("INSERT INTO public.worker_resource_ceilings(resource_key,capacity) VALUES('generation:video',5)");
  await consumer.scan();
  expect(claimed).toHaveLength(7);
  const videos=claimed.filter(task=>video.includes(task.task_id));
  expect(videos).toHaveLength(5);
  expect(new Set(videos.map(task=>task.provider))).toEqual(new Set(mode==='wan-only'?['bailian']:['bailian','minimax']));
  await consumer.scan();
  expect(claimed).toHaveLength(7);
 }finally{finish();await consumer.settled();await worker.end();await f.close();}
},90000);

it.skipIf(!enabled).each([['seedance','seedance'],['seedance','kling'],['wan','minimax']] as const)('claims %s + %s video and uses both image slots in the real database scheduler',async (left,right)=>{
 const f=await storyE2eFixture({migrations});
 try{
  await f.c.query('UPDATE public.worker_scheduler_settings SET capacity=4');
  const [first,second]=(await f.read()).clips;
  for(const clip of [first,second])await f.ok(f.send('setWorkspaceNarrationEnabled',{clipId:clip.id,enabled:false,voiceMode:'none'}));
  const initial=left==='seedance'?f.selections.video:await addControlledVideo(f,left);
  const other=left===right?initial:await addControlledVideo(f,right);
  const firstVideo=await submit(f,'video',[first.shotId],{selection:initial,durationSeconds:5});
  const secondVideo=await submit(f,'video',[second.shotId],{selection:other,durationSeconds:5});
  const images=await submit(f,'image',[first.shotId,second.shotId],{selection:f.selections.image});
  const worker=f.workerPool();
  const baseline=(await Promise.all(Array.from({length:4},()=>claim(worker)))).flat();
  expect(baseline.map(t=>t.task_id)).toHaveLength(left===right?2:3);
  expect(baseline.filter(t=>t.provider==='openai')).toHaveLength(1);
  await enableRoutes(f);
  const extra=(await Promise.all(Array.from({length:4},()=>claim(worker)))).flat();
  const all=baseline.concat(extra);
  expect(all.map(t=>t.task_id).sort()).toEqual([...firstVideo,...secondVideo,...images].sort());
  expect((await claim(worker))).toEqual([]);
  const active=(await f.c.query("SELECT provider,count(*)::integer count FROM public.tasks WHERE status='running' GROUP BY provider ORDER BY provider")).rows;
  const counts:Record<string,number>={openai:2};
  for(const name of [left,right])counts[providers[name].provider]=(counts[providers[name].provider]??0)+1;
  expect(Object.fromEntries(active.map(r=>[r.provider,r.count]))).toEqual(counts);
 }finally{await f.close();}
},90000);

it.skipIf(!enabled)('serves a later voice on the next free slot while an older image waits',async()=>{
 const f=await storyE2eFixture({migrations});
 try{
  await f.c.query('UPDATE public.worker_scheduler_settings SET capacity=1');
  await enableRoutes(f);
  const [first,second]=(await f.read()).clips;
  for(const clip of [first,second])await f.ok(f.send('setWorkspaceNarrationEnabled',{clipId:clip.id,enabled:true,voiceMode:'tts'}));
  const images=await submit(f,'image',[first.shotId,second.shotId],{selection:f.selections.image});
  const worker=f.workerPool();
  const [running]=await claim(worker);
  expect(images).toContain(running.task_id);
  const [voice]=await submit(f,'speech',[first.shotId],speech(f));
  expect(await claim(worker)).toEqual([]);
  expect((await f.c.query("SELECT status FROM public.tasks WHERE id=$1",[running.task_id])).rows[0].status).toBe('running');
  const result=await runWorkspaceDeliveryProcess(f,running,{mountPath:f.volume.mountPath,media:{mode:'controlled',modulePath:join(f.root,'story-provider.mjs')}});
  expect(result.status).toBe('completed');
  expect((await claim(worker))[0].task_id).toBe(voice);
  expect((await f.c.query("SELECT status FROM public.tasks WHERE id=$1",[images.find(id=>id!==running.task_id)])).rows[0].status).toBe('ready');
 }finally{await f.close();}
},90000);


it.skipIf(!enabled).each(['provider','quota'] as const)('shares a %s limit between two separately verified connection versions',async scope=>{
 const f=await storyE2eFixture({migrations});
 try{
  await f.c.query('UPDATE public.worker_scheduler_settings SET capacity=4');
  await enableRoutes(f);
  if(scope==='provider'){
   await f.c.query("INSERT INTO public.worker_resource_ceilings(resource_key,capacity) VALUES('provider:volcengine',1)");
  }else{
   await f.c.query("INSERT INTO public.worker_resource_ceilings(resource_key,capacity) VALUES('quota:fixture-video',1)");
   await f.c.query("UPDATE public.worker_generation_routes SET quota_key='quota:fixture-video' WHERE provider IN ('volcengine','kling')");
  }
  const [first,second]=(await f.read()).clips;
  for(const clip of [first,second])await f.ok(f.send('setWorkspaceNarrationEnabled',{clipId:clip.id,enabled:false,voiceMode:'none'}));
  const other=await addControlledVideo(f,scope==='provider'?'seedance':'kling');
  expect(other.connectionVersionId).not.toBe(f.selections.video.connectionVersionId);
  const [one]=await submit(f,'video',[first.shotId],{selection:f.selections.video,durationSeconds:5});
  const [two]=await submit(f,'video',[second.shotId],{selection:other,durationSeconds:5});
  const worker=f.workerPool(),claimed=(await Promise.all([claim(worker),claim(worker)])).flat();
  expect(claimed).toHaveLength(1);
  const remaining=claimed[0].task_id===one?two:one;
  expect((await f.c.query('SELECT status FROM public.tasks WHERE id=$1',[remaining])).rows[0].status).toBe('ready');
  expect(await claim(worker)).toEqual([]);
 }finally{await f.close();}
},90000);
