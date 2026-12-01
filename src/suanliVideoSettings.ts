export const suanliRanges={
 width:{min:256,max:2048,step:32},height:{min:256,max:2048,step:32},frames:{min:90,max:362,step:17},
 seed:{min:0,max:4294967295,step:1},steps:{min:1,max:30,step:1},denoise:{min:0,max:1,step:0.01},
 loraStrength:{min:0,max:2,step:0.01},shiftVideo:{min:0.01,max:100,step:0.01},shiftAudio:{min:0.01,max:100,step:0.01},fps:{min:12,max:60,step:1},
} as const;
export const suanliMaxPixels=1536*1024;
export const suanliSamplers=['euler','euler_ancestral','heun','dpm_2','dpm_2_ancestral','dpmpp_2m','dpmpp_sde','dpmpp_2m_sde','uni_pc'] as const;
export const suanliSchedulers=['simple','normal','karras','exponential','sgm_uniform','ddim_uniform','beta','linear_quadratic','kl_optimal'] as const;
export type SuanliVideoSettings=Partial<Record<Exclude<keyof typeof suanliRanges,'seed'>,number>>&{
 seed?:number|null;
 sampler?: (typeof suanliSamplers)[number];scheduler?: (typeof suanliSchedulers)[number];referenceImageSize?:'match'|'max';includeAudio?:boolean;
};
export const defaultSuanliVideoSettings={width:768,height:1344,frames:124,fps:24,steps:4,denoise:1,loraStrength:1,shiftVideo:12,shiftAudio:3,sampler:'euler',scheduler:'simple',referenceImageSize:'match',includeAudio:true} as const satisfies SuanliVideoSettings;

export function suanliVideoSettingsProblem(value:unknown):string|null {
 if(value===undefined)return null;
 if(!value||typeof value!=='object'||Array.isArray(value))return '共绩 H3 视频参数格式无效。';
 const bounds:Record<string,{min:number;max:number;step:number}>=suanliRanges;
 for(const [key,item] of Object.entries(value)){
  if(key==='seed'&&item===null)continue;
  if(Object.hasOwn(bounds,key)){
   const {min,max,step}=bounds[key];
   if(typeof item!=='number'||!Number.isFinite(item)||item<min||item>max||step>=1&&((item-min)%step!==0))return `共绩 H3 参数 ${key} 不在允许范围内。`;
  }else if(key==='sampler'?(suanliSamplers as readonly unknown[]).includes(item):key==='scheduler'?(suanliSchedulers as readonly unknown[]).includes(item):key==='referenceImageSize'?item==='match'||item==='max':key==='includeAudio'?typeof item==='boolean':false)continue;
  else return `共绩 H3 参数 ${key} 无效或不受支持。`;
 }
 const {width=defaultSuanliVideoSettings.width,height=defaultSuanliVideoSettings.height}=value as SuanliVideoSettings;
 return width*height>suanliMaxPixels?'共绩 H3 画布总像素超过本实例的生产上限。':null;
}

export function suanliVideoParameterSummary(settings:SuanliVideoSettings|undefined,duration:number,mode?:string):string[] {
 const defaults=defaultSuanliVideoSettings,s=settings??{};
 const frames=s.frames??5+17*Math.ceil((duration*24-5)/17);
 const outputSeconds=s.frames!==undefined||mode==='last-frame'||mode==='keyframes'?frames/24:duration;
 return [`原片 ${s.width??defaults.width} × ${s.height??defaults.height} · 封装 ${s.fps??defaults.fps} fps`,
  `模型 ${frames} 帧 · 原片预计 ${Number(outputSeconds.toFixed(2))} 秒`,
  s.includeAudio===false?'输出无音轨':'保留生成音轨',s.seed==null?'随机种子':`种子 ${s.seed}`,
  `${s.steps??defaults.steps} 步 · ${s.sampler??defaults.sampler} / ${s.scheduler??defaults.scheduler}`,
  `降噪 ${s.denoise??defaults.denoise} · LoRA ${s.loraStrength??defaults.loraStrength} · Sigma ${s.shiftVideo??defaults.shiftVideo}/${s.shiftAudio??defaults.shiftAudio}`,
  ...(s.referenceImageSize?[`参考图尺寸 ${s.referenceImageSize}`]:[])];
}
