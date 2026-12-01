import {useId,useState} from 'react';
import {uiText} from '../i18n/ui';
import {NativeSelect} from '../ui/dan-ui/components/base/select/select-native';
import {defaultSuanliVideoSettings as defaults,suanliMaxPixels,suanliRanges,suanliSamplers,suanliSchedulers,type SuanliVideoSettings} from '../suanliVideoSettings';

const numberLabels={width:'画布宽度（像素）',height:'画布高度（像素）',frames:'模型帧数（可选）',seed:'共绩 H3 随机种子（可选）',steps:'采样步数',denoise:'降噪',loraStrength:'LoRA 强度',shiftVideo:'视频 Sigma Shift',shiftAudio:'音频 Sigma Shift',fps:'封装帧率（fps）'} as const;
type NumberKey=keyof typeof numberLabels;

export function WorkspaceSuanliSettings({section,value={},mode,disabled,onChange}:{section:'canvas'|'advanced';value?:SuanliVideoSettings;mode:string;disabled:boolean;onChange:(value:SuanliVideoSettings)=>void}){
 const prefix=useId();
 const [touched,setTouched]=useState<ReadonlySet<NumberKey>>(new Set());
 const hasCustomSettings=Object.entries(value).some(([key,setting])=>setting!==undefined&&(key!=='seed'||setting!==null));
 const scopeNotice=<small>{uiText('修改会应用到当前镜头，并成为本期其他未单独配置的镜头的默认设置。')}</small>;
 function set<K extends keyof SuanliVideoSettings>(key:K,next:SuanliVideoSettings[K]){
  const settings={...value};
  if(next===undefined)delete settings[key];else settings[key]=next;
  onChange(settings);
 }
 function numeric(key:NumberKey,hint?:string){
  const id=`${prefix}-${key}`;
  const fallback=key==='frames'||key==='seed'?undefined:defaults[key];
  const {min,max,step}=suanliRanges[key];
  const number=value[key],invalid=touched.has(key)&&number!=null&&(number<min||number>max||step>=1&&(number-min)%step!==0);
  const description=[hint?id+'-help':null,invalid?id+'-error':null].filter(Boolean).join(' ')||undefined;
  return <div key={key} className="workspace-composer-choice-field">
   <label htmlFor={id}>{uiText(numberLabels[key])}</label>
   {hint&&<small id={id+'-help'}>{uiText(hint)}</small>}
   <input id={id} name={key} type="number" min={min} max={max} step={step} disabled={disabled} aria-describedby={description} aria-invalid={invalid||undefined}
    placeholder={fallback===undefined?undefined:String(fallback)} value={value[key]??''} onBlur={()=>setTouched(previous=>new Set([...previous,key]))} onChange={e=>{
     if(e.currentTarget.validity.badInput)return;
     const next=e.currentTarget.valueAsNumber;
     if(key==='seed')set(key,Number.isNaN(next)?null:next);
     else set(key,Number.isNaN(next)?undefined:next);
    }}/>
   {invalid&&<small id={id+'-error'} role="status">{uiText('请输入 {min}–{max} 之间的值，步进 {step}。',{min,max,step})}</small>}
  </div>;
 }
 if(section==='canvas')return <div className="workspace-visual-fields">
  {numeric('width','留空使用默认 768。宽高必须是 32 的倍数。')}
  {numeric('height','留空使用默认 1344。')}
  {(value.width??defaults.width)*(value.height??defaults.height)>suanliMaxPixels&&<small role="status">{uiText('画布像素超过本实例上限，请减小宽度或高度。')}</small>}
  {scopeNotice}
 </div>;
 return <div className="workspace-visual-fields">
  {numeric('frames','留空时按生成时长换算。指定后按模型帧数输出；从 90 帧起，每档增加 17 帧。')}
  {numeric('seed','留空使用随机种子。')}
  <div className="workspace-composer-choice-field"><label htmlFor={prefix+'-sampler'}>{uiText('采样器')}</label><NativeSelect id={prefix+'-sampler'} name="sampler" size="sm" disabled={disabled} value={value.sampler??defaults.sampler} onChange={e=>set('sampler',suanliSamplers.find(choice=>choice===e.target.value))}>{suanliSamplers.map(choice=><option key={choice}>{choice}</option>)}</NativeSelect></div>
  <div className="workspace-composer-choice-field"><label htmlFor={prefix+'-scheduler'}>{uiText('调度器')}</label><NativeSelect id={prefix+'-scheduler'} name="scheduler" size="sm" disabled={disabled} value={value.scheduler??defaults.scheduler} onChange={e=>set('scheduler',suanliSchedulers.find(choice=>choice===e.target.value))}>{suanliSchedulers.map(choice=><option key={choice}>{choice}</option>)}</NativeSelect></div>
  {(['steps','denoise','loraStrength','shiftVideo','shiftAudio'] as const).map(key=>numeric(key))}
  {numeric('fps','只调整输出视频的封装帧率，不调整模型的推理帧率。')}
  {mode==='references'&&<div className="workspace-composer-choice-field"><label htmlFor={prefix+'-referenceImageSize'}>{uiText('参考图尺寸策略')}</label><NativeSelect id={prefix+'-referenceImageSize'} name="referenceImageSize" size="sm" disabled={disabled} value={value.referenceImageSize??defaults.referenceImageSize} onChange={e=>set('referenceImageSize',e.target.value==='max'?'max':'match')}><option value="match">{uiText('与生成画布匹配（match）')}</option><option value="max">{uiText('最大尺寸（max）')}</option></NativeSelect></div>}
  <div className="workspace-visual-checkbox"><input id={prefix+'-includeAudio'} name="includeAudio" type="checkbox" checked={value.includeAudio??defaults.includeAudio} disabled={disabled} aria-describedby={prefix+'-audio-help'} onChange={e=>set('includeAudio',e.target.checked)}/><label htmlFor={prefix+'-includeAudio'}>{uiText('保留生成原声')}</label></div>
  <small id={prefix+'-audio-help'}>{uiText('关闭时仅从输出文件移除音轨，不会关闭模型的音频推理。')}</small>
  {scopeNotice}
  <button type="button" disabled={disabled||!hasCustomSettings} onClick={()=>{setTouched(new Set());onChange({seed:null});}}>{uiText('恢复共绩 H3 默认参数')}</button>
 </div>;
}
