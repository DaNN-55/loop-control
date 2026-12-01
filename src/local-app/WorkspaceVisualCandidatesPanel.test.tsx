import userEvent from '@testing-library/user-event';
import {render,screen,within,fireEvent,waitFor,cleanup} from '@testing-library/react';
import {afterEach,it,expect,vi} from 'vitest';
import {WorkspaceVisualPreparation} from './WorkspaceVisualPreparation';
import {attachNativeSurface} from './nativeSurface';
import {WorkspaceMaterialSelectionProvider,useWorkspaceMaterialSelection,workspaceMaterialDragType} from './WorkspaceMaterialDrop';
import type {ProductionWorkspace} from '../productionWorkspace';
import type {WorkspaceCandidatePreparation} from '../workspaceCandidates';
const preparation:WorkspaceCandidatePreparation={adoptionId:'adoption',candidateId:'candidate',projectSha256:'original',edit:{targetItemId:'visual-1',expectedTarget:null,durationPolicy:'use-candidate',source:{id:'candidate-source',kind:'video',src:'episodes/episode/new.mp4',sha256:'b'.repeat(64),inputFingerprint:'a'.repeat(64),durationSeconds:2}},impact:{currentSeconds:3,sourceSeconds:2,appliedSeconds:2,deltaSeconds:-1,startSeconds:0,endSeconds:2,fps:30,affectedFragments:[]}};
const workspace={project:{sha256:'original'},id:'workspace',episodeId:'episode',revision:3,stale:false,clips:[{id:'clip-1',itemId:'visual-1',shotId:'S1',text:'第一片段',source:null},{id:'clip-2',itemId:'visual-2',shotId:'S1',text:'同镜第二片段',source:null}],visualCandidates:[{id:'candidate',kind:'video',usage:'video',clipId:'clip-1',shotId:'S1',targetItemId:'visual-1',taskId:null,inputFingerprint:'a'.repeat(64),text:'',mainScriptText:'',audioTrackId:null,relativePath:'episodes/episode/new.mp4',sha256:'b'.repeat(64),fileSize:100,durationSeconds:2,currentDurationSeconds:3,status:'available',width:640,height:360}]} as unknown as ProductionWorkspace;
const videoChoice={capability:'video',provider:'volcengine',adapter:'seedance_video',model:'doubao-seedance-2-0-260128',connectionVersionId:'video-a'};
const videoCatalog={serviceCatalog:{groups:[{capability:'video',services:[{id:'video-a',provider:'volcengine',adapter:'seedance_video',models:['doubao-seedance-2-0-260128'],connectionVersionId:'video-a',connectionName:'Video A',mode:'generation',executable:true,constraints:{durationSeconds:{min:4,max:15,integer:true}}}]}]}};
async function closeComposer(){const button=screen.queryByRole('button',{name:/^关闭(图片规格|视频规格|生成数量|画面输入模式|生成时长|高级视频设置|共绩 H3 高级参数)$/});if(button)await userEvent.click(button);}
async function chooseModel(kind:'图片'|'视频',model:string,connection?:string){
 await closeComposer();await userEvent.click(screen.getByRole('button',{name:kind+'连接与模型'}));
 const options=await screen.findAllByRole('menuitemradio',{name:new RegExp('^'+model)});
 const option=connection?options.find(option=>option.textContent?.includes(connection)):options[0];expect(option).toBeTruthy();await userEvent.click(option!);
 if(!model.startsWith('Pexels')){await screen.findByRole('dialog',{name:kind+'规格'});await closeComposer();}
}
async function chooseVideo(){await chooseModel('视频','doubao-seedance-2-0-260128');}
afterEach(()=>{cleanup();sessionStorage.clear();localStorage.clear();vi.unstubAllGlobals();});

it('shows and previews the verified initial video interval without adopting or generating',async()=>{
 const candidate={...workspace.visualCandidates![0],durationSeconds:3,currentDurationSeconds:1,initialRange:{version:'workspace-source-range/v1' as const,sourceInSeconds:1,sourceOutSeconds:2}};
 const command=vi.fn();render(<WorkspaceVisualPreparation workspace={{...workspace,clips:[workspace.clips[0]],visualCandidates:[candidate]}} command={command} onChange={vi.fn()} materials={[]}/>);
 await userEvent.click(screen.getByRole('tab',{name:'视频'}));await userEvent.click(screen.getByRole('button',{name:'预览视频候选 01'}));togglePrecision();
 expect((screen.getByRole('spinbutton',{name:'视频使用起点（秒）'}) as HTMLInputElement).value).toBe('1');
 expect((screen.getByRole('spinbutton',{name:'视频使用终点（秒）'}) as HTMLInputElement).value).toBe('2');
 togglePrecision();
 expect(screen.getByRole('slider',{name:'片段进度'}).getAttribute('min')).toBe('1');expect(screen.getByRole('slider',{name:'片段进度'}).getAttribute('max')).toBe('2');
 expect(command).not.toHaveBeenCalled();
});

it('uses the explicit zero start and displayed interval without redundant confirmation',async()=>{
 const candidate={...workspace.visualCandidates![0],durationSeconds:3,currentDurationSeconds:1,initialRange:{version:'workspace-source-range/v1' as const,sourceInSeconds:1,sourceOutSeconds:2}};
 const w={...workspace,clips:[workspace.clips[0]],visualCandidates:[candidate]};vi.stubGlobal('fetch',vi.fn(async()=>Response.json({workspace:w})));
 const command=vi.fn(async(name:string)=>name==='prepareWorkspaceVisualCandidate'?{...preparation,impact:{...preparation.impact,currentSeconds:1,appliedSeconds:1,deltaSeconds:0}}:w);
 render(<WorkspaceVisualPreparation workspace={w} command={command} onChange={vi.fn()} materials={[]}/>);
 await userEvent.click(screen.getByRole('tab',{name:'视频'}));await userEvent.click(screen.getByRole('button',{name:'预览视频候选 01'}));togglePrecision();
 fireEvent.change(screen.getByRole('spinbutton',{name:'视频使用起点（秒）'}),{target:{value:'0'}});togglePrecision();
 await userEvent.click(screen.getByRole('button',{name:'应用镜头'}));
 expect(command).toHaveBeenCalledWith('prepareWorkspaceVisualCandidate',expect.objectContaining({candidateId:'candidate',sourceInSeconds:0,sourceOutSeconds:2}));
 await waitFor(()=>expect(command).toHaveBeenCalledWith('adoptWorkspaceVisualCandidate',expect.objectContaining({candidateId:'candidate',adoptionId:'adoption'})));
});

it('resets each selected video to its own source interval and describes the selected duration',async()=>{
 const candidates=[{...workspace.visualCandidates![0],durationSeconds:3,currentDurationSeconds:.5,initialRange:{version:'workspace-source-range/v1' as const,sourceInSeconds:1,sourceOutSeconds:2}},{...workspace.visualCandidates![0],id:'other',relativePath:'other.mp4',durationSeconds:2,currentDurationSeconds:.5,initialRange:{version:'workspace-source-range/v1' as const,sourceInSeconds:.25,sourceOutSeconds:.75}}];
 const command=vi.fn();render(<WorkspaceVisualPreparation workspace={{...workspace,clips:[workspace.clips[0]],visualCandidates:candidates}} command={command} onChange={vi.fn()} materials={[]}/>);
 await userEvent.click(screen.getByRole('tab',{name:'视频'}));await userEvent.click(screen.getByRole('button',{name:'预览视频候选 01'}));togglePrecision();
 fireEvent.change(screen.getByRole('spinbutton',{name:'视频使用起点（秒）'}),{target:{value:'0'}});togglePrecision();
 await userEvent.click(screen.getByRole('button',{name:'预览视频候选 02'}));togglePrecision();
 expect((screen.getByRole('spinbutton',{name:'视频使用起点（秒）'}) as HTMLInputElement).value).toBe('0.25');expect((screen.getByRole('spinbutton',{name:'视频使用终点（秒）'}) as HTMLInputElement).value).toBe('0.75');
 expect(screen.getByRole('option',{name:'使用所选区间时长'})).toBeTruthy();
 togglePrecision();await userEvent.click(screen.getByRole('button',{name:'预览视频候选 01'}));togglePrecision();
 expect((screen.getByRole('spinbutton',{name:'视频使用起点（秒）'}) as HTMLInputElement).value).toBe('1');expect((screen.getByRole('spinbutton',{name:'视频使用终点（秒）'}) as HTMLInputElement).value).toBe('2');expect(command).not.toHaveBeenCalled();
});

