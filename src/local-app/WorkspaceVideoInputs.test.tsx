import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {registeredAdapters} from '../worker/registeredAdapters';
import {suanliVideoModel} from '../worker/videoProviderCatalog';
import {resolveVideoInputs,WorkspaceVideoInputs,type VideoInputMaterial} from './WorkspaceVideoInputs';
import {WorkspaceGenerationComposer} from './WorkspaceGenerationComposer';
import {WorkspaceMaterialSelectionProvider,useWorkspaceMaterialSelection,workspaceMaterialDragType} from './WorkspaceMaterialDrop';

const modes=registeredAdapters.productionChoices().find(choice=>choice.provider==='suanli'&&choice.capability==='video')!.videoGenerationModes![suanliVideoModel];
const mode=(id:string)=>modes.find(entry=>entry.id===id)!;
const material=(id:string,material_type:string,mime_type:string):VideoInputMaterial=>({id,material_type,mime_type,source_path:id,storage_path:id});
const materials=[material('尾帧.png','image','image/png'),material('动作.mp4','video','video/mp4'),material('音色.wav','audio','audio/wav')];

afterEach(cleanup);

it('maps the first image to the tail input only in last-frame mode and uses no assets in text mode',()=>{
 expect(resolveVideoInputs(mode('last-frame'),['尾帧.png'],materials)[0]).toMatchObject({role:'lastFrame',reason:undefined});
 expect(resolveVideoInputs(mode('text'),['尾帧.png'],materials)[0]).toMatchObject({role:undefined,reason:'当前模式不使用此素材'});
});

it('resolves local audio and exposes a separate opt-in for a reference video soundtrack',()=>{
 const references=mode('references');
 const entries=resolveVideoInputs(references,['动作.mp4','音色.wav'],materials);
 expect(entries.map(({role,reason})=>[role,reason])).toEqual([['referenceVideos',undefined],['referenceAudios',undefined]]);
 const onVideoSourceAudio=vi.fn();
 render(<WorkspaceVideoInputs modes={modes} mode={references} entries={entries} compact onVideoSourceAudio={onVideoSourceAudio}
  onMode={vi.fn()} onAdd={vi.fn()} onRemove={vi.fn()} onMove={vi.fn()} videoSources={{}} onVideoSource={vi.fn()} url={path=>path}
  firstFrameFit="contain" ratio={1} onFit={vi.fn()} onUpload={vi.fn()} onFiles={vi.fn()}/>);
 expect(screen.queryByLabelText(/参考视频地址/)).toBeNull();
 expect(screen.getByText(/音色.wav/)).toBeDefined();
 const checkbox=screen.getByRole<HTMLInputElement>('checkbox',{name:/同时参考视频音轨.*动作.mp4/});
 expect(checkbox.checked).toBe(false);
 fireEvent.click(checkbox);
 expect(onVideoSourceAudio).toHaveBeenCalledWith('动作.mp4',true);
});

it.each([false,true])('routes shelf audio through a video composer only when enabled (%s)',allowReferenceAudio=>{
 const onMaterial=vi.fn(),onFiles=vi.fn();
 function ShelfDrag(){const shelf=useWorkspaceMaterialSelection()!;return <button type="button" onClick={()=>shelf.drag('音色.wav')}>开始拖动音频</button>;}
 render(<WorkspaceMaterialSelectionProvider materials={materials}><ShelfDrag/><WorkspaceGenerationComposer kind="video" allowReferenceAudio={allowReferenceAudio}
  reference={null} prompt={null} model={null} settings={null} submit={null} onMaterial={onMaterial} onFiles={onFiles}/></WorkspaceMaterialSelectionProvider>);
 fireEvent.click(screen.getByRole('button',{name:'开始拖动音频'}));
 const composer=screen.getByLabelText('视频生成输入框');
 const dataTransfer={types:[workspaceMaterialDragType],getData:()=> '音色.wav',dropEffect:'none',files:[]};
 fireEvent.dragOver(composer,{dataTransfer});
 expect(dataTransfer.dropEffect).toBe(allowReferenceAudio?'copy':'none');
 fireEvent.drop(composer,{dataTransfer});
 expect(onMaterial.mock.calls).toEqual(allowReferenceAudio?[['音色.wav']]:[]);
 expect(onFiles).not.toHaveBeenCalled();
});
