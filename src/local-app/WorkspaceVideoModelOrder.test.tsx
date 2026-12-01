import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,render,screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {ProductionService} from '../connections/serviceCatalog';
import {registeredAdapters} from '../worker/registeredAdapters';
import {StoryboardVideoBatchSettings} from './StoryboardVideoBatchSettings';
import {WorkspaceGenerationModel} from './WorkspaceGenerationModel';

afterEach(cleanup);

it.each(['single','batch'] as const)('lists the pool first in the %s video picker without changing selection',async scope=>{
 const h3=registeredAdapters.productionChoices().find(choice=>choice.adapter==='suanli_h3_video')!,model='MiniMax-H3-Turbo';
 const manual:ProductionService={...h3,id:'manual',authenticationType:h3.connection.kind==='owner_managed'?h3.connection.type:null,connectionId:'manual',connectionVersionId:'manual-v',connectionVersion:1,connectionName:'固定实例',status:'verified',executable:true,unavailableReason:null,models:[model]};
 const other={...manual,id:'other',connectionVersionId:'other-v',connectionName:'备用实例',models:['MiniMax-H3-02','MiniMax-H3-01']};
 const pool:ProductionService={...manual,id:'pool',routing:'suanli-pool',connectionId:null,connectionVersionId:null,connectionVersion:null,connectionName:null};
 const services=[manual,other,pool];
 const inherited={capability:'video' as const,provider:h3.provider,adapter:h3.adapter,model,connectionVersionId:'manual-v'};
 const onChange=vi.fn();
 if(scope==='batch')render(<StoryboardVideoBatchSettings value={{selection:inherited}} services={services} disabled={false} onChange={onChange} onRefresh={()=>{}} refreshing={false}/>);
 else render(<WorkspaceGenerationModel kind="视频" services={services} onChange={onChange}/>);

 const trigger=screen.getByRole('button',{name:scope==='batch'?'本次视频连接与模型':'视频连接与模型'});
 expect(trigger.textContent).toBe(scope==='batch'?model:'选择视频模型');
 await userEvent.click(trigger);
 const option=(name:string)=>screen.getByRole('menuitemradio',{name});
 const poolOption=option(`${model} · 共绩算力池自动调度`),manualOption=option(model);
 expect(screen.getAllByRole('menuitemradio')).toEqual([poolOption,manualOption,option('MiniMax-H3-02'),option('MiniMax-H3-01')]);
 expect(poolOption.getAttribute('aria-checked')).toBe('false');
 expect(manualOption.getAttribute('aria-checked')).toBe(scope==='batch'?'true':'false');
 expect(onChange).not.toHaveBeenCalled();
});