it.each([
 {sourceFrame:0,frames:30,rate:1,start:'0',end:'1',slider:'片段进度'},
 {sourceFrame:15,frames:30,rate:2,start:'0.5',end:'2.5',slider:'片段进度'},
 {sourceFrame:0,frames:45,rate:2,start:'0',end:'3',slider:'视频进度'},
])('reopens an adopted video at the actual native source window rather than its original import interval: %j',({sourceFrame,frames,rate,start,end,slider})=>{
 const candidate={...workspace.visualCandidates![0],durationSeconds:3,currentDurationSeconds:1,status:'adopted' as const,initialRange:{version:'workspace-source-range/v1' as const,sourceInSeconds:1,sourceOutSeconds:2}};
 const project={timelines:[{fps:30,items:[{id:'visual-1',kind:'video',srcInFrame:sourceFrame,durationInFrames:frames,playbackRate:rate}]}]} as unknown as import('../worker/openchatcutProject').OpenChatCutProject;
 render(<WorkspaceVisualPreparation workspace={{...workspace,clips:[workspace.clips[0]],visualCandidates:[candidate]}} command={vi.fn()} onChange={vi.fn()} materials={[]} project={project} currentVisualKind="video" currentVisualPath={candidate.relativePath}/>);
 const video=screen.getByLabelText('视频候选预览');Object.defineProperty(video,'duration',{value:3,configurable:true});fireEvent.loadedMetadata(video);
 expect(screen.getByRole('slider',{name:slider}).getAttribute('min')).toBe(start);expect(screen.getByRole('slider',{name:slider}).getAttribute('max')).toBe(end);expect((video as HTMLVideoElement).playbackRate).toBe(rate);
 expect(screen.getByRole('button',{name:'裁剪'}).closest('.workspace-preview-actions')).toBeTruthy();expect(screen.queryByRole('button',{name:'精确时间'})).toBeNull();
});

it('uses the adopted native window immediately even when the pending form retained an explicit end',async()=>{
 const candidate={...workspace.visualCandidates![0],durationSeconds:3,currentDurationSeconds:1,initialRange:{version:'workspace-source-range/v1' as const,sourceInSeconds:1,sourceOutSeconds:2}},w={...workspace,clips:[workspace.clips[0]],visualCandidates:[candidate]},props={command:vi.fn(),onChange:vi.fn(),materials:[]};
 const view=render(<WorkspaceVisualPreparation {...props} workspace={w}/>);await userEvent.click(screen.getByRole('tab',{name:'视频'}));await userEvent.click(screen.getByRole('button',{name:'预览视频候选 01'}));togglePrecision();
 fireEvent.change(screen.getByRole('spinbutton',{name:'视频使用起点（秒）'}),{target:{value:'0'}});fireEvent.change(screen.getByRole('spinbutton',{name:'视频使用终点（秒）'}),{target:{value:'1.5'}});togglePrecision();
 const project={timelines:[{fps:30,items:[{id:'visual-1',kind:'video',srcInFrame:0,durationInFrames:30}]}]} as unknown as import('../worker/openchatcutProject').OpenChatCutProject;
 view.rerender(<WorkspaceVisualPreparation {...props} workspace={{...w,visualCandidates:[{...candidate,status:'adopted'}]}} project={project} currentVisualKind="video" currentVisualPath={candidate.relativePath}/>);
 const video=screen.getByLabelText('视频候选预览');Object.defineProperty(video,'duration',{value:3,configurable:true});fireEvent.loadedMetadata(video);
 expect(screen.getByRole('slider',{name:'片段进度'}).getAttribute('min')).toBe('0');expect(screen.getByRole('slider',{name:'片段进度'}).getAttribute('max')).toBe('1');expect(props.command).not.toHaveBeenCalled();
});

it.each(['image','video'] as const)('invalidated queued %s is historical and cannot keep the generation form busy',kind=>{
 const w={...workspace,clips:[workspace.clips[0]],visualCandidates:[],visualTasks:[{id:'expired',taskId:'expired-task',shotId:'S1',targetItemId:'visual-1',kind,status:'ready',invalidated:true,submissionUnknown:false,publicationAttempt:null}]} as unknown as ProductionWorkspace;
 vi.stubGlobal('fetch',vi.fn(async()=>Response.json(videoCatalog)));
 render(<WorkspaceVisualPreparation workspace={w} command={vi.fn()} onChange={vi.fn()} materials={[]}/>);
 if(kind==='video')fireEvent.click(screen.getByRole('tab',{name:'视频'}));
 fireEvent.click(screen.getByRole('button',{name:'AI 生成'}));
 expect(screen.queryByText('正在生成，请等待结果。')).toBeNull();
 expect(screen.getByRole('button',{name:kind==='image'?'生成图片':'生成视频'})).toBeTruthy();
});

