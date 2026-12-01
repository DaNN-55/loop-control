import {useId,useState} from 'react';
import {uiText} from '../i18n/ui';
import './workspace-cut-frame-review.css';

export interface WorkspaceCutFramePreview {
 fingerprint:string;
 previewDataUrl:string;
 sourceShotId:string;
 targetShotId:string;
 frameIndex:number;
 minFrameIndex:number;
 maxFrameIndex:number;
}

export function validCutFrameRange(p:WorkspaceCutFramePreview){return [p.frameIndex,p.minFrameIndex,p.maxFrameIndex].every(Number.isSafeInteger)&&p.minFrameIndex>=0&&p.minFrameIndex<=p.frameIndex&&p.frameIndex<=p.maxFrameIndex;}

export interface WorkspaceCutFrameBinding {
 id:string;
 materialRevisionId:string;
 sourceShotId:string;
 frameIndex:number;
 stale:boolean;
 storagePath?:string;
 sha256?:string;
}

export const cutFrameStaleNotice='上一镜的切出帧已变化，请重新取帧并确认。';

export function WorkspaceCutFrameReview({preview,dialogRef,pending,error,selectedFrame,onSelectFrame,onConfirm,onClose}:{preview:WorkspaceCutFramePreview|null;dialogRef:React.RefObject<HTMLDialogElement|null>;pending:boolean;error:string;selectedFrame:number|null;onSelectFrame:(frame:number)=>void;onConfirm:()=>void;onClose:()=>void}){
 const titleId=useId(),descriptionId=useId(),sliderId=useId();
 const [brokenPreview,setBrokenPreview]=useState(''),[loadedPreview,setLoadedPreview]=useState('');
 const awaitingSelection=!!preview&&selectedFrame!==preview.frameIndex;
 const broken=!!preview&&brokenPreview===preview.previewDataUrl;
 // Keep the node mounted: showModal() owns modal focus and returns it to the trigger.
 return <dialog className="workspace-cut-frame-review" ref={dialogRef} aria-labelledby={titleId} aria-describedby={descriptionId}
  onClose={()=>{setBrokenPreview('');setLoadedPreview('');onClose();}} onCancel={event=>{if(pending)event.preventDefault();}}>
  <h1 id={titleId}>{uiText('审核切出帧')}</h1>
  <p id={descriptionId}>{uiText('选取下一镜的视频首帧，不会修改前镜裁剪或提交生成。若希望前镜也在此帧切出，请先调整并保存裁剪。')}</p>
  {preview?<>
   <p>{uiText('镜头 {source} → {target} · 第 {frame} 帧',{source:cutFrameShotLabel(preview.sourceShotId),target:cutFrameShotLabel(preview.targetShotId),frame:String(preview.frameIndex+1)})}</p>
   {broken?<p role="alert">{uiText('切出帧预览未能加载，请取消后重新取帧。')}</p>:<img className="workspace-cut-frame-preview" src={preview.previewDataUrl} alt={uiText('前一镜选中的画面')} onError={()=>setBrokenPreview(preview.previewDataUrl)} onLoad={()=>setLoadedPreview(preview.previewDataUrl)}/>}
   <div className="workspace-cut-frame-slider">
    <label htmlFor={sliderId}>{uiText('选择帧')}</label>
    <input id={sliderId} type="range" min={preview.minFrameIndex} max={preview.maxFrameIndex} step={1}
     disabled={pending||preview.minFrameIndex===preview.maxFrameIndex} value={selectedFrame??preview.frameIndex}
     aria-valuetext={uiText('第 {frame} 帧',{frame:String((selectedFrame??preview.frameIndex)+1)})}
     onChange={event=>onSelectFrame(event.currentTarget.valueAsNumber)}/>
    <small>{uiText('第 {frame} 帧 · 可选范围：第 {start}–{end} 帧',{frame:String((selectedFrame??preview.frameIndex)+1),start:String(preview.minFrameIndex+1),end:String(preview.maxFrameIndex+1)})}</small>
    {awaitingSelection&&!error&&<small role="status">{uiText('正在读取所选帧…')}</small>}
   </div>
  </>:!error&&<p>{uiText('正在读取切出帧…')}</p>}
  {error&&<p role="alert">{uiText(error)}</p>}
  <form method="dialog" className="workspace-cut-frame-actions">
   <button type="submit" autoFocus aria-disabled={pending||undefined} onClick={event=>{if(pending)event.preventDefault();}}>{uiText('取消')}</button>
   <button type="button" disabled={!preview||awaitingSelection||broken||loadedPreview!==preview.previewDataUrl||pending||!!error} onClick={onConfirm}>{uiText(pending?'处理中…':'确认作为下一镜首帧')}</button>
  </form>
 </dialog>;
}

export function cutFrameShotLabel(id:string){return /^shot-0*(\d+)$/.exec(id)?.[1]??id;}
