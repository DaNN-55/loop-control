import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {WorkspaceGenerationModel} from './WorkspaceGenerationModel';
import {StoryboardVideoBatchSettings} from './StoryboardVideoBatchSettings';
import {workspaceVideoCallSummary} from './workspaceVideoCallSummary';
import {registeredAdapters} from '../worker/registeredAdapters';
import type {ProductionService} from '../connections/serviceCatalog';
const minimax={...registeredAdapters.productionChoices().find(c=>c.provider==='minimax')!,authenticationType:'api_key',connectionId:'connection-mini',status:'verified',unavailableReason:null,id:'mini',provider:'minimax',adapter:'minimax_video',capability:'video',mode:'generation',connectionVersionId:'mini-v',connectionName:'工作室 MiniMax',connectionVersion:4,executable:true,models:['MiniMax-H3','MiniMax-H3-Lite']};
const services=[minimax,{...minimax,id:'wan',provider:'bailian',adapter:'wan_video',connectionVersionId:'wan-v',connectionName:'百炼连接',connectionVersion:2,models:['wan2.6-i2v']} ] as ProductionService[];
const selection={capability:'video' as const,provider:'minimax',adapter:'minimax_video',connectionVersionId:'mini-v',model:'MiniMax-H3'};
afterEach(cleanup);
it('flattens models with local brand marks while preserving the exact selected ID',async()=>{
 const change=vi.fn();render(<WorkspaceGenerationModel compact kind="视频" services={services} selection={selection} onChange={change}/>);
 await userEvent.click(screen.getByRole('button',{name:'视频连接与模型'}));
 expect(screen.queryByRole('group')).toBeNull();
 expect(screen.getAllByRole('menuitemradio')).toHaveLength(3);
 const selected=screen.getByRole('menuitemradio',{name:'MiniMax-H3'});
 expect(selected.getAttribute('aria-checked')).toBe('true');
 expect(selected.querySelector('img')?.getAttribute('src')).toBe('/brand/models/minimax-color.svg');
 expect(selected.querySelector('strong')?.title).toContain('工作室 MiniMax · v4');
 await userEvent.click(screen.getByRole('menuitemradio',{name:'MiniMax-H3-Lite'}));
 expect(change).toHaveBeenCalledWith('mini:MiniMax-H3-Lite');
 expect(screen.queryByRole('menu')).toBeNull();
});
it('lists image and video choices directly without a search field',async()=>{
 for(const kind of ['图片','视频'] as const){
  const view=render(<WorkspaceGenerationModel compact kind={kind} services={services} selection={selection} onChange={vi.fn()}/>);
  await userEvent.click(screen.getByRole('button',{name:kind+'连接与模型'}));
  expect(screen.queryByRole('searchbox')).toBeNull();expect(screen.getAllByRole('menuitemradio')).toHaveLength(3);view.unmount();
 }
});
it('distinguishes two connections within a provider instead of merging identical model identities',async()=>{
 const duplicate={...minimax,id:'mini-b',connectionVersionId:'mini-v-b',connectionName:'备用连接',connectionVersion:1};const change=vi.fn();
 render(<WorkspaceGenerationModel compact kind="视频" services={[services[0],duplicate as ProductionService]} selection={selection} onChange={change}/>);
 await userEvent.click(screen.getByRole('button',{name:'视频连接与模型'}));
 const options=screen.getAllByRole('menuitemradio',{name:/^MiniMax-H3-Lite/});expect(options).toHaveLength(2);
 expect(options[1].textContent).toContain('备用连接 · v1');
 await userEvent.click(options[1]);expect(change).toHaveBeenCalledWith('mini-b:MiniMax-H3-Lite');
});
it('offers pool routing alongside the inherited manual H3 in batch settings',async()=>{
 const h3=registeredAdapters.productionChoices().find(c=>c.adapter==='suanli_h3_video')!,model='MiniMax-H3-Turbo';
 const manual={...minimax,...h3,id:'manual-h3',models:[model],connectionVersionId:'manual',connectionName:'固定实例'} as ProductionService;
 const pool={...manual,id:'suanli-pool',routing:'suanli-pool',connectionId:null,connectionVersionId:null,connectionVersion:null,connectionName:null} as ProductionService;
 const inherited={capability:'video' as const,provider:h3.provider,adapter:h3.adapter,model,connectionVersionId:'manual'};
 const change=vi.fn();
 const props={value:{selection:inherited},services:[pool,manual],disabled:false,onChange:change,onRefresh:vi.fn(),refreshing:false};
 const view=render(<StoryboardVideoBatchSettings {...props}/>);
 await userEvent.click(screen.getByRole('button',{name:'本次视频连接与模型'}));
 const option=screen.getByRole('menuitemradio',{name:`${model} · 共绩算力池自动调度`});
 expect(option.getAttribute('aria-checked')).toBe('false');
 expect(screen.getByRole('menuitemradio',{name:model}).getAttribute('aria-checked')).toBe('true');
 expect(change).not.toHaveBeenCalled();
 await userEvent.click(option);
 const selection=change.mock.calls[0][0].selection;
 expect(selection).toEqual({capability:'video',provider:h3.provider,adapter:h3.adapter,model,routing:'suanli-pool'});
 const summary=workspaceVideoCallSummary({resolved:{selection,choice:{label:h3.label},connection:undefined},providerSeconds:5,visual:{mode:{id:'text',label:'纯文本生成',inputs:{}},advanced:true,frozen:[],referenceVideoSeconds:0,referenceVideoDurations:[]},videoResolution:undefined,videoSettings:undefined,suanliSettings:undefined,actualPrompt:'向前推进'},5,undefined);
 expect(summary.connection).toBe('共绩算力池 · 派发时分配可用实例');
 view.rerender(<StoryboardVideoBatchSettings {...props} services={[{...pool,executable:false},manual]}/>);
 await userEvent.click(screen.getByRole('button',{name:'本次视频连接与模型'}));
 expect(screen.queryByRole('menuitemradio',{name:/算力池/})).toBeNull();
 expect(screen.getByRole('menuitemradio',{name:model})).toBeTruthy();
});

it('refreshes the catalog without losing the open menu or keyboard focus',async()=>{
 const refresh=vi.fn(),props={compact:true,kind:'视频' as const,services,selection,onChange:vi.fn(),onRefresh:refresh};
 const view=render(<WorkspaceGenerationModel {...props}/>);fireEvent.click(screen.getByRole('button',{name:'视频连接与模型'}));
 const button=screen.getByRole('button',{name:'刷新模型连接'});button.focus();fireEvent.click(button);expect(refresh).toHaveBeenCalledTimes(1);
 view.rerender(<WorkspaceGenerationModel {...props} refreshing/>);expect(document.activeElement).toBe(button);expect(button).toHaveProperty('disabled',false);expect(button.getAttribute('aria-disabled')).toBe('true');fireEvent.click(button);expect(refresh).toHaveBeenCalledTimes(1);
 expect(screen.getByRole('dialog',{name:'选择视频模型'})).toBeTruthy();view.rerender(<WorkspaceGenerationModel {...props} refreshing={false}/>);expect(document.activeElement).toBe(button);
});