it('starts both tabs with placeholders and keeps API fields out of the upload flow',()=>{
 const w={...workspace,clips:[workspace.clips[0]],visualCandidates:[]};render(<WorkspaceVisualPreparation workspace={w} command={vi.fn()} onChange={vi.fn()} materials={[]}/>);
 expect(screen.getByText('尚未添加图片')).toBeTruthy();expect(screen.queryByRole('textbox',{name:'图片提示词'})).toBeNull();
 fireEvent.click(screen.getByRole('tab',{name:'视频'}));expect(screen.getByText('尚未添加视频')).toBeTruthy();expect(screen.queryByLabelText('画面动作')).toBeNull();
});
it('preserves each target’s generation draft across tabs and shot selection',async()=>{
 const props={workspace,command:vi.fn(),onChange:vi.fn(),materials:[],selectedShotId:'S1'};const{rerender}=render(<WorkspaceVisualPreparation {...props} selectedTargetItemId="visual-1"/>);
 fireEvent.click(screen.getByRole('tab',{name:'视频'}));fireEvent.click(screen.getByRole('button',{name:'AI 生成'}));fireEvent.change(screen.getByLabelText('画面动作'),{target:{value:'第一片段的动作草稿'}});
 rerender(<WorkspaceVisualPreparation {...props} selectedTargetItemId="visual-2"/>);fireEvent.click(screen.getByRole('tab',{name:'视频'}));fireEvent.click(screen.getByRole('button',{name:'AI 生成'}));fireEvent.change(screen.getByLabelText('画面动作'),{target:{value:'第二片段的动作草稿'}});
 rerender(<WorkspaceVisualPreparation {...props} selectedTargetItemId="visual-1"/>);expect((screen.getByLabelText('画面动作') as HTMLTextAreaElement).value).toBe('第一片段的动作草稿');expect(props.command).not.toHaveBeenCalled();
});
it('image thumbnails preview without adopting or changing the explicitly chosen video first frame',()=>{
 const images=[1,2,3,4].map(i=>({...workspace.visualCandidates![0],id:'image-'+i,kind:'image' as const,usage:'still' as const,materialRevisionId:'material-'+i,relativePath:'image-'+i+'.png'}));
 const w={...workspace,visualCandidates:images};const command=vi.fn();render(<WorkspaceVisualPreparation workspace={w} command={command} onChange={vi.fn()} materials={[]}/>);
 expect(screen.queryByRole('button',{name:/作为镜头画面|应用镜头|替换当前画面/})).toBeNull();fireEvent.click(screen.getByRole('button',{name:'预览图片候选 02'}));expect(screen.getByAltText('图片候选 2').getAttribute('src')).toContain('image-2.png');expect(command).not.toHaveBeenCalled();
 fireEvent.click(screen.getByRole('button',{name:'生成视频'}));expect(screen.getByAltText('已选视频首帧').getAttribute('src')).toContain('image-2.png');
 fireEvent.click(screen.getByRole('tab',{name:'图片'}));fireEvent.click(screen.getByRole('button',{name:'预览图片候选 03'}));fireEvent.click(screen.getByRole('tab',{name:'视频'}));expect(screen.getByAltText('已选视频首帧').getAttribute('src')).toContain('image-2.png');expect(command).not.toHaveBeenCalled();
});
it('explicit image generation freezes reference IDs, count, quality and dimensions without adopting',async()=>{
 const w={...workspace,visualCandidates:[],visualConfiguration:{imageModel:'gpt-image-2',videoModel:null,videoProvider:null}};vi.stubGlobal('fetch',vi.fn(async(url:string)=>Response.json(url==='/api/local/connections'?{serviceCatalog:{groups:[{capability:'image',services:[{id:'image-a',connectionVersionId:'image-a',connectionName:'Image A',connectionVersion:1,provider:'openai',adapter:'openai_images',models:['gpt-image-2'],executable:true,constraints:{sizes:['864x1536'],qualities:['auto','high'],counts:[1,4],referenceImages:{max:16}}}]}]}}:{workspace:w})));const command=vi.fn(async(_name:string,_data:unknown)=>w);
 render(<WorkspaceVisualPreparation workspace={w} command={command} onChange={vi.fn()} materials={[{id:'reference',material_type:'image',source_path:'ref.png'}]}/>);
 fireEvent.click(screen.getByRole('button',{name:'AI 生成'}));fireEvent.change(screen.getByLabelText('图片提示词'),{target:{value:'保留主体，改变背景'}});fireEvent.click(screen.getByRole('button',{name:'添加参考图'}));fireEvent.click(screen.getByRole('checkbox',{name:'参考图 ref.png'}));fireEvent.click(screen.getByRole('button',{name:'关闭参考图选择'}));await chooseModel('图片','gpt-image-2');fireEvent.click(screen.getByRole('button',{name:'生成数量'}));fireEvent.click(screen.getByRole('button',{name:'生成 4 张图片'}));await closeComposer();fireEvent.click(screen.getByRole('button',{name:'图片规格'}));fireEvent.change(screen.getByLabelText('图片质量'),{target:{value:'high'}});await closeComposer();expect(command).not.toHaveBeenCalled();fireEvent.click(screen.getByRole('button',{name:'生成图片'}));await waitFor(()=>expect(command).toHaveBeenCalledWith('requestWorkspaceImageCandidates',expect.objectContaining({targetItemId:'visual-1',selection:{capability:'image',provider:'openai',adapter:'openai_images',model:'gpt-image-2',connectionVersionId:'image-a'},prompt:'保留主体，改变背景',settings:{count:4,size:'864x1536',quality:'high'},referenceMaterialRevisionIds:['reference']})));expect(command.mock.calls.some(([name])=>name.includes('adopt'))).toBe(false);
});
it.each(['image','video']as const)('keeps the original %s draft visible when its model is disabled in connection settings',async kind=>{
 const services={image:{id:'image-a',connectionVersionId:'image-a',provider:'openai',adapter:'openai_images',models:['gpt-image-2'],executable:true,constraints:{sizes:['864x1536'],qualities:['auto'],counts:[1],referenceImages:{max:16}}},video:videoCatalog.serviceCatalog.groups[0].services[0]};let enabled=true;
 vi.stubGlobal('fetch',vi.fn(async()=>Response.json({serviceCatalog:{groups:[{capability:kind,services:[{...services[kind],models:enabled?services[kind].models:[]}]}]}})));
 const props={workspace:{...workspace,visualCandidates:[]},command:vi.fn(),onChange:vi.fn(),materials:[]};
 render(<WorkspaceVisualPreparation {...props}/>);if(kind==='video')fireEvent.click(screen.getByRole('tab',{name:'视频'}));fireEvent.click(screen.getByRole('button',{name:'AI 生成'}));
 const kindName=kind==='image'?'图片':'视频',label=kindName+'连接与模型';await chooseModel(kindName,services[kind].models[0]);
 fireEvent.change(screen.getByLabelText(kind==='image'?'图片提示词':'画面动作'),{target:{value:'保留我的草稿'}});
 enabled=false;fireEvent.focus(window);
 await waitFor(()=>expect(screen.getByRole('button',{name:label}).textContent).toContain('选择'+kindName+'模型'));fireEvent.click(screen.getByRole('button',{name:label}));expect(await screen.findByText(kind==='image'?'暂无可用图片模型。':'暂无可用视频模型。')).toBeTruthy();fireEvent.click(screen.getByRole('button',{name:'关闭模型选择'}));expect(screen.queryByRole('option',{name:/原选择不可用/})).toBeNull();expect(screen.getByRole('button',{name:label}).textContent).toContain('选择'+kindName+'模型');expect((screen.getByLabelText(kind==='image'?'图片提示词':'画面动作')as HTMLTextAreaElement).value).toBe('保留我的草稿');
 expect((screen.getByRole('button',{name:kind==='image'?'生成图片':'生成视频'})as HTMLButtonElement).disabled).toBe(true);expect(props.command).not.toHaveBeenCalled();
});
it('links an image directly to video generation without replacing the used video or retaining a backup',async()=>{
 const image={...workspace.visualCandidates![0],kind:'image' as const,id:'still',materialRevisionId:'image',usage:'still' as const,relativePath:'image.png'};const w={...workspace,visualCandidates:[image]};vi.stubGlobal('fetch',vi.fn(async()=>Response.json({workspace:w})));const command=vi.fn(async()=>w);
 render(<WorkspaceVisualPreparation workspace={w} command={command} onChange={vi.fn()} materials={[]} currentVisualKind="video" currentVisualPath="current.mp4"/>);fireEvent.click(screen.getByRole('tab',{name:'图片'}));fireEvent.click(screen.getByRole('button',{name:'预览图片候选 01'}));
 expect(screen.queryByRole('button',{name:'保留备用图片'})).toBeNull();expect(screen.getByRole('button',{name:'作为镜头画面'})).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:'生成视频'}));expect(command).not.toHaveBeenCalled();expect(screen.getByAltText('已选视频首帧').getAttribute('src')).toContain('image.png');
});
it.each(['图片','视频'] as const)('keeps %s candidate actions without a generation settings entry',label=>{
 const kind=label==='图片'?'image':'video';
 const candidate:NonNullable<ProductionWorkspace['visualCandidates']>[number]={...workspace.visualCandidates![0],kind,taskId:'task',generation:{prompt:'候选生成提示词',firstFrameMaterialRevisionId:'image',durationSeconds:4}};
 render(<WorkspaceVisualPreparation workspace={{...workspace,visualCandidates:[candidate]}} command={vi.fn()} onChange={vi.fn()} materials={[]}/>);
 if(kind==='video')fireEvent.click(screen.getByRole('tab',{name:'视频'}));
 fireEvent.click(screen.getByRole('button',{name:`预览${label}候选 01`}));

 const adopt=screen.getByRole('button',{name:/作为镜头画面|应用镜头|替换当前画面/});
 expect(adopt.closest('details')).toBeNull();
 expect(screen.getByRole('button',{name:'移除候选'})).toBeTruthy();
 expect(screen.queryByText('查看生成设置')).toBeNull();
});

