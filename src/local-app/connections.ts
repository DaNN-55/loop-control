import {suanliVideoCredential} from '../worker/suanliVideoEndpoint.js';
import {LocalPublicationRequests} from './workspacePublicationRequests.js';
import {createPublicationReader,type PublicationReader} from './workspacePublicationProvider.js';
import {LocalScriptStudioRequests} from './scriptStudioRequests.js';
import {createScriptStudioReader,createScriptStudioDiscussionReader,type ScriptStudioDiscussionReader,type ScriptStudioReader} from './scriptStudioProvider.js';
import {LocalScriptFormatRequests} from './scriptFormatRequests.js';
import {createScriptFormatReader,type ScriptFormatReader} from './scriptFormatProvider.js';
import {buildProductionServiceCatalog} from '../connections/serviceCatalog.js';
import {minimaxCredential} from '../worker/officialVideoProvider.js';
import {minimaxEndpoints,type MiniMaxRegion} from '../worker/videoProviderCatalog.js';
import {registeredAdapters} from '../worker/registeredAdapters.js';
import {createHash,randomUUID} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import type {OwnerSession} from './sessions.js';
import {ownerTransaction,sessionTransaction} from './ownerTransaction.js';
import {ConfigurationError} from './configurationCommands.js';
import {disabledSecretStore,disabledConnectionProbe,type SecretStore,type ConnectionProbe} from './connectionPorts.js';
import {ownedConnectionVersion,verifyLocalConnection} from '../worker/localConnection.js';
import {workerPreflightVersion,type WorkerPreflightCheck} from '../worker/contracts.js';
import {connectionUsageSupported,connectionUsagePlaceholder,type ConnectionUsageRead} from '../connections/connectionUsage.js';
import {createProviderUsageReader,failedConnectionUsage,type ProviderUsageReader} from './providerUsage.js';
import {LocalConnectionModels} from './connectionModels.js';
import {LocalConnectionBilling} from './connectionBilling.js';
import {billingProvider} from '../connections/connectionBilling.js';
import type {BillingReader} from './providerBilling.js';
import {createProviderModelsReader,type ProviderModelsReader} from './providerModels.js';
import {createWorkspaceGenerationFetcher,isWorkspaceGenerationProvider} from './providerNetwork.js';
import {synthesizeVolcengineTts} from '../worker/mediaProviders.js';
import {speechSampleText} from '../speechSample.js';
import {resolveProductionSelection} from './productionSelection.js';
import {readSpeechSample} from './speechSampleCache.js';
const connectionProviders=[...new Set(registeredAdapters.productionChoices().filter(choice=>choice.connection.kind==='owner_managed').map(choice=>choice.provider))];
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const fields={create:['name','provider','adapter','secret'],rotate:['connectionId','provider','adapter','secret'],region:['connectionId','versionId','region'],rebind:['versionId','secret'],update:['connectionId','name','description'],revoke:['versionId'],verify:['connectionId']} as const;
const metadataJSON=(value:Record<string,string>)=>JSON.stringify(Object.entries(value).sort());
function invalid(message='连接请求无效。'):never{throw new ConfigurationError(400,message);}
export function parseConnectionCommand(body:Record<string,unknown>){
 if(typeof body.command!=='string'||!Object.hasOwn(fields,body.command))invalid();
 if(typeof body.idempotencyKey!=='string'||!uuid.test(body.idempotencyKey))invalid('缺少操作标识。');
 if(Object.keys(body).some(k=>!['command','data','idempotencyKey'].includes(k)))invalid();
 const command=body.command as keyof typeof fields;
 if(!body.data||typeof body.data!=='object'||Array.isArray(body.data))invalid();
 const data=body.data as Record<string,unknown>;
 if(Object.keys(data).length!==fields[command].length||Object.keys(data).some(k=>!(fields[command] as readonly string[]).includes(k)))invalid();
 const metadata:Record<string,string>={command};let secret='';
 for(const key of fields[command]){
  const value=data[key];if(typeof value!=='string')invalid();
  if(key.endsWith('Id')&&!uuid.test(value))invalid();
  if(key==='secret'){if(!value.trim()||Buffer.byteLength(value)>4096)invalid('认证材料无效。');secret=value;}
  else{const clean=value.trim();if(clean.length>(key==='description'?500:100)||key!=='description'&&!clean)invalid();metadata[key]=clean;}
 }
 if(metadata.provider!==undefined&&!connectionProviders.includes(metadata.provider))throw new ConfigurationError(410,'此服务未登记或已停用；历史记录保留。');
 if(metadata.provider==='minimax'&&(command==='create'||command==='rotate')){
  try{metadata.region=minimaxCredential(secret).region;}catch{invalid('MiniMax API Key 或所属站点无效。');}
 }
 if(metadata.provider==='suanli'&&(command==='create'||command==='rotate')){
  try{metadata.instanceOrigin=suanliVideoCredential(secret).origin;}catch(error){invalid((error as Error).message);}
 }
 if(command==='region'){
  if(!Object.hasOwn(minimaxEndpoints,metadata.region))invalid('MiniMax 所属站点无效。');
  metadata.command='rotate';metadata.provider='minimax';metadata.adapter='minimax_video';
 }
 return {command:command==='region'?'rotate' as const:command,key:body.idempotencyKey,metadata,secret};
}
async function lockIntent(client:PoolClient,ownerId:string,key:string){await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['connection:'+ownerId+':'+key]);}
export class LocalConnections {
 private usageCache=new Map<string,{expires:number;request:Promise<ConnectionUsageRead>}>();
 private minimaxRegionCache=new Map<string,MiniMaxRegion>();
 readonly models:LocalConnectionModels;
 readonly scriptFormat:LocalScriptFormatRequests;
 readonly scriptStudio:LocalScriptStudioRequests;
 readonly publication:LocalPublicationRequests;
 readonly billing:LocalConnectionBilling;
 constructor(private pool:Pool,private store:SecretStore=disabledSecretStore,private probe:ConnectionProbe=disabledConnectionProbe,private usageReader:ProviderUsageReader=createProviderUsageReader(),modelsReader:ProviderModelsReader=createProviderModelsReader(),billingReader?:BillingReader,scriptFormatReader:ScriptFormatReader=createScriptFormatReader(),scriptStudioReader:ScriptStudioReader=createScriptStudioReader(),scriptStudioDiscussionReader:ScriptStudioDiscussionReader=createScriptStudioDiscussionReader(),publicationReader:PublicationReader=createPublicationReader()){
  this.billing=new LocalConnectionBilling(pool,store,billingReader);
  this.publication=new LocalPublicationRequests(pool,store,()=>this.configurationReady,publicationReader);
  this.scriptFormat=new LocalScriptFormatRequests(pool,store,()=>this.configurationReady,scriptFormatReader);
  this.scriptStudio=new LocalScriptStudioRequests(pool,store,()=>this.configurationReady,scriptStudioReader,scriptStudioDiscussionReader);
  this.models=new LocalConnectionModels(pool,store,modelsReader,provider=>this.probe.verificationStatus?.(provider).available??this.networkAvailable);
 }
 get configurationReady(){return this.store.mode==='keychain'&&this.probe.mode==='live';}
 get externalReady(){return this.configurationReady&&this.networkAvailable;}
 get networkAvailable(){return this.probe.mode==='live'&&this.probe.networkAvailable!==false;}
 private usesWorkspaceConnection(provider:string){
  return provider==='volcengine_tts'?this.probe.workspaceSpeechFromConnections:
   this.probe.workspaceGenerationFromConnections&&(isWorkspaceGenerationProvider(provider)||provider==='deepseek'||provider==='pexels'||provider==='freesound');
 }
 async speechSample(ownerId:string,directory:string,data:Record<string,unknown>){
  const {selection,voice,generate}=data;
  if(Object.keys(data).some(key=>!['selection','voice','generate'].includes(key))||typeof voice!=='string'||typeof generate!=='boolean')throw new ConfigurationError(400,'样音参数无效。');
  const resolved=await ownerTransaction(this.pool,ownerId,false,async client=>{
   const result=await resolveProductionSelection(client,selection,'speech');
   if(result.selection.provider!=='volcengine_tts'||!result.choice.voiceCatalog?.['zh-CN']?.includes(voice)||!this.configurationReady||!this.usesWorkspaceConnection(result.selection.provider))throw new ConfigurationError(409,'此连接或音色暂不支持试听。');
   return result;
  });
  const model=resolved.selection.model!;
  const bytes=await readSpeechSample(directory,[ownerId,resolved.selection.provider,model,voice,speechSampleText],generate?async()=>{
   const key=await ownerTransaction(this.pool,ownerId,false,async client=>{
    const current=await resolveProductionSelection(client,selection,'speech');
    const version=await ownedConnectionVersion(client,current.connection!.id);
    if(!version?.secret_ref)throw new ConfigurationError(409,'语音连接已变化，请重新选择。');
    return this.store.get(version.secret_ref);
   });
   try{
    const speech={text:speechSampleText,voice,model};
    // The private cache holds an exclusive reservation for this sample.
    const fetcher=createWorkspaceGenerationFetcher('volcengine_tts',{speech,reserve:async()=>{}});
    const timedFetcher:typeof fetcher=(url,init)=>fetcher(url,{...init,signal:AbortSignal.timeout(20000)});
    return await synthesizeVolcengineTts({apiKey:key,fetcher:timedFetcher,model,text:speechSampleText,voice:{name:voice,languageCode:'zh-CN',speakingRate:1}});
   }catch{throw new ConfigurationError(502,'样音合成未完成，请在供应商侧核对后再试。');}
  }:undefined);
  return {audioBase64:bytes?.toString('base64')??null};
 }
 async readUsage(ownerId:string,connectionId:string):Promise<ConnectionUsageRead>{
  const version=await ownerTransaction(this.pool,ownerId,true,async client=>{
   const connection=(await client.query('SELECT current_version_id FROM public.external_connections WHERE id=$1 AND created_by=$2',[connectionId,ownerId])).rows[0];
   if(!connection)throw new ConfigurationError(404,'连接不可见。');
   const version=await ownedConnectionVersion(client,connection.current_version_id);
   if(!version||version.revoked_at||!version.is_current)throw new ConfigurationError(409,'当前连接版本不可用。');return version;
  });
  const result=(usage:ConnectionUsageRead['usage'])=>({connectionId,versionId:version.id,usage});
  if(billingProvider(version.provider))return result(await this.billing.usage(ownerId,connectionId));
  if(!connectionUsageSupported(version.provider))return result(connectionUsagePlaceholder(version.provider));
  if(this.store.mode!=='keychain'||version.store_mode!=='keychain'||!version.secret_ref)return result(failedConnectionUsage(version.provider,'本机密钥未绑定，未发出用量查询。'));
  const key=ownerId+':'+version.id,previous=this.usageCache.get(key);
  if(previous&&previous.expires>Date.now())return previous.request;
  const request=(async()=>{try{return result(await this.usageReader({provider:version.provider,secret:await this.store.get(version.secret_ref!)}));}catch{return result(failedConnectionUsage(version.provider));}})();
  if(this.usageCache.size>=64)this.usageCache.delete(this.usageCache.keys().next().value!);
  this.usageCache.set(key,{expires:Date.now()+5*60000,request});return request;
 }
 async assertBlueprintReferences(client:PoolClient,refs:string[],options:{purpose?:'save'|'execute'|'workspace-generation'}={}){
  const execute=options.purpose!=='save';
  const workspaceGeneration=options.purpose==='workspace-generation'&&(this.probe.workspaceGenerationFromConnections||this.probe.workspaceSpeechFromConnections);
  const networkAvailable=this.networkAvailable,checks:WorkerPreflightCheck[]=[];
  if(execute&&!workspaceGeneration&&!networkAvailable)checks.push({capability:'worker_runtime',check:'provider_network_policy',phase:'preflight',status:'unavailable',reason:'当前部署的 Provider 网络策略未启用或请求预算不可用；请联系环境管理员，不会发起在线检查。',scope:'worker',action:'contact_environment_admin'});
  let credentialFailure=this.store.mode!=='keychain'||this.probe.mode!=='live'?'真实Keychain及在线验证尚未就绪。':'';
  if(!credentialFailure)try{
   const owners=await Promise.all(refs.map(id=>ownedConnectionVersion(client,id)));
   if(owners.some(v=>!v))throw new ConfigurationError(409,'连接版本不可见。');
   for(const connectionId of [...new Set(owners.map(v=>v!.connection_id))].sort())await client.query('SELECT local_identity.lock_owned_connection($1)',[connectionId]);
   for(const id of [...refs].sort()){
    const v=await ownedConnectionVersion(client,id);
    if(!v||v.revoked_at||!v.is_current||v.store_mode!=='keychain'||!v.secret_ref)throw new ConfigurationError(409,'连接版本未绑定、已变化或已撤销。');
    const verified=(await client.query("SELECT public.connection_version_is_verified($1) AND EXISTS(SELECT 1 FROM local_identity.connection_probe_evidence WHERE version_id=$1 AND mode='live' AND outcome='verified') allowed",[id])).rows[0];
    if(!verified.allowed)throw new ConfigurationError(409,'连接版本需要真实验证。');
    if(workspaceGeneration&&this.usesWorkspaceConnection(v.provider)){
     await this.store.get(v.secret_ref);
    }else if(execute){
     if(!networkAvailable||this.probe.executionAvailable?.(v.provider)===false)throw new ConfigurationError(409,'当前服务没有可用的在线制作授权。');
     await this.store.get(v.secret_ref);
    }
   }
  }catch(error){credentialFailure=error instanceof ConfigurationError?error.message:'连接版本未就绪，请检查本机绑定与验证资格。';}
  if(credentialFailure)checks.push({capability:'worker_runtime',check:'credential_presence',phase:'preflight',status:'blocked',reason:credentialFailure,scope:'connection',action:'manage_connection'});
  if(checks.length){
   throw new ConfigurationError(409,credentialFailure||checks[0].reason,{version:workerPreflightVersion,checks});
  }
 }
 async read(ownerId:string){
  return ownerTransaction(this.pool,ownerId,true,async client=>{
   const connections=(await client.query("SELECT * FROM public.external_connections WHERE created_by=$1 AND provider=ANY($2::text[]) ORDER BY created_at,id",[ownerId,connectionProviders])).rows;
   const versions=(await client.query('SELECT * FROM public.list_external_connection_versions(NULL)')).rows.filter(v=>connectionProviders.includes(v.provider));
   const usage=(await client.query(`WITH visible_versions AS(SELECT * FROM public.list_external_connection_versions(NULL)) SELECT c.id,
    (SELECT count(*)::int FROM public.accounts a JOIN public.account_blueprint_versions b ON b.id=a.current_blueprint_version_id WHERE EXISTS(SELECT 1 FROM visible_versions v WHERE v.connection_id=c.id AND b.policy::text LIKE '%'||v.id::text||'%')) AS "currentBlueprints",
    (SELECT count(*)::int FROM public.episodes e JOIN public.account_blueprint_versions b ON b.id=e.blueprint_version_id WHERE EXISTS(SELECT 1 FROM visible_versions v WHERE v.connection_id=c.id AND b.policy::text LIKE '%'||v.id::text||'%')) AS episodes,
    (SELECT count(*)::int FROM public.tasks t WHERE EXISTS(SELECT 1 FROM visible_versions v WHERE v.connection_id=c.id AND t.input_snapshot::text LIKE '%'||v.id::text||'%')) AS tasks
    FROM public.external_connections c WHERE c.created_by=$1 AND c.provider=ANY($2::text[])`,[ownerId,connectionProviders])).rows;
   for(const connection of connections){const entry=usage.find(item=>item.id===connection.id);if(entry){const {id,...counts}=entry;connection.usage=counts;}}
   // Count semantic version references, separately from connection-wide historical usage.
   // One batched read shares the same Owner/RLS snapshot as the directory.
   const versionUsage=(await client.query(`WITH visible_versions AS MATERIALIZED(
    SELECT v.id,v.connection_id FROM public.list_external_connection_versions(NULL) v JOIN public.external_connections c ON c.id=v.connection_id WHERE c.created_by=$1
   ), owned_episodes AS MATERIALIZED(SELECT e.id FROM public.episodes e JOIN public.account_memberships m ON m.account_id=e.account_id WHERE m.user_id=$1 AND m.role='owner'), task_refs AS MATERIALIZED(
    SELECT v.id version_id,v.connection_id,t.id,t.episode_id,t.status,t.invalidated_at FROM visible_versions v JOIN public.tasks t ON t.input_snapshot->>'credential_ref'=v.id::text OR t.input_snapshot#>>'{production_selection,connectionVersionId}'=v.id::text JOIN owned_episodes e ON e.id=t.episode_id
   ), connection_activity AS (
    SELECT connection_id,
     count(DISTINCT id) FILTER (WHERE status='ready')::int AS queued,
     count(DISTINCT id) FILTER (WHERE status='running')::int AS running
    FROM task_refs WHERE invalidated_at IS NULL AND status IN ('ready','running') GROUP BY connection_id
   ), requests AS(
    SELECT 'visual:'||id::text id,episode_id,request_snapshot FROM local_identity.workspace_visual_candidates
    UNION ALL SELECT 'speech:'||task_id::text,episode_id,request_snapshot FROM local_identity.workspace_narration_requests
    UNION ALL SELECT 'audio:'||id::text,episode_id,request_snapshot FROM local_identity.workspace_audio_preparations
    UNION ALL SELECT 'pexels:'||id::text,episode_id,request_snapshot FROM local_identity.workspace_pexels_requests
    UNION ALL SELECT 'script-format:'||id::text,episode_id,jsonb_build_object('selection',jsonb_build_object('connectionVersionId',connection_version_id)) FROM local_identity.script_format_requests
   ), request_refs AS MATERIALIZED(
    SELECT v.id version_id,r.id,r.episode_id FROM visible_versions v JOIN requests r ON r.request_snapshot#>>'{selection,connectionVersionId}'=v.id::text OR r.request_snapshot#>>'{execution,credential_ref}'=v.id::text JOIN owned_episodes e ON e.id=r.episode_id
   ), saved_selections AS(
    SELECT episode_id,music_defaults#>>'{selection,connectionVersionId}' version_id FROM local_identity.production_workspaces
    UNION ALL SELECT episode_id,narration_defaults#>>'{selection,connectionVersionId}' FROM local_identity.production_workspaces
    UNION ALL SELECT episode_id,selection->>'connectionVersionId' FROM local_identity.workspace_narrations WHERE mode='tts'
   ), saved_refs AS MATERIALIZED(
    SELECT v.id version_id,s.episode_id FROM visible_versions v JOIN saved_selections s ON s.version_id=v.id::text JOIN owned_episodes e ON e.id=s.episode_id
   ), blueprint_refs AS MATERIALIZED(
    SELECT v.id version_id,b.id,b.account_id FROM visible_versions v JOIN public.account_blueprint_versions b ON jsonb_path_exists(b.policy,'$.**.credential_ref ? (@ == $version)',jsonb_build_object('version',v.id::text)) JOIN public.account_memberships m ON m.account_id=b.account_id AND m.user_id=$1 AND m.role='owner'
   ), episode_refs AS(
    SELECT b.version_id,e.id FROM blueprint_refs b JOIN public.episodes e ON e.blueprint_version_id=b.id
    UNION SELECT version_id,episode_id FROM task_refs
    UNION SELECT version_id,episode_id FROM request_refs
    UNION SELECT version_id,episode_id FROM saved_refs
   ) SELECT v.id,jsonb_build_object(
    'currentBlueprints',(SELECT count(*)::int FROM blueprint_refs b JOIN public.accounts a ON a.current_blueprint_version_id=b.id WHERE b.version_id=v.id),
    'episodes',(SELECT count(*)::int FROM episode_refs e WHERE e.version_id=v.id),
    'tasks',(SELECT count(*)::int FROM task_refs t WHERE t.version_id=v.id),
    'activeTasks',(SELECT count(*)::int FROM task_refs t WHERE t.version_id=v.id AND t.status IN('ready','running') AND t.invalidated_at IS NULL),
    'requests',(SELECT count(*)::int FROM request_refs r WHERE r.version_id=v.id),
    'savedSelections',(SELECT count(*)::int FROM saved_refs s WHERE s.version_id=v.id)
   ) usage,v.connection_id,coalesce(activity.queued,0) queued,coalesce(activity.running,0) running
   FROM visible_versions v LEFT JOIN connection_activity activity USING (connection_id)`,[ownerId])).rows;
   const activityByConnection=new Map(versionUsage.map(row=>[row.connection_id,{queued:row.queued,running:row.running}]));
   const bindings=(await client.query('SELECT version_id,store_mode,secret_ref FROM local_identity.connection_bindings WHERE owner_id=$1',[ownerId])).rows;
   const minimaxRegions=(await client.query("SELECT version_id,metadata->>'region' region FROM local_identity.connection_intents WHERE owner_id=$1 AND applied_at IS NOT NULL AND metadata->>'provider'='minimax' AND metadata->>'command' IN('create','rotate')",[ownerId])).rows;
   for(const connection of connections.filter(c=>c.provider==='minimax')){
    let region:MiniMaxRegion|undefined=minimaxRegions.find(r=>r.version_id===connection.current_version_id)?.region;
    if(!region){
     region=this.minimaxRegionCache.get(connection.current_version_id);
     const binding=bindings.find(b=>b.version_id===connection.current_version_id);
     if(!region&&this.store.mode==='keychain'&&binding?.store_mode==='keychain')try{
      region=minimaxCredential(await this.store.get(binding.secret_ref)).region;
      // Immutable version identity: retain only the non-secret region in memory.
      this.minimaxRegionCache.set(connection.current_version_id,region);
     }catch{/* A missing legacy binding is unknown, never an international default. */}
    }
    connection.region=region;connection.endpoint=region?minimaxEndpoints[region]:'';
   }
   const qualifications=(await client.query("SELECT q.version_id,q.qualified AND EXISTS(SELECT 1 FROM local_identity.connection_probe_evidence e WHERE e.version_id=q.version_id AND e.mode='live' AND e.outcome='verified') qualified FROM local_identity.connection_qualifications q WHERE q.owner_id=$1",[ownerId])).rows;
   const latest=(await client.query('SELECT DISTINCT ON(connection_version_id) connection_version_id,status,created_at FROM public.external_connection_verifications ORDER BY connection_version_id,created_at DESC,id DESC')).rows;
   const pending=(await client.query('SELECT idempotency_key,metadata,created_at FROM local_identity.connection_intents WHERE owner_id=$1 AND applied_at IS NULL ORDER BY created_at',[ownerId])).rows;
   const externalReady=this.externalReady;
   const executionByProvider=Object.fromEntries(connections.map(({provider})=>[provider,
    this.usesWorkspaceConnection(provider)?this.configurationReady:externalReady&&(this.probe.executionAvailable?.(provider)??true)]));
   const executionByAdapter=Object.fromEntries(registeredAdapters.productionChoices().filter(c=>c.capability==='language_model').map(c=>[c.identityKey,this.configurationReady]));
   const executionIssues=Object.fromEntries(connections.filter(({provider})=>!executionByProvider[provider]).map(({provider})=>[provider,this.probe.executionIssue?.(provider)??null]));
   const localVersions=versions.map(v=>{const binding=bindings.find(b=>b.version_id===v.id),qualified=qualifications.some(q=>q.version_id===v.id&&q.qualified);return {...v,usage:versionUsage.find(entry=>entry.id===v.id)?.usage,historicalStatus:v.status,status:v.revoked_at?'revoked':this.store.mode!=='keychain'||this.probe.mode!=='live'||!binding||binding.store_mode!=='keychain'?'retryable':qualified?'verified':v.status==='verified'?'retryable':v.status,secretState:binding?'bound-unchecked':'unbound'};});
   // Historical provider text is never used as a diagnostic response channel;
   // an imported verified flag cannot stand in for a usable native binding.
   for(const c of connections){const current=localVersions.find(v=>v.id===c.current_version_id);if(current?.status==='revoked')c.status='invalid';else if(current)c.status=current.status;
    const last=latest.find(p=>p.connection_version_id===c.current_version_id);
    c.lastVerificationAt=last?.created_at??null;
    c.inFlightTasks=activityByConnection.get(c.id)??{queued:0,running:0};
    c.last_verification_detail=current?.secretState==='unbound'?'本机密钥未绑定，请显式重新录入。':this.store.mode!=='keychain'?'测试未开始：本机 Keychain 未启用。':this.probe.mode!=='live'?'测试未开始：当前仅配置模拟验证。':last?.status==='retryable'&&c.status==='verified'?'本次测试暂不可用；上次有效验证资格保留，生产前仍须检查。':c.status==='verified'?'已验证；运行时仍检查密钥可用性。':'需要在本机重新验证。';}
   const verificationByProvider=Object.fromEntries(connectionProviders.map(provider=>[provider,this.probe.verificationStatus?.(provider)??{available:this.networkAvailable,detail:this.networkAvailable?'可测试连接。':'在线验证未启用。'}]));
   const enabledModels=Object.fromEntries((await client.query('SELECT connection_id,enabled_models FROM local_identity.connection_model_settings')).rows.map(r=>[r.connection_id,r.enabled_models]));
   const serviceCatalog=buildProductionServiceCatalog({connections,versions:localVersions,externalReady,executionByProvider,executionByAdapter,executionIssues,enabledModels});
    const video=serviceCatalog.groups.find(group=>group.capability==='video');
    const source=video?.services.find(service=>service.adapter==='suanli_h3_video'&&service.executable&&service.models.includes('MiniMax-H3-Turbo'));
    if(source&&(await client.query('SELECT local_identity.owner_has_suanli_pool() enabled')).rows[0]?.enabled){
     video!.services.push({...source,id:'suanli-pool',routing:'suanli-pool',label:'共绩 H3 实例池',connectionId:null,connectionName:null,connectionVersionId:null,connectionVersion:null,models:['MiniMax-H3-Turbo']});
    }
    return {serviceCatalog,connections,versions:localVersions,pending,capabilities:{billing:this.store.mode==='keychain',secrets:this.store.mode,verification:this.probe.mode,externalReady,networkAvailable:this.networkAvailable,verificationByProvider,verificationAvailable:Object.values(verificationByProvider).some(status=>status.available)}};
  });
 }
 async command(session:OwnerSession,body:Record<string,unknown>){
  const input=parseConnectionCommand(body),{metadata,key,command}=input;
  if(['create','rotate','rebind'].includes(command)){
   if(this.store.mode==='disabled')throw new ConfigurationError(503,'Keychain尚未授权启用；认证材料未写入。');
   // Persist only a recoverable intent and opaque references BEFORE helper I/O.
   await sessionTransaction(this.pool,session,async client=>{
    await lockIntent(client,session.id,key);
    const old=(await client.query('SELECT metadata,store_mode FROM local_identity.connection_intents WHERE owner_id=$1 AND idempotency_key=$2',[session.id,key])).rows[0];
    if(old){if(metadataJSON(old.metadata)!==metadataJSON(metadata)||old.store_mode!==this.store.mode)throw new ConfigurationError(409,'同一操作标识不能用于不同内容。');return;}
    let connectionId:string=randomUUID(),versionId:string=randomUUID(),reference:string=randomUUID();
    if(command==='create'||command==='rotate'){
     const endpoint=(await client.query('SELECT public.official_external_connection_endpoint($1,$2) endpoint',[metadata.provider,metadata.adapter])).rows[0].endpoint;
     if(!endpoint)invalid('只支持已登记的供应商和适配器。');
    }
    if(command==='rotate'){
     const c=(await client.query('SELECT id,current_version_id,provider FROM public.external_connections WHERE id=$1 AND created_by=$2',[metadata.connectionId,session.id])).rows[0];
     if(!c)throw new ConfigurationError(404,'连接不可见。');connectionId=c.id;
     if(metadata.versionId&&(c.provider!=='minimax'||c.current_version_id!==metadata.versionId))throw new ConfigurationError(409,'连接版本已变化，请重新读取后修改站点。');
    }
    if(command==='rebind'){
     const v=await ownedConnectionVersion(client,metadata.versionId);
     if(!v||v.revoked_at)throw new ConfigurationError(404,'版本不可见或已撤销。');
     if(v.store_mode&&v.store_mode!==this.store.mode)throw new ConfigurationError(409,'存储模式不匹配。');
     connectionId=v.connection_id;versionId=v.id;reference=v.secret_ref??reference;
    }
    const membership=(await client.query("SELECT EXISTS(SELECT 1 FROM public.account_memberships WHERE user_id=$1 AND role='owner') allowed",[session.id])).rows[0];
    if(!membership.allowed)throw new ConfigurationError(403,'需要账号所有者关系。');
    await client.query('INSERT INTO local_identity.connection_intents(owner_id,idempotency_key,metadata,connection_id,version_id,secret_ref,store_mode) VALUES($1,$2,$3,$4,$5,$6,$7)',[session.id,key,metadata,connectionId,versionId,reference,this.store.mode]);
   });
   return sessionTransaction(this.pool,session,async client=>{
    await lockIntent(client,session.id,key);
    const i=(await client.query('SELECT * FROM local_identity.connection_intents WHERE owner_id=$1 AND idempotency_key=$2 FOR UPDATE',[session.id,key])).rows[0];
    if(i.applied_at)return {connection:i.result,replayed:true};
    const membership=(await client.query("SELECT EXISTS(SELECT 1 FROM public.account_memberships WHERE user_id=$1 AND role='owner') allowed",[session.id])).rows[0];
    if(!membership.allowed)throw new ConfigurationError(403,'需要账号所有者关系。');
    if(command==='rotate'){
     // Serialize version allocation and avoid revocation/rotation during I/O.
     await client.query('SELECT local_identity.lock_owned_connection($1)',[i.connection_id]);
    }else if(command==='rebind'){
     await client.query('SELECT local_identity.lock_owned_connection($1)',[i.connection_id]);
     const v=await ownedConnectionVersion(client,i.version_id);if(!v||v.revoked_at||v.secret_ref&&v.secret_ref!==i.secret_ref)throw new ConfigurationError(409,'版本或绑定已变化。');
    }
    let secret=input.secret;
    if(command==='rotate'&&metadata.versionId){
     const source=await ownedConnectionVersion(client,metadata.versionId);
     if(!source||!source.is_current||source.revoked_at||source.connection_id!==i.connection_id||source.provider!=='minimax'||source.store_mode!==this.store.mode||!source.secret_ref)throw new ConfigurationError(409,'原连接版本不可用，请重新读取后修改站点。');
     secret=JSON.stringify({apiKey:minimaxCredential(await this.store.get(source.secret_ref)).apiKey,region:metadata.region});
    }
    await this.store.putImmutable(i.secret_ref,secret);
    const result=(await client.query('SELECT local_identity.apply_connection_intent($1) result',[key])).rows[0].result;
    return {connection:result,replayed:false};
   });
  }
  const hash=createHash('sha256').update(JSON.stringify(metadata)).digest('hex');
  return sessionTransaction(this.pool,session,async client=>{
   await lockIntent(client,session.id,key);
   const old=(await client.query('SELECT payload_hash,result FROM local_identity.command_receipts WHERE owner_id=$1 AND idempotency_key=$2',[session.id,key])).rows[0];
   if(old){if(old.payload_hash!==hash)throw new ConfigurationError(409,'操作标识冲突。');return old.result;}
   let result:unknown;
   if(command==='update'){
    result=(await client.query('SELECT to_jsonb(public.update_external_connection($1,$2,$3)) result',[metadata.connectionId,metadata.name,metadata.description])).rows[0].result;
   }else if(command==='revoke'){
    const v=await ownedConnectionVersion(client,metadata.versionId);if(!v)throw new ConfigurationError(404,'版本不可见。');
    await client.query('SELECT local_identity.lock_owned_connection($1)',[v.connection_id]);
    await client.query('SELECT public.revoke_external_connection_version($1)',[v.id]);result={revoked:true,versionId:v.id};
   }else{
    const c=(await client.query('SELECT current_version_id FROM public.external_connections WHERE id=$1 AND created_by=$2',[metadata.connectionId,session.id])).rows[0];
    if(!c)throw new ConfigurationError(404,'连接不可见。');
    await client.query('SELECT local_identity.lock_owned_connection($1)',[metadata.connectionId]);
    const current=(await client.query('SELECT current_version_id FROM public.external_connections WHERE id=$1',[metadata.connectionId])).rows[0];
    const v=await ownedConnectionVersion(client,current.current_version_id);if(!v)throw new ConfigurationError(404,'版本不可见。');
    result=await verifyLocalConnection(client,this.store,this.probe,v);
   }
   await client.query('INSERT INTO local_identity.command_receipts(owner_id,idempotency_key,payload_hash,result) VALUES($1,$2,$3,$4)',[session.id,key,hash,result]);
   return result;
  });
 }
}
