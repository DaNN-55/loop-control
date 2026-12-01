// @vitest-environment node
import {describe,it,expect,vi} from 'vitest';
import {videoProviders} from './videoProviderCatalog';
import {generateOfficialVideo,officialVideoBody,videoAuthorization,officialVideoDownloadUrl} from './officialVideoProvider';
import {officialVideoOperation} from '../local-app/officialVideoNetwork';
import {createWorkspaceGenerationFetcher} from '../local-app/providerNetwork';
const image=Uint8Array.from([1,2,3]);
describe('official video protocols',()=>{
 it.each(Object.entries(videoProviders).filter(([provider])=>provider!=='suanli'))('%s submits once, saves ID, polls and downloads without credentials',async(provider,p)=>{
  const kind=provider as keyof typeof videoProviders;
  const url=kind==='volcengine'?'https://result.volccdn.com/a.mp4':kind==='minimax'?'https://video-product.cdn.minimax.io/a.mp4':'https://v.klingai.com/a.mp4';
  const created=kind==='volcengine'?{id:'task-1'}:kind==='minimax'?{task_id:'task-1'}:{code:0,data:{task_id:'task-1'}};
  const completed=kind==='volcengine'?{status:'succeeded',content:{video_url:url}}:kind==='minimax'?{task:{status:'succeeded',content:{url}}}:{code:0,data:{task_status:'succeed',task_result:{videos:[{url}]}}};
  const calls:string[]=[],record=vi.fn(async()=>{calls.push('saved');});
  const fetcher=vi.fn(async(input:string|URL,init:RequestInit={})=>{const u=new URL(input);calls.push(officialVideoOperation(kind,'execute',u,init));if(init.method==='POST')return Response.json(created);if(u.origin===new URL(p.endpoint).origin)return Response.json(completed);expect(new Headers(init.headers).has('Authorization')).toBe(false);return new Response(new Uint8Array([1,2]),{headers:{'content-type':'video/mp4'}});});
  const input={provider:kind,model:p.models[0],credentials:'synthetic-key',fetcher,image,imageMime:'image/png',prompt:'A slow turn',durationSeconds:5,reserve:async()=>({new:true}),recordSubmission:record};
  expect(await generateOfficialVideo(input)).toEqual(new Uint8Array([1,2]));expect(calls).toEqual(['generate','saved','poll','download']);expect(record).toHaveBeenCalledWith('task-1');
  calls.length=0;await generateOfficialVideo({...input,reserve:async()=>({new:false,provider_task_id:'task-1'})});expect(calls).toEqual(['poll','download']);
  fetcher.mockClear();await expect(generateOfficialVideo({...input,reserve:async()=>({new:false})})).rejects.toThrow('结果未知');expect(fetcher).not.toHaveBeenCalled();
 });
 it('validates before reservation and blocks nonofficial result hosts',async()=>{
  const reserve=vi.fn();await expect(generateOfficialVideo({provider:'minimax',model:'MiniMax-H3',image,imageMime:'image/png',prompt:'test',durationSeconds:3,credentials:'key',fetcher:vi.fn(),reserve,recordSubmission:vi.fn()})).rejects.toThrow();expect(reserve).not.toHaveBeenCalled();
  for(const provider of Object.keys(videoProviders) as (keyof typeof videoProviders)[]){expect(()=>officialVideoDownloadUrl(provider,'https://localhost/a.mp4')).toThrow();expect(()=>officialVideoDownloadUrl(provider,'https://evil.test/a.mp4')).toThrow();}
 });
 it('supports current Kling API Key and legacy signed credentials',()=>{
  expect(videoAuthorization('kling','key')).toBe('Bearer key');const token=videoAuthorization('kling','access:secret').slice(7).split('.');expect(JSON.parse(Buffer.from(token[1],'base64url').toString()).iss).toBe('access');
 });
 it('freezes official model IDs and distinct output formats',()=>{
  const base={image,imageMime:'image/png',prompt:'test',durationSeconds:5};
  expect(officialVideoBody({...base,provider:'minimax',model:'MiniMax-H3'})).toMatchObject({resolution:'768P',content:[{type:'text'},{role:'first_frame'}]});
  expect(officialVideoBody({...base,provider:'kling',model:'kling-v3'})).toMatchObject({model_name:'kling-v3',image:'AQID',sound:'off'});
 });
});