it('retains explicit connection choices through shot switches and refresh without submitting',async()=>{
 const w={...workspace,visualConfiguration:{imageModel:null,videoModel:null,videoProvider:null}};
 const service=(id:string,name:string)=>({id,capability:'image',provider:'openai',adapter:'openai_images',connectionVersionId:id,connectionName:name,connectionVersion:1,models:['gpt-image-2'],executable:true,constraints:{sizes:['864x1536'],qualities:['auto','high'],counts:[1,4],referenceImages:{max:16}}});
 vi.stubGlobal('fetch',vi.fn(async(url:string)=>Response.json(url==='/api/local/connections'?{serviceCatalog:{groups:[{capability:'image',services:[service('connection-a','Image A'),service('connection-b','Image B')]}]}}:{workspace:w})));
 const command=vi.fn();const props={workspace:w,command,onChange:vi.fn(),materials:[]};const view=render(<WorkspaceVisualPreparation {...props}/>);
 fireEvent.click(screen.getByRole('button',{name:'AI 生成'}));await chooseModel('图片','gpt-image-2','Image A');fireEvent.change(screen.getByLabelText('图片提示词'),{target:{value:'保留构图'}});
 await chooseModel('图片','gpt-image-2','Image B');expect(command).not.toHaveBeenCalled();
 view.unmount();render(<WorkspaceVisualPreparation {...props}/>);await waitFor(()=>expect(screen.getByRole('button',{name:'图片连接与模型'}).textContent).toContain('gpt-image-2'));fireEvent.click(screen.getByRole('button',{name:'图片连接与模型'}));expect(screen.getAllByRole('menuitemradio').find(option=>option.textContent?.includes('Image B'))?.getAttribute('aria-checked')).toBe('true');fireEvent.click(screen.getByRole('button',{name:'关闭模型选择'}));expect((screen.getByLabelText('图片提示词') as HTMLTextAreaElement).value).toBe('保留构图');expect(command).not.toHaveBeenCalled();
});
it('video choice and input conflicts survive refresh while actual voice is checked against the chosen model',async()=>{
 const w={...workspace,visualTargets:[{targetItemId:'visual-1',voiceMode:'source' as const,durationSeconds:3.5,providerDurationSeconds:4,minimumSeconds:2,maximumSeconds:15}]};
 const service=(id:string,provider:string,adapter:string,model:string,min:number)=>({id,provider,adapter,models:[model],connectionVersionId:id,connectionName:id,connectionVersion:1,mode:'generation',executable:true,constraints:{durationSeconds:{min,max:15,integer:true},firstFrame:{required:true},resolutions:provider==='bailian'?['720P','1080P']:['720p'],aspectRatios:['adaptive']}});
 vi.stubGlobal('fetch',vi.fn(async(url:string)=>Response.json(url==='/api/local/connections'?{serviceCatalog:{groups:[{capability:'video',services:[service('Video A','bailian','wan_video','wan2.6-i2v-flash',2),service('Video B','volcengine','seedance_video','doubao-seedance-2-0-260128',4)]}]}}:{workspace:w})));
 const command=vi.fn(async()=>w),props={workspace:w,command,onChange:vi.fn(),materials:[{id:'first',material_type:'image',source_path:'frame.png',storage_path:'frame.png'}]};const view=render(<WorkspaceMaterialSelectionProvider materials={props.materials}><WorkspaceVisualPreparation {...props}/></WorkspaceMaterialSelectionProvider>);
 fireEvent.click(screen.getByRole('tab',{name:'视频'}));await chooseModel('视频','wan2.6-i2v-flash');fireEvent.drop(screen.getByLabelText('视频生成输入框'),{dataTransfer:{getData:(type:string)=>type===workspaceMaterialDragType?'first':''}});fireEvent.change(screen.getByLabelText('画面动作'),{target:{value:'保留人物动作'}});fireEvent.click(screen.getByRole('button',{name:'视频规格'}));fireEvent.click(screen.getByRole('button',{name:'1080P'}));await closeComposer();await chooseModel('视频','doubao-seedance-2-0-260128');
 expect(screen.getByAltText('已选视频首帧').getAttribute('src')).toContain('frame.png');expect(screen.getByText(/当前模型不支持万相专用设置/)).toBeTruthy();expect(command).not.toHaveBeenCalled();view.unmount();render(<WorkspaceMaterialSelectionProvider materials={props.materials}><WorkspaceVisualPreparation {...props}/></WorkspaceMaterialSelectionProvider>);await waitFor(()=>expect(screen.getByRole('button',{name:'视频连接与模型'}).textContent).toContain('doubao-seedance-2-0-260128'));expect((screen.getByLabelText('画面动作') as HTMLTextAreaElement).value).toBe('保留人物动作');fireEvent.click(screen.getByRole('button',{name:'按此模型恢复默认参数'}));fireEvent.click(screen.getByRole('button',{name:'生成时长'}));expect(screen.getByText(/服务请求 4 秒/)).toBeTruthy();await closeComposer();fireEvent.click(screen.getByRole('button',{name:'生成视频'}));await waitFor(()=>expect(command).toHaveBeenCalledWith('requestWorkspaceVisualCandidate',expect.objectContaining({selection:{capability:'video',provider:'volcengine',adapter:'seedance_video',model:'doubao-seedance-2-0-260128',connectionVersionId:'Video B'},durationSeconds:3.5,firstFrameMaterialRevisionId:'first'})));
});
it('formal video entry offers Pexels query without a generation model or first frame',async()=>{
 const service={id:'pexels-a',provider:'pexels',adapter:'pexels_video',mode:'search',models:[],presets:['b-roll-v1'],connectionVersionId:'pexels-v1',connectionName:'Pexels A',executable:true,constraints:{query:{maxLength:100}}};vi.stubGlobal('fetch',vi.fn(async(url:string)=>Response.json(url==='/api/local/connections'?{serviceCatalog:{groups:[{capability:'video',services:[service]}]}}:{workspace})));const command=vi.fn(async()=>workspace);
 render(<WorkspaceVisualPreparation workspace={workspace} command={command} onChange={()=>{}} materials={[]}/>);fireEvent.click(screen.getByRole('tab',{name:'视频'}));fireEvent.click(screen.getByRole('button',{name:'AI 生成'}));await chooseModel('视频','Pexels 素材检索');fireEvent.change(screen.getByLabelText('检索词'),{target:{value:'ocean'}});expect(screen.queryByLabelText('画面首帧图片')).toBeNull();expect(screen.getByRole('button',{name:'视频连接与模型'}).textContent).toContain('Pexels 素材检索');expect(screen.queryByRole('button',{name:'生成时长'})).toBeNull();expect(command).not.toHaveBeenCalled();fireEvent.click(screen.getByRole('button',{name:'检索视频'}));await waitFor(()=>expect(command).toHaveBeenCalledWith('searchWorkspacePexelsVideos',{episodeId:'episode',workspaceId:'workspace',expectedRevision:3,targetItemId:'visual-1',selection:{capability:'video',provider:'pexels',adapter:'pexels_video',connectionVersionId:'pexels-v1'},query:'ocean',orientation:'portrait',size:'medium',page:1}));
});
it.each(['image','video'] as const)('keeps a cleared %s override blank across target switches and reopening with a legacy default',async kind=>{
 const image={id:'image-a',connectionVersionId:'image-a',connectionName:'Image A',provider:'openai',adapter:'openai_images',models:['gpt-image-2'],executable:true,constraints:{sizes:['864x1536'],qualities:['auto'],counts:[1],referenceImages:{max:16}}};
 vi.stubGlobal('fetch',vi.fn(async()=>Response.json({serviceCatalog:{groups:[{capability:'image',services:[image]},...videoCatalog.serviceCatalog.groups]}})));
 const command=vi.fn(),props={workspace,command,onChange:vi.fn(),materials:[],selectedShotId:'S1'},kindName=kind==='image'?'图片':'视频',label=kindName+'连接与模型';
 sessionStorage.setItem(`loop-${kind}-default:${workspace.id}`,JSON.stringify(kind==='image'?{imageSelection:{capability:'image',provider:'openai',adapter:'openai_images',model:'gpt-image-2',connectionVersionId:'image-a'}}:{videoSelection:videoChoice}));
 let view=render(<WorkspaceVisualPreparation {...props} selectedTargetItemId="visual-1"/>);
 if(kind==='video')fireEvent.click(screen.getByRole('tab',{name:'视频'}));fireEvent.click(screen.getByRole('button',{name:'AI 生成'}));await chooseModel(kindName,kind==='image'?'gpt-image-2':'doubao-seedance-2-0-260128');expect(command).not.toHaveBeenCalled();
 fireEvent.click(screen.getByRole('button',{name:label}));fireEvent.click(screen.getByRole('button',{name:'清除模型选择'}));await closeComposer();expect(screen.getByRole('button',{name:label}).textContent).toContain('选择'+kindName+'模型');
 view.rerender(<WorkspaceVisualPreparation {...props} selectedTargetItemId="visual-2"/>);view.rerender(<WorkspaceVisualPreparation {...props} selectedTargetItemId="visual-1"/>);expect(screen.getByRole('button',{name:label}).textContent).toContain('选择'+kindName+'模型');view.unmount();view=render(<WorkspaceVisualPreparation {...props} selectedTargetItemId="visual-1"/>);expect(screen.getByRole('button',{name:label}).textContent).toContain('选择'+kindName+'模型');expect(command).not.toHaveBeenCalled();
});
it('keeps a cleared Pexels connection and query across target switches and reopening without searching',async()=>{
 const service={id:'pexels-a',provider:'pexels',adapter:'pexels_video',mode:'search',models:[],connectionVersionId:'pexels-v1',connectionName:'Pexels A',executable:true};vi.stubGlobal('fetch',vi.fn(async()=>Response.json({serviceCatalog:{groups:[{capability:'video',services:[service]}]}})));
 const props={workspace,command:vi.fn(),onChange:vi.fn(),materials:[]},view=render(<WorkspaceVisualPreparation {...props} selectedTargetItemId="visual-1"/>);
 fireEvent.click(screen.getByRole('tab',{name:'视频'}));fireEvent.click(screen.getByRole('button',{name:'AI 生成'}));await chooseModel('视频','Pexels 素材检索');
 fireEvent.change(screen.getByLabelText('检索词'),{target:{value:'ocean'}});fireEvent.click(screen.getByRole('button',{name:'视频连接与模型'}));fireEvent.click(screen.getByRole('button',{name:'清除模型选择'}));
 expect(screen.getByRole('button',{name:'视频连接与模型'}).textContent).toContain('选择视频模型');
 view.rerender(<WorkspaceVisualPreparation {...props} selectedTargetItemId="visual-2"/>);view.rerender(<WorkspaceVisualPreparation {...props} selectedTargetItemId="visual-1"/>);
 expect(screen.getByRole('button',{name:'视频连接与模型'}).textContent).toContain('选择视频模型');view.unmount();render(<WorkspaceVisualPreparation {...props} selectedTargetItemId="visual-1"/>);
 expect(screen.getByRole('button',{name:'视频连接与模型'}).textContent).toContain('选择视频模型');expect((screen.getByLabelText('检索词') as HTMLTextAreaElement).value).toBe('ocean');expect(props.command).not.toHaveBeenCalled();
});

