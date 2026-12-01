import {act,cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {useState} from 'react';
import {WorkspaceVisualPreparation} from './WorkspaceVisualPreparation';
import {useWorkspaceCallConfirmation} from './useWorkspaceCallConfirmation';
import type {ProductionWorkspace} from '../productionWorkspace';
import type {WorkspaceVisualCandidate,WorkspaceVisualTask} from '../workspaceVisualCandidates';
import type {WorkspaceCallProposal} from '../workspaceCall';

const task:WorkspaceVisualTask={id:'original-candidate',taskId:'original-task',kind:'video',targetItemId:'target',shotId:'shot',status:'failed',error:null,submissionUnknown:true,submissionOutcome:'started',reservationCents:245,videoRecovery:{canResend:true,canAttachProviderId:true}};
const workspace={id:'workspace',episodeId:'episode',revision:1,stale:false,project:{sha256:'saved'},clips:[{id:'clip',itemId:'target',shotId:'shot',text:'镜头'}],visualTasks:[task],visualCandidates:[],selectedImages:[]} as unknown as ProductionWorkspace;
const base={episodeId:'episode',workspaceId:'workspace',expectedRevision:2};
const proposal:WorkspaceCallProposal={confirmationId:'price',expiresAt:'2099-01-01T00:00:00Z',summary:{kind:'视频生成',target:'shot',provider:'minimax',model:'original-model',connection:'原连接',parameters:['4 秒'],inputs:[],prompt:'原任务保存的提示词',reservationCents:245,retryOfTaskId:task.taskId}};
const verified='已核实未受理或已终止，查看重提费用',unconfirmed='结果仍未知，查看重提费用';

function Host({initial=workspace,command}:{initial?:ProductionWorkspace;command:(name:string,data:unknown)=>Promise<unknown>}){
 const [w,setWorkspace]=useState(initial),call=useWorkspaceCallConfirmation(command,w.id);
 return <><WorkspaceVisualPreparation workspace={w} command={call.request} onChange={setWorkspace} currentVisualKind="video" materials={[]}/>{call.dialog}</>;
}
function withTask(t:WorkspaceVisualTask){return {...workspace,visualTasks:[t]};}
function mockReading(w={...workspace,revision:2}){vi.stubGlobal('fetch',vi.fn(async(url:string)=>Response.json(url.includes('/connections')?{serviceCatalog:{groups:[]}}:{workspace:w})));}
function openRecovery(){const trigger=screen.getByRole('button',{name:'核对视频任务'});act(()=>trigger.focus());fireEvent.click(trigger);return within(screen.getByRole('dialog',{name:'视频任务详情'}));}
afterEach(()=>{cleanup();sessionStorage.clear();vi.unstubAllGlobals();});

it.each([
 {label:verified,resolution:'verified_not_accepted',warning:/终止的原请求仍可能产生费用/},
 {label:unconfirmed,resolution:'unconfirmed',warning:/可能得到两个视频，也可能被分别计费/},
])('quotes the frozen video request for $resolution and submits only if confirmed',async row=>{
 mockReading();const command=vi.fn(async(name:string)=>name==='prepareWorkspaceCall'?proposal:{...workspace,revision:2});
 render(<Host command={command}/>);
 fireEvent.click(openRecovery().getByRole('button',{name:row.label}));
 const quote=within(await screen.findByRole('dialog',{name:'确认重新提交视频'}));
 expect(quote.getByRole('alert').textContent).toMatch(row.warning);
 expect(quote.getByText('原任务保存的提示词')).toBeTruthy();
 expect(quote.getByRole('spinbutton',{name:'本次费用预留（元）'})).toHaveProperty('readOnly',true);
 const cost=quote.getByRole('spinbutton',{name:'本次费用预留（元）'});
 expect(cost).toHaveProperty('value','2.45');
 fireEvent.change(cost,{target:{value:'9.00'}});expect(cost).toHaveProperty('value','2.45');
 expect(quote.getByText('original-task',{selector:'code'})).toBeTruthy();
 expect(command.mock.calls).toEqual([['prepareWorkspaceCall',{...base,callCommand:'recoverWorkspaceVideo',callData:{...base,candidateId:task.id,resolution:row.resolution,reservationCents:245}}]]);
 fireEvent.click(quote.getByRole('button',{name:'取消'}));
 await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());
 expect(command).toHaveBeenCalledTimes(1);
});

