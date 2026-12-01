import {queryPexelsVideos,downloadPexelsVideo} from './pexelsVideos.js';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {registeredAdapters} from './registeredAdapters.js';
import {generateOfficialVideo} from "./officialVideoProvider.js";
import {isVideoProvider} from "./videoProviderCatalog.js";
import {suanliDecodedMediaLimit} from './suanliVideoEndpoint.js';
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, mkdtemp, open, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { tmpdir } from "node:os";
import type { ArtifactManifest, WorkerResult, WorkerTaskPackage } from "./contracts.js";
import { FreesoundSearchError, generateOpenAiImage, searchFreesoundPreview, searchPexelsVideo, synthesizeVolcengineTts, type FreesoundPreview, type MediaFetcher } from "./mediaProviders.js";
import { generateWanVideo } from "./wanVideoProvider.js";
import type {VideoTaskReservation,VideoGenerationPhase} from './videoTaskExecution.js';
import type { WhisperXExecution } from "./whisperxAlignment.js";

export async function executeControlledMediaTask(input: {
  taskPackage: WorkerTaskPackage;
  fetcher: MediaFetcher;
  pexelsApiKey: string | undefined;
  volcengineTtsApiKey?: string;
  bailianCredentials?: string;
  officialVideoCredentials?: string;
  reserveWan?: () => Promise<VideoTaskReservation>;
  recordWanSubmission?: (id: string) => Promise<void>;
  recordVideoProgress?: (phase:VideoGenerationPhase)=>Promise<void>;
  freesoundApiKey?: string;
  openaiApiKey?: string;
  validateMp4: (path: string, minimumDurationSeconds: number) => Promise<void>;
  probeMp3: (path: string) => Promise<number>;
  extractMp3: (sourcePath: string, minimumDurationSeconds: number, startSeconds?:number) => Promise<Uint8Array>;
  trimMp3: (bytes: Uint8Array, targetDurationSeconds: number) => Promise<Uint8Array>;
  trimMp4?: (sourcePath: string, startSeconds: number, endSeconds: number) => Promise<Uint8Array>;
  trimMp4Segments?: (sourcePath: string, segments: Array<{ startSeconds: number; endSeconds: number }>) => Promise<Uint8Array>;
  whisperXCacheDirectory?: string;
  executeWhisperX?: (input: { audioPath: string; cacheDirectory: string; model: string }) => Promise<WhisperXExecution>;
}): Promise<string> {
  if(!registeredAdapters.isRegisteredProvider(input.taskPackage.provider))throw new Error('未登记的媒体服务。');
  const search=input.taskPackage.media?.adapter==='pexels_video'&&input.taskPackage.media.bRoll.request?.operation==='search';
  const media:{bytes:Uint8Array;source?:FreesoundPreview} = search ? {bytes:Buffer.from(JSON.stringify(await queryPexelsVideos({apiKey:input.pexelsApiKey??'',fetcher:input.fetcher,query:input.taskPackage.media!.adapter==='pexels_video'?input.taskPackage.media!.bRoll.query:'',parameters:input.taskPackage.media!.adapter==='pexels_video'?input.taskPackage.media!.bRoll.request!.parameters:undefined!})))} : await mediaBytes(input);
  const audioDurationSeconds = search?undefined:await validateTemporaryMedia(input, media.bytes);
  const artifact = await writePrimaryArtifact(input.taskPackage, media.bytes);
  const result: WorkerResult = {
    version: "worker-result/v1",
    taskId: input.taskPackage.task.id,
    status: "completed",
    artifacts: [artifact],
    validation: {
      passed: true,
      checks: [{ name: "controlled_media_output", passed: true, detail: `已按冻结 ${input.taskPackage.provider} 适配器生成并校验主产物。` }],
    },
    actualCostCents: 0,
    ...(audioDurationSeconds ? { audioDurationSeconds } : {}),
    ...(media.source ? { mediaSource: freesoundSource(media.source) } : {}),
    blockers: [],
    retry: { shouldRetry: false, reason: "Completed successfully." },
    nextStep: "Await the next controlled production step.",
  };
  return JSON.stringify(result);
}

