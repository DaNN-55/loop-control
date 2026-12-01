import {useRef,useState,type ReactNode} from 'react';
import {ChevronDown,Image,Mic,Video,X} from 'lucide-react';
import {Dialog,DialogTrigger} from 'react-aria-components';
import {WorkspacePopover} from './WorkspacePopover';
import type {ProductionWorkspace} from '../productionWorkspace';
import type {StoryboardImageSettings,StoryboardBatchFailure,StoryboardBatchKind,StoryboardBatchResult,StoryboardBatchReview,StoryboardSpeechSettings,StoryboardVideoSettings} from '../storyboardBatch';
import {uiText} from '../i18n/ui';
import {Button} from '../ui/dan-ui/components/base/buttons/button';
import {speechVoiceName} from './WorkspaceVoicePicker';
import {WorkspaceNarrationToolbar} from './WorkspaceNarrationToolbar';
import {useProductionServiceCatalog} from './useProductionServiceCatalog';
import {readStoryboardSpeechDraft} from './storyboardSpeechDraft';
import {readStoryboardVideoDraft,suanliSettingsForMode} from './storyboardVideoDraft';
import type {VideoInputMaterial} from './WorkspaceVideoInputs';
import {episodeVisualDefaults} from './workspaceVisualDefaults';
import {StoryboardImageBatchSettings} from './StoryboardImageBatchSettings';
import {readStoryboardImageDraft} from './storyboardImageDraft';
import {StoryboardVideoBatchSettings} from './StoryboardVideoBatchSettings';
import {StoryboardBatchReviewDialog} from './StoryboardBatchReviewDialog';
import {workspaceStoryboardProgress} from './workspaceStoryboardProgress';
import {matchesProductionService} from './productionModelSelection';
import './storyboard-batch.css';

