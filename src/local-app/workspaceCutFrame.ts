import type {PoolClient} from 'pg';
import {createHash,randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {lstat} from 'node:fs/promises';
import type {WorkspaceClip,WorkspaceCutFrameBinding} from '../productionWorkspace.js';
import type {OpenChatCutProject} from '../worker/openchatcutProject.js';
import {canonicalFingerprint,ConfigurationError} from './configurationCommands.js';
import type {ProductionWorkspaceRecord} from './productionWorkspaceCommands.js';
import {snapshotInput} from './localFiles.js';
import {episodeFileIO,verifyEpisodeFile} from './episodeFiles.js';
import {episodeStorageLocationAtRoot} from './episodeStorageLocation.js';
import {openOwnedArtifact} from './artifactRoute.js';
import {resolveWorkspaceSource} from './workspaceSources.js';

const exec=promisify(execFile), pngLimit=10*1024*1024;
const sha=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const stale=()=>new ConfigurationError(409,'前镜切出帧未确认或已变化，请重新取帧并确认。');
const frame=(value:unknown)=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0;
const visual=(item:Record<string,unknown>)=>['video','image','text','sequence','shape','svg','effect'].includes(String(item.kind));

/** Last displayed timeline sample, in source-time coordinates (not an exclusive out point). */
export function cutFrameSelection(project:OpenChatCutProject,bindings:WorkspaceClip[],targetItemId:string){
 const timeline=project.timelines.find(t=>t.id===project.activeTimelineId);
 const source=timeline?.items.find(item=>item.id===targetItemId),binding=bindings.find(b=>b.itemId===targetItemId);
 if(!timeline||!source||!binding||source.kind!=='video'||typeof source.src!=='string'||typeof source.sourceAssetId!=='string')throw new ConfigurationError(409,'请先采用前一镜视频并保存裁剪。');
 const start=source.startFrame,duration=source.durationInFrames,sourceIn=source.srcInFrame??0;
 if(!frame(start)||!frame(duration)||!frame(sourceIn)||Number(duration)<1||Number(source.playbackRate??1)!==1||source.edits||!Number.isFinite(timeline.fps)||timeline.fps<=0||bindings.filter(b=>b.shotId===binding.shotId).length!==1)throw new ConfigurationError(409,'切出帧仅支持单视频镜头和正常播放速度。');
 const transform=source.transform as Record<string,unknown>|undefined;
 if(source.crop||source.zoom||source.mask||source.filters||source.effects||source.opacity!==undefined&&source.opacity!==1||
    transform&&Object.entries(transform).some(([k,v])=>v!=null&&v!==(k==='scale'||k==='scaleX'||k==='scaleY'?1:0))||
    Object.entries((source.keyframes as Record<string,unknown>|undefined)??{}).some(([k,v])=>k!=='volume'&&(!Array.isArray(v)||v.length>0)))throw new ConfigurationError(409,'切出帧暂不支持人工画面变换或画面特效。');
 const asset=project.assets.find(a=>a.id===source.sourceAssetId&&a.src===source.src&&a.kind==='video');
 if(!asset||Number(sourceIn)+Number(duration)>asset.durationInFrames)throw stale();
 const end=Number(start)+Number(duration),track=timeline.tracks[String(source.track)];
 if(!track||track.hidden||track.kind!=='video')throw stale();
 const atCut=timeline.items.filter(item=>item!==source&&visual(item)&&!timeline.tracks[String(item.track)]?.hidden&&Number(item.startFrame)===end);
 const target=atCut[0],next=target&&bindings.find(b=>b.itemId===target.id);
 if(atCut.length!==1||!next||next.shotId===binding.shotId||target.track!==source.track||bindings.filter(b=>b.shotId===next.shotId).length!==1)throw new ConfigurationError(409,'切出帧仅支持同轨且紧邻的下一镜。');
 if(timeline.items.some(item=>item!==source&&visual(item)&&!timeline.tracks[String(item.track)]?.hidden&&Number(item.startFrame)<end&&Number(item.startFrame)+Number(item.durationInFrames)>end-1)||
    timeline.transitions.some(transition=>Object.values(transition).some(value=>value===source.id||value===target.id))||
    Number(source.fadeOutFrames??0)>0)throw new ConfigurationError(409,'切出帧暂不支持叠加画面或转场。');
 return {timelineId:timeline.id,sourceShotId:binding.shotId,sourceItemId:targetItemId,targetShotId:next.shotId,targetItemId:next.itemId,
  sourceAssetId:source.sourceAssetId,sourcePath:source.src,sourceInFrame:Number(sourceIn),durationInFrames:Number(duration),
  sourceFrame:Number(sourceIn)+Number(duration)-1,fps:timeline.fps,canvas:{width:timeline.width,height:timeline.height,fit:timeline.fit},
  sourceGeometry:{width:source.width??null,height:source.height??null,transform:source.transform??null,fit:source.fit??null,crop:source.crop??null,keyframes:(source.keyframes as {transform?:unknown}|undefined)?.transform??null}};
}

/** Return the presentation-order source index at or immediately before the timeline sample. */
export function displayedVideoFrame(pts:number[],seconds:number){
 if(!pts.length||pts.some((p,i)=>!Number.isFinite(p)||i>0&&p<=pts[i-1])||!Number.isFinite(seconds)||seconds<0)throw stale();
 const at=pts[0]+seconds+0.000001;
 for(let i=pts.length-1;i>=0;i--)if(pts[i]<=at)return i;
 throw stale();
}

type Selection=ReturnType<typeof cutFrameSelection>;

/** Source indices displayed between the saved in-point and the final timeline sample. */
export function selectSourceCutFrame(pts:number[],selection:Selection,requested?:unknown){
 const minFrameIndex=displayedVideoFrame(pts,selection.sourceInFrame/selection.fps);
 const maxFrameIndex=displayedVideoFrame(pts,selection.sourceFrame/selection.fps);
 const frameIndex=requested===undefined?maxFrameIndex:requested;
 if(typeof frameIndex!=='number'||!frame(frameIndex)||frameIndex<minFrameIndex||frameIndex>maxFrameIndex)
  throw new ConfigurationError(400,`请选择已保存裁剪范围内的源帧（${minFrameIndex}–${maxFrameIndex}）。`);
 return {frameIndex,minFrameIndex,maxFrameIndex};
}
type Basis={selection:Selection;sourceId:string;sourceSha256:string;sourceFileSize:number;frameIndex:number;imageSha256:string;imageFileSize:number};
type Saved={id:string;target_shot_id:string;material_revision_id:string;basis:Basis;fingerprint:string;storage_path:string|null;sha256:string|null;file_size:string|number|null};
const rowsSql=`SELECT b.*,m.storage_path,m.sha256,m.file_size FROM local_identity.workspace_cut_frame_bindings b LEFT JOIN public.production_material_revisions m ON m.id=b.material_revision_id AND m.episode_id=$2 AND m.material_type='image' AND m.mime_type='image/png' WHERE b.workspace_id=$1`;
const schema=async(c:PoolClient)=>!!(await c.query("SELECT to_regclass('local_identity.workspace_cut_frame_bindings') IS NOT NULL present")).rows[0]?.present;

async function decode(c:PoolClient,root:string,row:ProductionWorkspaceRecord,project:OpenChatCutProject,sourceItemId:string,requestedFrameIndex?:unknown){
 const selection=cutFrameSelection(project,row.bindings,sourceItemId),video=await resolveWorkspaceSource(c,root,row.episode_id,selection.sourcePath);
 const storage=await episodeFileIO(c,root,row.episode_id),location=await episodeStorageLocationAtRoot(c,root,row.episode_id);
 const input=await openOwnedArtifact(root,{storage_location:location,resolved_file_path:await storage.resolveReference(selection.sourcePath),source_asset_root:root,source_media_root:root,relative_path:selection.sourcePath,sha256:video.sha256,file_size:video.file_size}).catch(()=>{throw stale();});
 try{
  const before=await input.file.stat();
  const probe=await exec('ffprobe',['-v','error','-select_streams','v:0','-show_frames','-show_entries','frame=best_effort_timestamp_time','-of','json',input.path],{timeout:20000,maxBuffer:8*1024*1024});
  const pts=(JSON.parse(probe.stdout).frames as Array<{best_effort_timestamp_time:string}>).map(x=>Number(x.best_effort_timestamp_time));
  const range=selectSourceCutFrame(pts,selection,requestedFrameIndex),{frameIndex}=range;
  const decoded=await exec('ffmpeg',['-nostdin','-v','error','-i',input.path,'-map','0:v:0','-vf',`select=eq(n\\,${frameIndex})`,'-frames:v','1','-threads','1','-f','image2pipe','-c:v','png','pipe:1'],{encoding:'buffer',timeout:30000,maxBuffer:pngLimit});
  const bytes=decoded.stdout,after=await lstat(input.path);
  if(!bytes.length||bytes.length>pngLimit||bytes.subarray(0,8).toString('hex')!=='89504e470d0a1a0a'||after.dev!==before.dev||after.ino!==before.ino||after.size!==before.size||after.mtimeMs!==before.mtimeMs||after.ctimeMs!==before.ctimeMs)throw stale();
  const basis:Basis={selection,sourceId:video.id,sourceSha256:video.sha256,sourceFileSize:Number(video.file_size),frameIndex,imageSha256:sha(bytes),imageFileSize:bytes.length};
  return{basis,bytes,fingerprint:canonicalFingerprint(basis),range};
 }catch(error){if(error instanceof ConfigurationError)throw error;throw new ConfigurationError(409,'无法从已采用视频解码实际切出帧，请检查源文件。');}finally{await input.file.close();}
}

async function isCurrent(c:PoolClient,root:string,row:ProductionWorkspaceRecord,project:OpenChatCutProject,saved:Saved){
 try{
  const b=saved.basis,selection=cutFrameSelection(project,row.bindings,b.selection.sourceItemId);
  if(selection.targetShotId!==saved.target_shot_id||canonicalFingerprint(selection)!==canonicalFingerprint(b.selection)||canonicalFingerprint(b)!==saved.fingerprint||!saved.storage_path||saved.sha256!==b.imageSha256||Number(saved.file_size)!==b.imageFileSize)return false;
  const source=await resolveWorkspaceSource(c,root,row.episode_id,selection.sourcePath);
  if(source.id!==b.sourceId||source.sha256!==b.sourceSha256||Number(source.file_size)!==b.sourceFileSize)return false;
  await verifyEpisodeFile(c,root,row.episode_id,saved.storage_path,b.imageSha256,b.imageFileSize);
  return true;
 }catch{return false;}
}

export async function readWorkspaceCutFrameBindings(c:PoolClient,root:string,row:ProductionWorkspaceRecord,project:OpenChatCutProject):Promise<Record<string,WorkspaceCutFrameBinding>>{
 if(!await schema(c))return {};
 const entries=(await c.query<Saved>(rowsSql,[row.id,row.episode_id])).rows;
 return Object.fromEntries(await Promise.all(entries.map(async b=>[b.target_shot_id,{id:b.id,materialRevisionId:b.material_revision_id,sourceShotId:b.basis.selection.sourceShotId,frameIndex:b.basis.frameIndex,stale:!await isCurrent(c,root,row,project,b),storagePath:b.storage_path??undefined,sha256:b.sha256??undefined}])));
}

export async function previewWorkspaceCutFrame(c:PoolClient,root:string,row:ProductionWorkspaceRecord,project:OpenChatCutProject,data:Record<string,unknown>){
 if(typeof data.targetItemId!=='string'||!data.targetItemId)throw new ConfigurationError(400,'请选择前镜的视频片段。');
 if(!await schema(c))throw new ConfigurationError(503,'当前安装尚未初始化切出帧存储。');
 const {basis,bytes,fingerprint,range}=await decode(c,root,row,project,data.targetItemId,data.frameIndex);
 return {fingerprint,previewDataUrl:`data:image/png;base64,${bytes.toString('base64')}`,sourceShotId:basis.selection.sourceShotId,targetShotId:basis.selection.targetShotId,...range};
}

export async function bindWorkspaceCutFrame(c:PoolClient,root:string,row:ProductionWorkspaceRecord,project:OpenChatCutProject,data:Record<string,unknown>){
 if(typeof data.targetItemId!=='string'||typeof data.fingerprint!=='string'||!/^[0-9a-f]{64}$/.test(data.fingerprint))throw new ConfigurationError(400,'请先预览并确认切出帧。');
 if(!await schema(c))throw new ConfigurationError(503,'当前安装尚未初始化切出帧存储。');
 const {basis,bytes,fingerprint}=await decode(c,root,row,project,data.targetItemId,data.frameIndex);
 if(data.fingerprint!==fingerprint)throw stale();
 const target=basis.selection.targetShotId;
 const prior=(await c.query<Saved>(rowsSql+' AND b.target_shot_id=$3',[row.id,row.episode_id,target])).rows[0];
 if(prior?.fingerprint===fingerprint&&await isCurrent(c,root,row,project,prior))return;
 const storage=await episodeFileIO(c,root,row.episode_id,true),name=`cut-frame-${fingerprint}.png`;
 await storage.assertValid();
 const file=await snapshotInput(root,row.episode_id,{sourceKind:'file',sourcePath:name,contentBase64:bytes.toString('base64')},storage.relativePath);
 await storage.assertValid();
 const existing=(await c.query('SELECT id FROM public.production_material_revisions WHERE episode_id=$1 AND storage_path=$2 AND sha256=$3 AND file_size=$4 AND material_type=\'image\' AND mime_type=\'image/png\'',[row.episode_id,file.storagePath,file.sha256,file.fileSize])).rows[0];
 const material=existing??(await c.query("SELECT to_jsonb(public.import_production_material($1,'image','file',$2,$3,'image/png',$4,$5,false,'visual_reference')) result",[row.episode_id,file.sourcePath,file.storagePath,file.sha256,file.fileSize])).rows[0]?.result;
 if(!material?.id)throw new ConfigurationError(409,'无法登记切出帧素材。');
 await c.query('INSERT INTO local_identity.workspace_cut_frame_bindings(id,workspace_id,target_shot_id,material_revision_id,basis,fingerprint) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(workspace_id,target_shot_id) DO UPDATE SET id=excluded.id,material_revision_id=excluded.material_revision_id,basis=excluded.basis,fingerprint=excluded.fingerprint',[randomUUID(),row.id,target,material.id,JSON.stringify(basis),fingerprint]);
}

/** An explicit binding never falls back to a generated or arbitrary imported image. */
export async function requireWorkspaceCutFrame(c:PoolClient,root:string,row:ProductionWorkspaceRecord,project:OpenChatCutProject,target:WorkspaceClip,bindingId:unknown,materialRevisionId:string){
 if(typeof bindingId!=='string'||!uuid.test(bindingId))throw new ConfigurationError(400,'切出帧绑定标识无效。');
 if(!await schema(c))throw stale();
 const saved=(await c.query<Saved>(rowsSql+' AND b.id=$3 AND b.target_shot_id=$4',[row.id,row.episode_id,bindingId,target.shotId])).rows[0];
 if(!saved||saved.material_revision_id!==materialRevisionId||saved.basis.selection.targetItemId!==target.itemId||!await isCurrent(c,root,row,project,saved))throw stale();
 // Reverify the actual source bytes, not solely the current file/registration identity.
 const source=saved.basis.selection.sourcePath,io=await episodeFileIO(c,root,row.episode_id),location=await episodeStorageLocationAtRoot(c,root,row.episode_id);
 const opened=await openOwnedArtifact(root,{storage_location:location,resolved_file_path:await io.resolveReference(source),source_asset_root:root,source_media_root:root,relative_path:source,sha256:saved.basis.sourceSha256,file_size:saved.basis.sourceFileSize}).catch(()=>{throw stale();});
 await opened.file.close();
 return {id:saved.id,materialRevisionId,fingerprint:saved.fingerprint,...saved.basis};
}
