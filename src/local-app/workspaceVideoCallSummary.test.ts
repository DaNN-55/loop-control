import {describe,expect,it} from 'vitest';
import type {FrozenVideoVisualInput} from '../videoVisualInputs.js';
import {workspaceVideoCallSummary} from './workspaceVideoCallSummary.js';

function input(role:FrozenVideoVisualInput['role'],name:string,includeSourceAudio?:boolean):FrozenVideoVisualInput{
 return {role,name,includeSourceAudio,artifactType:'video_visual_input',materialRevisionId:'fixture',relativePath:name,sha256:'fixture',fileSize:5,mimeType:'fixture'};
}
const request={
 resolved:{selection:{capability:'video',provider:'suanli',adapter:'suanli_h3_video',model:'MiniMax-H3',connectionVersionId:'v3'},
  choice:{label:'共绩算力 H3'},connection:{id:'v3',connection_id:'h3',name:'H3 standby',version:3}},
 providerSeconds:6,visual:{mode:{id:'references',label:'参考素材',inputs:{}},advanced:true,frozen:[],referenceVideoSeconds:0,referenceVideoDurations:[]},
 videoResolution:undefined,videoSettings:undefined,suanliSettings:undefined,actualPrompt:'已解析动作提示词',
} as const;

describe('prepared video request summary',()=>{
 it('reports the selected connection/model, mode, edit target and service request separately',()=>{
  const summary=workspaceVideoCallSummary({...request,visual:{...request.visual,frozen:[],referenceVideoDurations:[]}},5,undefined);
  expect(summary).toMatchObject({provider:'suanli',connection:'H3 standby · v3',model:'MiniMax-H3',prompt:'已解析动作提示词'});
  expect(summary.parameters.slice(0,3)).toEqual(['当前剪辑 5 秒','服务请求 6 秒','参考素材']);
  expect(summary.parameters).toContain('保留生成音轨');
 });
 it('separates generated output audio from reference video audio and shows estimated source footage',()=>{
  const summary=workspaceVideoCallSummary({...request,suanliSettings:{frames:107,includeAudio:false},visual:{...request.visual,frozen:[input('referenceVideos','clip.mp4',true),input('referenceAudios','voice.wav')],referenceVideoSeconds:2.25,referenceVideoDurations:[2.25]}},3.71,'cover');
  expect(summary.parameters).toEqual(expect.arrayContaining(['服务请求 6 秒','模型 107 帧 · 原片预计 4.46 秒','输出无音轨','参考视频 2.25 秒']));
  expect(summary.parameters).not.toContain('首帧居中裁切');
  expect(summary.inputs).toEqual(['参考视频 · clip.mp4（含原声参考）','参考音频 · voice.wav']);
 });
 it('lists first-frame mode and composition without H3 settings on another provider',()=>{
  const summary=workspaceVideoCallSummary({...request,resolved:{...request.resolved,selection:{...request.resolved.selection,provider:'volcengine',model:'doubao-seedance-2-0-260128'}},visual:{mode:{id:'first-frame',label:'首帧生成',inputs:{}},advanced:false,frozen:[input('firstFrame','frame.png')],referenceVideoSeconds:0,referenceVideoDurations:[]}},undefined,'contain');
  expect(summary.parameters).toEqual(['服务请求 6 秒','首帧生成','完整保留首帧']);
  expect(summary.inputs).toEqual(['frame.png']);
 });
});
