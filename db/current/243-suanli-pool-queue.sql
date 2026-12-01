-- The Owner can discover eligibility without seeing a member, endpoint, or keychain reference.
-- Health and available capacity are intentionally checked only at dispatch.
CREATE FUNCTION local_identity.suanli_pool_configured() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $$
 SELECT EXISTS (
  SELECT 1
  FROM local_identity.suanli_pool_members m
  JOIN public.external_connections c ON c.id=m.connection_id AND c.created_by=local_identity.owner_id()
  JOIN public.external_connection_versions v ON v.id=c.current_version_id AND v.connection_id=c.id
  JOIN local_identity.connection_bindings b ON b.version_id=v.id AND b.owner_id=c.created_by AND b.store_mode='keychain'
  JOIN local_identity.connection_qualifications q ON q.version_id=v.id AND q.owner_id=c.created_by AND q.qualified
  LEFT JOIN local_identity.connection_model_settings ms ON ms.connection_id=c.id
  WHERE m.enabled AND v.provider='suanli' AND v.adapter='suanli_h3_video' AND v.revoked_at IS NULL
   AND b.secret_ref IS NOT NULL AND v.endpoint ~ '^https://deployment-[a-z0-9-]{3,70}-8765[.]550w[.]link$'
   AND (ms.connection_id IS NULL OR 'MiniMax-H3-Turbo'=ANY(ms.enabled_models))
   AND EXISTS (SELECT 1 FROM local_identity.connection_probe_evidence p
    WHERE p.version_id=v.id AND p.owner_id=c.created_by AND p.mode='live' AND p.outcome='verified')
 )
$$;
REVOKE ALL ON FUNCTION local_identity.suanli_pool_configured() FROM PUBLIC,loop_anonymous,loop_app,loop_worker;
GRANT EXECUTE ON FUNCTION local_identity.suanli_pool_configured() TO loop_owner;

CREATE FUNCTION local_identity.assert_workspace_suanli_pool_request(v local_identity.workspace_visual_candidates) RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $$
DECLARE s jsonb:=v.request_snapshot; cfg jsonb:=s->'execution'; sel jsonb:=s->'selection';
BEGIN
 IF s->>'selectionVersion' IS DISTINCT FROM '1'
  OR sel IS DISTINCT FROM '{"routing":"suanli-pool","capability":"video","provider":"suanli","adapter":"suanli_h3_video","model":"MiniMax-H3-Turbo"}'::jsonb
  OR cfg->>'execution_path' IS DISTINCT FROM 'external' OR cfg->'credential_ref' IS DISTINCT FROM 'null'::jsonb
  OR cfg#>>'{executor,provider}' IS DISTINCT FROM 'suanli' OR cfg#>>'{executor,adapter}' IS DISTINCT FROM 'suanli_h3_video'
  OR cfg#>>'{executor,model}' IS DISTINCT FROM 'MiniMax-H3-Turbo'
  OR s#>'{costBasis,reservationCents}' IS DISTINCT FROM s->'reservationCents'
  OR s#>'{costBasis,providerDurationSeconds}' IS DISTINCT FROM s->'providerDurationSeconds'
  OR s#>>'{costBasis,model}' IS DISTINCT FROM 'MiniMax-H3-Turbo'
 THEN RAISE EXCEPTION 'Explicit Suanli H3 Turbo pool selection required' USING ERRCODE='22023'; END IF;
 IF NOT EXISTS (
  SELECT 1 FROM local_identity.workspace_call_confirmations c
  WHERE c.id::text=current_setting('loop.workspace_call_confirmation',true)
   AND c.authorization_hash=local_identity.current_workspace_call_hash(v.workspace_id)
   AND c.authorization_hash=s->>'authorizationHash' AND c.episode_id=v.episode_id
   AND c.payload->'selection'=sel AND c.payload->'reservationCents'=s->'reservationCents'
   AND btrim(c.payload->>'prompt')=s->>'prompt'
   AND coalesce(c.payload->>'videoMode','first-frame')=coalesce(s->>'videoMode','first-frame')
   AND (c.payload->'suanliSettings') IS NOT DISTINCT FROM s->'suanliSettings'
   AND (c.payload->'promptReferences') IS NOT DISTINCT FROM s->'promptReferences'
   AND (c.payload->>'firstFrameFit') IS NOT DISTINCT FROM s#>>'{firstFrameComposition,fit}'
   AND (c.payload->'visualInputs') IS NOT DISTINCT FROM (
    SELECT coalesce(jsonb_agg(i - ARRAY['artifactType','relativePath','sha256','fileSize','mimeType','name'] ORDER BY ord),'[]'::jsonb)
    FROM jsonb_array_elements(coalesce(s->'visualInputs','[]'::jsonb)) WITH ORDINALITY AS input(i,ord)
    HAVING s ? 'visualInputs')
   AND (c.command='requestWorkspaceVisualCandidate' AND s->>'origin'='candidate' AND c.payload->>'targetItemId'=v.target_item_id
      AND (c.payload->'firstFrameMaterialRevisionId') IS NOT DISTINCT FROM
        CASE WHEN s ? 'visualInputs' THEN NULL ELSE s->'firstFrameId' END
    OR c.command='generateWorkspaceImage' AND s->>'origin'='first-fill' AND c.payload->>'clipId'=v.clip_id::text
      AND c.payload->'materialRevisionId'=s->'firstFrameId')
 ) THEN RAISE EXCEPTION 'Current Suanli pool call confirmation required' USING ERRCODE='42501'; END IF;
 IF NOT local_identity.suanli_pool_configured() THEN
  RAISE EXCEPTION 'No configured Suanli H3 Turbo pool member for this Owner' USING ERRCODE='P0242';
 END IF;
