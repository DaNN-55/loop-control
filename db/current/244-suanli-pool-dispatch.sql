-- Extend the existing fenced scheduler rather than running a second claimant.
-- The local worker supplies a fresh read-only health observation; membership,
-- owner, current version and slot capacity are still checked inside the claim.
DO $migration$
DECLARE
 signature constant regprocedure:='local_identity.claim_scheduled_worker_task(uuid,integer,boolean)'::regprocedure;
 definition text:=pg_get_functiondef(signature);
 anchor constant text:='    runtime := public.worker_runtime_constraints(candidate.input_snapshot, p_worker_capacity);';
 update_anchor constant text:='set input_snapshot = candidate.input_snapshot || jsonb_build_object(';
BEGIN
 IF length(definition)-length(replace(definition,anchor,''))<>length(anchor) OR
    length(definition)-length(replace(definition,update_anchor,''))<>length(update_anchor) THEN
   RAISE EXCEPTION 'Suanli scheduler migration anchors changed';
 END IF;
 definition:=replace(definition,anchor,$patch$    IF candidate.provider='suanli' AND candidate.input_snapshot->>'suanli_routing'='pool-v1'
       AND nullif(candidate.input_snapshot->>'credential_ref','') IS NULL THEN
      candidate.input_snapshot:=local_identity.assign_suanli_pool_candidate(candidate);
      IF candidate.input_snapshot IS NULL THEN CONTINUE; END IF;
    END IF;
$patch$||anchor);
 -- candidate carries the assigned credentials only for the selected row. It is
 -- persisted under the scheduler lock, before creating the worker task package.
 EXECUTE definition;
END $migration$;

CREATE FUNCTION local_identity.assign_suanli_pool_candidate(p_task public.tasks) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO '' AS $$
DECLARE winner record; observed jsonb; owner_text text;
BEGIN
 IF local_identity.actor_role() IS DISTINCT FROM 'service_role' THEN
   RAISE EXCEPTION 'Worker service role is required' USING ERRCODE='42501';
 END IF;
 IF p_task.provider<>'suanli' OR p_task.model<>'MiniMax-H3-Turbo' OR p_task.status<>'ready'
   OR p_task.attempt<>0 OR p_task.input_snapshot->>'suanli_routing' IS DISTINCT FROM 'pool-v1'
   OR p_task.input_snapshot->>'credential_ref' IS NOT NULL
   OR NOT EXISTS(SELECT 1 FROM public.paid_generation_reservations r
        WHERE r.task_id=p_task.id AND r.request_state='queued' AND r.provider_task_id IS NULL)
 THEN RETURN NULL; END IF;
 observed:=coalesce(nullif(current_setting('loop.suanli_pool_ready_versions',true),''),'[]')::jsonb;
 owner_text:=p_task.input_snapshot->>'requested_by';
 SELECT member.version_id, member.endpoint INTO winner
 FROM local_identity.suanli_pool_probe_candidates() member
 WHERE member.owner_id::text=owner_text AND observed ? member.version_id::text
 AND NOT EXISTS(
    SELECT 1 FROM local_identity.suanli_pool_probe_candidates() alias_member
    WHERE alias_member.endpoint=member.endpoint AND alias_member.version_id<>member.version_id)
 AND NOT local_identity.suanli_h3_endpoint_held(public.suanli_h3_endpoint_key(member.version_id::text),p_task.id)
 AND NOT EXISTS(
    SELECT 1 FROM public.tasks t WHERE t.provider='suanli' AND t.status='running'
      AND public.suanli_h3_endpoint_key(t.input_snapshot->>'credential_ref')=public.suanli_h3_endpoint_key(member.version_id::text))
 ORDER BY member.endpoint,member.version_id LIMIT 1;
 IF NOT FOUND THEN RETURN NULL; END IF;
 RETURN p_task.input_snapshot||jsonb_build_object('credential_ref',winner.version_id,
   'suanli_dispatch',jsonb_build_object('version_id',winner.version_id,'endpoint',winner.endpoint));
END $$;
REVOKE ALL ON FUNCTION local_identity.assign_suanli_pool_candidate(public.tasks) FROM PUBLIC,loop_anonymous,loop_owner,loop_app,loop_worker;

CREATE FUNCTION local_identity.suanli_pool_has_waiting_work() RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $$
BEGIN
 IF local_identity.actor_role() IS DISTINCT FROM 'service_role' THEN
   RAISE EXCEPTION 'Worker service role is required' USING ERRCODE='42501';
 END IF;
 RETURN EXISTS(SELECT 1 FROM public.tasks WHERE provider='suanli' AND status='ready'
   AND attempt=0 AND invalidated_at IS NULL AND available_at<=statement_timestamp()
   AND input_snapshot->>'suanli_routing'='pool-v1' AND input_snapshot->>'credential_ref' IS NULL);
END $$;
REVOKE ALL ON FUNCTION local_identity.suanli_pool_has_waiting_work() FROM PUBLIC,loop_anonymous,loop_owner,loop_app;
GRANT EXECUTE ON FUNCTION local_identity.suanli_pool_has_waiting_work() TO loop_worker;

CREATE FUNCTION public.claim_next_worker_task_with_suanli_pool(p_worker_capacity integer,p_ready_versions uuid[])
RETURNS TABLE(task_id uuid,task_type text,attempt integer,budget_limit_cents integer,max_attempts integer,provider text,model text,prompt_version text,episode_id uuid,account_id uuid,blueprint_version_id uuid,title text,allowed_asset_root text,input_snapshot jsonb,lease_token uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
BEGIN
 IF local_identity.actor_role() IS DISTINCT FROM 'service_role' THEN
   RAISE EXCEPTION 'Worker service role is required' USING ERRCODE='42501';
 END IF;
 IF cardinality(p_ready_versions)>64 THEN RAISE EXCEPTION 'Too many pool observations' USING ERRCODE='22023'; END IF;
 PERFORM set_config('loop.suanli_pool_ready_versions',coalesce(to_jsonb(p_ready_versions),'[]'::jsonb)::text,true);
 RETURN QUERY SELECT * FROM local_identity.claim_managed_worker_task(NULL,p_worker_capacity);
 PERFORM set_config('loop.suanli_pool_ready_versions','[]',true);
END $$;
REVOKE ALL ON FUNCTION public.claim_next_worker_task_with_suanli_pool(integer,uuid[]) FROM PUBLIC,loop_anonymous,loop_owner,loop_app;
GRANT EXECUTE ON FUNCTION public.claim_next_worker_task_with_suanli_pool(integer,uuid[]) TO loop_worker;