it.each(['image','video'] as const)('requires explicit %s selection and adoption and preserves old candidates on append',async kind=>{
 const candidates=[1,2].map(i=>({...workspace.visualCandidates![0],id:kind+i,kind,usage:kind==='image'?'still' as const:'video' as const,relativePath:`${kind}-${i}.${kind==='image'?'png':'mp4'}`,durationSeconds:5}));
 const w={...workspace,clips:[workspace.clips[0]],visualCandidates:candidates};vi.stubGlobal('fetch',vi.fn(async()=>Response.json({workspace:w})));const command=vi.fn(async(name:string)=>name==='prepareWorkspaceVisualCandidate'?{...preparation,adoptionId:'explicit',candidateId:kind+'2',impact:{...preparation.impact,appliedSeconds:3,deltaSeconds:0}}:w);const props={workspace:w,command,onChange:vi.fn(),materials:[]};const view=render(<WorkspaceVisualPreparation {...props}/>);
 if(kind==='video')fireEvent.click(screen.getByRole('tab',{name:'视频'}));const label=kind==='image'?'图片':'视频';expect(screen.queryByRole('button',{name:/作为镜头画面|应用镜头|替换当前画面/})).toBeNull();fireEvent.click(screen.getByRole('button',{name:`预览${label}候选 02`}));expect(command).not.toHaveBeenCalled();
 const strip=screen.getByRole('group',{name:`${label}候选缩略图`});
 expect(within(strip).getByText('02')).toBeTruthy();
 expect(screen.getByText('候选 02 / 02')).toBeTruthy();
 if(kind==='video'){

  togglePrecision();
  fireEvent.change(screen.getByLabelText('视频使用起点（秒）'),{target:{value:'0.5'}});
  fireEvent.change(screen.getByLabelText('视频使用终点（秒）'),{target:{value:'4'}});
  expect(command).not.toHaveBeenCalled();togglePrecision();
 }

 fireEvent.click(screen.getByRole('button',{name:/作为镜头画面|应用镜头|替换当前画面/}));await waitFor(()=>expect(command).toHaveBeenCalledWith('adoptWorkspaceVisualCandidate',{episodeId:'episode',workspaceId:'workspace',expectedRevision:3,candidateId:kind+'2',adoptionId:'explicit'}));expect(screen.queryByRole('group',{name:'采用前核对'})).toBeNull();expect(command).toHaveBeenCalledWith('prepareWorkspaceVisualCandidate',expect.objectContaining({candidateId:kind+'2',durationPolicy:'keep-target',motionPolicy:'preserve-target',...(kind==='video'?{sourceInSeconds:0.5,sourceOutSeconds:4}:{})}));
 view.rerender(<WorkspaceVisualPreparation {...props} currentVisualKind={kind} currentVisualPath={candidates[1].relativePath} workspace={{...w,visualCandidates:[...candidates,{...candidates[0],id:'added',relativePath:'added'}]}}/>);
 expect(screen.getAllByRole('button',{name:new RegExp(`预览${label}候选`)})).toHaveLength(3);expect(screen.getByRole('button',{name:`预览${label}候选 02，已采用`}).getAttribute('aria-pressed')).toBe('true');expect(screen.queryByRole('button',{name:'已采用'})).toBeNull();expect(screen.getByText('已采用')).toBeTruthy();expect(screen.getByRole('button',{name:/撤回(?:图片|视频)采用/})).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:`预览${label}候选 03`}));expect(command).toHaveBeenCalledTimes(2);
});
it('keeps stale and read-only candidates visible while disallowing adoption',()=>{
 const w={...workspace,visualCandidates:[{...workspace.visualCandidates![0],kind:'image' as const,status:'stale' as const}]};const props={workspace:w,command:vi.fn(),onChange:vi.fn(),materials:[]};const view=render(<WorkspaceVisualPreparation {...props}/>);fireEvent.click(screen.getByRole('button',{name:'预览图片候选 01'}));expect((screen.getByRole('button',{name:/作为镜头画面|应用镜头|替换当前画面/}) as HTMLButtonElement).disabled).toBe(true);expect(screen.getByText(/输入已变化/)).toBeTruthy();
 view.rerender(<WorkspaceVisualPreparation {...props} workspace={{...w,visualCandidates:[{...w.visualCandidates[0],status:'available'}]}} readOnly/>);expect(screen.queryByRole('button',{name:/作为镜头画面|应用镜头|替换当前画面/})).toBeNull();expect(screen.getByRole('region',{name:'画面制作记录'})).toBeTruthy();expect(props.command).not.toHaveBeenCalled();
});

it.each(['image','video'] as const)('adds an existing episode %s to results without adopting or submitting generation',async kind=>{
 const w={...workspace,clips:[workspace.clips[0]],visualCandidates:[]};vi.stubGlobal('fetch',vi.fn(async()=>Response.json({workspace:w})));const command=vi.fn(async()=>w);render(<WorkspaceVisualPreparation workspace={w} command={command} onChange={vi.fn()} materials={[{id:'existing',material_type:kind,source_path:'existing.'+(kind==='image'?'png':'mp4')}]}/>);
 if(kind==='video')fireEvent.click(screen.getByRole('tab',{name:'视频'}));fireEvent.click(screen.getByText('从本期素材选取'));expect(command).not.toHaveBeenCalled();fireEvent.change(screen.getByLabelText(`选择本期${kind==='image'?'图片':'视频'}`),{target:{value:'existing'}});await waitFor(()=>expect(command).toHaveBeenCalledWith('registerWorkspaceVisualCandidate',expect.objectContaining({targetItemId:'visual-1',materialRevisionId:'existing',usage:kind==='image'?'still':'video'})));expect(command).toHaveBeenCalledTimes(1);
});

it('assigns video roles by shared input order and submits only the selected mode’s compatible materials',async()=>{
 const materials=[
  {id:'first',material_type:'image',source_path:'开场.png',storage_path:'start.png'},
  {id:'last',material_type:'image',source_path:'结尾.png',storage_path:'end.png'},
  {id:'image-ref',material_type:'image',source_path:'造型.png',storage_path:'style.png'},
  {id:'video-ref',material_type:'video',source_path:'运镜.mp4',storage_path:'camera.mp4'},
 ];
 const firstFrame={max:1,min:1},firstFrameMode={id:'first-frame',label:'首帧生成',inputs:{firstFrame}};
 const modes=[
  firstFrameMode,
  {id:'keyframes',label:'首尾帧',inputs:{firstFrame,lastFrame:{max:1,min:1}}},
  {id:'references',label:'参考生成',allowAssetVideoSource:true,inputs:{referenceImages:{max:3},referenceVideos:{max:2}}},
 ];
 const service={...videoCatalog.serviceCatalog.groups[0].services[0],
  models:[videoChoice.model,'another-model'],videoGenerationModes:{[videoChoice.model]:modes,'another-model':[firstFrameMode]}};
 const w:ProductionWorkspace={...workspace,visualCandidates:[],visualTargets:[
  {targetItemId:'visual-1',voiceMode:'source',durationSeconds:4,providerDurationSeconds:4,minimumSeconds:4,maximumSeconds:15},
 ]};
 vi.stubGlobal('fetch',vi.fn(async(url:string)=>Response.json(url==='/api/local/connections'
  ?{serviceCatalog:{groups:[{capability:'video',services:[service]}]}}:{workspace:w})));
 const command=vi.fn(async(_name:string,_data:unknown)=>w);
 function Shelf(){
  const selection=useWorkspaceMaterialSelection()!;
  return <>{materials.map(m=><button key={m.id} draggable onDragStart={()=>selection.drag(m.id)} onDragEnd={()=>selection.drag('')}>{m.id}</button>)}</>;
 }
 render(<WorkspaceMaterialSelectionProvider materials={materials}><Shelf/><WorkspaceVisualPreparation
  workspace={w} command={command} onChange={vi.fn()} materials={materials}/></WorkspaceMaterialSelectionProvider>);
 fireEvent.click(screen.getByRole('tab',{name:'视频'}));
 await chooseVideo();
 const inputs=within(screen.getByRole('region',{name:'画面输入'}));
 const setMode=async(value:string)=>{fireEvent.click(screen.getByRole('button',{name:'画面输入模式'}));fireEvent.click(screen.getByRole('button',{name:value==='references'?'参考生成':value==='keyframes'?'首尾帧':'首帧生成'}));await closeComposer();};
 const drop=(id:string)=>{
  const shelfItem=screen.getByRole('button',{name:id});
  const dataTransfer={types:[workspaceMaterialDragType],getData:(type:string)=>type===workspaceMaterialDragType?id:''};
  fireEvent.dragStart(shelfItem,{dataTransfer});
  fireEvent.drop(screen.getByLabelText('视频生成输入框'),{dataTransfer});
  fireEvent.dragEnd(shelfItem,{dataTransfer});
 };
 drop('first');
 await setMode('keyframes');
 expect(inputs.getByAltText('已选视频首帧')).toBeTruthy();
 drop('last');
 drop('video-ref');
 drop('image-ref');
 expect(inputs.getAllByText('本次不会提交')).toHaveLength(2);
 fireEvent.click(inputs.getByRole('button',{name:'前移 结尾.png'}));
 expect(inputs.getByAltText('已选视频首帧').getAttribute('src')).toContain('end.png');
 await setMode('references');
 expect(inputs.queryByAltText('已选视频首帧')).toBeNull();
 expect(inputs.queryByText('本次不会提交')).toBeNull();
 expect(inputs.getByText('参考图 3')).toBeTruthy();
 expect(inputs.getByLabelText('运镜.mp4')).toBeTruthy();
 fireEvent.change(screen.getByLabelText('画面动作'),{target:{value:'镜头缓慢推近'}});
 const generate=screen.getByRole('button',{name:'生成视频'});
 expect(generate).toHaveProperty('disabled',true);
 const source=inputs.getByLabelText('参考视频地址 · 运镜.mp4');
 fireEvent.change(source,{target:{value:'asset://camera-reference'}});
 fireEvent.click(generate);
 await waitFor(()=>expect(command).toHaveBeenCalledTimes(1));
 expect(command.mock.calls[0][1]).toMatchObject({videoMode:'references',visualInputs:[
  {role:'referenceImages',materialRevisionId:'last'},
  {role:'referenceImages',materialRevisionId:'first'},
  {role:'referenceVideos',materialRevisionId:'video-ref',source:'asset://camera-reference'},
  {role:'referenceImages',materialRevisionId:'image-ref'},
 ]});
 expect(command.mock.calls[0][1]).not.toHaveProperty('firstFrameMaterialRevisionId');
 await setMode('keyframes');
 expect(inputs.getByAltText('已选视频尾帧')).toBeTruthy();
 fireEvent.click(generate);
 await waitFor(()=>expect(command).toHaveBeenCalledTimes(2));
 expect(command.mock.calls[1][1]).toMatchObject({videoMode:'keyframes',visualInputs:[
  {role:'firstFrame',materialRevisionId:'last'},{role:'lastFrame',materialRevisionId:'first'},
 ]});
 await chooseModel('视频','another-model');
 expect(inputs.queryByLabelText('生成模式')).toBeNull();
 expect(inputs.getByAltText('已选视频首帧')).toBeTruthy();
 for(const label of ['开场.png','造型.png','运镜.mp4'])expect(inputs.getByText(new RegExp(label))).toBeTruthy();
 fireEvent.change(screen.getByLabelText('画面动作'),{target:{value:'镜头缓慢推近'}});
 fireEvent.click(screen.getByRole('button',{name:'生成视频'}));
 await waitFor(()=>expect(command).toHaveBeenCalledTimes(3));
 const payload=command.mock.calls[2][1] as Record<string,unknown>;
 expect(payload.firstFrameMaterialRevisionId).toBe('last');
 expect(JSON.stringify(payload)).not.toMatch(/"first"|"image-ref"|"video-ref"/);
});