it('keeps MiniMax domestic submission and resumed polling on the selected site',async()=>{
 const seen:string[]=[],fetcher=vi.fn(async(input:string|URL,init:RequestInit={})=>{
  const url=new URL(input);seen.push(officialVideoOperation('minimax','execute',url,init));
  if(url.origin==='https://api.minimax.cn'){
   expect(new Headers(init.headers).get('Authorization')).toBe('Bearer synthetic-cn-key');
   return Response.json(init.method==='POST'?{task_id:'cn-task'}:{task:{status:'succeeded',content:{url:'https://video-product.cdn.minimax.io/cn.mp4'}}});
  }
  expect(new Headers(init.headers).has('Authorization')).toBe(false);
  return new Response(new Uint8Array([1,2]),{headers:{'content-type':'video/mp4'}});
 });
 const input={provider:'minimax' as const,model:'MiniMax-H3',credentials:JSON.stringify({region:'cn',apiKey:'synthetic-cn-key'}),fetcher,image,imageMime:'image/png',prompt:'test',durationSeconds:5,recordSubmission:vi.fn()};
 expect(await generateOfficialVideo({...input,reserve:async()=>({new:true})})).toEqual(new Uint8Array([1,2]));
 expect(seen).toEqual(['generate','poll','download']);seen.length=0;
 await generateOfficialVideo({...input,reserve:async()=>({new:false,provider_task_id:'cn-task'})});expect(seen).toEqual(['poll','download']);
});

it('resumes a completed domestic MiniMax task from its exact OSS result bucket without another submission',async()=>{
 const url='https://algeng-video-infer.oss-cn-shanghai.aliyuncs.com/video/result.mp4?Expires=9999999999&OSSAccessKeyId=synthetic&Signature=synthetic';
 const fetcher=vi.fn(async(input:string|URL,init:RequestInit={})=>{
  expect(init.method).not.toBe('POST');
  expect(officialVideoOperation('minimax','execute',new URL(input),init)).toBe(String(input).startsWith('https://api.minimax.cn/')?'poll':'download');
  if(String(input).startsWith('https://api.minimax.cn/'))return Response.json({task:{status:'succeeded',content:{url}}});
  expect(new Headers(init.headers).has('Authorization')).toBe(false);
  return new Response(new Uint8Array([3,4]),{headers:{'content-type':'video/mp4'}});
 });
 expect(await generateOfficialVideo({provider:'minimax',model:'MiniMax-H3',credentials:JSON.stringify({region:'cn',apiKey:'synthetic'}),fetcher,image,imageMime:'image/png',prompt:'test',durationSeconds:4,reserve:async()=>({new:false,provider_task_id:'existing-task'}),recordSubmission:vi.fn()})).toEqual(new Uint8Array([3,4]));
 expect(fetcher).toHaveBeenCalledTimes(2);
 for(const bad of ['https://another-bucket.oss-cn-shanghai.aliyuncs.com/result.mp4','https://algeng-video-infer.oss-cn-shanghai.aliyuncs.com.evil.test/result.mp4','http://algeng-video-infer.oss-cn-shanghai.aliyuncs.com/result.mp4','https://key@algeng-video-infer.oss-cn-shanghai.aliyuncs.com/result.mp4'])expect(()=>officialVideoDownloadUrl('minimax',bad)).toThrow();
 for(const provider of ['volcengine','kling'] as const)expect(()=>officialVideoDownloadUrl(provider,url)).toThrow();
});

it('resumes an authenticated Suanli result without submitting a new job',async()=>{
 const origin='https://deployment-example-8765.550w.link',apiKey='a'.repeat(64),id='00000000-0000-4000-8000-000000000001';
 const query=origin+'/v2/query/video_generation/'+id,paths:string[]=[];
 const result=await generateOfficialVideo({
  provider:'suanli',model:'MiniMax-H3-Turbo',credentials:JSON.stringify({baseUrl:origin,apiKey}),
  image,imageMime:'image/png',prompt:'test',durationSeconds:5,
  reserve:async()=>({new:false,provider_task_id:id}),recordSubmission:vi.fn(),
  fetcher:async(url,init)=>{
   expect(init?.method).not.toBe('POST');
   expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer '+apiKey);
   paths.push(String(url));
   return String(url)===query?Response.json({task:{status:'succeeded'}}):new Response(image as BodyInit,{headers:{'Content-Type':'video/mp4'}});
  },
 });
 expect(paths).toEqual([query,query+'/result']);
 expect(result).toEqual(image);
});

const suanliInput={provider:'suanli' as const,model:'MiniMax-H3-Turbo',prompt:'  test  ',durationSeconds:5};
const suanliOrigin='https://deployment-example-8765.550w.link';
const suanliApiKey='d'.repeat(64);
const suanliTask='00000000-0000-4000-8000-000000000001';
const suanliQuery=suanliOrigin+'/v2/query/video_generation';

