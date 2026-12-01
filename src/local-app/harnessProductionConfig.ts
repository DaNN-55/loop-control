import type {ProductionScript} from '../reviews/productionScript.js';

const record=(x:unknown):x is Record<string,unknown>=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const invalid=(field:string):never=>{throw Error(`production_config 字段无效：${field}`);};
const object=(x:unknown,keys:readonly string[],label:string)=>record(x)&&Object.keys(x).every(k=>keys.includes(k))?x:invalid(label);
const text=(x:unknown,max:number)=>typeof x==='string'&&x.trim().length>0&&x.length<=max&&!/[\u0000\uD800-\uDFFF]/u.test(x);
const number=(x:unknown,min:number,max:number,integer=false)=>typeof x==='number'&&Number.isFinite(x)&&x>=min&&x<=max&&(!integer||Number.isInteger(x));
const anchors=['top-left','top-center','top-right','middle-left','middle-center','middle-right','bottom-left','bottom-center','bottom-right'];
function style(value:unknown,label:string){
 if(value===null||text(value,200))return;
 const x=object(value,['anchor','maxLines','maxCharactersPerLine'],label);
 if('anchor' in x&&!anchors.includes(String(x.anchor))||'maxLines' in x&&!number(x.maxLines,1,2,true)||'maxCharactersPerLine' in x&&!number(x.maxCharactersPerLine,1,24,true))invalid(label);
}
function speechFields(x:Record<string,unknown>,label:string){
 if('voice' in x&&!text(x.voice,200)||'languageCode' in x&&!text(x.languageCode,40)||'speakingRate' in x&&!number(x.speakingRate,.5,2))invalid(label);
}

/** The handoff carries instructions, not authority to use a connection or incur expense. */
export function validateHarnessVideoPlan(s:Record<string,unknown>,id:string){
 const mode=s.videoMode??'first-frame',inputs=s.videoInputFiles??[];
 const roles=mode==='references'?['referenceImages','referenceVideos','referenceAudios']:mode==='keyframes'||mode==='last-frame'?['lastFrame']:[];
 if(!['first-frame','keyframes','last-frame','references','text'].includes(String(mode))||typeof mode!=='string'||
    ('videoDurationSeconds' in s&&!number(s.videoDurationSeconds,1,60,true))||!Array.isArray(inputs)||inputs.length>12||
    inputs.some(input=>!record(input)||Object.keys(input).length!==2||!roles.includes(String(input.role))||typeof input.role!=='string'||!text(input.name,240)||/[\\/\x00-\x1f\x7f]/.test(String(input.name))||['.','..'].includes(String(input.name)))||
    new Set(inputs.map(input=>`${input.role}:${input.name.toLowerCase()}`)).size!==inputs.length||
    (roles[0]==='lastFrame'&&inputs.length!==1)||(mode==='references'&&!inputs.length))invalid(`${id}.视频输入`);
 if('referenceMode' in s&&(!['files','none'].includes(String(s.referenceMode))||(s.referenceMode==='files')!==(Array.isArray(s.referenceFiles)&&s.referenceFiles.length>0)))invalid(`${id}.referenceMode`);
}
export function validateHarnessProductionConfig(value:unknown,script:ProductionScript,files:readonly string[]){
 const x=object(value,['models','budget','speech','subtitleStyle','shots'],'全局');
 if('models' in x&&Object.values(object(x.models,['image','video','speech'],'models')).some(v=>!text(v,200)))invalid('models');
 if('budget' in x&&Object.values(object(x.budget,['imageCents','videoCents','speechCents'],'budget')).some(v=>!number(v,1,100000,true)))invalid('budget');
 if('speech' in x){
  const s=object(x.speech,['enabled','voice','languageCode','speakingRate'],'speech');
  if('enabled' in s&&typeof s.enabled!=='boolean')invalid('speech.enabled');
  speechFields(s,'speech');
 }
 if('subtitleStyle' in x)style(x.subtitleStyle,'subtitleStyle');
 if('shots' in x){
  const segments=new Map(script.segments.map(s=>[s.id,s]));
  for(const [id,value] of Object.entries(object(x.shots,[...segments.keys()],'shots'))){
   const segment=segments.get(id)!;
   const s=object(value,['needsImage','needsVideo','needsSpeech','imagePrompt','videoPrompt','referenceFiles','referenceMode','videoMode','videoDurationSeconds','videoInputFiles','durationSeconds','desiredDurationSeconds','sourceInSeconds','videoCandidateId','audioCandidateId','voice','languageCode','speakingRate','subtitleStyle'],id);
   for(const key of ['needsImage','needsVideo','needsSpeech'])if(key in s&&typeof s[key]!=='boolean')invalid(`${id}.${key}`);
   for(const [key,prompt] of [['imagePrompt',segment.visual],['videoPrompt',segment.videoPrompt]] as const){
    if(key in s&&(!text(s[key],16384)||s[key]!==prompt))invalid(`${id}.${key}`);
   }
   if('durationSeconds' in s&&(!number(s.durationSeconds,.1,3600)||s.durationSeconds!==(segment.settings.duration??script.settings.duration)))invalid(`${id}.durationSeconds`);
   if('desiredDurationSeconds' in s&&!number(s.desiredDurationSeconds,.1,3600)||'sourceInSeconds' in s&&!number(s.sourceInSeconds,0,3600))invalid(`${id}.剪辑时长`);
   for(const key of ['videoCandidateId','audioCandidateId'])if(key in s&&!text(s[key],200))invalid(`${id}.${key}`);
   if('referenceFiles' in s&&(!Array.isArray(s.referenceFiles)||s.referenceFiles.length>files.length||new Set(s.referenceFiles).size!==s.referenceFiles.length||s.referenceFiles.some(f=>typeof f!=='string'||!files.includes(f))))invalid(`${id}.referenceFiles`);
   if('subtitleStyle' in s)style(s.subtitleStyle,`${id}.subtitleStyle`);
   validateHarnessVideoPlan(s,id);
   speechFields(s,id);
  }
 }
 return x;
}
