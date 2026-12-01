import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react';
import {WorkspaceVisualPreparation} from './WorkspaceVisualPreparation';
import type {ProductionWorkspace} from '../productionWorkspace';
import type {OpenChatCutProject} from '../worker/openchatcutProject';

const base={episodeId:'episode',workspaceId:'workspace',expectedRevision:3};
const clips=[{id:'clip-1',itemId:'visual-1',shotId:'shot-01',text:'前镜',source:null},{id:'clip-2',itemId:'visual-2',shotId:'shot-02',text:'后镜',source:null}];
const video={id:'candidate',kind:'video',usage:'video',shotId:'shot-01',targetItemId:'visual-1',relativePath:'native-tasks/candidate.mp4',sha256:'b'.repeat(64),durationSeconds:5,status:'adopted'};
const workspace={project:{sha256:'original'},id:base.workspaceId,episodeId:base.episodeId,revision:3,stale:false,clips,visualCandidates:[video]} as unknown as ProductionWorkspace;
const project={assets:[{id:'source-media',durationInFrames:150}],timelines:[{fps:30,items:[{id:'visual-1',kind:'video',sourceAssetId:'source-media',srcInFrame:0,durationInFrames:150,playbackRate:1}]}]} as unknown as OpenChatCutProject;
const binding={id:'binding',materialRevisionId:'cut-image',sourceShotId:'shot-01',frameIndex:119,stale:false,storagePath:'cut-frames/frame.png',sha256:'c'.repeat(64)};
const bound={...workspace,revision:4,cutFrameBindings:{'shot-02':binding}};
const selection={capability:'video',provider:'suanli',adapter:'suanli_h3_video',model:'MiniMax-H3-Turbo',connectionVersionId:'h3'};
const catalog={serviceCatalog:{groups:[{capability:'video',services:[{...selection,id:'h3',models:[selection.model],connectionName:'H3',mode:'generation',executable:true,constraints:{durationSeconds:{min:4,max:15,default:5,integer:true}}}]}]}};

afterEach(()=>{cleanup();localStorage.clear();sessionStorage.clear();vi.restoreAllMocks();vi.unstubAllGlobals();});

