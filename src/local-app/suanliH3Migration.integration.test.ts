// @vitest-environment node
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {expect,it} from 'vitest';
import {narrationFixture} from './workspaceNarration.fixture';
import {workspaceTestMedia} from './workspaceTestMedia.fixture';

it.skipIf(process.env.LOOP_WORKSPACE_ACCEPTANCE!=='1')('freezes Suanli text and keyframes through the shared single/batch SQL queue',async()=>{
 const f=await narrationFixture(undefined,undefined,'suanli',false,['db/current/235-suanli-h3-video.sql','db/current/238-suanli-h3-production-settings.sql']);
 try{
  await f.authorize();
  const w=f.made,settings={width:768,height:1344,seed:42};
  const imported=await f.request('importMaterial',{materialType:'image',sourceKind:'file',sourcePath:'first-frame.png',mimeType:'image/png',contentBase64:(await readFile(workspaceTestMedia('still-striped.png'))).toString('base64'),isMainScript:false,materialPurpose:'visual_reference'});
  expect(imported.status).toBe(200);
  const {rows:[image]}=await f.c.query('SELECT id,storage_path,sha256,file_size FROM public.production_material_revisions WHERE id=$1',[imported.body.id]);
  const auth='a'.repeat(64),context='b'.repeat(64);
  const variant=async(index:number,batch:boolean,mode:string|undefined,inputs:unknown[],seconds:number,firstFrameId?:string)=>{
   const clip=w.clips[index],id=randomUUID(),parent=randomUUID(),confirmation=randomUUID();
   const input={selectionVersion:1,selection:f.videoSelection,execution:{execution_path:'external',credential_ref:f.videoSelection.connectionVersionId,executor:f.videoSelection},actualPrompt:'场景',prompt:'场景',providerDurationSeconds:seconds,reservationCents:33,authorizationHash:auth,expectedRevision:w.revision,...(mode?{videoMode:mode,visualInputs:inputs,suanliSettings:settings}:{}),firstFrameId,...(batch?{batchId:parent}:{})};
   await f.c.query('BEGIN');
   try{
    if(batch)await f.c.query(`INSERT INTO local_identity.workspace_call_confirmations(id,owner_id,workspace_id,episode_id,script_revision_id,project_sha256,workspace_revision,command,payload,context_hash,authorization_hash,summary)
     SELECT $1,$2,id,$3,$4,project_sha256,revision,'confirmStoryboardBatch',$5,$6,$7,'{}' FROM local_identity.production_workspaces WHERE id=$8`,[parent,f.owner,f.episode,f.script,{request:{kind:'video'},frozenHashes:{[clip.shotId]:context}},context,'c'.repeat(64),w.id]);
    await f.c.query(`INSERT INTO local_identity.workspace_call_confirmations(id,owner_id,workspace_id,episode_id,script_revision_id,project_sha256,workspace_revision,command,payload,context_hash,authorization_hash,summary,consumed_at,consumed_transaction)
     SELECT $1,$2,id,$3,$4,project_sha256,revision,'requestWorkspaceVisualCandidate',$5,$6,$7,'{}',clock_timestamp(),txid_current() FROM local_identity.production_workspaces WHERE id=$8`,[confirmation,f.owner,f.episode,f.script,{targetItemId:clip.itemId,reservationCents:33,selection:f.videoSelection,...(batch?{batchId:parent}:{})},context,auth,w.id]);
    await f.c.query(`INSERT INTO local_identity.workspace_visual_candidates(id,workspace_id,episode_id,clip_id,shot_id,target_item_id,input_fingerprint,target_snapshot,request_snapshot)
     VALUES($1,$2,$3,$4,$5,$6,$7,'{}',$8)`,[id,w.id,f.episode,clip.id,clip.shotId,clip.itemId,context,input]);
    await f.c.query("SELECT set_config('loop.owner_id',$1,true),set_config('loop.workspace_call_confirmation',$2,true)",[f.owner,confirmation]);
    await f.c.query('SET SESSION AUTHORIZATION loop_app');
    const {rows:[{id:task}]}=await f.c.query(batch?'SELECT local_identity.queue_storyboard_batch_video($1) id':'SELECT local_identity.queue_workspace_visual($1) id',[id]);
    await f.c.query('SET SESSION AUTHORIZATION DEFAULT');
    const {rows:[row]}=await f.c.query('SELECT input_snapshot FROM public.tasks WHERE id=$1',[task]);
    const video=row.input_snapshot.media.video;
    expect(video.duration_seconds).toBe(seconds);
    if(mode)expect(video).toMatchObject({visual_mode:mode,visual_inputs:inputs,suanli_settings:settings});
    else {
     expect(video.first_frame.relativePath).toBe(image.storage_path);
     expect(video).not.toHaveProperty('suanli_settings');
    }
    expect(row.input_snapshot.input_artifacts).toHaveLength(mode?inputs.length:1);
    expect(row.input_snapshot.shot.inputBasis).toHaveLength(mode?inputs.length:1);
    if(batch)expect((await f.c.query('SELECT request_state FROM public.paid_generation_reservations WHERE task_id=$1',[task])).rows).toEqual([{request_state:'queued'}]);
   }finally{await f.c.query('ROLLBACK');}
  };
  const first={artifactType:'wan_first_frame',relativePath:image.storage_path,sha256:image.sha256,fileSize:Number(image.file_size),materialRevisionId:image.id,role:'firstFrame'};
  const last={...first,artifactType:'video_visual_input',role:'lastFrame'};
  await variant(0,false,undefined,[],5,image.id);
  await variant(0,false,'text',[],4);
  await variant(1,true,'keyframes',[first,last],15,image.id);
  await variant(0,true,'text',[],15);
  await variant(1,false,'last-frame',[last],5);
  await variant(0,false,'references',[{...last,role:'referenceAudios'}],8);
  await expect(variant(0,false,'text',[],3)).rejects.toThrow('Duration outside model range');
  await expect(variant(0,false,'text',[first],4)).rejects.toThrow('Invalid Suanli mode inputs');
 }finally{await f.close();}
},60_000);
