// @vitest-environment node
import {describe,expect,it} from 'vitest';
import type {OpenChatCutProject} from '../worker/openchatcutProject.js';
import {cutFrameSelection,displayedVideoFrame,selectSourceCutFrame} from './workspaceCutFrame.js';
import {authorizeHarnessProduction} from './harnessProductionPolicy.js';
import type {IncomingMessage} from 'node:http';

const clip=(shotId:string,itemId:string)=>({id:itemId,itemId,shotId,text:shotId,source:null});
const bindings=[clip('shot-05','source'),clip('shot-06','next')];
const project=()=>({version:3,assets:[{id:'candidate-x',src:'episode/video.mp4',durationInFrames:150,kind:'video'}],activeTimelineId:'primary',timelines:[{id:'primary',fps:30,width:1080,height:1920,items:[{id:'source',kind:'video',track:'visual',startFrame:0,durationInFrames:150,srcInFrame:0,src:'episode/video.mp4',sourceAssetId:'candidate-x'},{id:'next',kind:'image',track:'visual',startFrame:150,durationInFrames:150}],tracks:{visual:{kind:'video'}},transitions:[]}]}) as unknown as OpenChatCutProject;

describe('cut-frame selection',()=>{
 it('selects the actual last 24 fps source frame shown at 30 timeline fps',()=>{
  const cut=cutFrameSelection(project(),bindings,'source');
  expect(cut).toMatchObject({sourceShotId:'shot-05',targetShotId:'shot-06',sourceFrame:149,fps:30});
  expect(displayedVideoFrame(Array.from({length:124},(_,i)=>Number((i/24).toFixed(6))),cut.sourceFrame/cut.fps)).toBe(119);
 });
 it('selects an integer source frame from the inclusive visible 24 fps range of a saved 30 fps trim',()=>{
  const p=project();
  Object.assign(p.timelines[0].items[0],{durationInFrames:90,srcInFrame:16});p.timelines[0].items[1].startFrame=90;
  const cut=cutFrameSelection(p,bindings,'source');
  const pts=Array.from({length:124},(_,i)=>Number((i/24).toFixed(6)));
  expect(selectSourceCutFrame(pts,cut,45)).toEqual({frameIndex:45,minFrameIndex:12,maxFrameIndex:84});
  expect(selectSourceCutFrame(pts,cut)).toEqual({frameIndex:84,minFrameIndex:12,maxFrameIndex:84});
  for(const invalid of [11,85,45.5,'45',null,NaN])expect(()=>selectSourceCutFrame(pts,cut,invalid)).toThrow();
 });
 it('binds the saved usage window, not start placement or unrelated audio',()=>{
  const p=project(), original=cutFrameSelection(p,bindings,'source');
  p.timelines[0].items.push({id:'audio',track:'voice',kind:'audio',startFrame:0,durationInFrames:120});
  expect(cutFrameSelection(p,bindings,'source')).toEqual(original);
  Object.assign(p.timelines[0].items[0],{durationInFrames:135,srcInFrame:15});p.timelines[0].items[1].startFrame=135;
  expect(cutFrameSelection(p,bindings,'source')).not.toEqual(original);
  p.timelines[0].width=960;
  expect(cutFrameSelection(p,bindings,'source').canvas).not.toEqual(original.canvas);
 });
 it('rejects when the next shot is no longer contiguous or the source is complex',()=>{
  const p=project();p.timelines[0].items[1].startFrame=200;
  expect(()=>cutFrameSelection(p,bindings,'source')).toThrow();
  p.timelines[0].items[1].startFrame=150;p.timelines[0].items[0].playbackRate=2;
  expect(()=>cutFrameSelection(p,bindings,'source')).toThrow();
  p.timelines[0].items[0].playbackRate=1;p.timelines[0].items[0].transform={x:20,y:0,scale:1,rotation:0};
  expect(()=>cutFrameSelection(p,bindings,'source')).toThrow(/画面变换/);
 });
 it('extends only the scoped native first-frame confirmation route',async()=>{
  const id='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222';
  const request={url:'/api/local/episode-commands',method:'POST',headers:{host:'loop-control.internal'}} as IncomingMessage;
  const scope={owner:{id,email:'owner@example.invalid'},episodeIds:[id]};
  const validate=(command:string,data:Record<string,unknown>)=>authorizeHarnessProduction(scope,request,async()=>({command,data,idempotencyKey:id}));
  for(const operation of ['previewWorkspaceCutFrame','bindWorkspaceCutFrame']){
   await expect(validate(operation,{episodeId:id,workspaceId:id,targetItemId:'source'})).resolves.toBeDefined();
   await expect(validate(operation,{episodeId:other,workspaceId:id,targetItemId:'source'})).rejects.toMatchObject({status:403});
  }
  const call=(callData:Record<string,unknown>)=>validate('prepareWorkspaceCall',{episodeId:id,workspaceId:id,callCommand:'requestWorkspaceVisualCandidate',callData:{episodeId:id,workspaceId:id,...callData}});
  await expect(call({firstFrameMaterialRevisionId:other})).resolves.toBeDefined();
  await expect(call({firstFrameMaterialRevisionId:other,cutFrameBindingId:id})).resolves.toBeDefined();
  await expect(call({firstFrameMaterialRevisionId:other,cutFrameBindingId:'bogus'})).rejects.toMatchObject({status:403});
  await expect(call({videoMode:'keyframes',visualInputs:[{role:'firstFrame',materialRevisionId:other},{role:'lastFrame',materialRevisionId:id}],cutFrameBindingId:id})).rejects.toMatchObject({status:403});
 });
});
