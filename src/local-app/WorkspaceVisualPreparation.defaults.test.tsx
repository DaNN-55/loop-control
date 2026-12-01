import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react';
import {WorkspaceVisualPreparation} from './WorkspaceVisualPreparation';
import type {ProductionWorkspace} from '../productionWorkspace';

const selection={capability:'image',provider:'openai',adapter:'openai_images',connectionVersionId:'default-version',model:'gpt-image-2'};
const service={id:'defaults-image',capability:'image',provider:'openai',adapter:'openai_images',connectionVersionId:'default-version',connectionName:'图片连接',connectionVersion:1,label:'图片',mode:'generation',models:['gpt-image-2'],executable:true,constraints:{prompt:{maxLength:32000},sizes:['864x1536','1024x1536'],qualities:['auto','high'],counts:[1,2,4],referenceImages:{max:16}}};
const workspace={id:'defaults-workspace',episodeId:'defaults-episode',revision:1,clips:[{id:'a',itemId:'a',shotId:'shot-a',text:'甲'},{id:'b',itemId:'b',shotId:'shot-b',text:'乙'}],visualCandidates:[],visualTasks:[],visualTargets:[],selectedImages:[],visualConfiguration:{imageSelection:selection},stale:false} as unknown as ProductionWorkspace;
const command=vi.fn(async()=>workspace);
function mount(shot:string){return render(<WorkspaceVisualPreparation workspace={workspace} selectedShotId={shot} materials={[]} command={command} onChange={()=>{}}/>);}
async function generateForm(){const button=screen.queryByRole('button',{name:'AI 生成'});if(button)fireEvent.click(button);await waitFor(()=>expect(screen.getByRole('button',{name:'图片连接与模型'}).textContent).toContain('gpt-image-2'));}
afterEach(()=>{cleanup();sessionStorage.clear();localStorage.clear();vi.unstubAllGlobals();command.mockClear();});
it('inherits new episode defaults on a previously visited shot while retaining its own prompt without submitting media',async()=>{
 vi.stubGlobal('fetch',vi.fn(async()=>Response.json({workspace,serviceCatalog:{groups:[{capability:'image',services:[service]}]}})));
 const b=mount('shot-b');await generateForm();fireEvent.change(screen.getByRole('textbox',{name:'图片提示词'}),{target:{value:'乙镜头独有提示词'}});fireEvent.click(screen.getByRole('button',{name:'图片规格'}));fireEvent.change(screen.getByRole('combobox',{name:'图片质量'}),{target:{value:'high'}});fireEvent.click(screen.getByRole('button',{name:'关闭图片规格'}));b.unmount();
 const a=mount('shot-a');await generateForm();fireEvent.click(screen.getByRole('button',{name:'生成数量'}));fireEvent.click(screen.getByRole('button',{name:'生成 2 张图片'}));
 const close=screen.queryByRole('button',{name:'关闭生成数量'});if(close)fireEvent.click(close);
 expect(screen.queryByRole('button',{name:'本期图片默认'})).toBeNull();a.unmount();
 mount('shot-b');await generateForm();expect(screen.getByRole('button',{name:'生成数量'}).textContent).toContain('2 张');
 expect(screen.getByRole('textbox',{name:'图片提示词'})).toHaveProperty('value','乙镜头独有提示词');fireEvent.click(screen.getByRole('button',{name:'图片规格'}));expect(screen.getByRole('combobox',{name:'图片质量'})).toHaveProperty('value','high');expect(command).not.toHaveBeenCalled();
});