it.each([false,true])('recovers a Suanli poll after a transport reset (new submission: %s)',async(newSubmission)=>{
 const query=suanliQuery+'/'+suanliTask,calls:string[]=[];
 let saved=newSubmission?undefined:suanliTask,polls=0;
 const recordSubmission=vi.fn(async(id:string)=>{saved=id;calls.push('saved');});
 const transport=vi.fn(async(url:string|URL,init?:RequestInit)=>{
  if(init?.method==='POST'){expect(String(url)).toBe(suanliOrigin+'/v2/video_generation');calls.push('submit');return Response.json({task_id:suanliTask});}
  expect(init?.method??'GET').toBe('GET');
  expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer '+suanliApiKey);
  if(String(url)===query){calls.push('poll');if(++polls===1)throw new TypeError('fetch failed',{cause:Object.assign(Error('TLS connection reset'),{code:'ECONNRESET'})});return Response.json({task:{status:'succeeded'}});}
  expect(String(url)).toBe(query+'/result');calls.push('download');return new Response(image as BodyInit,{headers:{'Content-Type':'video/mp4'}});
 });
 const fetcher=createWorkspaceGenerationFetcher('suanli',{reserve:async()=>{},videoTaskId:()=>saved},transport);
 const reserve=vi.fn(async()=>newSubmission?{new:true}:{new:false,provider_task_id:suanliTask});
 await expect(generateOfficialVideo({...suanliInput,image,imageMime:'image/png',credentials:JSON.stringify({baseUrl:suanliOrigin,apiKey:suanliApiKey}),reserve,recordSubmission,fetcher,sleep:async()=>{}})).resolves.toEqual(image);
 expect(calls).toEqual([...(newSubmission?['submit','saved']:[]),'poll','poll','download']);
 expect(reserve).toHaveBeenCalledTimes(1);expect(recordSubmission).toHaveBeenCalledTimes(newSubmission?1:0);
});

it.each([
 {result:()=>{throw new TypeError('fetch failed',{cause:Object.assign(Error('reset'),{code:'ECONNRESET'})});},polls:2,outcome:'accepted',code:'VIDEO_STATUS_QUERY_INTERRUPTED',message:'查询暂时中断'},
 {result:()=>Response.json({message:'Saved task is missing from this instance'},{status:404}),polls:1,outcome:'accepted',code:'VIDEO_GENERATION_FAILED',message:'HTTP 404'},
 {result:()=>Response.json({task:{status:'failed'}}),polls:1,outcome:'terminal_failed',code:'VIDEO_PROVIDER_TERMINAL_FAILURE',message:'生成失败'},
 {result:()=>{throw Error('Provider request denied by private authorization or budget');},polls:1,outcome:'accepted',code:'VIDEO_GENERATION_FAILED',message:'Provider request denied'},
])('bounds Suanli status reads to $polls without a new submission ($outcome)',async({result,polls,outcome,code,message})=>{
 const saved=suanliQuery+'/'+suanliTask,reads:string[]=[],recordSubmission=vi.fn();
 const fetcher=createWorkspaceGenerationFetcher('suanli',{reserve:async()=>{throw Error('must not submit');},videoTaskId:()=>suanliTask},async(url,init)=>{
  expect(init?.method??'GET').toBe('GET');reads.push(String(url));return result();
 });
 await expect(generateOfficialVideo({...suanliInput,image,imageMime:'image/png',credentials:JSON.stringify({baseUrl:suanliOrigin,apiKey:suanliApiKey}),reserve:async()=>({new:false,provider_task_id:suanliTask}),recordSubmission,fetcher,sleep:async()=>{}})).rejects.toMatchObject({outcome,code,message:expect.stringContaining(message)});
 expect(reads).toEqual(Array(polls).fill(saved));expect(recordSubmission).not.toHaveBeenCalled();
});