it('returns focus to the direct image action after cancelling an adoption with actual impact',async()=>{
 const image={...workspace.visualCandidates![0],kind:'image' as const};
 const w={...workspace,visualCandidates:[image]};
 vi.stubGlobal('fetch',vi.fn(async()=>Response.json({workspace:w})));
 const command=vi.fn(async()=>({...preparation,impact:{...preparation.impact,currentSeconds:3,sourceSeconds:3,appliedSeconds:3,deltaSeconds:1,endSeconds:3}}));
 render(<WorkspaceVisualPreparation workspace={w} command={command} onChange={vi.fn()} materials={[]}/>);
 const menu=screen.getByRole('button',{name:/作为镜头画面|应用镜头|替换当前画面/});
 fireEvent.click(menu);
 const review=await screen.findByRole('dialog',{name:'采用前核对'});
 fireEvent.click(within(review).getByRole('button',{name:'取消'}));
 await waitFor(()=>expect(document.activeElement).toBe(screen.getByRole('button',{name:/作为镜头画面|应用镜头|替换当前画面/})));
 expect(command).toHaveBeenCalledTimes(1);
 expect(command).not.toHaveBeenCalledWith('adoptWorkspaceVisualCandidate',expect.anything());
 expect(screen.queryByText('更多操作')).toBeNull();
});

it('navigates the vertical candidate rail with up/down and retains left/right, Home/End without adopting',()=>{
 const candidates=Array.from({length:8},(_,i)=>({...workspace.visualCandidates![0],id:'image-'+i,kind:'image' as const,relativePath:'image-'+i+'.png'}));
 const command=vi.fn();render(<WorkspaceVisualPreparation workspace={{...workspace,visualCandidates:candidates}} command={command} onChange={vi.fn()} materials={[]}/>);
 const rail=screen.getByRole('group',{name:'图片候选缩略图'}),buttons=within(rail).getAllByRole('button');
 fireEvent.click(buttons[0]);buttons[0].focus();fireEvent.keyDown(buttons[0],{key:'ArrowDown'});expect(buttons[1].getAttribute('aria-pressed')).toBe('true');expect(document.activeElement).toBe(buttons[1]);
 fireEvent.keyDown(buttons[1],{key:'End'});expect(buttons[7].getAttribute('aria-pressed')).toBe('true');fireEvent.keyDown(buttons[7],{key:'ArrowDown'});expect(buttons[0].getAttribute('aria-pressed')).toBe('true');
 fireEvent.keyDown(buttons[0],{key:'ArrowUp'});expect(buttons[7].getAttribute('aria-pressed')).toBe('true');fireEvent.keyDown(buttons[7],{key:'Home'});expect(buttons[0].getAttribute('aria-pressed')).toBe('true');
 fireEvent.keyDown(buttons[0],{key:'ArrowRight'});expect(buttons[1].getAttribute('aria-pressed')).toBe('true');fireEvent.keyDown(buttons[1],{key:'ArrowLeft'});expect(buttons[0].getAttribute('aria-pressed')).toBe('true');expect(command).not.toHaveBeenCalled();
});

it('nests the candidate video download flag inside the Harness artifact route',()=>{
 const container=document.body.appendChild(document.createElement('div'));
 const prefix='/api/team-loop-control/native',detach=attachNativeSurface(container,prefix);
 try {
  render(<WorkspaceVisualPreparation workspace={workspace} command={vi.fn()} onChange={vi.fn()} materials={[]} />, {container});
  fireEvent.click(screen.getByRole('tab',{name:'视频'}));
  fireEvent.click(screen.getByRole('button',{name:'预览视频候选 01'}));
  const href=new URL(screen.getByRole('link',{name:'下载视频'}).getAttribute('href')!,'http://localhost');
  expect(href.pathname).toBe(prefix);
  expect([...href.searchParams.keys()]).toEqual(['path']);
  const target=new URL(href.searchParams.get('path')!,'http://localhost');
  expect(target.pathname).toBe('/_local-artifact');
  expect(Object.fromEntries(target.searchParams)).toEqual({episode:'episode',path:'episodes/episode/new.mp4',sha256:'b'.repeat(64),download:'1'});
 } finally {cleanup();detach();container.remove();}
});

it('downloads the selected original image through the existing fingerprinted artifact route',()=>{
 const candidates=[1,2].map(i=>({...workspace.visualCandidates![0],id:'download-'+i,kind:'image' as const,usage:'still' as const,relativePath:`image-${i}.png`,sha256:String(i).repeat(64)}));
 const command=vi.fn();render(<WorkspaceVisualPreparation workspace={{...workspace,clips:[workspace.clips[0]],visualCandidates:candidates}} command={command} onChange={()=>{}} materials={[]}/>);
 for(const i of [1,2]){
  fireEvent.click(screen.getByRole('button',{name:`预览图片候选 0${i}`}));
  const link=screen.getByRole('link',{name:'下载图片'}),href=new URL(link.getAttribute('href')!,'http://localhost');
  expect(href.pathname).toBe('/_local-artifact');expect(href.searchParams.get('episode')).toBe('episode');expect(href.searchParams.get('path')).toBe(`image-${i}.png`);expect(href.searchParams.get('sha256')).toBe(String(i).repeat(64));expect(href.searchParams.get('download')).toBe('1');expect(link.hasAttribute('download')).toBe(true);
 }
 expect(command).not.toHaveBeenCalled();
});