it('keeps a requested pool route in the shot draft without promoting it to episode defaults',async()=>{
 const model='MiniMax-H3-Turbo';
 const poolSelection={capability:'video',provider:'suanli',adapter:'suanli_h3_video',model,routing:'suanli-pool'};
 const manualSelection={capability:'video',provider:'suanli',adapter:'suanli_h3_video',model,connectionVersionId:'h3-manual'};
 const h3={id:'h3-manual',...manualSelection,models:[model],connectionName:'手动实例',connectionVersion:1,mode:'generation',executable:true,constraints:{durationSeconds:{min:4,max:15,integer:true,default:5}},videoGenerationModes:{[model]:[{id:'first-frame',label:'首帧生成',inputs:{firstFrame:{min:1,max:1}}},{id:'text',label:'纯文本生成',inputs:{}}]}};
 const pool={...h3,id:'suanli-pool',routing:'suanli-pool',connectionName:null,connectionVersionId:null,connectionVersion:null};
 const w={...workspace,visualTargets:workspace.clips.map(clip=>({targetItemId:clip.itemId,voiceMode:'none' as const,durationSeconds:5,providerDurationSeconds:5,minimumSeconds:4,maximumSeconds:15}))};
 const request=vi.fn(async(_command:string,_data:unknown)=>w);
 vi.stubGlobal('fetch',vi.fn(async()=>Response.json({workspace:w,serviceCatalog:{groups:[{capability:'video',services:[pool,h3]}]}})));
 const mountShot=(shot:string)=>render(<WorkspaceVisualPreparation workspace={w} selectedShotId={shot} materials={[]} command={request} onChange={()=>{}}/>);
 const openVideo=()=>{fireEvent.click(screen.getByRole('tab',{name:'视频'}));fireEvent.click(screen.getByRole('button',{name:'AI 生成'}));};
 const a=mountShot('shot-a');openVideo();
 const picker=screen.getByRole('button',{name:'视频连接与模型'});
 fireEvent.click(picker);
 const pooled=await screen.findByRole('menuitemradio',{name:`${model} · 共绩算力池自动调度`});
 expect(pooled.getAttribute('aria-checked')).toBe('false');
 expect(screen.getByRole('menuitemradio',{name:model})).toBeTruthy();
 expect(request).not.toHaveBeenCalled();
 fireEvent.click(pooled);
 expect(picker.textContent).toContain('共绩算力池自动调度');
 fireEvent.click(screen.getByRole('button',{name:'关闭视频规格'}));
 fireEvent.click(screen.getByRole('button',{name:'画面输入模式'}));
 fireEvent.click(screen.getByRole('button',{name:'纯文本生成'}));
 fireEvent.click(screen.getByRole('button',{name:'关闭画面输入模式'}));
 fireEvent.change(screen.getByRole('textbox',{name:'画面动作'}),{target:{value:'沿街向前推进'}});
 expect(JSON.parse(sessionStorage.getItem(`loop-visual-draft:${w.id}:a`)!).videoSelection).toEqual(poolSelection);
 expect(JSON.parse(localStorage.getItem(`loop-video-default:${w.id}`)??'{}').videoSelection).toBeUndefined();
 fireEvent.click(screen.getByRole('button',{name:'生成视频'}));
 await waitFor(()=>expect(request).toHaveBeenCalledWith('requestWorkspaceVisualCandidate',expect.objectContaining({selection:poolSelection,videoMode:'text',visualInputs:[]})));
 a.unmount();const b=mountShot('shot-b');openVideo();
 expect(screen.getByRole('button',{name:'视频连接与模型'}).textContent).not.toContain('共绩算力池自动调度');
 b.unmount();mountShot('shot-a');
 await waitFor(()=>expect(screen.getByRole('button',{name:'视频连接与模型'}).textContent).toContain('共绩算力池自动调度'));
});

it('updates another mounted visual instance of the same shot without replacing its explicit parameter override',async()=>{
 vi.stubGlobal('fetch',vi.fn(async()=>Response.json({workspace,serviceCatalog:{groups:[{capability:'image',services:[service]}]}})));
 const w={...workspace,clips:workspace.clips.map(c=>({...c,shotId:'shared'}))};
 const a=render(<WorkspaceVisualPreparation workspace={w} selectedTargetItemId="a" materials={[]} command={command} onChange={()=>{}}/>),b=render(<WorkspaceVisualPreparation workspace={w} selectedTargetItemId="b" materials={[]} command={command} onChange={()=>{}}/>);
 for(const view of [a,b])fireEvent.click(within(view.container).getByRole('button',{name:'AI 生成'}));
 await waitFor(()=>expect(within(b.container).getByRole('button',{name:'图片连接与模型'}).textContent).toContain('gpt-image-2'));
 const count=(view:typeof a,value:number)=>{fireEvent.click(within(view.container).getByRole('button',{name:'生成数量'}));fireEvent.click(screen.getByRole('button',{name:`生成 ${value} 张图片`}));fireEvent.click(screen.getByRole('button',{name:'关闭生成数量'}));};
 count(a,4);expect(within(b.container).getByRole('button',{name:'生成数量'}).textContent).toBe('4 张');
 count(b,2);count(a,1);expect(within(b.container).getByRole('button',{name:'生成数量'}).textContent).toBe('2 张');expect(command).not.toHaveBeenCalled();
});