it('reviews an adopted cut frame and binds only after explicit confirmation',async()=>{
 const proto=HTMLDialogElement.prototype;
 for(const [key,fn] of Object.entries({showModal(this:HTMLDialogElement){this.setAttribute('open','');},close(this:HTMLDialogElement){this.removeAttribute('open');this.dispatchEvent(new Event('close'));}}))if(!(key in proto))Object.defineProperty(proto,key,{configurable:true,value:fn});
 const draft={fingerprint:'proof',previewDataUrl:'data:image/png;base64,AA==',sourceShotId:'shot-01',targetShotId:'shot-02',frameIndex:119,minFrameIndex:32,maxFrameIndex:119};
 const command=vi.fn(async(name:string,data:unknown)=>{
  if(name!=='previewWorkspaceCutFrame')return {...bound,cutFrameBindings:{'shot-02':{...binding,frameIndex:60}}};
  const {frameIndex}=data as {frameIndex?:number};
  return frameIndex==null?draft:{...draft,frameIndex,previewDataUrl:'data:image/png;base64,AQ==',fingerprint:'selected'};
 }),onChange=vi.fn();
 vi.stubGlobal('fetch',vi.fn(async()=>Response.json({workspace})));
 const props={project,currentVisualKind:'video',currentVisualPath:video.relativePath,materials:[],selectedShotId:'shot-01',command,onChange};
 const view=render(<WorkspaceVisualPreparation {...props} workspace={{...workspace,visualCandidates:[{...video,status:'available'}] as unknown as ProductionWorkspace['visualCandidates']}} currentVisualKind={undefined} currentVisualPath={undefined}/>);
 fireEvent.click(screen.getByRole('tab',{name:'视频'}));fireEvent.click(screen.getByRole('button',{name:'预览视频候选 01'}));
 expect(screen.getByRole('button',{name:'用切出帧接下一镜'}).getAttribute('aria-disabled')).toBe('true');
 expect(screen.getByText('采用此视频并保存裁剪后，可用它的切出帧接下一镜。')).toBeTruthy();
 view.rerender(<WorkspaceVisualPreparation {...props} workspace={workspace}/>);
 fireEvent.click(screen.getByRole('button',{name:'用切出帧接下一镜'}));
 const modal=screen.getByRole('dialog',{name:'审核切出帧'}),img=await within(modal).findByRole('img');
 expect(command).toHaveBeenCalledExactlyOnceWith('previewWorkspaceCutFrame',{...base,targetItemId:'visual-1'});
 expect((within(modal).getByRole('button',{name:'确认作为下一镜首帧'}) as HTMLButtonElement).disabled).toBe(true);
 const slider=within(modal).getByRole('slider',{name:'选择帧'}) as HTMLInputElement;
 expect([slider.min,slider.max,slider.value,slider.step]).toEqual(['32','119','119','1']);
 fireEvent.load(img);fireEvent.change(slider,{target:{value:'60'}});
 expect((within(modal).getByRole('button',{name:'确认作为下一镜首帧'}) as HTMLButtonElement).disabled).toBe(true);
 await waitFor(()=>expect(within(modal).getByRole('img').getAttribute('src')).toContain('AQ=='));
 fireEvent.load(within(modal).getByRole('img'));fireEvent.click(within(modal).getByRole('button',{name:'确认作为下一镜首帧'}));
 await waitFor(()=>expect(command).toHaveBeenCalledWith('bindWorkspaceCutFrame',{...base,targetItemId:'visual-1',fingerprint:'selected',frameIndex:60}));
 await waitFor(()=>expect(onChange).toHaveBeenCalled());
});

it.each([false,true])('uses the bound first frame without fallback (stale=%s)',async stale=>{
  const w={...bound,cutFrameBindings:{'shot-02':{...binding,stale}},visualTargets:[{targetItemId:'visual-2',defaultSelection:selection,durationSeconds:5,voiceMode:'none'}]} as unknown as ProductionWorkspace;
  const command=vi.fn(async()=>w);
  vi.stubGlobal('fetch',vi.fn(async(url:string)=>Response.json(String(url).includes('connections')?catalog:{workspace:w})));
  render(<WorkspaceVisualPreparation workspace={w} command={command} onChange={()=>{}} materials={[]} selectedShotId="shot-02"/>);
  fireEvent.click(screen.getByRole('tab',{name:'视频'}));
  const outgoing=screen.getByRole('button',{name:'用切出帧接下一镜'});
   expect(outgoing.getAttribute('aria-disabled')).toBe('true');
   expect(outgoing.closest('span[title]')?.getAttribute('title')).toBe('没有下一镜可接续');
   fireEvent.click(outgoing);
   expect(command).not.toHaveBeenCalled();
   fireEvent.click(screen.getByRole('button',{name:'AI 生成'}));
   fireEvent.change(screen.getByRole('textbox',{name:'画面动作'}),{target:{value:'保持动作连贯'}});
  const generate=screen.getByRole('button',{name:'生成视频'}) as HTMLButtonElement;
  if(stale){expect(generate.disabled).toBe(true);expect(screen.getByText(/切出帧已变化/)).toBeTruthy();fireEvent.click(generate);expect(command).not.toHaveBeenCalled();}
  else{
   expect(screen.getByAltText('已选视频首帧').getAttribute('src')).toContain('frame.png');
   await waitFor(()=>expect(generate.disabled).toBe(false));fireEvent.click(generate);
   await waitFor(()=>expect(command).toHaveBeenCalledWith('requestWorkspaceVisualCandidate',expect.objectContaining({firstFrameMaterialRevisionId:binding.materialRevisionId,cutFrameBindingId:binding.id})));
  }
});
