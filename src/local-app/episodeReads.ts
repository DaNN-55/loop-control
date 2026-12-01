import {readImportedScript} from './episodeBatchImport.js';
import {resolveEpisodeFileReference} from './episodeFiles.js';
import {resolveEpisodeStorageLocation,requireEpisodeStorageDirectory} from './episodeStorageLocation.js';
import{createHash}from'node:crypto';
import {ownerTransaction} from './ownerTransaction.js';
import {readManualScriptReviewDraft} from './batchScriptReview.js';
import type {Pool,PoolClient} from 'pg';
export async function readLocalEpisode(pool:Pool,ownerId:string,episodeId:string,known:Record<string,string>={},mediaRoot?:string){
 return ownerTransaction(pool,ownerId,true,async client=>{
  const {rows:[row]}=await client.query('SELECT public.read_episode_production($1,$2) AS result',[episodeId,known]);if(!row.result||!mediaRoot)return row.result;
  const b=(await client.query(`SELECT local_identity.is_historical_episode($1) historical,
   to_regclass('local_identity.episode_import_drafts') imports,to_regclass('local_identity.manual_script_review_drafts') manual_drafts,
    to_regclass('local_identity.harness_handoffs') handoffs`,[episodeId])).rows[0];
   const productionConfig=b?.handoffs?(await client.query(`SELECT to_jsonb(h)->'production_config' config
    FROM local_identity.harness_handoffs h WHERE h.episode_id=$1 AND h.owner_id=$2`,[episodeId,ownerId])).rows[0]?.config:null;
   const configHash=productionConfig==null?null:createHash('sha256').update(JSON.stringify(productionConfig)).digest('hex');
  let localAssetRoot='',localDirectoryPath='';try{const location=await resolveEpisodeStorageLocation(client,mediaRoot,episodeId);localAssetRoot=location.assetRoot;localDirectoryPath=location.directoryPath;}catch{/* An unauthorized/missing deployment never grants a fallback source root. */}
  const importedScript=b?.imports?await readImportedScript(client,ownerId,episodeId):null;
  const manualScriptReviewDraft=b?.manual_drafts?await readManualScriptReviewDraft(client,ownerId,episodeId):null;
  const importHash=importedScript?.version??'',draftVersion=manualScriptReviewDraft?.version??'none';
  const hash=createHash('sha256').update(localAssetRoot+localDirectoryPath+String(Boolean(b?.historical))).digest('hex');
  return {...row.result,hashes:{...row.result.hashes,localAssetRoot:hash,importedScript:importHash,manualScriptReviewDraft:draftVersion,...(configHash?{productionConfig:configHash}:{})},sections:{
   ...row.result.sections,
   ...(known.localAssetRoot===hash?{}:{localAssetRoot,localDirectoryPath,historicalReadOnly:Boolean(b?.historical)}),
   ...(known.importedScript===importHash?{}:{importedScript}),
   ...(known.manualScriptReviewDraft===draftVersion?{}:{manualScriptReviewDraft}),
    ...(configHash&&known.productionConfig!==configHash?{productionConfig}:{}),
  }};
 });
}
export async function findOwnedArtifact(pool:Pool,ownerId:string,id:string,mediaRoot?:string,episodeIds?:readonly string[]){
 return ownerTransaction(pool,ownerId,true,async client=>{
  const {rows:[artifact]}=await client.query(`SELECT a.episode_id,a.relative_path,a.sha256,a.file_size,local_identity.episode_asset_root(e.id) AS source_asset_root,coalesce(r.source_media_root,local_identity.media_deployment()->>'targetRoot') source_media_root,local_identity.media_deployment()->'sourceRoots' AS source_media_roots,local_identity.media_deployment()->>'targetRoot' AS expected_media_root FROM public.artifacts a JOIN public.episodes e ON e.id=a.episode_id JOIN public.account_blueprint_versions b ON b.id=e.blueprint_version_id LEFT JOIN local_identity.import_record r ON true JOIN public.account_memberships m ON m.account_id=e.account_id WHERE a.id=$1 AND m.user_id=$2 AND m.role='owner' AND ($3::uuid[] IS NULL OR a.episode_id=ANY($3))`,[id,ownerId,episodeIds??null]);if(!artifact)return artifact;
  const location=await resolveEpisodeStorageLocation(client,mediaRoot??artifact.expected_media_root??artifact.source_media_root,artifact.episode_id);await requireEpisodeStorageDirectory(client,location);return{...artifact,storage_location:location,resolved_file_path:await resolveEpisodeFileReference(client,location,artifact.relative_path)};
 });
}
export async function findOwnedInputFile(pool:Pool,ownerId:string,episodeId:string,path:string,mediaRoot?:string){
 return ownerTransaction(pool,ownerId,true,c=>findOwnedInputFileInTransaction(c,ownerId,episodeId,path,mediaRoot));
}

