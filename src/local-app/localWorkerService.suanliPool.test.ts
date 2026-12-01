// @vitest-environment node
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach,expect,it,vi} from 'vitest';
import {startNativeWorkerService,type NativeWorkerConfiguration} from './localWorkerService';
import {createWorkerDatabase} from './workerDatabase';
import {configuredKeychainStore} from './keychainStore';

vi.mock('./workerDatabase.js',async importOriginal=>({
 ...(await importOriginal<typeof import('./workerDatabase')>()),createWorkerDatabase:vi.fn(),
}));
vi.mock('./keychainStore.js',()=>({configuredKeychainStore:vi.fn()}));
vi.mock('./mediaDeployment.js',()=>({readMediaDeployment:vi.fn()}));
vi.mock('../orchestration/runtimeBuild.js',()=>({assertRuntimeRelease:vi.fn()}));

afterEach(()=>vi.unstubAllGlobals());

it.each([
 {enabled:true,description:'routes approved workspace claims through the healthy H3 member only'},
 {enabled:false,description:'uses the ordinary claim when workspace generation is not approved'},
])('$description',async({enabled})=>{
 const root=await mkdtemp(join(tmpdir(),'native-suanli-worker-'));
 const keychain={approved:true,runtimeRoot:root,helperSha256:'synthetic'};
 const connection={host:'127.0.0.1',port:55432,database:'isolated-test'};
 const config:NativeWorkerConfiguration={projectRoot:root,runtimeRelease:{id:'test-release',root},
  database:{...connection,user:'loop_worker',password:'synthetic'},applicationDatabase:connection,
  mediaRoot:root,mountPath:root,minimumFreeBytes:0,environment:{LOOP_STATE_DIR:root},concurrency:2,actualCostCents:0,
  media:{mode:'live',keychain,network:{directory:root,policySha256:'synthetic'},workspaceGenerationFromConnections:enabled}};
 const healthy='00000000-0000-0000-0000-000000000001',busy='00000000-0000-0000-0000-000000000002';
 const healthyOrigin='https://deployment-healthy-8765.550w.link',busyOrigin='https://deployment-busy-8765.550w.link';
 const candidates=[{version_id:healthy,endpoint:healthyOrigin,secret_ref:'healthy-ref'},
  {version_id:busy,endpoint:busyOrigin,secret_ref:'busy-ref'}];
 const claims:unknown[][]=[];
 let ordinaryClaims=0;
 const query=vi.fn(async (sql:string,args?:unknown[])=>{
  if(sql.startsWith('SELECT session_user='))return {rows:[{ready:true}]};
  if(sql.includes('suanli_pool_has_waiting_work'))return {rows:[{waiting:claims.length===0}]};
  if(sql.includes('suanli_pool_probe_candidates'))return {rows:candidates};
  if(sql.includes('claim_next_worker_task_with_suanli_pool')){claims.push(args!);return {rows:[]};}
  if(sql.includes('claim_managed_worker_task')){ordinaryClaims++;return {rows:[]};}
  throw Error('Unexpected worker database call');
 });
 vi.mocked(createWorkerDatabase).mockReturnValue({query,end:vi.fn()} as unknown as ReturnType<typeof createWorkerDatabase>);
 vi.mocked(configuredKeychainStore).mockReturnValue({mode:'keychain',putImmutable:vi.fn(),get:async ref=>{
  const member=candidates.find(row=>row.secret_ref===ref);
  if(!member)throw Error('Unexpected secret reference');
  return JSON.stringify({baseUrl:member.endpoint,apiKey:'a'.repeat(64)});
 }});
 const transport=vi.fn(async (input:string|URL,init?:RequestInit)=>{
  const url=new URL(input);
  if(init?.method!=='GET'||init.redirect!=='manual'||url.pathname+url.search!=='/v2/query/video_generation?page_num=1&page_size=1&admission=1')throw Error('Unexpected probe request');
  return Response.json({h3_gateway_version:2,admission:{ready:url.origin===healthyOrigin,max_active_jobs:1,
   min_disk_mib:1024,min_free_inodes:128,min_cgroup_memory_headroom_mib:2048,cgroup_memory:'limited'}});
 });
 vi.stubGlobal('fetch',transport);
 let service:Awaited<ReturnType<typeof startNativeWorkerService>>|undefined;
 try{
  const workerDirectory=join(root,'dist/worker/local-app');
  await mkdir(workerDirectory,{recursive:true});
  await writeFile(join(workerDirectory,'localWorkerCli.js'),'');
  service=await startNativeWorkerService(config);
  if(enabled){
   await vi.waitFor(()=>expect(claims).toEqual([[2,[healthy]]]),{timeout:500,interval:10});
   expect(transport).toHaveBeenCalledTimes(2);
  }else{
   await vi.waitFor(()=>expect(ordinaryClaims).toBeGreaterThan(0),{timeout:500,interval:10});
   expect(claims).toEqual([]);
   expect(transport).not.toHaveBeenCalled();
  }
 }finally{await service?.stop();await rm(root,{recursive:true,force:true});}
});
