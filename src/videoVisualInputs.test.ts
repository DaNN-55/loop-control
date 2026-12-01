import {describe,expect,it} from 'vitest';
import {videoVisualInputProblem,type VideoGenerationMode,type VideoVisualInputSelection} from './videoVisualInputs';
import {registeredAdapters} from './worker/registeredAdapters';
import {suanliVideoModel} from './worker/videoProviderCatalog';

const modes=registeredAdapters.productionChoices().find(choice=>choice.provider==='suanli'&&choice.capability==='video')!.videoGenerationModes![suanliVideoModel];
const check=(id:string,entries:readonly VideoVisualInputSelection[])=>videoVisualInputProblem(modes.find(mode=>mode.id===id)!,entries);
const first:VideoVisualInputSelection={role:'firstFrame',materialRevisionId:'first'};
const last:VideoVisualInputSelection={role:'lastFrame',materialRevisionId:'last'};
const image:VideoVisualInputSelection={role:'referenceImages',materialRevisionId:'image'};
const video:VideoVisualInputSelection={role:'referenceVideos',materialRevisionId:'video'};
const audio:VideoVisualInputSelection={role:'referenceAudios',materialRevisionId:'audio'};

describe('video visual input modes',()=>{
 it('accepts exact roles for text, first frame, last frame, and keyframes',()=>{
  expect(check('text',[])).toBeNull();
  expect(check('text',[first])).toMatch(/首帧/);
  expect(check('first-frame',[first])).toBeNull();
  expect(check('last-frame',[last])).toBeNull();
  expect(check('last-frame',[first])).toMatch(/首帧/);
  expect(check('keyframes',[first,last])).toBeNull();
  expect(check('keyframes',[first])).toMatch(/尾帧/);
 });
 it('accepts independent audio and explicitly paired local video audio only in supported modes',()=>{
  expect(check('references',[image,{...video,includeSourceAudio:true},audio])).toBeNull();
  expect(check('references',[audio])).toBeNull();
  expect(check('references',[])).not.toBeNull();
  expect(check('references',[{...audio,includeSourceAudio:false}])).toMatch(/音轨/);
  const remote:VideoGenerationMode={id:'references',label:'remote',inputs:{referenceVideos:{max:1}}};
  expect(videoVisualInputProblem(remote,[{...video,source:'https://cdn.example.com/video.mp4',includeSourceAudio:true}])).toMatch(/音轨/);
  expect(videoVisualInputProblem(remote,[{...video,source:'https://cdn.example.com/video.mp4'}])).toBeNull();
 });
 it('rejects remote references, same-role duplicates, and aggregate count overruns',()=>{
  expect(check('references',[{...video,source:'https://cdn.example.com/video.mp4'}])).toMatch(/仅支持本期素材/);
  expect(check('references',[{...audio,source:'https://cdn.example.com/audio.mp3'}])).toMatch(/仅支持本期素材/);
  expect(check('references',[audio,audio])).toMatch(/不能重复/);
  expect(check('references',[
   ...Array.from({length:9},(_,i)=>({...image,materialRevisionId:`image${i}`})),
   ...Array.from({length:3},(_,i)=>({...video,materialRevisionId:`video${i}`})),audio,
  ])).toMatch(/12 项/);
 });
});