it('preserves the existing single-frame H3 request and sends all expanded roles inline',()=>{
 expect(officialVideoBody({...suanliInput,image,imageMime:'image/jpeg'})).toEqual({model:suanliInput.model,content:[{type:'text',text:'test'},{type:'image_url',image_url:{url:'data:image/jpeg;base64,AQID'},role:'first_frame'}],duration:5,ratio:'adaptive',resolution:'768P'});
 expect(officialVideoBody({...suanliInput,visualMode:'text',visualInputs:[]})).toMatchObject({content:[{type:'text',text:'test'}]});
 expect(officialVideoBody({...suanliInput,visualMode:'last-frame',visualInputs:[{role:'lastFrame',materialRevisionId:'end',mimeType:'image/png',image}]})).toMatchObject({content:[{type:'text'},{type:'image_url',role:'last_frame'}]});
 expect(officialVideoBody({...suanliInput,durationSeconds:8,suanliSettings:{seed:42},visualMode:'references',visualInputs:[
  {role:'referenceImages',materialRevisionId:'image',mimeType:'image/png',image},
  {role:'referenceVideos',materialRevisionId:'video',mimeType:'video/mp4',video:image,includeSourceAudio:true},
  {role:'referenceAudios',materialRevisionId:'audio',mimeType:'audio/mpeg',audio:image},
 ]})).toMatchObject({duration:8,h3_settings:{seed:42},content:[{type:'text'},
  {type:'image_url',image_url:{url:'data:image/png;base64,AQID'},role:'reference_image'},
  {type:'video_url',video_url:{url:'data:video/mp4;base64,AQID'},role:'reference_video',include_source_audio:true},
  {type:'audio_url',audio_url:{url:'data:audio/mpeg;base64,AQID'},role:'reference_audio'},
 ]});
});

it('blocks invalid H3 settings and external reference videos before reserving',async()=>{
 const common={...suanliInput,credentials:JSON.stringify({baseUrl:suanliOrigin,apiKey:suanliApiKey}),reserve:vi.fn(),recordSubmission:vi.fn(),fetcher:vi.fn()};
 await expect(generateOfficialVideo({...common,image,imageMime:'image/png',suanliSettings:{width:257}})).rejects.toMatchObject({outcome:'not_sent'});
 await expect(generateOfficialVideo({...common,visualMode:'references',visualInputs:[{role:'referenceVideos',materialRevisionId:'external',mimeType:'video/mp4',source:'https://example.com/video.mp4'}]})).rejects.toMatchObject({outcome:'not_sent'});
 expect(common.reserve).not.toHaveBeenCalled();expect(common.fetcher).not.toHaveBeenCalled();
});

it('bounds decoded H3 media across individually valid attachments',()=>{
 const video=new Uint8Array(20*1024*1024),audio=new Uint8Array(10*1024*1024);
 expect(()=>officialVideoBody({...suanliInput,visualMode:'references',visualInputs:[
  {role:'referenceVideos',materialRevisionId:'video-1',mimeType:'video/mp4',video},
  {role:'referenceVideos',materialRevisionId:'video-2',mimeType:'video/mp4',video},
  {role:'referenceAudios',materialRevisionId:'audio',mimeType:'audio/wav',audio},
 ]})).toThrow('40 MiB');
});

it('checks version only before a new advanced H3 submission and treats missing capability as not sent',async()=>{
 const calls:string[]=[];let version:number|undefined=undefined;
 const fetcher=vi.fn(async(url:string|URL,init?:RequestInit)=>{
  expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer '+suanliApiKey);
  if(String(url)===suanliQuery+'?page_num=1&page_size=1'){calls.push('capability');return Response.json({items:[],h3_gateway_version:version});}
  if(init?.method==='POST'){calls.push('submit');return Response.json({task_id:suanliTask});}
  if(String(url)===suanliQuery+'/'+suanliTask){calls.push('poll');return Response.json({task:{status:'succeeded'}});}
  expect(String(url)).toBe(suanliQuery+'/'+suanliTask+'/result');calls.push('download');return new Response(image as BodyInit,{headers:{'Content-Type':'video/mp4'}});
 });
 const input={...suanliInput,durationSeconds:6,image,imageMime:'image/png',credentials:JSON.stringify({baseUrl:suanliOrigin,apiKey:suanliApiKey}),reserve:async()=>({new:true}),recordSubmission:async()=>{calls.push('save');},fetcher};
 await expect(generateOfficialVideo(input)).rejects.toMatchObject({outcome:'not_sent'});
 expect(calls.splice(0)).toEqual(['capability']);
 version=2;
 await expect(generateOfficialVideo(input)).resolves.toEqual(image);
 expect(calls.splice(0)).toEqual(['capability','submit','save','poll','download']);
 await expect(generateOfficialVideo({...input,reserve:async()=>({new:false,provider_task_id:suanliTask})})).resolves.toEqual(image);
 expect(calls.splice(0)).toEqual(['poll','download']);
 await expect(generateOfficialVideo({...input,durationSeconds:5})).resolves.toEqual(image);
 expect(calls).toEqual(['submit','save','poll','download']);
});