async function mediaBytes(input: {
  taskPackage: WorkerTaskPackage;
  fetcher: MediaFetcher;
  pexelsApiKey: string | undefined;
  volcengineTtsApiKey?: string;
  bailianCredentials?: string;
  officialVideoCredentials?: string;
  reserveWan?: () => Promise<VideoTaskReservation>;
  recordWanSubmission?: (id: string) => Promise<void>;
  recordVideoProgress?: (phase:VideoGenerationPhase)=>Promise<void>;
  freesoundApiKey?: string;
  openaiApiKey?: string;
  validateMp4: (path: string, minimumDurationSeconds: number) => Promise<void>;
  probeMp3: (path: string) => Promise<number>;
  extractMp3: (sourcePath: string, minimumDurationSeconds: number, startSeconds?:number) => Promise<Uint8Array>;
  trimMp3: (bytes: Uint8Array, targetDurationSeconds: number) => Promise<Uint8Array>;
  trimMp4?: (sourcePath: string, startSeconds: number, endSeconds: number) => Promise<Uint8Array>;
  trimMp4Segments?: (sourcePath: string, segments: Array<{ startSeconds: number; endSeconds: number }>) => Promise<Uint8Array>;
}): Promise<{ bytes: Uint8Array; source?: FreesoundPreview }> {
  const { taskPackage } = input;
  if ((taskPackage.provider === "bailian" || isVideoProvider(taskPackage.provider)) && taskPackage.media && "wanVideo" in taskPackage.media) {
    if (!(input.bailianCredentials || input.officialVideoCredentials) || !input.reserveWan || !input.recordWanSubmission) throw new Error("百炼连接或调用预算未配置。");
    const video = taskPackage.media.wanVideo;
    const root = await realpath(taskPackage.assets.allowedRoot);
    async function readFrame(frame:ArtifactManifest,mimeType:string,composition?:typeof video.composition){
      const path=await realpath(resolve(root,frame.relativePath));
      const fromRoot=relative(root,path);
      if(fromRoot==='..'||fromRoot.startsWith('../')||isAbsolute(fromRoot))throw Error('视频素材路径越界。');
      let image:Uint8Array=await readFile(path);
      if(image.byteLength!==frame.fileSize||createHash('sha256').update(image).digest('hex')!==frame.sha256)throw Error('视频素材与冻结输入不一致。');
      let imageMime=mimeType;
      if(composition){const {width,height,fit}=composition;
        if(!Number.isInteger(width)||!Number.isInteger(height)||width<(taskPackage.provider==='bailian'?240:16)||height<(taskPackage.provider==='bailian'?240:16)||width>4096||height>4096||!['contain','cover'].includes(fit))throw Error('首帧构图无效。');
        const filter=fit==='cover'?`scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height}`:`scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:black`;
        const {stdout}=await promisify(execFile)('ffmpeg',['-v','error','-i',path,'-vf',filter+(taskPackage.provider==='bailian'?',format=rgb24':''),'-frames:v','1','-f','image2pipe','-c:v','png','pipe:1'],{encoding:'buffer',maxBuffer:32*1024*1024,timeout:30000});image=stdout;imageMime='image/png';
      }
      return {image,imageMime};
    }
    if(video.visualInputs&&taskPackage.provider==='bailian'){
      return {bytes:await generateWanVideo({model:taskPackage.model,settings:video.settings,credentials:input.bailianCredentials!,fetcher:input.fetcher,
        visualInputs:video.visualInputs,referenceRatio:video.referenceRatio,prompt:video.prompt,durationSeconds:video.durationSeconds,
        reserve:input.reserveWan,recordSubmission:input.recordWanSubmission,onProgress:input.recordVideoProgress})};
    }
    if(video.visualInputs&&isVideoProvider(taskPackage.provider)){
      if(taskPackage.provider==='suanli'&&video.visualInputs.reduce((size,entry)=>size+entry.fileSize,0)>suanliDecodedMediaLimit)throw Error('共绩 H3 素材总大小不能超过 40 MiB。');
      const visualInputs=await Promise.all(video.visualInputs.map(async entry=>{
        if(entry.role==='referenceAudios'){
          const {image:audio}=await readFrame(entry,entry.mimeType);
          return {...entry,audio};
        }
        if(entry.role==='referenceVideos'){
          if(entry.source)return entry;
          const {image:video}=await readFrame(entry,entry.mimeType);
          return {...entry,video};
        }
        const frame=await readFrame(entry,entry.mimeType,entry.role==='firstFrame'?video.composition:undefined);
        return {...entry,image:frame.image,mimeType:frame.imageMime};
      }));
      return {bytes:await generateOfficialVideo({provider:taskPackage.provider,resolution:video.resolution,suanliSettings:video.suanliSettings,model:taskPackage.model,credentials:input.officialVideoCredentials!,fetcher:input.fetcher,visualInputs,visualMode:video.visualMode,referenceRatio:video.referenceRatio,prompt:video.prompt,durationSeconds:video.durationSeconds,reserve:input.reserveWan,recordSubmission:input.recordWanSubmission,onProgress:input.recordVideoProgress})};
    }
    if(!video.firstFrame||!video.imageMime)throw Error('缺少冻结首帧。');
    const {image,imageMime}=await readFrame(video.firstFrame,video.imageMime,video.composition);
    if (isVideoProvider(taskPackage.provider)) return {bytes: await generateOfficialVideo({provider: taskPackage.provider,resolution:video.resolution,suanliSettings:video.suanliSettings, model: taskPackage.model, credentials: input.officialVideoCredentials!, fetcher: input.fetcher, image, imageMime, prompt: video.prompt, durationSeconds: video.durationSeconds, reserve: input.reserveWan, recordSubmission: input.recordWanSubmission, onProgress: input.recordVideoProgress})};
    return { bytes: await generateWanVideo({ model:taskPackage.model,settings:video.settings,credentials: input.bailianCredentials!, fetcher: input.fetcher, image, imageMime, prompt: video.prompt, durationSeconds: video.durationSeconds, reserve: input.reserveWan, recordSubmission: input.recordWanSubmission, onProgress: input.recordVideoProgress }) };
  }
  if (taskPackage.provider === "volcengine_tts" && taskPackage.media?.adapter === "volcengine_tts") {
    if (!input.volcengineTtsApiKey) throw new Error("豆包语音连接密钥不可用，无法执行冻结旁白任务。");
    return { bytes: await synthesizeVolcengineTts({ apiKey: input.volcengineTtsApiKey, fetcher: input.fetcher, model: taskPackage.model, text: taskPackage.media.narration.text, voice: taskPackage.media.narration.voice }) };
  }
  if (taskPackage.provider === "pexels" && taskPackage.media?.adapter === "pexels_video") {
    if (!input.pexelsApiKey) throw new Error("Pexels 连接密钥不可用，无法执行冻结 B-roll 任务。");
    if(taskPackage.media.bRoll.request?.operation==='preview'){if(!taskPackage.media.bRoll.request.source)throw Error('Pexels 预览缺少明确选择。');return {bytes:await downloadPexelsVideo(input.fetcher,taskPackage.media.bRoll.request.source)};}
    const selected = await searchPexelsVideo({
      apiKey: input.pexelsApiKey,
      fetcher: input.fetcher,
      query: taskPackage.media.bRoll.query,
      targetDurationSeconds: taskPackage.media.bRoll.targetDurationSeconds,
    });
    const response = await input.fetcher(selected.downloadUrl);
    const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
    if (!response.ok) throw new Error(`Pexels 视频下载失败：HTTP ${response.status}。`);
    if (!contentType.startsWith("video/mp4")) throw new Error("Pexels 下载响应不是 MP4 视频。");
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength === 0) throw new Error("Pexels 下载的视频为空。");
    return { bytes };
  }
  if (taskPackage.provider === "ffmpeg" && taskPackage.media?.adapter === "ffmpeg_extract_audio") {
    const sourcePath = resolve(taskPackage.assets.allowedRoot, taskPackage.media.embeddedAudio.sourceRelativePath);
    const fromRoot = relative(resolve(taskPackage.assets.allowedRoot), sourcePath);
    if (isAbsolute(fromRoot) || fromRoot === ".." || fromRoot.startsWith("../")) throw new Error("冻结视频输入路径超出资产根目录。");
    return { bytes: await (taskPackage.media.embeddedAudio.startSeconds===undefined?input.extractMp3(sourcePath,taskPackage.media.embeddedAudio.durationSeconds):input.extractMp3(sourcePath,taskPackage.media.embeddedAudio.durationSeconds,taskPackage.media.embeddedAudio.startSeconds)) };
  }
  if (taskPackage.provider === "ffmpeg" && taskPackage.media?.adapter === "ffmpeg_trim_video") {
    const clip = taskPackage.media.videoClips ?? taskPackage.media.videoClip;
    if (!clip) throw new Error("冻结视频裁剪输入缺失。");
    const sourcePath = resolve(taskPackage.assets.allowedRoot, clip.sourceRelativePath);
    const fromRoot = relative(resolve(taskPackage.assets.allowedRoot), sourcePath);
    if (isAbsolute(fromRoot) || fromRoot === ".." || fromRoot.startsWith("../")) throw new Error("冻结视频输入路径超出资产根目录。");
    if (taskPackage.media.videoClips) {
      if (!input.trimMp4Segments) throw new Error("Worker 未配置多片段裁剪执行器。");
      return { bytes: await input.trimMp4Segments(sourcePath, taskPackage.media.videoClips.segments) };
    }
    if (!input.trimMp4) throw new Error("Worker 未配置视频裁剪执行器。");
    return { bytes: await input.trimMp4(sourcePath, taskPackage.media.videoClip!.startSeconds, taskPackage.media.videoClip!.endSeconds) };
  }
  if (taskPackage.provider === "freesound" && taskPackage.media?.adapter === "freesound_preview") {
    if (!input.freesoundApiKey) throw new Error("FREESOUND_API_KEY 未配置，无法执行冻结声轨任务。");
    const selected = await searchFreesoundPreview({
      apiKey: input.freesoundApiKey,
      fetcher: input.fetcher,
      query: taskPackage.media.soundtrack.query,
      candidateIndex: taskPackage.media.soundtrack.candidateIndex,
      targetDurationSeconds: taskPackage.media.soundtrack.targetDurationSeconds,
    });
    let response: Response;
    try { response = await input.fetcher(selected.previewUrl); }
    catch (error) { throw new FreesoundSearchError(typeof error === 'object' && error !== null && 'name' in error && error.name === 'TimeoutError'
      ? 'Freesound 预览下载超时，请重试原音频准备或选择其他结果。'
      : 'Freesound 预览下载未完成，请检查网络后重试原音频准备。', {cause:error}); }
    const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
    if (!response.ok) throw new FreesoundSearchError(`Freesound 预览下载失败：HTTP ${response.status}。`);
    if (!contentType.startsWith("audio/mpeg")) throw new FreesoundSearchError("Freesound 下载响应不是 MP3 音频。");
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength === 0) throw new FreesoundSearchError("Freesound 下载的音频为空。");
    return { bytes: await input.trimMp3(bytes, taskPackage.media.soundtrack.targetDurationSeconds), source: selected };
  }
  if (taskPackage.provider === "openai" && taskPackage.media?.adapter === "openai_images") {
    if (!input.openaiApiKey) throw new Error("OPENAI_API_KEY 未配置，无法执行冻结静态视觉任务。");
    return { bytes: await generateOpenAiImage({ apiKey: input.openaiApiKey, fetcher: input.fetcher, model: taskPackage.model, prompt: taskPackage.media.staticVisual.prompt }) };
  }

  throw new Error("任务 Provider 与冻结媒体适配器不匹配。");
}