it('attaches a verified provider ID to the original row after resubmission, without a paid proposal',async()=>{
 const original={...task,retryTaskId:'replacement-task',videoRecovery:{canResend:false,canAttachProviderId:true}};
 const w=withTask(original);w.visualTasks!.unshift({...task,id:'replacement-candidate',taskId:'replacement-task',status:'completed',createdAt:'2026-01-10T00:00:00Z',videoRecovery:undefined});
 mockReading({...w,revision:2});const command=vi.fn(async()=>({...w,revision:2}));render(<Host initial={w} command={command}/>);
 const recovery=openRecovery(),field=recovery.getByRole('textbox',{name:'原供应商任务编号（必填）'});
 expect(recovery.queryByRole('button',{name:unconfirmed})).toBeNull();
 fireEvent.click(recovery.getByRole('button',{name:'关联并查询原任务'}));expect(command).not.toHaveBeenCalled();
 fireEvent.change(field,{target:{value:'  005-remote-task  '}});
 fireEvent.click(recovery.getByRole('button',{name:'关联并查询原任务'}));
 await waitFor(()=>expect(command).toHaveBeenCalledWith('attachWorkspaceVideoProviderTask',{...base,candidateId:task.id,providerTaskId:'005-remote-task'}));
 expect(command).toHaveBeenCalledTimes(1);
});

it('keeps known-ID lookup direct and does not offer provider-ID attachment',async()=>{
 const original={...task,submissionUnknown:false,submissionOutcome:'received' as const,canResume:true,providerTaskId:'provider-id',videoRecovery:{canResend:true,canAttachProviderId:false}};
 const w=withTask(original);mockReading({...w,revision:2});const command=vi.fn(async()=>({...w,revision:2}));render(<Host initial={w} command={command}/>);
 await act(async()=>fireEvent.click(screen.getByRole('button',{name:'查询原视频任务'})));
 await waitFor(()=>expect(command).toHaveBeenCalledWith('retryWorkspaceVisualCandidate',{...base,candidateId:task.id}));
 expect(command).toHaveBeenCalledTimes(1);
 expect(openRecovery().queryByRole('textbox',{name:'原供应商任务编号（必填）'})).toBeNull();
});

it('rechecks task action eligibility before opening a quote',async()=>{
 const latest=withTask({...task,videoRecovery:undefined});mockReading({...latest,revision:2});
 const command=vi.fn();render(<Host command={command}/>);
 fireEvent.click(openRecovery().getByRole('button',{name:unconfirmed}));
 expect(await screen.findByText('视频任务状态已变化，请重新核对。')).toBeTruthy();expect(command).not.toHaveBeenCalled();
});

it('shows both recovered files as separate previews linked to their own tasks; neither is adopted automatically',async()=>{
 const candidate=(n:number):WorkspaceVisualCandidate=>({id:`candidate-${n}`,taskId:`task-${n}`,kind:'video',usage:'video',shotId:'shot',clipId:'clip',targetItemId:'target',status:'available',relativePath:`test-${n}.mp4`,sha256:`hash-${n}`,durationSeconds:4,width:768,height:1344,recoveryDuplicate:true} as WorkspaceVisualCandidate);
 const command=vi.fn();render(<Host initial={{...workspace,visualTasks:[],visualCandidates:[candidate(1),candidate(2)]}} command={command}/>);
 const first=screen.getByRole('button',{name:'预览视频候选 01'}),second=screen.getByRole('button',{name:'预览视频候选 02'});
 expect(first.textContent).toContain('重提关联');expect(second.textContent).toContain('重提关联');
 await act(async()=>fireEvent.click(first));expect(screen.getByText('task-1',{selector:'code'})).toBeTruthy();
 await act(async()=>fireEvent.click(second));expect(screen.getByText('task-2',{selector:'code'})).toBeTruthy();expect(screen.queryByText('task-1',{selector:'code'})).toBeNull();
 expect(first.getAttribute('aria-pressed')).toBe('false');expect(second.getAttribute('aria-pressed')).toBe('true');expect(command).not.toHaveBeenCalled();
});

 it('offers a visible regenerate action for a lost Suanli receipt without asserting termination',async()=>{
  const w=withTask({...task,provider:'suanli',providerTaskId:'vendor-task',submissionUnknown:false,submissionOutcome:'received',canResume:true,error:'共绩算力 H3 查询失败（HTTP 404）：Saved task is missing from this instance',videoRecovery:{canResend:true,canAttachProviderId:false}});
  mockReading({...w,revision:2});const command=vi.fn(async()=>proposal);render(<Host initial={w} command={command}/>);
  expect(screen.getByRole('alert',{name:'视觉任务 original-task'}).textContent).toContain('原实例回执丢失');
  fireEvent.click(screen.getByRole('button',{name:'重新生成视频'}));
  const quote=within(await screen.findByRole('dialog',{name:'确认重新提交视频'}));
  expect(command).toHaveBeenCalledTimes(1);
  expect(command.mock.calls[0]).toEqual(['prepareWorkspaceCall',{...base,callCommand:'recoverWorkspaceVideo',callData:{...base,candidateId:task.id,resolution:'unconfirmed',reservationCents:245}}]);
  fireEvent.click(quote.getByRole('button',{name:'确认并重新提交视频'}));
  await waitFor(()=>expect(command).toHaveBeenCalledTimes(2));
 });