type Selection={selected:ReadonlySet<string>;eligible:ReadonlySet<string>;disabled:boolean;onToggle:(id:string)=>void;onSelectAll:(checked:boolean)=>void};
export function WorkspaceStoryboardBatch({workspace,materials,disabled,visibleInWorkspace,command,onSubmitted,children}:{workspace:ProductionWorkspace;materials:VideoInputMaterial[];disabled:boolean;visibleInWorkspace:boolean;command:(name:string,data:unknown)=>Promise<unknown>;onSubmitted:()=>Promise<unknown>;children:(selection:Selection|undefined,caption:{actions?:ReactNode;feedback?:ReactNode})=>ReactNode}){
 const [retryKind,setRetryKind]=useState<StoryboardBatchKind>();
 const [active,setActive]=useState(false),[selection,setSelection]=useState(new Set<string>()),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const [review,setReview]=useState<StoryboardBatchReview|null>(null),[visible,setVisible]=useState(false),[included,setIncluded]=useState(new Set<string>()),[regenerate,setRegenerate]=useState(new Set<string>()),[unknown,setUnknown]=useState(false);
 const [draftCommon,setCommon]=useState<StoryboardSpeechSettings>(),[draftVideo,setVideo]=useState<StoryboardVideoSettings>();
 const [draftImage,setImage]=useState<StoryboardImageSettings>();
 const [settingsOpen,setSettingsOpen]=useState(false);
 const [expanded,setExpanded]=useState<Set<StoryboardBatchKind>>(()=>new Set(['image']));
 const working=useRef(false);
 const shotIds=[...new Set(workspace.clips.map(clip=>clip.shotId))],labels=new Map(shotIds.map((id,index)=>[id,`镜头 ${String(index+1).padStart(2,'0')}`]));
 const failures:Record<StoryboardBatchKind,Map<string,string>>={speech:new Map(),image:new Map(),video:new Map()};
 for(const id of shotIds){
  const progress=workspaceStoryboardProgress(workspace,id);
  for(const kind of ['speech','image','video'] as const){
   const state=progress[kind];
   if(state&&'failureTaskId' in state&&state.failureTaskId)failures[kind].set(id,state.failureTaskId);
  }
 }
 const eligible=new Set(retryKind?failures[retryKind].keys():shotIds);
 const selected=new Set(shotIds.filter(id=>selection.has(id)&&eligible.has(id)));
 const saved=workspace.narration?.find(n=>n.defaults)?.defaults;
 const common=draftCommon??saved??{selection:null,voice:workspace.templateInputs?.narration.voice??'',languageCode:workspace.templateInputs?.narration.languageCode??'zh-CN',speakingRate:workspace.templateInputs?.narration.speakingRate??1};
 const catalog=useProductionServiceCatalog({scope:workspace.id,active:active&&!disabled});
 const services=catalog.catalog?.groups.find(g=>g.capability==='speech')?.services??[];
 const imageServices=catalog.catalog?.groups.find(g=>g.capability==='image')?.services.filter(service=>service.mode==='generation')??[];
 const savedImage=episodeVisualDefaults(workspace.id,'image') as {imageSelection?:StoryboardImageSettings['selection'];settings?:StoryboardImageSettings['settings']};
 const imageCommon=draftImage??{selection:Object.hasOwn(savedImage,'imageSelection')?savedImage.imageSelection:workspace.visualConfiguration?.imageSelection,settings:savedImage.settings};
 const videoServices=catalog.catalog?.groups.find(g=>g.capability==='video')?.services.filter(service=>service.mode==='generation')??[];
 const savedVideo=episodeVisualDefaults(workspace.id,'video') as {videoSelection?:StoryboardVideoSettings['selection'];videoSettings?:StoryboardVideoSettings['videoSettings'];videoResolution?:string;suanliSettings?:StoryboardVideoSettings['suanliSettings'];firstFrameFit?:StoryboardVideoSettings['firstFrameFit'];videoModeId?:string};
 const targetSelection=workspace.visualTargets?.find(target=>target.defaultSelection&&target.defaultSelection.routing!=='suanli-pool')?.defaultSelection;
 const inheritedSelection=Object.hasOwn(savedVideo,'videoSelection')&&savedVideo.videoSelection?.routing!=='suanli-pool'?savedVideo.videoSelection:targetSelection;
 const advancedSuanli=inheritedSelection?.provider==='suanli'&&videoServices.some(service=>matchesProductionService(service,inheritedSelection)&&service.videoGenerationModes?.[inheritedSelection.model??'']?.some(mode=>mode.id!=='first-frame'));
 // The backend filters reference-only settings per shot after it merges common and local overrides.
 const suanliSettings=advancedSuanli?suanliSettingsForMode(savedVideo.suanliSettings,'references'):undefined;
 const videoCommon=draftVideo??{selection:inheritedSelection,
  ...(inheritedSelection?.provider==='bailian'&&savedVideo.videoSettings?{videoSettings:savedVideo.videoSettings}:{}),
  ...(inheritedSelection?.provider==='minimax'&&savedVideo.videoResolution?{videoResolution:savedVideo.videoResolution}:{}),
  ...(suanliSettings?{suanliSettings}:{}),
  ...(savedVideo.firstFrameFit==='contain'||savedVideo.firstFrameFit==='cover'?{firstFrameFit:savedVideo.firstFrameFit}:{}),
  ...(typeof savedVideo.videoModeId==='string'?{videoMode:savedVideo.videoModeId}:{}),
 };
 const base={episodeId:workspace.episodeId,workspaceId:workspace.id};

 function begin(nextActive:boolean,nextRetryKind?:StoryboardBatchKind){
  setSettingsOpen(false);
  setExpanded(new Set([nextRetryKind??'image']));
  setActive(nextActive);setRetryKind(nextRetryKind);setSelection(new Set());setCommon(undefined);setVideo(undefined);setImage(undefined);setReview(null);setError('');setNotice('');
 }

 function toggle(id:string){
  setSelection(current=>{
   const next=new Set(current);
   if(next.has(id))next.delete(id);else next.add(id);
   return next;
  });
 }

 function publish(next:StoryboardBatchReview,previous?:StoryboardBatchReview){
  const merged=previous?{...next,items:previous.items.map(item=>next.items.find(result=>result.shotId===item.shotId)??(item.state==='ready'?{...item,state:'skipped' as const,reason:'本次已取消选择'}:item))}:next;
  setReview(merged);
  setIncluded(new Set(next.items.filter(item=>item.state==='ready').map(item=>item.shotId)));
  setVisible(true);
 }

 async function prepare(kind:StoryboardBatchKind,ids:string[],overrides:string[],prior?:StoryboardBatchReview){
  if(disabled||working.current||!ids.length)return;
  working.current=true;setBusy(true);setError('');setNotice('');
  try{
   const drafts=kind==='image'?ids.flatMap(id=>readStoryboardImageDraft(workspace,id)??[]):kind==='video'?ids.flatMap(id=>readStoryboardVideoDraft(workspace,id,videoCommon,materials)??[]):(workspace.narration??[]).flatMap(n=>{
    if(!ids.includes(n.shotId))return [];
    const draft=readStoryboardSpeechDraft(workspace,n);
    return draft?.text.trim()?[draft]:[];
   });
   const retryFailures:StoryboardBatchFailure[]|undefined=retryKind?ids.flatMap(id=>{
    const taskId=failures[retryKind].get(id);
    return taskId?[{shotId:id,taskId}]:[];
   }):undefined;
   if(retryFailures&&retryFailures.length!==ids.length)return;
   const next=await command('prepareStoryboardBatch',{...base,expectedRevision:workspace.revision,kind,shotIds:ids,regenerateShotIds:overrides,drafts,...(retryFailures?{retryFailures}:{}),...(kind==='image'?{common:imageCommon}:kind==='video'?{common:videoCommon}:common.selection?{common}:{})}) as StoryboardBatchReview;
   setRegenerate(new Set(overrides));setUnknown(false);publish(next,prior);
  }catch(cause){setError(cause instanceof Error?cause.message:uiText(kind==='speech'?'未能核对批量口播。':kind==='image'?'未能核对批量图片。':'未能核对批量视频。'));}
  finally{working.current=false;setBusy(false);}
 }

 function toggleReview(id:string){
  if(working.current||unknown||!review)return;
  const item=review.items.find(item=>item.shotId===id);
  if(item?.state==='regenerate'){
   const ids=shotIds.filter(shotId=>included.has(shotId)||shotId===id);
   void prepare(review.kind,ids,ids.filter(shotId=>regenerate.has(shotId)||shotId===id),review);
  }else{
   const next=new Set(included);
   if(next.has(id))next.delete(id);else next.add(id);
   setIncluded(next);
  }
 }

 async function confirm(){
  if((disabled&&!unknown&&!workspace.stale)||working.current||!review||!included.size)return;
  working.current=true;setBusy(true);setError('');
  try{
   const next=await command('confirmStoryboardBatch',{...base,confirmationId:review.confirmationId,shotIds:[...included]}) as StoryboardBatchResult;
   setUnknown(false);
   if(next.status==='review')publish(next,review);
   else {
    setReview(null);setVisible(false);
    if(next.kind==='video')setVideo(undefined);
    if(next.kind==='image')setImage(undefined);
    if(retryKind){setSelection(new Set());setActive(false);setRetryKind(undefined);}
    setNotice(uiText('已提交 {count} 个镜头',{count:next.items.length}));
    await onSubmitted().catch(()=>setError(uiText('提交已完成，暂时无法刷新镜头。')));
   }
  }catch(cause){
   setUnknown((cause as {code?:string})?.code==='LOCAL_COMMAND_OUTCOME_UNKNOWN');
   setError(cause instanceof Error?cause.message:uiText(review.kind==='speech'?'批量口播未能提交。':review.kind==='image'?'批量图片未能提交。':'批量视频未能提交。'));
  }finally{working.current=false;setBusy(false);}
 }

 function settingsSection(kind:StoryboardBatchKind,title:string,Icon:typeof Mic,summary:string[],fields:ReactNode,catalogError:string,action:string){
  const caption=summary.filter(Boolean).join(' · ');
  return <details data-kind={kind} className="storyboard-batch-settings-section" open={expanded.has(kind)} onToggle={event=>{
   const open=event.currentTarget.open;
   setExpanded(current=>{
    if(current.has(kind)===open)return current;
    const next=new Set(current);
    if(open)next.add(kind);else next.delete(kind);
    return next;
   });
  }}>
   <summary>
    <Icon size={16} aria-hidden="true"/><strong>{title}</strong>
    <span className="storyboard-batch-settings-summary" title={caption}>{caption}</span>
    <ChevronDown className="storyboard-batch-settings-chevron" size={16} aria-hidden="true"/>
   </summary>
   <div className="storyboard-batch-settings-fields">
    {fields}
    {catalog.error&&<p role="alert">{catalogError}</p>}
    <div className="storyboard-batch-settings-action">
     <Button size="sm" color="primary" isDisabled={disabled||busy||!selected.size} onPress={()=>{setSettingsOpen(false);void prepare(kind,[...selected],[]);}}>{retryKind?uiText('核对重试'):action}</Button>
    </div>
   </div>
  </details>;
 }

 const actions=visibleInWorkspace&&<div className="storyboard-batch-actions storyboard-batch-caption-actions" role="group" aria-label={uiText('批量操作')}>
    {!active&&(['speech','image','video'] as const).map(kind=>failures[kind].size>0&&<Button key={kind} size="sm" color="secondary" isDisabled={disabled||busy||unknown} onPress={()=>begin(true,kind)}>{uiText(kind==='speech'?'重试失败口播':kind==='image'?'重试失败图片':'重试失败视频')}</Button>)}
    {active&&<>
     {retryKind&&<span>{uiText(retryKind==='speech'?'重试失败口播':retryKind==='image'?'重试失败图片':'重试失败视频')}</span>}
     {unknown&&review?<Button size="sm" color="primary" onPress={()=>setVisible(true)} isDisabled={busy}>{uiText('核对原回执')}</Button>:
      <DialogTrigger isOpen={settingsOpen} onOpenChange={setSettingsOpen}>
       <Button size="sm" color="tertiary" iconTrailing={ChevronDown} isDisabled={disabled||busy}>{uiText('共用设置')}</Button>
       <WorkspacePopover className="dan-ui product-ui storyboard-batch-settings-popover" placement="bottom start" offset={6} containerPadding={12} shouldFlip>
        <Dialog aria-label={uiText('共用设置')} className="storyboard-batch-settings">
         <header className="storyboard-batch-settings-header">
          <div><h3>{uiText('共用设置')}</h3><p>{uiText('已选择 {count} 个镜头',{count:selected.size})}</p></div>
          <Button size="xs" color="tertiary" iconLeading={X} aria-label={uiText('关闭')} onPress={()=>setSettingsOpen(false)}/>
         </header>
         <div className="storyboard-batch-settings-sections">
          {(!retryKind||retryKind==='speech')&&settingsSection('speech',uiText('口播'),Mic,
           common.selection?.model?[common.selection.model,speechVoiceName(common.selection.provider,common.voice),`${common.speakingRate}×`]:[uiText('选择语音模型')],
           <WorkspaceNarrationToolbar mode="tts" value={common} services={services} disabled={disabled||busy||unknown} changed={false} allowManual={false} showSample={false} onMode={()=>{}} onChange={setCommon} onSave={()=>{}} onRefresh={catalog.refresh} refreshing={catalog.pending}>{null}</WorkspaceNarrationToolbar>,
           uiText('无法读取语音连接。'),uiText('核对口播生成'))}
          {(!retryKind||retryKind==='image')&&settingsSection('image',uiText('图片'),Image,
           imageCommon.selection?.model?[imageCommon.selection.model,imageCommon.settings?.size?.replace('x',' × ')??uiText('跟随工程尺寸'),uiText('每镜 {count} 张',{count:imageCommon.settings?.count??1})]:[uiText('选择{value0}模型',{value0:uiText('图片')})],
           <StoryboardImageBatchSettings value={imageCommon} services={imageServices} disabled={disabled||busy||unknown} onChange={setImage} onRefresh={catalog.refresh} refreshing={catalog.pending}/>,
           uiText('无法读取图片连接。'),uiText('核对图片生成'))}
          {(!retryKind||retryKind==='video')&&settingsSection('video',uiText('视频'),Video,
           videoCommon.selection?.model?[videoCommon.selection.model,videoCommon.selection.routing==='suanli-pool'?uiText('共绩算力池自动调度'):'',videoCommon.durationSeconds?uiText('{value0} 秒',{value0:videoCommon.durationSeconds}):'']:[uiText('选择{value0}模型',{value0:uiText('视频')})],
           <StoryboardVideoBatchSettings value={videoCommon} services={videoServices} disabled={disabled||busy||unknown} onChange={setVideo} onRefresh={catalog.refresh} refreshing={catalog.pending}/>,
           uiText('无法读取视频连接。'),uiText('核对视频生成'))}
         </div>
        </Dialog>
       </WorkspacePopover>
      </DialogTrigger>}
    </>}
   <Button size="sm" color="tertiary" isDisabled={disabled||busy||unknown} aria-pressed={active} onPress={()=>begin(!active)}>{uiText(active?'退出批量操作':'批量操作')}</Button>
  </div>;
 const feedback=visibleInWorkspace&&(notice||(!visible&&error))&&<div className="storyboard-batch-feedback">
  {notice&&<p role="status">{notice}</p>}
  {!visible&&error&&<p role="alert">{error}</p>}
 </div>;
 return <>
  {children(visibleInWorkspace&&active?{selected,eligible,disabled:busy||unknown,onToggle:id=>{if(!busy&&!unknown&&eligible.has(id))toggle(id);},onSelectAll:checked=>{if(!disabled&&!busy&&!unknown)setSelection(new Set(checked?eligible:[]));}}:undefined,{actions,feedback})}
  {!visibleInWorkspace&&unknown&&review&&!visible&&<Button size="sm" color="primary" isDisabled={busy} onPress={()=>setVisible(true)}>{uiText('核对原回执')}</Button>}
  {visible&&review&&<StoryboardBatchReviewDialog review={review} labels={labels} selected={included} busy={busy} error={error} unknown={unknown} onToggle={toggleReview} onClose={()=>{setVisible(false);if(!unknown){setReview(null);setError('');}}} onConfirm={()=>void confirm()}/>}
 </>;
}