END $$;
REVOKE ALL ON FUNCTION local_identity.assert_workspace_suanli_pool_request(local_identity.workspace_visual_candidates) FROM PUBLIC,loop_anonymous,loop_owner,loop_app,loop_worker;

-- Extend the existing sealers/ledger in-place, retaining validation and behavior on the manual paths.
DO $migration$
DECLARE
 queue_fn constant regprocedure:='local_identity.queue_workspace_visual(uuid)'::regprocedure;
 seal_fn constant regprocedure:='local_identity.request_workspace_official_visual(uuid,uuid,text,uuid,text,integer,uuid,integer)'::regprocedure;
 signatures regprocedure[]:=ARRAY[
  queue_fn,seal_fn,seal_fn,seal_fn,queue_fn,
  'local_identity.queue_storyboard_batch_video(uuid)'::regprocedure,
  'local_identity.reserve_wan_generation(uuid,integer,uuid)'::regprocedure
 ];
 before_patches text[]:=ARRAY[
  $part$IF v.request_snapshot->>'selectionVersion'='1' THEN
 cfg:=v.request_snapshot->'execution';$part$,
  $part$ref:=(cfg->>'credential_ref')::uuid;$part$,
  $part$then raise exception 'Current verified official video connection required'; end if;$part$,
  $part$,'review_stage','production_ready')));$part$,
  $part$RETURN tid;
END;$part$,
  $part$FROM public.tasks t JOIN public.episodes e ON e.id=t.episode_id WHERE t.id=tid;$part$,
  $part$AND EXISTS(SELECT 1 FROM local_identity.workspace_visual_candidates v WHERE v.task_id=t.id AND v.request_snapshot ? 'batchId')$part$
 ];
 after_patches text[]:=ARRAY[
  $part$IF (v.request_snapshot->'selection') ? 'routing' THEN
  PERFORM local_identity.assert_workspace_suanli_pool_request(v);
 ELSIF v.request_snapshot->>'selectionVersion'='1' THEN
 cfg:=v.request_snapshot->'execution';$part$,
  $part$if exists(select 1 from local_identity.workspace_visual_candidates v where v.id=p_request_id and (v.request_snapshot->'selection') ? 'routing') then
  perform local_identity.assert_workspace_suanli_pool_request((select v from local_identity.workspace_visual_candidates v where v.id=p_request_id));
 else
  ref:=(cfg->>'credential_ref')::uuid;$part$,
  $part$then raise exception 'Current verified official video connection required'; end if;
 end if;$part$,
  $part$,'review_stage','production_ready')) ||
  CASE WHEN ref IS NULL THEN '{"suanli_routing":"pool-v1"}'::jsonb ELSE '{}'::jsonb END);$part$,
  $part$IF EXISTS (SELECT 1 FROM public.tasks WHERE id=tid AND input_snapshot->>'suanli_routing'='pool-v1') THEN
  INSERT INTO public.paid_generation_reservations(task_id,account_id,kind,reserved_cents,request_state)
  SELECT t.id,e.account_id,'video',t.budget_limit_cents,'queued'
   FROM public.tasks t JOIN public.episodes e ON e.id=t.episode_id WHERE t.id=tid;
 END IF;
 RETURN tid;
END;$part$,
  $part$FROM public.tasks t JOIN public.episodes e ON e.id=t.episode_id WHERE t.id=tid AND t.input_snapshot->>'suanli_routing' IS DISTINCT FROM 'pool-v1';$part$,
  $part$AND EXISTS(SELECT 1 FROM local_identity.workspace_visual_candidates v WHERE v.task_id=t.id AND (v.request_snapshot ? 'batchId'
    OR (v.request_snapshot#>>'{selection,routing}'='suanli-pool' AND t.input_snapshot->>'suanli_routing'='pool-v1'
     AND t.input_snapshot#>>'{suanli_dispatch,version_id}'=t.input_snapshot->>'credential_ref')))$part$
 ];
 definition text; anchor text; definitions jsonb:='{}'::jsonb; signature text;
 -- An installed local recovery overlay extends the same predicate. Keep its approved
 -- successor path intact when applying this migration to that release.
 recovery_anchor constant text:=$part$AND EXISTS(SELECT 1 FROM local_identity.workspace_visual_candidates v WHERE v.task_id=t.id AND (v.request_snapshot ? 'batchId' OR EXISTS(SELECT 1 FROM local_identity.workspace_video_recoveries x WHERE x.successor_task_id=t.id)))$part$;
BEGIN
 FOR i IN 1..array_length(before_patches,1) LOOP
  signature:=signatures[i]::text;
  definition:=coalesce(definitions->>signature,pg_get_functiondef(signatures[i]));
  anchor:=before_patches[i];
  IF i=7 AND position(recovery_anchor IN definition)>0 THEN
   anchor:=recovery_anchor;
   after_patches[i]:=replace(after_patches[i],$part$v.request_snapshot ? 'batchId'$part$,
    $part$v.request_snapshot ? 'batchId' OR EXISTS(SELECT 1 FROM local_identity.workspace_video_recoveries x WHERE x.successor_task_id=t.id)$part$);
  END IF;
  IF length(definition)-length(replace(definition,anchor,''))<>length(anchor) THEN
   RAISE EXCEPTION 'Suanli pool queue migration anchor % changed',i;
  END IF;
  definitions:=jsonb_set(definitions,ARRAY[signature],to_jsonb(replace(definition,anchor,after_patches[i])));
 END LOOP;
 FOR definition IN SELECT value FROM jsonb_each_text(definitions) LOOP
  EXECUTE definition;
 END LOOP;
END $migration$;
