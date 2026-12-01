-- Apply only to the upstream-owned schema. Packages with a separately installed
-- Harness recovery overlay need an explicit, audited ledger reconciliation.
DO $migration$
BEGIN
 IF to_regclass('local_identity.workspace_video_recoveries') IS NOT NULL
    OR to_regclass('local_identity.workspace_cut_frame_bindings') IS NOT NULL THEN
  RAISE EXCEPTION 'Harness video recovery overlay already installed; reconcile overlay and migration ledger before upgrading';
 END IF;
END $migration$;

-- Additive workspace schema. Does not change the workspace project digest.
CREATE TABLE IF NOT EXISTS local_identity.workspace_cut_frame_bindings (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES local_identity.production_workspaces(id) ON DELETE CASCADE,
  target_shot_id text NOT NULL,
  material_revision_id uuid NOT NULL REFERENCES public.production_material_revisions(id) ON DELETE CASCADE,
  basis jsonb NOT NULL,
  fingerprint text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
  UNIQUE (workspace_id,target_shot_id)
);
ALTER TABLE local_identity.workspace_cut_frame_bindings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS workspace_cut_frame_owner ON local_identity.workspace_cut_frame_bindings;
CREATE POLICY workspace_cut_frame_owner ON local_identity.workspace_cut_frame_bindings TO loop_app
  USING (EXISTS (SELECT 1 FROM local_identity.production_workspaces w WHERE w.id=workspace_id))
  WITH CHECK (EXISTS (SELECT 1 FROM local_identity.production_workspaces w JOIN public.production_material_revisions m ON m.episode_id=w.episode_id WHERE w.id=workspace_id AND m.id=material_revision_id AND m.material_type='image'));
GRANT SELECT,INSERT,UPDATE ON local_identity.workspace_cut_frame_bindings TO loop_app;

-- An explicit Owner approval permits exactly one fresh task for a quiescent,
-- ambiguous predecessor. The predecessor and its cost reservation remain intact.
ALTER TABLE local_identity.workspace_call_confirmations
 DROP CONSTRAINT workspace_call_confirmations_command_check,
 ADD CONSTRAINT workspace_call_confirmations_command_check CHECK(command IN ('requestWorkspaceImageCandidates','requestWorkspaceVisualCandidate','generateWorkspaceImage','generateWorkspaceNarration','prepareWorkspaceAudio','confirmStoryboardBatch','recoverWorkspaceVideo'));

CREATE TABLE IF NOT EXISTS local_identity.workspace_video_recoveries (
 prior_task_id uuid PRIMARY KEY REFERENCES public.tasks(id) ON DELETE CASCADE,
 successor_task_id uuid UNIQUE NOT NULL REFERENCES public.tasks(id) ON DELETE CASCADE,
 confirmation_id uuid UNIQUE NOT NULL,
 resolution text NOT NULL CHECK(resolution IN ('verified_not_accepted','unconfirmed')),
 CHECK(prior_task_id<>successor_task_id)
);
REVOKE ALL ON local_identity.workspace_video_recoveries FROM PUBLIC,loop_app,loop_owner,loop_worker,loop_anonymous;

CREATE OR REPLACE FUNCTION local_identity.workspace_video_recovery_ancestors(p_task uuid) RETURNS SETOF uuid
 LANGUAGE sql STABLE SET search_path TO '' AS $$
 WITH RECURSIVE ancestors(id) AS (
  SELECT r.prior_task_id FROM local_identity.workspace_video_recoveries r WHERE r.successor_task_id=p_task
  UNION
  SELECT r.prior_task_id FROM local_identity.workspace_video_recoveries r JOIN ancestors a ON a.id=r.successor_task_id
 ) SELECT id FROM ancestors
 $$;
REVOKE ALL ON FUNCTION local_identity.workspace_video_recovery_ancestors(uuid) FROM PUBLIC;