export async function findOwnedInputFileInTransaction(c:PoolClient,ownerId:string,episodeId:string,path:string,mediaRoot?:string){
  const existing=(await c.query(`SELECT f.relative_path,f.sha256,f.file_size,local_identity.episode_asset_root(e.id) source_asset_root,coalesce(r.source_media_root,local_identity.media_deployment()->>'targetRoot') source_media_root,local_identity.media_deployment()->'sourceRoots' AS source_media_roots,local_identity.media_deployment()->>'targetRoot' AS expected_media_root FROM public.episodes e JOIN public.account_memberships m ON m.account_id=e.account_id JOIN public.account_blueprint_versions b ON b.id=e.blueprint_version_id LEFT JOIN local_identity.import_record r ON true JOIN LATERAL(SELECT relative_path,sha256,file_size FROM public.artifacts WHERE episode_id=e.id UNION ALL SELECT storage_path,sha256,file_size FROM public.production_material_revisions WHERE episode_id=e.id)f ON true WHERE e.id=$1 AND m.user_id=$2 AND m.role='owner' AND f.relative_path=$3 LIMIT 1`,[episodeId,ownerId,path])).rows[0];
  const withLocation=async(file:typeof existing)=>{if(!file)return null;const location=await resolveEpisodeStorageLocation(c,mediaRoot??file.expected_media_root??file.source_media_root,episodeId);await requireEpisodeStorageDirectory(c,location);return{...file,storage_location:location,resolved_file_path:await resolveEpisodeFileReference(c,location,file.relative_path)};};
  if(existing)return withLocation(existing);
  const storage=(await c.query("SELECT to_regclass('local_identity.workspace_exports') exports,to_regclass('local_identity.production_preparation_revisions') preparations,to_regclass('local_identity.workspace_publication_files') publications")).rows[0];if(!storage.exports)return null;
  return withLocation((await c.query(`SELECT f->>'relativePath' relative_path,f->>'sha256' sha256,f->>'fileSize' file_size,local_identity.episode_asset_root(e.id) source_asset_root,coalesce(r.source_media_root,local_identity.media_deployment()->>'targetRoot') source_media_root,local_identity.media_deployment()->'sourceRoots' AS source_media_roots,local_identity.media_deployment()->>'targetRoot' AS expected_media_root
   FROM public.episodes e JOIN public.account_memberships m ON m.account_id=e.account_id JOIN public.account_blueprint_versions b ON b.id=e.blueprint_version_id LEFT JOIN local_identity.import_record r ON true CROSS JOIN LATERAL(SELECT f FROM local_identity.workspace_exports x CROSS JOIN LATERAL jsonb_array_elements(jsonb_build_array(x.artifact,x.project)) f WHERE x.episode_id=e.id ${storage.preparations?'UNION ALL SELECT p.file_reference FROM local_identity.production_preparation_revisions p WHERE p.episode_id=e.id':''} ${storage.publications?"UNION ALL SELECT jsonb_build_object('relativePath',p.relative_path,'sha256',p.sha256,'fileSize',p.file_size) FROM local_identity.workspace_publication_files p WHERE p.episode_id=e.id":''}) files(f)
   WHERE e.id=$1 AND m.user_id=$2 AND m.role='owner' AND f->>'relativePath'=$3 LIMIT 1`,[episodeId,ownerId,path])).rows[0]??null);
}
