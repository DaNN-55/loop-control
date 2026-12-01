import {workspaceVisualFields,type WorkspaceVisualCandidate,type WorkspaceVisualTask,type WorkspaceVisualTarget} from './workspaceVisualCandidates.js';
import type {WorkspaceCandidate,WorkspaceUsedNarration} from './workspaceCandidates.js';
import {workspaceAudioFields,type WorkspaceAudioMix} from './workspaceAudio.js';
import {workspaceDeliveryFields,type WorkspaceDelivery} from './workspaceDelivery.js';
import {workspaceExportFields,type WorkspaceExport} from './workspaceExport.js';
import {workspaceCaptionFields,type WorkspaceCaptionState} from './workspaceCaptions.js';
/** Provenance bindings identify native items; the OpenChatCut document owns editing. */
export interface WorkspaceSource {materialRevisionId:string;relativePath:string;sha256:string;fileSize:number;kind:'video'|'image'|'audio'}
export interface WorkspaceClip {voiceInput?:import('./workspaceVoiceInput.js').WorkspaceVoiceInput;renderPreferences?:import('./workspaceRenderPreferences.js').WorkspaceRenderPreferences;id:string;itemId:string;shotId:string;text:string;soundIntent?:string;source:WorkspaceSource|null;image?:{usage:'still'|'pan-zoom'|'ai-video';durationSeconds:number;providerDurationSeconds?:number;fit:'contain'|'cover';focusX:number;focusY:number;taskId?:string;materialRevisionId?:string}}
export interface LegacyDraftInputs {version:'legacy-draft-inputs/v1';sourceSha256:string;shots:Array<{shotId:string;confirmationStatus:string;audioMode:string;materialRevisionId:string|null;audioTrackId:string|null;subtitleText:string;ttsText:string|null;ranges:Array<{startSeconds:number;endSeconds:number}>;composition:unknown}>;issues:Array<{shotId:string;kind:string}>}
export interface WorkspaceCutFrameBinding {id:string;materialRevisionId:string;sourceShotId:string;frameIndex:number;stale:boolean;storagePath?:string;sha256?:string}
export interface ProductionWorkspace {
 cutFrameBindings?:Record<string,WorkspaceCutFrameBinding>;
 legacyVideoDraftBasisKnown?:boolean;
 templateInputs?:import('./workspaceTemplateInputs.js').WorkspaceTemplateInputs;
 coverInputs?:import('./workspaceCover.js').WorkspaceCoverInput[];
 legacyInputs?:LegacyDraftInputs;
 scriptResume?:{canReuse:boolean;reason:string};
 selectedImages?:Array<{targetItemId:string;candidateId:string;materialRevisionId:string}>;
 visualConfiguration?:{imageSelection?:import('./productionSelection.js').ProductionSelection;imageModel:string|null;videoModel:string|null;videoProvider:string|null};
 recovery?:{decision:'preserve'|'fresh';relativePath:string;sha256:string;fileSize:number};
 preparation?:{origin:string;planSha256?:string;authorized:boolean;authorizationHash?:string;scriptRevisionId:string;shots:Array<{shotId:string;origin:string;visualSource?:import('./reviews/productionScript.js').ProductionVisualSource;materialReference?:string}>};
 pexels?:import('./workspacePexels.js').WorkspacePexelsState;visualCandidates?:WorkspaceVisualCandidate[];visualTasks?:WorkspaceVisualTask[];visualTargets?:WorkspaceVisualTarget[];
 id:string;episodeId:string;workflowVersion:'four-step/v1';scriptRevisionId:string;storyboardPackageId:string|null;preparationRevisionId?:string;revision:number;contentSha256:string;nativeEditRevision?:number;editorAuthority?:'native';
 audio?:{enabled?:{bgm:boolean;sfx:boolean};defaults?:{selection?:import('./productionSelection.js').ProductionSelection;settings?:{description:string;query:string;materialRevisionId:string}}|null;mix:WorkspaceAudioMix;preparations:Array<{generationTask?:import('./workspaceVisualCandidates.js').WorkspaceVisualTask;id:string;kind:string;shotId:string|null;sourceItemId:string|null;sourceSha256?:string|null;description:string;query:string|null;selection?:import('./productionSelection.js').ProductionSelection|null;connection?:{name:string;version:number}|null;anchor:string;offsetSeconds:number;durationSeconds:number;taskId:string|null;status:string;error:string|null;audioTrackId:string|null;relativePath:string|null;sha256:string|null;fileSize:number;adoptedItemId:string|null;source:Record<string,unknown>|null}>};usedNarration?:WorkspaceUsedNarration[];candidates?:WorkspaceCandidate[];deliveries?:WorkspaceDelivery[];exports?:WorkspaceExport[];captions?:WorkspaceCaptionState[];narration?:WorkspaceNarration[];clips:WorkspaceClip[];project:{relativePath:string;sha256:string;fileSize:number;projectId:string};
 history:Array<{revision:number;sha256:string;scriptRevisionId:string;reason:string|null;createdAt?:string}>;
 readiness:{deliverable:boolean;placeholders:string[];missingSources:string[]};stale:boolean;
}
export const productionWorkspaceFields:Record<string,string[]>={
 importLegacyDraftInputs:['episodeId','expectedScriptRevisionId','reviewPackageId','workbenchSha256'],
 adoptLegacyPlan:['episodeId','expectedScriptRevisionId','expectedPlanSha256'],
 prepareStoryboardBatch:['episodeId','workspaceId','expectedRevision','kind','shotIds','common','drafts','regenerateShotIds','retryFailures'],
 confirmStoryboardBatch:['episodeId','workspaceId','confirmationId','shotIds'],
 previewWorkspaceCutFrame:['episodeId','workspaceId','expectedRevision','targetItemId','frameIndex'],
 bindWorkspaceCutFrame:['episodeId','workspaceId','expectedRevision','targetItemId','fingerprint','frameIndex'],
 prepareWorkspaceCall:['episodeId','workspaceId','expectedRevision','callCommand','callData'],
 confirmWorkspaceCall:['episodeId','workspaceId','expectedRevision','confirmationId','reservationCents'],
 resumeWorkspaceEditing:['episodeId','workspaceId','expectedRevision','expectedScriptRevisionId','expectedProjectSha256'],
 adoptLegacyWorkspace:['episodeId','artifactId','savedProjectSha256','workbenchSha256','expectedSourceSha256','expectedScriptRevisionId','reviewPackageId'],
 authorizeWorkspacePreparation:['episodeId','workspaceId','expectedRevision','enabled'],
 saveWorkspaceSoundIntent:['episodeId','workspaceId','expectedRevision','expectedProjectSha256','shotId','soundIntent'],
 ...workspaceVisualFields,
 prepareWorkspaceCandidate:['episodeId','workspaceId','expectedRevision','candidateId','durationPolicy','restoreNarration'],
 adoptWorkspaceCandidate:['episodeId','workspaceId','expectedRevision','candidateId','adoptionId','nativeApplied','restoreNarration'],
 rejectWorkspaceCandidate:['episodeId','workspaceId','expectedRevision','candidateId'],
 ...workspaceAudioFields,
 ...workspaceDeliveryFields,
 ...workspaceExportFields,
 setWorkspaceNarrationEnabled:['episodeId','workspaceId','expectedRevision','clipId','enabled','voiceMode'],
 saveWorkspaceNarrationDefaults:['episodeId','workspaceId','expectedRevision','selection','voice','speakingRate','languageCode'],
 saveWorkspaceNarration:['episodeId','workspaceId','expectedRevision','clipId','mode','text','voice','speakingRate','audioTrackId','materialRevisionId','selection','languageCode'],
 confirmWorkspaceNarration:['episodeId','workspaceId','expectedRevision','clipId'],
 generateWorkspaceNarration:['episodeId','workspaceId','expectedRevision','clipId','retry','reservationCents','retryOfTaskId'],
 adoptWorkspaceNarration:['episodeId','workspaceId','expectedRevision','clipId','inputFingerprint','audioTrackId'],
 withdrawWorkspaceNarration:['episodeId','workspaceId','expectedRevision','clipId','audioTrackId'],
 refreshWorkspaceNarration:['episodeId','workspaceId','expectedRevision'],
 editWorkspaceStructure:['episodeId','workspaceId','expectedRevision','operation'],
 saveWorkspaceVideoRanges:['episodeId','workspaceId','expectedRevision','shotId','ranges'],
 ...workspaceCaptionFields,
 generateWorkspaceImage:['selection','videoSettings','firstFrameFit','episodeId','workspaceId','expectedRevision','clipId','materialRevisionId','prompt','durationSeconds','reservationCents'],
 fillWorkspaceImageResult:['episodeId','workspaceId','expectedRevision','taskId'],
 matchWorkspaceImage:['episodeId','workspaceId','expectedRevision','clipId','materialRevisionId','usage','durationSeconds','fit','focusX','focusY'],
 replanWorkspace:['episodeId','workspaceId','expectedRevision','reviewPackageId','expectedScriptRevisionId','reason','legacyDecision'],
 prepareWorkspace:['episodeId','reviewPackageId','expectedScriptRevisionId','legacyDecision'],
 matchWorkspaceMaterial:['episodeId','workspaceId','expectedRevision','clipId','materialRevisionId'],
 openWorkspaceStudio:['episodeId','workspaceId','expectedRevision'],
 saveWorkspaceStudio:['episodeId','workspaceId','expectedRevision','workspaceRelativePath','projectId','expectedWorkspaceSha256'],
 closeWorkspaceStudio:['episodeId','workspaceId','expectedRevision'],
};

export interface WorkspaceNarration {requestedMode?:'none'|'source'|'tts'|'manual';enabled?:boolean;retainedAudioTrackId?:string|null;execution?:{taskId:string;selection:import('./productionSelection.js').ProductionSelection;voice:string;languageCode:string;speakingRate:number;text:string}|null;generationTask?:import('./workspaceVisualCandidates.js').WorkspaceVisualTask;windowWarning?:string|null;selection?:import('./productionSelection.js').ProductionSelection|null;defaults?:{selection:import('./productionSelection.js').ProductionSelection;voice:string;languageCode:string;speakingRate:number}|null;requiresCandidateAdoption?:boolean;videoWindow?:{durationSeconds:number;generationSeconds:number;maximumSeconds:number};clipId:string;shotId:string;mode:'tts'|'manual'|'none';text:string;voice:string|null;languageCode:string|null;speakingRate:number|null;override:boolean;inputFingerprint:string;confirmed:boolean;taskId:string|null;status:string;error:string|null;audioTrackId:string|null;artifactId:string|null;relativePath:string|null;sha256:string|null;fileSize:number|null;durationSeconds:number|null;itemId:string;adoptedAudioTrackId:string|null}
