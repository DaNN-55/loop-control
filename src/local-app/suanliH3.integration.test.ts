// @vitest-environment node
import {it,expect,vi} from 'vitest';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {readFile,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {setTimeout as wait} from 'node:timers/promises';
import {nativeWorkerPort} from './workerDatabase';
import {executeWorkspaceDeliveryWorker} from '../worker/workspaceDeliveryWorker';
import type {ClaimedTaskRow} from '../orchestration/workerDispatch';
import {join} from 'node:path';
import {narrationFixture} from './workspaceNarration.fixture';
import {workspaceTestMedia} from './workspaceTestMedia.fixture';
import {LocalConnections} from './connections';
import {createProviderProbe} from './providerProbe';
import {createWorkspaceGenerationFetcher} from './providerNetwork';
import type {SecretStore} from './connectionPorts';

const seam=vi.hoisted(()=>({ports:undefined as Awaited<ReturnType<typeof import('./narrationWorker').narrationPorts>>|undefined}));
vi.mock('./narrationWorker',async original=>{
 const actual=await original<typeof import('./narrationWorker')>();
 return {...actual,narrationPorts:async(...args:Parameters<typeof actual.narrationPorts>)=>seam.ports??actual.narrationPorts(...args)};
});
const exec=promisify(execFile);
const provider='suanli',adapter='suanli_h3_video',model='MiniMax-H3-Turbo';
const taskId='00000000-0000-4000-8000-000000000001';

it.skipIf(process.env.LOOP_WORKSPACE_ACCEPTANCE!=='1')('probes, submits once, resumes and delivers a five-second H3 video through the Owner API and Worker',async()=>{
 const baseUrl='https://deployment-example-8765.550w.link',standbyUrl='https://deployment-standby-8765.550w.link',apiKey='a'.repeat(64),values=new Map<string,string>();
 const store:SecretStore={mode:'keychain',async putImmutable(id,value){values.set(id,value);},async get(id){const value=values.get(id);if(!value)throw Error('Missing fixture secret');return value;}};
 const calls:string[]=[];
 let primaryReady=true,standbyReady=false;
 const verify=createProviderProbe({directory:'',policySha256:''},async(url,init)=>{
  const target=new URL(String(url));
  expect([baseUrl,standbyUrl]).toContain(target.origin);
  expect(target.pathname+target.search).toBe('/v2/query/video_generation?page_num=1&page_size=1');
  expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer '+apiKey);
  return (target.origin===baseUrl?primaryReady:standbyReady)?Response.json({items:[]}):Response.json({items:[]},{status:503});
 },undefined,{workspaceGenerationFromConnections:true});
 const f=await narrationFixture(undefined,undefined,false,true,{connections:pool=>new LocalConnections(pool,store,verify),migrations:['db/current/235-suanli-h3-video.sql']});
 const deliveryWorker=f.workerPool();
 try{
  const boardPath=join(f.assetRoot,f.boardPath),board=JSON.parse(await readFile(boardPath,'utf8'));
  board.shots=[{...board.shots[0],durationSeconds:5}];
  const boardBytes=Buffer.from(JSON.stringify(board));await writeFile(boardPath,boardBytes);
  await f.c.query('UPDATE public.artifacts SET sha256=$2,file_size=$3 WHERE episode_id=$1 AND relative_path=$4',[f.episode,createHash('sha256').update(boardBytes).digest('hex'),boardBytes.length,f.boardPath]);
  await f.c.query('UPDATE public.review_packages SET context_snapshot=$2 WHERE id=$1',[f.board,{worker_result:{storyboard:board}}]);
  const prepared=await f.request('prepareWorkspace',{reviewPackageId:f.board,expectedScriptRevisionId:f.script});expect(prepared.status,JSON.stringify(prepared.body)).toBe(200);
  const saved=await f.post('connections','create',{name:'共绩 H3 验收',provider,adapter,secret:JSON.stringify({baseUrl,apiKey})});
  expect(saved.status,JSON.stringify(saved.body)).toBe(200);
  expect(saved.body.connection.endpoint).toBe(baseUrl);
  expect(JSON.stringify(saved.body)).not.toContain(apiKey);
  const standby=await f.post('connections','create',{name:'共绩 H3 备用验收',provider,adapter,secret:JSON.stringify({baseUrl:standbyUrl,apiKey})});
  expect(standby.status,JSON.stringify(standby.body)).toBe(200);
  const checked=await f.post('connections','verify',{connectionId:saved.body.connection.id});
  expect(checked.body.ready,JSON.stringify(checked.body)).toBe(true);

  const mp4=join(f.root,'controlled-suanli-result.mp4');
  await exec('ffmpeg',['-nostdin','-v','error','-f','lavfi','-i','testsrc2=s=768x1344:r=24','-f','lavfi','-i','sine=frequency=440:sample_rate=32000','-t','5','-c:v','libx264','-c:a','aac',mp4]);
  const output=await readFile(mp4);
  let providerTaskId:string|undefined,downloadReady=false;
  const fetcher=createWorkspaceGenerationFetcher(provider,{reserve:async()=>{},videoTaskId:()=>providerTaskId},async(url,init)=>{
   const path=new URL(url).pathname;
   expect(new URL(url).origin).toBe(standbyUrl);
   expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer '+apiKey);
   calls.push(path);
   if(init?.method==='POST'){
    expect(JSON.parse(String(init.body))).toMatchObject({model,duration:5,resolution:'768P',content:[{type:'text',text:expect.stringContaining('首帧')},{role:'first_frame',image_url:{url:expect.stringMatching(/^data:image\/png;base64,/)}}]});
    providerTaskId=taskId;
    return Response.json({task_id:taskId},{status:202});
   }
   if(path.endsWith('/result')){
    if(!downloadReady)throw Error('Controlled download interrupted');
    return new Response(new Uint8Array(output),{headers:{'Content-Type':'video/mp4'}});
   }
   return Response.json({task:{status:'succeeded'}});
  });
  seam.ports={mode:'controlled',store,fetcher};
  await f.authorize();
  const imported=await f.request('importMaterial',{materialType:'image',sourceKind:'file',sourcePath:'first-frame.png',mimeType:'image/png',contentBase64:(await readFile(workspaceTestMedia('still-striped.png'))).toString('base64'),isMainScript:false,materialPurpose:'visual_reference'});
  expect(imported.status,JSON.stringify(imported.body)).toBe(200);
  const promptFile=join(f.root,'prompt.txt');
  await writeFile(promptFile,'以首帧开始，镜头缓慢推进。\n');
  const cliOptions={env:{...process.env,LOOP_CONTROL_ORIGIN:f.origin,LOOP_OWNER_SESSION:f.token},timeout:55_000};
  const submit=(...args:string[])=>exec(process.execPath,['scripts/suanli/submit.mjs',...args],cliOptions);
  const dispatch=['dispatch','--connection',saved.body.connection.id,'--fallback-connection',standby.body.connection.id,'--episode',f.episode,'--first-frame',imported.body.id,'--prompt-file',promptFile,'--reservation-cents','33'];
  const checkedFromCli=JSON.parse((await submit('check','--connection',saved.body.connection.id)).stdout);
  expect(checkedFromCli).toMatchObject({state:'ready',connectionVersionId:saved.body.connection.current_version_id});
  primaryReady=false;
  await expect(submit(...dispatch,'--submit')).rejects.toThrow(/探活未通过/);
  expect((await f.read()).visualTasks).toHaveLength(0);
  expect(calls).toEqual([]);
  standbyReady=true;
  const preview=JSON.parse((await submit(...dispatch)).stdout);
  expect(preview).toMatchObject({state:'preview',health:{switched:true,connectionVersionId:standby.body.connection.current_version_id,failedChecks:[{connectionId:saved.body.connection.id}]},summary:{provider,model,reservationCents:33}});
  expect((await f.read()).visualTasks).toHaveLength(0);

  const receipts=(await Promise.all([submit(...dispatch,'--submit'),submit(...dispatch,'--submit')])).map(result=>JSON.parse(result.stdout));
  expect(receipts.map(row=>row.state).sort()).toEqual(['existing','queued']);
  expect(receipts[0].taskId).toBe(receipts[1].taskId);
  expect(receipts.find(row=>row.state==='queued')).toMatchObject({health:{switched:true},connectionVersionId:standby.body.connection.current_version_id});
  const workspace=await f.read();
  expect(workspace.visualTasks).toHaveLength(1);
  const task=workspace.visualTasks[0];
  expect(task.taskId).toBe(receipts[0].taskId);
  await writeFile(promptFile,'这是另一条生成提示词。');
  await expect(submit(...dispatch,'--submit')).rejects.toThrow(/已有生成记录/);
  expect((await f.read()).visualTasks).toHaveLength(1);
  await writeFile(promptFile,'以首帧开始，镜头缓慢推进。');
  expect((await f.execute(task.taskId,false))?.status).toBe('failed');
  expect((await f.read()).visualTasks[0]).toMatchObject({canResume:true,providerTaskId:taskId});
  const original=JSON.parse((await submit(...dispatch,'--submit')).stdout);
  expect(original).toMatchObject({state:'existing',providerTaskId:taskId,taskId:task.taskId,status:'failed'});
  const cliArgs=['scripts/suanli/deliver.mjs','--deliver','--resume-download','--wait-seconds','45','--yuan-per-second','0.000903',f.episode,task.taskId];
  const delivery=exec(process.execPath,cliArgs,cliOptions);void delivery.catch(()=>{});
  await vi.waitFor(async()=>expect((await f.read()).visualTasks[0].status).toBe('ready'),{timeout:5000});
  downloadReady=true;
  await f.execute(task.taskId);
  const workspaceAfter=await f.read();
  expect(workspaceAfter.visualTasks.find((entry:{taskId:string})=>entry.taskId===task.taskId).status).toBe('completed');
  const candidate=workspaceAfter.visualCandidates.find((entry:{taskId:string})=>entry.taskId===task.taskId);
  expect(await readFile(join(f.assetRoot,candidate.relativePath))).toEqual(output);
  let queuedDelivery;
  for(let attempt=0;attempt<100;attempt++){
   queuedDelivery=(await f.read()).deliveries.find((item:{status:string})=>item.status==='ready');
   if(queuedDelivery)break;
   await wait(250);
  }
  expect(queuedDelivery).toBeDefined();
  const [published]=await nativeWorkerPort(deliveryWorker).rpc('claim_next_worker_task',{p_task_id:queuedDelivery.taskId,p_worker_capacity:1}) as ClaimedTaskRow[];
  expect((await executeWorkspaceDeliveryWorker(deliveryWorker,f.assetRoot,published)).status).toBe('completed');
  const result=JSON.parse((await delivery).stdout);
  expect(result).toMatchObject({state:'delivered',resumedDownload:true,providerTaskId:taskId,final:{videoSeconds:5},costs:{reservationCents:33,submittedToSavedEstimateYuan:expect.any(Number)}});
  expect(result.timings.submittedToSavedSeconds).toBeGreaterThan(0);
  const rerun=JSON.parse((await exec(process.execPath,cliArgs,cliOptions)).stdout);
  expect(rerun.resumedDownload).toBe(false);
  expect(rerun.deliveryId).toBe(result.deliveryId);
  expect(rerun.exportId).toBe(result.exportId);
  expect(calls).toEqual(['/v2/video_generation','/v2/query/video_generation/'+taskId,'/v2/query/video_generation/'+taskId+'/result','/v2/query/video_generation/'+taskId,'/v2/query/video_generation/'+taskId+'/result']);
 }finally{seam.ports=undefined;await deliveryWorker.end();await f.close();}
},85_000);
