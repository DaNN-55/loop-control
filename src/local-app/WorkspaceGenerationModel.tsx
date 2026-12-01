import {readConfiguredService,requestConnectionSetup} from './connectionSetup';
import {uiText} from '../i18n/ui';
import {type ProductionService} from '../connections/serviceCatalog';
import type {ProductionSelection} from '../productionSelection';
import {WorkspaceModelPicker} from './WorkspaceModelPicker';
import {matchesProductionService} from './productionModelSelection';
import './workspace-generation-form.css';

export function WorkspaceGenerationModel({kind,services,selection,disabled,onChange,onSetupSelection,onRefresh,refreshing,compact=false,label}:{label?:string;kind:'图片'|'视频';services:ProductionService[];selection?:ProductionSelection|null;disabled?:boolean;onChange:(value:string)=>void;onSetupSelection?:(selection:ProductionSelection)=>void;onRefresh?:()=>void;refreshing?:boolean;compact?:boolean}){
 const availableServices=services.filter(service=>service.executable&&(service.mode==='search'&&service.provider==='pexels'&&service.adapter==='pexels_video'||service.models.length>0));
 const selectedModel=selection?.model;
 const selectedService=availableServices.find(service=>
  matchesProductionService(service,selection)&&(service.mode==='search'?!selectedModel:!!selectedModel&&service.models.includes(selectedModel))
 );
 const pickerServices=kind==='视频'
  ?[...availableServices.filter(service=>service.routing==='suanli-pool'),...availableServices.filter(service=>service.routing!=='suanli-pool')]
  :availableServices;
 const modelOptions=pickerServices.flatMap(service=>service.mode==='search'
  ?[{service,id:`${service.id}:search`,get label(){return uiText("Pexels 素材检索");}}]
  :service.models.map(model=>({service,id:`${service.id}:${model}`,label:service.routing==='suanli-pool'?uiText('{value0} · 共绩算力池自动调度',{value0:model}):model})));
 const connectionLabel=(service:ProductionService)=>service.routing==='suanli-pool'?uiText('派发时分配可用实例'):`${service.connectionName??service.label} · v${service.connectionVersion??'—'}`;
 const value=selectedService?`${selectedService.id}:${selectedService.mode==='search'?'search':selectedModel}`:'';
 const unavailable=kind==='图片'&&!availableServices.length
  ?(services.find(service=>service.connectionVersionId===selection?.connectionVersionId)||services.find(service=>service.connectionVersionId&&service.status==='verified'))?.unavailableReason
  :null;
 const picker=<WorkspaceModelPicker onRefresh={onRefresh} refreshing={refreshing} label={label??uiText("{value0}连接与模型",{value0:uiText(kind)})} title={uiText("选择{value0}模型",{value0:uiText(kind)})} compact={compact} options={modelOptions.map(({service,id,label})=>({id,label,provider:service.provider,connection:connectionLabel(service)}))} value={value} disabled={disabled} onChange={onChange} onConfigure={onSetupSelection?()=>requestConnectionSetup({capability:kind==='图片'?'image':'video',onUse:async choice=>{const configured=await readConfiguredService(kind==='图片'?'image':'video',choice);onSetupSelection(configured.selection);}}):undefined} empty={unavailable??uiText("暂无可用{value0}模型。",{value0:uiText(kind)})} clear={!!selection}/>;
 if(compact)return picker;
 return <div className="workspace-generation-model">
  <div className="workspace-generation-field-row"><span>{uiText("模型")}</span>{picker}</div>
  {selectedService&&selectedModel&&<>
   {selectedModel.length>36&&<span className="workspace-selected-model">{selectedModel}</span>}
   <small>{uiText("连接：")}{selectedService.routing==='suanli-pool'?connectionLabel(selectedService):`${selectedService.connectionName??selectedService.label} · ${selectedService.provider} · v${selectedService.connectionVersion??'—'}`}</small>
  </>}
  {unavailable?<small role="status">{unavailable}</small>:!availableServices.length?<small>{uiText("暂无可用")}{uiText(kind)}{uiText("模型。")}</small>:selection&&!selectedService&&<small>{uiText("原选择不可用，请重新选择模型。")}</small>}
 </div>;
}