it('switches video generation and Pexels in one picker while preserving independent drafts and search settings',async()=>{
 const search={id:'pexels-a',provider:'pexels',adapter:'pexels_video',mode:'search',models:[],connectionVersionId:'pexels-v1',connectionName:'Pexels A',executable:true};
 vi.stubGlobal('fetch',vi.fn(async()=>Response.json({serviceCatalog:{groups:[{capability:'video',services:[...videoCatalog.serviceCatalog.groups[0].services,search]}]}})));
 const command=vi.fn(),props={workspace,command,onChange:vi.fn(),materials:[]},view=render(<WorkspaceMaterialSelectionProvider materials={[]}><WorkspaceVisualPreparation {...props}/></WorkspaceMaterialSelectionProvider>);
 fireEvent.click(screen.getByRole('tab',{name:'视频'}));await chooseModel('视频','doubao-seedance-2-0-260128');fireEvent.change(screen.getByRole('textbox',{name:'画面动作'}),{target:{value:'缓慢推近，保留人物'}});
 expect(screen.queryByRole('button',{name:'素材检索'})).toBeNull();await chooseModel('视频','Pexels 素材检索');expect(screen.queryByRole('button',{name:'生成时长'})).toBeNull();expect(screen.queryByRole('button',{name:'添加画面参考素材'})).toBeNull();
 fireEvent.change(screen.getByRole('textbox',{name:'检索词'}),{target:{value:'mountain clouds'}});fireEvent.click(screen.getByRole('button',{name:'Pexels 方向'}));fireEvent.change(screen.getByRole('combobox',{name:'Pexels 方向'}),{target:{value:'landscape'}});fireEvent.click(screen.getByRole('button',{name:'关闭Pexels 方向'}));
 await chooseModel('视频','doubao-seedance-2-0-260128');expect((screen.getByRole('textbox',{name:'画面动作'}) as HTMLTextAreaElement).value).toBe('缓慢推近，保留人物');expect(screen.queryByRole('button',{name:'Pexels 方向'})).toBeNull();
 await chooseModel('视频','Pexels 素材检索');expect((screen.getByRole('textbox',{name:'检索词'}) as HTMLTextAreaElement).value).toBe('mountain clouds');expect(screen.getByRole('button',{name:'Pexels 方向'}).textContent).toContain('横屏');
 fireEvent.change(screen.getByRole('textbox',{name:'检索词'}),{target:{value:'山'.repeat(101)}});expect(screen.getByRole('alert').textContent).toContain('检索词超出 1 个字符');expect(screen.getByRole('button',{name:'检索视频'})).toHaveProperty('disabled',true);fireEvent.change(screen.getByRole('textbox',{name:'检索词'}),{target:{value:'mountain clouds'}});
 view.unmount();render(<WorkspaceMaterialSelectionProvider materials={[]}><WorkspaceVisualPreparation {...props}/></WorkspaceMaterialSelectionProvider>);expect((screen.getByRole('textbox',{name:'检索词'}) as HTMLTextAreaElement).value).toBe('mountain clouds');expect(command).not.toHaveBeenCalled();
});
it('restores legacy Pexels query and connection without converting them to a video generation selection',async()=>{
 const selection={capability:'video',provider:'pexels',adapter:'pexels_video',connectionVersionId:'pexels-v1'};
 sessionStorage.setItem('loop-visual-draft:workspace:visual-1',JSON.stringify({tab:'video',origin:{image:'material',video:'search'},settings:{size:'864x1536',quality:'auto',count:1}}));
 sessionStorage.setItem('loop-pexels-draft:workspace:visual-1',JSON.stringify({query:'旧检索词',orientation:'landscape',size:'large',page:'3',selection}));
 vi.stubGlobal('fetch',vi.fn(async()=>Response.json({serviceCatalog:{groups:[{capability:'video',services:[{id:'pexels-a',...selection,mode:'search',models:[],connectionName:'Pexels A',executable:true}]}]}})));
 const command=vi.fn();render(<WorkspaceVisualPreparation workspace={workspace} command={command} onChange={()=>{}} materials={[]}/>);
 await waitFor(()=>expect(screen.getByRole('button',{name:'视频连接与模型'}).textContent).toContain('Pexels 素材检索'));expect((screen.getByRole('textbox',{name:'检索词'}) as HTMLTextAreaElement).value).toBe('旧检索词');expect(screen.getByRole('button',{name:'Pexels 页码'}).textContent).toContain('3');expect(command).not.toHaveBeenCalled();
});

it('formats the actual voice duration without rounding the generation request',async()=>{
 const duration=56/30,w={...workspace,selectedImages:[{targetItemId:'visual-1',candidateId:'first-image',materialRevisionId:'first'}],visualTargets:[{targetItemId:'visual-1',voiceMode:'tts' as const,durationSeconds:duration,providerDurationSeconds:4,minimumSeconds:4,maximumSeconds:15,defaultSelection:{...videoChoice,capability:'video' as const}}]};
 vi.stubGlobal('fetch',vi.fn(async(url:string)=>Response.json(url==='/api/local/connections'?videoCatalog:{workspace:w})));
 const command=vi.fn(async()=>w),materials=[{id:'first',material_type:'image',source_path:'frame.png',storage_path:'frame.png'}];
 render(<WorkspaceMaterialSelectionProvider materials={materials}><WorkspaceVisualPreparation workspace={w} command={command} onChange={()=>{}} materials={materials}/></WorkspaceMaterialSelectionProvider>);
 fireEvent.click(screen.getByRole('tab',{name:'视频'}));await waitFor(()=>expect(screen.getByRole('button',{name:'视频连接与模型'}).textContent).toContain(videoChoice.model));
 expect(screen.getByRole('button',{name:'生成时长'}).textContent).toBe('1.87 秒');fireEvent.click(screen.getByRole('button',{name:'生成时长'}));expect(screen.getByText('按当前口播使用 1.87 秒，服务请求 4 秒。')).toBeTruthy();expect(screen.getByLabelText('生成时长（秒）')).toHaveProperty('readOnly',true);expect(screen.getByLabelText('生成时长（秒）').getAttribute('aria-describedby')).toBeTruthy();expect(screen.getByText('本镜已采用口播，时长随该音频锁定；更换或撤回采用后会重新计算。')).toBeTruthy();await closeComposer();
 fireEvent.change(screen.getByRole('textbox',{name:'画面动作'}),{target:{value:'镜头缓慢推近'}});fireEvent.click(screen.getByRole('button',{name:'生成视频'}));await waitFor(()=>expect(command).toHaveBeenCalledWith('requestWorkspaceVisualCandidate',expect.objectContaining({durationSeconds:duration})));
});

it('defaults to the selected fragment and requires explicit whole-shot scope before its preview',async()=>{
 const w={...workspace,visualCandidates:[{...workspace.visualCandidates![0],durationSeconds:4}]};
 vi.stubGlobal('fetch',vi.fn(async()=>Response.json({workspace:w})));
 const command=vi.fn(async(name:string)=>name==='prepareWorkspaceVisualCandidate'?{...preparation,edit:{...preparation.edit,visual:{replacementScope:'shot'}},impact:{...preparation.impact,replacementScope:'shot',replacedItemIds:['visual-1','visual-2']}}:workspace);
 render(<WorkspaceVisualPreparation workspace={w} command={command} onChange={vi.fn()} materials={[]}/>);
 await userEvent.click(screen.getByRole('tab',{name:'视频'}));await userEvent.click(screen.getByRole('button',{name:'预览视频候选 01'}));
 expect(screen.getByRole('combobox',{name:'画面替换范围'})).toHaveProperty('value','fragment');
 await userEvent.selectOptions(screen.getByRole('combobox',{name:'画面替换范围'}),'shot');
 await userEvent.click(screen.getByRole('button',{name:'应用镜头'}));
 await waitFor(()=>expect(command).toHaveBeenCalledWith('prepareWorkspaceVisualCandidate',expect.objectContaining({replacementScope:'shot'})));
 expect(command.mock.calls.filter(([name])=>name==='adoptWorkspaceVisualCandidate')).toHaveLength(0);
});

it('omits redundant replacement scope on a single-fragment shot',async()=>{
 const w={...workspace,clips:[workspace.clips[0],{...workspace.clips[1],shotId:'S2'}]};
 render(<WorkspaceVisualPreparation workspace={w} command={vi.fn()} onChange={vi.fn()} materials={[]} selectedShotId="S1"/>);
 await userEvent.click(screen.getByRole('tab',{name:'视频'}));
 await userEvent.click(screen.getByRole('button',{name:'预览视频候选 01'}));
 expect(screen.queryByRole('combobox',{name:'画面替换范围'})).toBeNull();
 expect(screen.getByRole('button',{name:'裁剪'}).closest('.workspace-preview-actions')).toBeTruthy();expect(screen.queryByRole('button',{name:'精确时间'})).toBeNull();
});

function togglePrecision(){if(!screen.queryByRole('button',{name:'精确时间'}))fireEvent.click(screen.getByRole('button',{name:'裁剪'}));fireEvent.click(screen.getByRole('button',{name:'精确时间'}));}


