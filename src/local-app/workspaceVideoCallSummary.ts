import {suanliVideoParameterSummary} from '../suanliVideoSettings.js';
import {videoVisualInputLabels} from '../videoVisualInputs.js';
import type {WorkspaceCallSummary} from '../workspaceCall.js';
import type {resolveWorkspaceVideoRequest} from './workspaceVisualRequest.js';

type ResolvedVideoRequest=Awaited<ReturnType<typeof resolveWorkspaceVideoRequest>>;
type VideoRequest=Pick<ResolvedVideoRequest,'providerSeconds'|'visual'|'videoResolution'|'videoSettings'|'suanliSettings'|'actualPrompt'>&{
 resolved:Pick<ResolvedVideoRequest['resolved'],'selection'|'connection'>&{choice:Pick<ResolvedVideoRequest['resolved']['choice'],'label'>};
};

/** The values prepared for this shot, not the controls or batch defaults used to resolve it. */
export function workspaceVideoCallSummary(request:VideoRequest,editSeconds:number|undefined,firstFrameFit:unknown):Pick<WorkspaceCallSummary,'provider'|'model'|'connection'|'parameters'|'inputs'|'prompt'>{
 const {resolved:{selection,choice,connection},providerSeconds,visual,videoResolution,videoSettings,suanliSettings,actualPrompt}=request;
 const parameters=[...(editSeconds===undefined?[]:[`当前剪辑 ${Number(editSeconds.toFixed(2))} 秒`]),`服务请求 ${providerSeconds} 秒`,visual.mode.label];
 if(visual.frozen.some(input=>input.role==='firstFrame')){
  if(firstFrameFit==='cover')parameters.push('首帧居中裁切');
  if(firstFrameFit==='contain')parameters.push('完整保留首帧');
 }
 if(videoResolution)parameters.push(videoResolution);
 if(selection.provider==='suanli')parameters.push(...suanliVideoParameterSummary(suanliSettings,providerSeconds,visual.mode.id));
 if(videoSettings&&typeof videoSettings==='object'&&'resolution' in videoSettings)parameters.push(String(videoSettings.resolution));
 if(visual.referenceVideoSeconds)parameters.push(`参考视频 ${visual.referenceVideoSeconds.toFixed(2)} 秒`);
 const inputs=visual.frozen.map((input,index)=>{
  const label=visual.mode.characterOrder?`character${index+1} · ${input.name}`:visual.advanced?`${videoVisualInputLabels[input.role]} · ${input.name}`:input.name;
  return input.role==='referenceVideos'&&input.includeSourceAudio===true?`${label}（含原声参考）`:label;
 });
 return {provider:selection.provider,model:selection.model??choice.label,connection:selection.routing==='suanli-pool'?'共绩算力池 · 派发时分配可用实例':connection?`${connection.name} · v${connection.version}`:'本地',parameters,inputs,prompt:actualPrompt};
}