function freesoundSource(source: FreesoundPreview): NonNullable<WorkerResult["mediaSource"]> {
  return { provider: "freesound", sourceId: source.id, title: source.title, creator: source.creator, license: source.license, sourceUrl: source.sourceUrl, previewUrl: source.previewUrl };
}

async function writePrimaryArtifact(taskPackage: WorkerTaskPackage, bytes: Uint8Array): Promise<ArtifactManifest> {
  await writeSafeAssetFile(taskPackage.assets.allowedRoot, taskPackage.output.relativePath, bytes);
  return {
    artifactType: taskPackage.output.requiredArtifactTypes[0],
    relativePath: taskPackage.output.relativePath,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    fileSize: bytes.byteLength,
  };
}

export async function writeSafeAssetFile(allowedRoot: string, relativePath: string, bytes: Uint8Array | string): Promise<string> {
  const destination = await safeAssetOutputPath(allowedRoot, relativePath);
  const handle = await open(destination, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW, 0o600);
  try {
    await handle.writeFile(bytes);
  } finally {
    await handle.close();
  }
  return destination;
}

async function validateTemporaryMedia(input: Parameters<typeof executeControlledMediaTask>[0], bytes: Uint8Array): Promise<number | undefined> {
  const directory = await mkdtemp(join(tmpdir(), "loop-control-media-"));
  const path = join(directory, input.taskPackage.output.relativePath.split("/").at(-1) ?? "output");
  try {
    await writeFile(path, bytes);
    if (input.taskPackage.media && "wanVideo" in input.taskPackage.media) {
      // MiniMax billing seconds can exceed encoded duration. Workspace output is a
      // candidate: retain valid media at its measured length; adoption keeps its
      // existing coverage guard. Legacy production still requires the full length.
      const candidate=input.taskPackage.provider==='minimax'&&input.taskPackage.media.wanVideo.candidateOnly===true;
      const video=input.taskPackage.media.wanVideo;
       const expandedH3=input.taskPackage.provider==='suanli'&&(video.visualInputs!==undefined||video.suanliSettings!==undefined||video.durationSeconds!==5);
       if(expandedH3){
         const expected=video.suanliSettings?.frames===undefined?video.durationSeconds:video.suanliSettings.frames/24;
         const fps=video.suanliSettings?.fps??24;
         await input.validateMp4(path,Math.max(0.001,expected-1/fps));
       }else await input.validateMp4(path,candidate?0.001:video.durationSeconds);
      return undefined;
    }
    if (input.taskPackage.provider === "pexels" && input.taskPackage.media?.adapter === "pexels_video") {
      await input.validateMp4(path, input.taskPackage.media.bRoll.request?.operation==='preview'?0.001:input.taskPackage.media.bRoll.targetDurationSeconds);
      if(input.taskPackage.media.bRoll.request?.operation==='preview'){
       const {stdout}=await promisify(execFile)('ffprobe',['-v','error','-select_streams','v:0','-show_entries','stream=codec_type,width,height','-of','json',path],{timeout:10000,maxBuffer:65536});const video=JSON.parse(stdout).streams?.[0];if(video?.codec_type!=='video'||!(video.width>0&&video.height>0&&video.width<=4096&&video.height<=4096))throw Error('Pexels 下载文件缺少有效视频流。');
      }
      return undefined;
    }
    if (input.taskPackage.provider === "ffmpeg" && input.taskPackage.media?.adapter === "ffmpeg_trim_video") {
      await input.validateMp4(path, (input.taskPackage.media.videoClips ?? input.taskPackage.media.videoClip)!.targetDurationSeconds);
      return undefined;
    }
    if (input.taskPackage.provider === "volcengine_tts" || input.taskPackage.provider === "ffmpeg" || input.taskPackage.provider === "freesound") return await input.probeMp3(path);
    return undefined;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export async function safeAssetOutputPath(allowedRoot: string, relativePath: string): Promise<string> {
  const assetRoot = await realpath(resolve(allowedRoot));
  const destination = resolve(assetRoot, relativePath);
  const fromRoot = relative(assetRoot, destination);
  if (isAbsolute(fromRoot) || fromRoot === ".." || fromRoot.startsWith("../")) throw new Error("冻结媒体输出路径越出资产根目录。");
  let directory = assetRoot;
  for (const segment of dirname(relativePath).split(/[\\/]/)) {
    if (!segment || segment === ".") continue;
    directory = join(directory, segment);
    try {
      const details = await lstat(directory);
      if (details.isSymbolicLink() || !details.isDirectory()) throw new Error("冻结媒体输出目录不能是符号链接或非目录。");
    } catch (error) {
      if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
      await mkdir(directory);
      const details = await lstat(directory);
      if (details.isSymbolicLink() || !details.isDirectory()) throw new Error("冻结媒体输出目录不能是符号链接或非目录。");
    }
  }
  try {
    if ((await lstat(destination)).isSymbolicLink()) throw new Error("冻结媒体输出文件不能是符号链接。");
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
  }
  return destination;
}