-- A missing provider ID by itself is not evidence of no delivery. Only a
-- stopped ambiguous submit can be explicitly recovered, never a known result.
CREATE OR REPLACE FUNCTION local_identity.workspace_video_ambiguous(p_task uuid) RETURNS boolean
 LANGUAGE sql STABLE SET search_path TO '' AS $$
 SELECT EXISTS(
  SELECT 1 FROM public.tasks t JOIN public.paid_generation_reservations r ON r.task_id=t.id
  LEFT JOIN local_identity.workspace_visual_submissions s ON s.task_id=t.id
  WHERE t.id=p_task AND t.status IN ('failed','blocked') AND t.invalidated_at IS NULL
   AND t.task_type IN ('generate_shot_video','generate_a_roll','generate_b_roll')
   AND r.kind='video' AND r.request_state='submitting' AND r.provider_task_id IS NULL
   AND coalesce(s.outcome,'started') IN ('started','received')
   AND coalesce((SELECT f.phase FROM local_identity.provider_dispatch_facts f WHERE f.task_id=t.id ORDER BY f.attempt DESC LIMIT 1),'dispatching') NOT IN ('preparing','reserved','rejected')
   AND coalesce(t.last_result#>>'{blockers,0,code}','') NOT IN ('VIDEO_REQUEST_NOT_SENT','PROVIDER_REQUEST_NOT_SENT')
   AND NOT EXISTS(SELECT 1 FROM local_identity.native_output_publications h WHERE h.task_id=t.id)
 )
 $$;
REVOKE ALL ON FUNCTION local_identity.workspace_video_ambiguous(uuid) FROM PUBLIC;

-- A retained ID may still have an unknown outcome after polling, or a known
-- terminal failure. Recovery never replaces a saved receipt or a durable output.
CREATE OR REPLACE FUNCTION local_identity.workspace_video_resendable(p_task uuid) RETURNS boolean
 LANGUAGE sql STABLE SET search_path TO '' AS $$
 SELECT (local_identity.workspace_video_ambiguous(p_task) OR EXISTS(
  SELECT 1 FROM public.tasks t JOIN public.paid_generation_reservations r ON r.task_id=t.id
  JOIN local_identity.workspace_visual_submissions s ON s.task_id=t.id
  WHERE t.id=p_task AND t.status IN ('failed','blocked') AND t.invalidated_at IS NULL
   AND t.task_type IN ('generate_shot_video','generate_a_roll','generate_b_roll')
   AND r.kind='video' AND r.request_state IN ('submitting','submitted') AND r.provider_task_id IS NOT NULL
   AND (s.outcome IN ('started','received') OR local_identity.workspace_video_terminal_failure(t.id))
   AND NOT EXISTS(SELECT 1 FROM local_identity.native_output_publications h WHERE h.task_id=t.id)
 )) AND NOT EXISTS(SELECT 1 FROM local_identity.workspace_visual_candidates v WHERE v.task_id=p_task
  AND (v.material_revision_id IS NOT NULL OR v.source_artifact_id IS NOT NULL OR v.dismissed_at IS NOT NULL))
 $$;
REVOKE ALL ON FUNCTION local_identity.workspace_video_resendable(uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION local_identity.workspace_visual_target_busy(p_candidate uuid,p_exempt uuid[],p_queue boolean) RETURNS boolean
 LANGUAGE sql STABLE SET search_path TO '' AS $$
 SELECT EXISTS(
  SELECT 1 FROM local_identity.workspace_visual_candidates v
  JOIN local_identity.workspace_visual_candidates other ON other.workspace_id=v.workspace_id AND other.target_item_id=v.target_item_id AND other.id<>v.id
  JOIN public.tasks t ON t.id=other.task_id
  LEFT JOIN local_identity.workspace_visual_submissions s ON s.task_id=t.id
  WHERE v.id=p_candidate
   AND t.task_type IN ('generate_shot_video','search_shot_video','preview_shot_video','generate_a_roll','generate_b_roll')
   AND (
    t.status='running'
    OR (t.status='ready' AND (t.invalidated_at IS NULL OR EXISTS(SELECT 1 FROM public.paid_generation_reservations r WHERE r.task_id=t.id AND r.request_state<>'queued') OR EXISTS(SELECT 1 FROM local_identity.native_output_publications h WHERE h.task_id=t.id)))
    OR (NOT t.id=ANY(p_exempt)
     AND (t.status<>'completed' AND (s.outcome IN ('started','received') OR local_identity.workspace_video_ambiguous(t.id)) OR (p_queue AND local_identity.workspace_video_terminal_failure(t.id)))
     AND NOT ((v.request_snapshot ? 'batchRetryOfTaskId' OR EXISTS(
      SELECT 1 FROM local_identity.workspace_visual_candidates child WHERE child.workspace_id=v.workspace_id AND child.target_item_id=v.target_item_id
       AND child.task_id IS NOT NULL AND child.request_snapshot->>'batchRetryOfTaskId'=t.id::text
     )) AND local_identity.workspace_video_terminal_failure(t.id)))
   )
 )
 $$;
REVOKE ALL ON FUNCTION local_identity.workspace_visual_target_busy(uuid,uuid[],boolean) FROM PUBLIC;

CREATE OR REPLACE FUNCTION local_identity.queue_workspace_visual(p_id uuid) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE v local_identity.workspace_visual_candidates;w local_identity.production_workspaces;tid uuid;aid uuid;cfg jsonb; approval uuid; prior local_identity.workspace_visual_candidates; resolution text; exempt uuid[]:='{}';
BEGIN
SELECT * INTO v FROM local_identity.workspace_visual_candidates WHERE id=p_id FOR UPDATE;
 IF NOT FOUND OR NOT local_identity.lock_owned_input_episode(v.episode_id) THEN RAISE EXCEPTION 'Owned video request required' USING ERRCODE='42501';END IF;
 IF v.task_id IS NOT NULL THEN RETURN v.task_id;END IF;
 IF v.request_snapshot->>'authorizationHash' IS DISTINCT FROM local_identity.current_workspace_call_hash(v.workspace_id) OR local_identity.current_workspace_call_hash(v.workspace_id) IS NULL THEN RAISE EXCEPTION 'Current call confirmation required' USING ERRCODE='42501';END IF;
 IF v.request_snapshot->>'selectionVersion'='1' THEN
 cfg:=v.request_snapshot->'execution';
 IF v.request_snapshot#>>'{selection,capability}'<>'video' OR cfg->>'credential_ref' IS DISTINCT FROM v.request_snapshot#>>'{selection,connectionVersionId}' OR NOT EXISTS(SELECT 1 FROM public.external_connection_versions cv JOIN public.external_connections cn ON cn.id=cv.connection_id AND cn.created_by=local_identity.owner_id() AND cn.current_version_id=cv.id JOIN local_identity.connection_bindings cb ON cb.version_id=cv.id AND cb.owner_id=cn.created_by AND cb.store_mode='keychain' JOIN local_identity.connection_qualifications cq ON cq.version_id=cv.id AND cq.owner_id=cn.created_by AND cq.qualified WHERE cv.id::text=cfg->>'credential_ref' AND cv.provider=cfg#>>'{executor,provider}' AND cv.adapter=cfg#>>'{executor,adapter}' AND cv.revoked_at IS NULL AND EXISTS(SELECT 1 FROM local_identity.connection_probe_evidence p WHERE p.version_id=cv.id AND p.owner_id=cn.created_by AND p.mode='live' AND p.outcome='verified')) THEN RAISE EXCEPTION 'Validated owned video connection required';END IF;
 SELECT account_id INTO aid FROM public.episodes WHERE id=v.episode_id;
 END IF;
 SELECT * INTO v FROM local_identity.workspace_visual_candidates WHERE id=p_id;
 IF NOT FOUND OR NOT local_identity.lock_owned_input_episode(v.episode_id) THEN RAISE EXCEPTION 'Owned visual request required' USING ERRCODE='42501'; END IF;
 w:=local_identity.lock_current_production_workspace(v.workspace_id);
 PERFORM pg_advisory_xact_lock(hashtextextended(v.workspace_id::text||v.target_item_id,0));
 IF v.task_id IS NOT NULL THEN RETURN v.task_id; END IF;
 IF v.request_snapshot ? 'recovery' THEN
  resolution:=v.request_snapshot#>>'{recovery,resolution}';
  IF jsonb_typeof(v.request_snapshot->'recovery') IS DISTINCT FROM 'object'
   OR resolution IS NULL OR resolution NOT IN ('verified_not_accepted','unconfirmed')
   OR v.request_snapshot->'recovery' IS DISTINCT FROM jsonb_build_object('priorTaskId',v.request_snapshot#>>'{recovery,priorTaskId}','resolution',resolution)
   OR coalesce(v.request_snapshot#>>'{recovery,priorTaskId}','') !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
   OR v.request_snapshot ?| ARRAY['batchId','batchRetryOfTaskId']
   OR v.request_snapshot->>'selectionVersion' IS DISTINCT FROM '1'
   OR v.request_snapshot->>'kind' IS DISTINCT FROM 'video' THEN
   RAISE EXCEPTION 'Invalid video recovery snapshot' USING ERRCODE='22023';
  END IF;
  SELECT * INTO prior FROM local_identity.workspace_visual_candidates x
   WHERE x.task_id=(v.request_snapshot#>>'{recovery,priorTaskId}')::uuid AND x.workspace_id=v.workspace_id
    AND x.episode_id=v.episode_id AND x.target_item_id=v.target_item_id AND x.clip_id=v.clip_id AND x.shot_id=v.shot_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Exact prior video request required' USING ERRCODE='55000'; END IF;
  PERFORM 1 FROM public.tasks WHERE id=prior.task_id FOR UPDATE;
  SELECT c.id INTO approval FROM local_identity.workspace_call_confirmations c
   WHERE c.id::text=current_setting('loop.workspace_call_confirmation',true) AND c.owner_id=local_identity.owner_id()
    AND c.workspace_id=w.id AND c.episode_id=w.episode_id AND c.script_revision_id=w.script_revision_id
    AND c.workspace_revision=w.revision AND c.project_sha256=w.project_sha256
    AND c.command='recoverWorkspaceVideo' AND c.authorization_hash=v.request_snapshot->>'authorizationHash'
    AND c.consumed_at IS NOT NULL AND c.consumed_transaction=txid_current() AND c.expires_at>clock_timestamp()
    AND c.payload @> jsonb_build_object('episodeId',w.episode_id,'workspaceId',w.id,'expectedRevision',w.revision,
      'candidateId',prior.id,'resolution',resolution,'reservationCents',v.request_snapshot->'reservationCents');
  IF NOT FOUND THEN RAISE EXCEPTION 'Fresh prior-specific Owner video recovery approval required' USING ERRCODE='42501'; END IF;
  IF NOT local_identity.workspace_video_resendable(prior.task_id)
   OR EXISTS(SELECT 1 FROM local_identity.workspace_video_recoveries r WHERE r.prior_task_id=prior.task_id OR r.confirmation_id=approval)
   OR NOT EXISTS(SELECT 1 FROM public.paid_generation_reservations r WHERE r.task_id=prior.task_id AND to_jsonb(r.reserved_cents)=v.request_snapshot->'reservationCents')
   OR EXISTS(SELECT 1 FROM unnest(ARRAY['kind','selection','actualPrompt','prompt','promptReferences','firstFrameId','firstFrameSha256','firstFrameComposition','videoMode','visualInputs','referenceRatio','providerDurationSeconds','videoSettings','videoResolution','suanliSettings','cutFrameBinding','mainVoice']) k WHERE v.request_snapshot->k IS DISTINCT FROM prior.request_snapshot->k)
   OR v.request_snapshot#>'{execution,credential_ref}' IS DISTINCT FROM prior.request_snapshot#>'{execution,credential_ref}'
   OR v.request_snapshot#>'{execution,executor}' IS DISTINCT FROM prior.request_snapshot#>'{execution,executor}' THEN
   RAISE EXCEPTION 'Previous video changed, is settled, or already has a recovery successor' USING ERRCODE='55000';
  END IF;
  exempt:=array_prepend(prior.task_id,ARRAY(SELECT local_identity.workspace_video_recovery_ancestors(prior.task_id)));
 ELSIF EXISTS(SELECT 1 FROM local_identity.workspace_call_confirmations c
  WHERE c.id::text=current_setting('loop.workspace_call_confirmation',true) AND c.command='recoverWorkspaceVideo') THEN
  RAISE EXCEPTION 'Recovery approval requires exact lineage' USING ERRCODE='42501';
 END IF;
 IF local_identity.workspace_visual_target_busy(v.id,exempt,true) THEN
  RAISE EXCEPTION 'Previous visual submission pending or unknown; reconcile or resume its saved Provider ID' USING ERRCODE='55000';
 END IF;
 UPDATE local_identity.input_episodes SET media_enabled=true WHERE episode_id=v.episode_id;
 IF v.request_snapshot#>>'{execution,executor,provider}'='bailian' THEN
 tid:=local_identity.request_workspace_wan_visual(v.episode_id,w.preparation_revision_id,v.shot_id,(v.request_snapshot->>'firstFrameId')::uuid,v.request_snapshot->>'prompt',(v.request_snapshot->>'providerDurationSeconds')::integer,v.id);
 ELSE
 tid:=local_identity.request_workspace_official_visual(v.episode_id,w.preparation_revision_id,v.shot_id,(v.request_snapshot->>'firstFrameId')::uuid,v.request_snapshot->>'prompt',(v.request_snapshot->>'providerDurationSeconds')::integer,v.id,(v.request_snapshot->>'reservationCents')::integer);
 END IF;
 UPDATE local_identity.workspace_visual_candidates SET task_id=tid WHERE id=v.id AND task_id IS NULL;
 IF v.request_snapshot ? 'videoSettings' OR v.request_snapshot ? 'firstFrameComposition' THEN
 UPDATE public.tasks SET input_snapshot=jsonb_set(input_snapshot,'{media,wan_video}',input_snapshot#>'{media,wan_video}'||jsonb_build_object('settings',v.request_snapshot->'videoSettings','composition',v.request_snapshot->'firstFrameComposition')) WHERE id=tid AND status='ready';
 END IF;

 IF v.request_snapshot->>'selectionVersion'='1' THEN
 UPDATE public.tasks SET input_snapshot=input_snapshot||jsonb_build_object('production_selection',v.request_snapshot->'selection','production_context',v.request_snapshot->'context','workspace_target',v.request_snapshot->'target','cost_basis',v.request_snapshot->'costBasis','configuration_hash',v.input_fingerprint),budget_limit_cents=(v.request_snapshot->>'reservationCents')::integer WHERE id=tid;
 UPDATE public.tasks SET input_snapshot=jsonb_set(jsonb_set(input_snapshot,'{media,wan_video,prompt}',v.request_snapshot->'actualPrompt'),'{budget,limit_cents}',v.request_snapshot->'reservationCents') WHERE id=tid;
 END IF;
 UPDATE public.tasks SET input_snapshot=local_identity.shot_video_snapshot(input_snapshot)
 WHERE id=tid AND task_type IN ('generate_shot_video','search_shot_video','preview_shot_video') AND status='ready';
  IF approval IS NOT NULL THEN
   INSERT INTO local_identity.workspace_video_recoveries(prior_task_id,successor_task_id,confirmation_id,resolution)
    VALUES(prior.task_id,tid,approval,resolution);
   INSERT INTO public.paid_generation_reservations(task_id,account_id,kind,reserved_cents,request_state)
    VALUES(tid,aid,'video',(v.request_snapshot->>'reservationCents')::integer,'queued');
  END IF;
  RETURN tid;
END;
$$;

-- This helper is enforced in the common paid reserve entry point, including
-- callers of reserve_wan_generation as well as the workspace Worker wrapper.
CREATE OR REPLACE FUNCTION local_identity.assert_workspace_video_dispatch(p_task uuid) RETURNS void
 LANGUAGE plpgsql SET search_path TO '' AS $$
DECLARE v local_identity.workspace_visual_candidates; w local_identity.production_workspaces;
 recovery local_identity.workspace_video_recoveries;
BEGIN
 SELECT * INTO v FROM local_identity.workspace_visual_candidates WHERE task_id=p_task;
 IF NOT FOUND THEN RETURN; END IF;
 SELECT * INTO w FROM local_identity.production_workspaces WHERE id=v.workspace_id FOR UPDATE;
 PERFORM pg_advisory_xact_lock(hashtextextended(v.workspace_id::text||v.target_item_id,0));
 -- Polling never authorizes a new paid POST and may use its frozen request.
 IF EXISTS(SELECT 1 FROM public.paid_generation_reservations WHERE task_id=p_task AND provider_task_id IS NOT NULL) THEN RETURN; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.episodes e JOIN local_identity.production_preparation_revisions p ON p.id=w.preparation_revision_id AND p.episode_id=e.id AND p.script_revision_id=w.script_revision_id JOIN local_identity.workspace_production_authorizations a ON a.episode_id=e.id WHERE e.id=v.episode_id AND e.main_script_revision_id=w.script_revision_id AND local_identity.preparation_source_current(p.id) AND local_identity.workspace_task_preparation_current(p_task,w.id) AND e.archived_at IS NULL AND e.stage<>'production_completed' AND a.enabled AND a.authorized_at IS NOT NULL AND a.authorization_hash=v.request_snapshot->>'authorizationHash' AND a.script_revision_id=w.script_revision_id) THEN
  RAISE EXCEPTION 'Visual input or production authorization changed' USING ERRCODE='55000';
 END IF;
 SELECT * INTO recovery FROM local_identity.workspace_video_recoveries r WHERE r.successor_task_id=p_task;
 IF v.request_snapshot ? 'recovery' AND (recovery.prior_task_id IS NULL OR v.request_snapshot->'recovery' IS DISTINCT FROM
  jsonb_build_object('priorTaskId',recovery.prior_task_id,'resolution',recovery.resolution)) THEN
  RAISE EXCEPTION 'Video recovery lacks approved lineage' USING ERRCODE='55000';
 END IF;
 IF recovery.prior_task_id IS NOT NULL AND NOT local_identity.workspace_video_resendable(recovery.prior_task_id) THEN
  RAISE EXCEPTION 'The prior video is no longer unresolved' USING ERRCODE='55000';
 END IF;
 IF local_identity.workspace_visual_target_busy(v.id,ARRAY(SELECT local_identity.workspace_video_recovery_ancestors(p_task)),false) THEN
  RAISE EXCEPTION 'Previous visual submission outcome unknown' USING ERRCODE='55000';
 END IF;
END $$;
REVOKE ALL ON FUNCTION local_identity.assert_workspace_video_dispatch(uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION local_identity.reserve_wan_generation(p_task_id uuid, p_attempt integer, p_lease_token uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare t public.tasks; aid uuid; r public.paid_generation_reservations; amount integer; k text;
begin
  IF local_identity.actor_role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'Worker required' USING ERRCODE='42501'; END IF;
  -- Match Owner workspace/advisory-before-task lock order.
  PERFORM local_identity.assert_workspace_video_dispatch(p_task_id);
  PERFORM local_identity.assert_current_worker_execution(p_task_id,p_attempt,p_lease_token);
 if local_identity.actor_role() is distinct from 'service_role' then raise exception 'Worker required' using errcode='42501'; end if;
 perform public.assert_worker_lease(p_task_id,p_attempt,p_lease_token);
 if not exists(select 1 from public.tasks managed where managed.id=p_task_id and managed.provider IN ('bailian','volcengine','minimax','kling','suanli') and local_identity.input_task_allowed(managed.episode_id,managed.task_type)) then raise exception 'Managed Wan task required' using errcode='42501'; end if;
 select * into t from public.tasks where id=p_task_id and status='running' and attempt=p_attempt+1 for update;
 if not found then raise exception 'Current running task attempt required'; end if;
 select account_id into aid from public.episodes where id=t.episode_id;
 select * into r from public.paid_generation_reservations where task_id=t.id FOR UPDATE;
 if found then
  if r.request_state='queued' AND r.kind='video' AND r.account_id=aid AND r.reserved_cents=t.budget_limit_cents
   AND EXISTS(SELECT 1 FROM local_identity.workspace_visual_candidates v WHERE v.task_id=t.id AND (v.request_snapshot ? 'batchId' OR EXISTS(SELECT 1 FROM local_identity.workspace_video_recoveries x WHERE x.successor_task_id=t.id))) THEN
   UPDATE public.paid_generation_reservations SET request_state='submitting' WHERE task_id=t.id AND request_state='queued' RETURNING * INTO r;
    IF FOUND THEN
     INSERT INTO local_identity.workspace_visual_submissions(task_id,outcome) VALUES(t.id,'started') ON CONFLICT DO NOTHING;
     RETURN to_jsonb(r)||jsonb_build_object('new',true);
    END IF;
  END IF;
  return to_jsonb(r)||jsonb_build_object('new',false);
 end if;
 if t.provider IN ('bailian','volcengine','minimax','kling','suanli') then
  k:='video'; amount:=CASE WHEN t.provider='bailian' AND t.input_snapshot#>>'{production_selection,provider}' IS DISTINCT FROM 'bailian' THEN (t.input_snapshot#>>'{media,wan_video,duration_seconds}')::integer*15 ELSE t.budget_limit_cents END;
  if amount is null or amount<1 or amount>100000 then raise exception 'Invalid frozen video duration'; end if;
 elsif t.provider in ('volcengine_tts') and t.task_type='generate_narration' then
  k:='narration'; amount:=greatest(1,char_length(t.input_snapshot#>>'{media,narration,text}'));
  -- Conservatively reserve 0.01 CNY per character, above the approved public
  -- standard-voice rate. This is a reservation, not a claim about actual billing.
 else raise exception 'Unsupported paid task'; end if;
 insert into public.paid_generation_reservations(task_id,account_id,kind,reserved_cents) values(t.id,aid,k,amount) returning * into r;
  IF k='video' AND EXISTS(SELECT 1 FROM local_identity.workspace_visual_candidates WHERE task_id=t.id) THEN
   INSERT INTO local_identity.workspace_visual_submissions(task_id,outcome) VALUES(t.id,'started') ON CONFLICT DO NOTHING;
  END IF;
  return to_jsonb(r)||jsonb_build_object('new',true);
end $$;

CREATE OR REPLACE FUNCTION local_identity.reserve_workspace_visual_generation(p_task uuid,p_attempt integer,p_lease uuid) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
DECLARE r jsonb;
BEGIN
 r:=local_identity.reserve_wan_generation(p_task,p_attempt,p_lease);
 PERFORM public.refresh_worker_task_lease(p_task,p_attempt,p_lease);
 RETURN r;
END $$;

CREATE OR REPLACE FUNCTION local_identity.workspace_video_recovery_active_successor(p_task uuid) RETURNS boolean
 LANGUAGE sql STABLE SET search_path TO '' AS $$
 WITH RECURSIVE successors(id) AS (
  SELECT r.successor_task_id FROM local_identity.workspace_video_recoveries r WHERE r.prior_task_id=p_task
  UNION
  SELECT r.successor_task_id FROM local_identity.workspace_video_recoveries r JOIN successors s ON s.id=r.prior_task_id
 ) SELECT EXISTS(SELECT 1 FROM successors s JOIN public.tasks t ON t.id=s.id WHERE t.status IN ('ready','running'))
 $$;
REVOKE ALL ON FUNCTION local_identity.workspace_video_recovery_active_successor(uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION local_identity.retry_workspace_visual(p_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE v local_identity.workspace_visual_candidates; t public.tasks; BEGIN
 SELECT * INTO v FROM local_identity.workspace_visual_candidates WHERE id=p_id FOR UPDATE;
 IF NOT FOUND OR NOT local_identity.lock_owned_input_episode(v.episode_id) THEN RAISE EXCEPTION 'Owned visual request required' USING ERRCODE='42501'; END IF;
 SELECT * INTO t FROM public.tasks WHERE id=v.task_id FOR UPDATE;
 IF NOT FOUND OR t.status NOT IN ('failed','blocked') OR t.invalidated_at IS NOT NULL OR local_identity.workspace_video_terminal_failure(t.id) OR NOT EXISTS(SELECT 1 FROM public.paid_generation_reservations r JOIN local_identity.workspace_visual_submissions s ON s.task_id=r.task_id WHERE r.task_id=t.id AND r.provider_task_id IS NOT NULL AND s.outcome<>'rejected') THEN RAISE EXCEPTION 'Only a saved Provider ID may resume; unknown submission cannot be repeated' USING ERRCODE='55000'; END IF;
 UPDATE public.tasks SET status='ready',max_attempts=attempt+1,claimed_at=null,completed_at=null WHERE id=t.id;
END $$;


-- The Owner supplies the ID, and the resumed Worker will only poll it on the
-- original frozen connection. This path never starts a new paid request.
CREATE OR REPLACE FUNCTION local_identity.attach_workspace_video_provider_task(p_id uuid,p_provider_task_id text) RETURNS void
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
DECLARE v local_identity.workspace_visual_candidates; t public.tasks;
BEGIN
 IF p_provider_task_id IS NULL OR char_length(p_provider_task_id) NOT BETWEEN 1 AND 128 OR p_provider_task_id !~ '^[a-zA-Z0-9_-]+$' THEN
  RAISE EXCEPTION 'Invalid supplier task ID' USING ERRCODE='22023';
 END IF;
 SELECT * INTO v FROM local_identity.workspace_visual_candidates WHERE id=p_id;
 IF NOT FOUND OR NOT local_identity.lock_owned_input_episode(v.episode_id) THEN
  RAISE EXCEPTION 'Owned video request required' USING ERRCODE='42501';
 END IF;
 PERFORM 1 FROM local_identity.production_workspaces WHERE id=v.workspace_id FOR UPDATE;
 PERFORM pg_advisory_xact_lock(hashtextextended(v.workspace_id::text||v.target_item_id,0));
 SELECT * INTO t FROM public.tasks WHERE id=v.task_id AND episode_id=v.episode_id FOR UPDATE;
 IF NOT FOUND OR (v.request_snapshot->'selection') ? 'routing' OR t.input_snapshot->>'suanli_routing'='pool-v1'
  OR NOT local_identity.workspace_video_ambiguous(t.id)
  OR local_identity.workspace_video_recovery_active_successor(t.id) THEN
  RAISE EXCEPTION 'Original video is not available for recovery or a successor is active' USING ERRCODE='55000';
 END IF;
 IF NOT EXISTS(
  SELECT 1 FROM public.external_connection_versions cv JOIN public.external_connections cn ON cn.id=cv.connection_id
  JOIN local_identity.connection_bindings b ON b.version_id=cv.id AND b.owner_id=cn.created_by AND b.store_mode='keychain'
  JOIN local_identity.connection_qualifications q ON q.version_id=cv.id AND q.owner_id=cn.created_by AND q.qualified
  WHERE cv.id::text=t.input_snapshot->>'credential_ref' AND cv.revoked_at IS NULL
   AND cv.id::text=v.request_snapshot#>>'{selection,connectionVersionId}' AND cv.provider=t.provider
   AND cv.adapter=t.input_snapshot#>>'{executor,adapter}' AND cn.created_by=local_identity.owner_id()
   AND EXISTS(SELECT 1 FROM local_identity.connection_probe_evidence p WHERE p.version_id=cv.id AND p.owner_id=cn.created_by AND p.mode='live' AND p.outcome='verified')
 ) THEN RAISE EXCEPTION 'Owned original frozen video connection required' USING ERRCODE='42501'; END IF;
 IF EXISTS(
  SELECT 1 FROM public.paid_generation_reservations r JOIN public.tasks other ON other.id=r.task_id
  WHERE other.id<>t.id AND r.kind='video' AND r.provider_task_id=p_provider_task_id AND other.provider=t.provider
   AND other.input_snapshot->>'credential_ref'=t.input_snapshot->>'credential_ref'
 ) THEN RAISE EXCEPTION 'Supplier task ID is already attached on this connection' USING ERRCODE='55000'; END IF;
 UPDATE public.paid_generation_reservations SET provider_task_id=p_provider_task_id,request_state='submitted'
  WHERE task_id=t.id AND kind='video' AND request_state='submitting' AND provider_task_id IS NULL;
 IF NOT FOUND THEN RAISE EXCEPTION 'Original reservation changed' USING ERRCODE='55000'; END IF;
 INSERT INTO local_identity.workspace_visual_submissions(task_id,outcome) VALUES(t.id,'received') ON CONFLICT DO NOTHING;
 UPDATE public.tasks SET status='ready',max_attempts=attempt+1,claimed_at=NULL,completed_at=NULL,available_at=clock_timestamp() WHERE id=t.id;
END $$;
REVOKE ALL ON FUNCTION local_identity.attach_workspace_video_provider_task(uuid,text) FROM PUBLIC,loop_app,loop_worker,loop_anonymous;
GRANT EXECUTE ON FUNCTION local_identity.attach_workspace_video_provider_task(uuid,text) TO loop_owner;