it('exposes the selected H3 instance modes and submits a restored text-only draft with explicit overrides',async()=>{
 const model='MiniMax-H3-Turbo', selection={capability:'video',provider:'suanli',adapter:'suanli_h3_video',model,connectionVersionId:'h3'};
 const frame={min:1,max:1}, modes=[{id:'first-frame',label:'首帧生成',inputs:{firstFrame:frame}},
  {id:'last-frame',label:'尾帧生成',inputs:{lastFrame:frame}},{id:'keyframes',label:'首尾帧生成',inputs:{firstFrame:frame,lastFrame:frame}},
  {id:'text',label:'纯文本生成',inputs:{}},{id:'references',label:'参考素材生成',inputs:{referenceImages:{max:9}}}];
 const service={id:'h3',...selection,models:[model],mode:'generation',executable:true,constraints:{durationSeconds:{min:4,max:15,integer:true,default:5}},videoGenerationModes:{[model]:modes}};
 const w:ProductionWorkspace={...workspace,preparationRevisionId:'prep',visualCandidates:[],visualTargets:[{targetItemId:'visual-1',voiceMode:'none',durationSeconds:5,providerDurationSeconds:5,minimumSeconds:4,maximumSeconds:15}]};
 vi.stubGlobal('fetch',vi.fn(async(url:string)=>Response.json(url==='/api/local/connections'?{serviceCatalog:{groups:[{capability:'video',services:[service]}]}}:{workspace:w})));
 const command=vi.fn(async(_name:string,_params:unknown)=>w);
 const component=<WorkspaceMaterialSelectionProvider materials={[]}><WorkspaceVisualPreparation workspace={w} command={command} onChange={vi.fn()} materials={[]}/></WorkspaceMaterialSelectionProvider>;
 const view=render(component);fireEvent.click(screen.getByRole('tab',{name:'视频'}));await chooseModel('视频',model);
 fireEvent.click(screen.getByRole('button',{name:'画面输入模式'}));
 for(const {label} of modes)expect(screen.getByRole('button',{name:label})).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:'纯文本生成'}));await closeComposer();
 fireEvent.change(screen.getByLabelText('画面动作'),{target:{value:'镜头向前推进'}});
 fireEvent.click(screen.getByRole('button',{name:'视频规格'}));
 fireEvent.change(screen.getByRole('spinbutton',{name:'画布宽度（像素）'}),{target:{value:'832'}});await closeComposer();
 fireEvent.click(screen.getByRole('button',{name:'共绩 H3 高级参数'}));
 fireEvent.change(screen.getByRole('spinbutton',{name:'共绩 H3 随机种子（可选）'}),{target:{value:'0'}});
 fireEvent.click(screen.getByRole('checkbox',{name:'保留生成原声'}));
 expect(command).not.toHaveBeenCalled();
 const persisted=JSON.parse(sessionStorage.getItem('loop-visual-draft:workspace:visual-1')!);
 expect(persisted.batchVideoDraft.inputs).toMatchObject({videoMode:'text',visualInputs:[],suanliSettings:{width:832,seed:0,includeAudio:false}});
 view.unmount();render(component);
 await waitFor(()=>expect(screen.getByRole('button',{name:'生成视频'})).toHaveProperty('disabled',false));
 fireEvent.click(screen.getByRole('button',{name:'生成视频'}));
 await waitFor(()=>expect(command).toHaveBeenCalledWith('requestWorkspaceVisualCandidate',expect.objectContaining({selection,videoMode:'text',visualInputs:[],durationSeconds:5,suanliSettings:{width:832,seed:0,includeAudio:false}})));
 expect(command.mock.calls[0][1]).not.toHaveProperty('firstFrameMaterialRevisionId');
 fireEvent.click(screen.getByRole('button',{name:'共绩 H3 高级参数'}));
 fireEvent.change(screen.getByRole('spinbutton',{name:'模型帧数（可选）'}),{target:{value:'141'}});await closeComposer();
 fireEvent.click(screen.getByRole('button',{name:'生成时长'}));
 expect(screen.getByText(/预计 141 帧.*5\.88 秒/)).toBeTruthy();await closeComposer();
 fireEvent.click(screen.getByRole('button',{name:'共绩 H3 高级参数'}));
 fireEvent.click(screen.getByRole('button',{name:'恢复共绩 H3 默认参数'}));await closeComposer();
 const reset=JSON.parse(sessionStorage.getItem('loop-visual-draft:workspace:visual-1')!);
 expect(reset.batchVideoDraft.inputs).toMatchObject({videoMode:'text',prompt:'镜头向前推进',visualInputs:[],suanliSettings:{seed:null}});
 expect(reset.batchVideoDraft.inputs.suanliSettings).toEqual({seed:null});
});


it('keeps a legacy H3 connection first-frame-only even with newer saved settings',async()=>{
 const model='MiniMax-H3-Turbo', selection={capability:'video',provider:'suanli',adapter:'suanli_h3_video',model,connectionVersionId:'h3-legacy'};
 const service={id:'h3-legacy',...selection,models:[model],mode:'generation',executable:true,constraints:{durationSeconds:{min:5,max:5,integer:true,default:5}},videoGenerationModes:{[model]:[{id:'first-frame',label:'首帧生成',inputs:{firstFrame:{min:1,max:1}}}]}};
 const w:ProductionWorkspace={...workspace,preparationRevisionId:'prep',visualCandidates:[]};
 const materials=[{id:'first',material_type:'image',source_path:'frame.png',storage_path:'frame.png'}];
 vi.stubGlobal('fetch',vi.fn(async(url:string)=>Response.json(url==='/api/local/connections'?{serviceCatalog:{groups:[{capability:'video',services:[service]}]}}:{workspace:w})));
 sessionStorage.setItem('loop-visual-draft:workspace:visual-1',JSON.stringify({preparationRevisionId:'prep',tab:'video',origin:{image:'material',video:'generate'},settings:{size:'864x1536',quality:'auto',count:1},videoSelection:selection,videoModeId:'text',videoPrompt:'镜头向前推进',firstFrame:'first',suanliSettings:{width:832}}));
 const command=vi.fn(async(_name:string,_params:unknown)=>w);
 render(<WorkspaceMaterialSelectionProvider materials={materials}><WorkspaceVisualPreparation workspace={w} command={command} onChange={vi.fn()} materials={materials}/></WorkspaceMaterialSelectionProvider>);
 await screen.findByText('当前共绩实例不支持草稿的画面输入模式，请重新选择。');
 expect(screen.queryByRole('button',{name:'共绩 H3 高级参数'})).toBeNull();
 expect(screen.getByRole('button',{name:'生成视频'})).toHaveProperty('disabled',true);
 fireEvent.click(screen.getByRole('button',{name:'画面输入模式'}));
 fireEvent.click(screen.getByRole('button',{name:'首帧生成'}));await closeComposer();
 fireEvent.click(screen.getByRole('button',{name:'生成视频'}));
 await waitFor(()=>expect(command).toHaveBeenCalledWith('requestWorkspaceVisualCandidate',expect.objectContaining({selection,firstFrameMaterialRevisionId:'first',durationSeconds:5})));
 expect(command.mock.calls[0][1]).not.toHaveProperty('suanliSettings');
});


it('keeps H3 local reference audio and the video sound opt-in in the request and storyboard draft',async()=>{
 const model='MiniMax-H3-Turbo',selection={capability:'video',provider:'suanli',adapter:'suanli_h3_video',model,connectionVersionId:'h3-ref'};
 const references={id:'references',label:'参考素材生成',referenceVideoSource:'local',allowInlineMp4:true,allowVideoSourceAudio:true,inputs:{referenceVideos:{max:3,mimeTypes:['video/mp4']},referenceAudios:{max:3,mimeTypes:['audio/wav']}}};
 const service={id:'h3-ref',...selection,models:[model],mode:'generation',executable:true,constraints:{durationSeconds:{min:4,max:15,integer:true,default:5}},videoGenerationModes:{[model]:[{id:'first-frame',label:'首帧生成',inputs:{firstFrame:{min:1,max:1}}},references]}};
 const w:ProductionWorkspace={...workspace,preparationRevisionId:'prep',visualCandidates:[]};
 const materials=[{id:'motion',material_type:'video',source_path:'motion.mp4',storage_path:'motion.mp4',mime_type:'video/mp4'},{id:'sound',material_type:'audio',source_path:'sound.wav',storage_path:'sound.wav',mime_type:'audio/wav'}];
 vi.stubGlobal('fetch',vi.fn(async(url:string)=>Response.json(url==='/api/local/connections'?{serviceCatalog:{groups:[{capability:'video',services:[service]}]}}:{workspace:w})));
 sessionStorage.setItem('loop-visual-draft:workspace:visual-1',JSON.stringify({preparationRevisionId:'prep',tab:'video',origin:{image:'material',video:'generate'},settings:{size:'864x1536',quality:'auto',count:1},videoSelection:selection,videoModeId:'references',videoPrompt:'匹配参考画面和声音',videoInputIds:['motion','sound'],referenceVideoSources:{motion:'https://ignored.invalid/video.mp4'}}));
 const command=vi.fn(async(_name:string,_params:unknown)=>w);
 render(<WorkspaceMaterialSelectionProvider materials={materials}><WorkspaceVisualPreparation workspace={w} command={command} onChange={vi.fn()} materials={materials}/></WorkspaceMaterialSelectionProvider>);
 fireEvent.click(await screen.findByRole('checkbox',{name:/同时参考视频音轨/}));
 fireEvent.change(screen.getByRole('textbox',{name:'画面动作'}),{target:{value:'匹配参考声音@'}});
 fireEvent.click(screen.getByRole('option',{name:/@音频1/}));
 const visualInputs=[{role:'referenceVideos',materialRevisionId:'motion',includeSourceAudio:true},{role:'referenceAudios',materialRevisionId:'sound'}];
 expect(JSON.parse(sessionStorage.getItem('loop-visual-draft:workspace:visual-1')!).batchVideoDraft.inputs.visualInputs).toEqual(visualInputs);
 await waitFor(()=>expect(screen.getByRole('button',{name:'生成视频'})).toHaveProperty('disabled',false));
 fireEvent.click(screen.getByRole('button',{name:'生成视频'}));
 await waitFor(()=>expect(command).toHaveBeenCalledWith('requestWorkspaceVisualCandidate',expect.objectContaining({visualInputs,videoMode:'references',durationSeconds:5,promptReferences:[{token:'@音频1',materialRevisionId:'sound'}]})));
});
