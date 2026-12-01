-- A worker lease only covers local execution. From the first possible POST, an
-- H3 deployment stays occupied until there is evidence the remote job ended.
-- Before adopting this migration, quiesce existing Suanli workers and reconcile
-- all pre-migration submitting/submitted requests; do not infer a remote outcome
-- from old local timeout, task status, or absence of a receipt.
CREATE TABLE local_identity.suanli_h3_endpoint_holds (
 task_id uuid PRIMARY KEY,
 endpoint_key text NOT NULL,
 credential_version_id uuid NOT NULL,
 started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 released_at timestamptz,
 release_reason text,
 CHECK ((released_at IS NULL)=(release_reason IS NULL))
);
-- Deliberately no cascading FK: deleting a local task/version does not end
-- a possible remote job. Active holds are globally unique across Owners.
CREATE UNIQUE INDEX suanli_h3_endpoint_active_hold_idx
 ON local_identity.suanli_h3_endpoint_holds(endpoint_key) WHERE released_at IS NULL;
REVOKE ALL ON local_identity.suanli_h3_endpoint_holds FROM PUBLIC,loop_anonymous,loop_owner,loop_app,loop_worker;

CREATE FUNCTION local_identity.suanli_h3_endpoint_held(p_endpoint_key text,p_task_id uuid) RETURNS boolean
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $$
 SELECT EXISTS(SELECT 1 FROM local_identity.suanli_h3_endpoint_holds h
  WHERE h.endpoint_key=p_endpoint_key AND h.released_at IS NULL AND h.task_id IS DISTINCT FROM p_task_id);
$$;
REVOKE ALL ON FUNCTION local_identity.suanli_h3_endpoint_held(text,uuid) FROM PUBLIC,loop_anonymous,loop_owner,loop_app,loop_worker;

CREATE FUNCTION local_identity.suanli_h3_hold_matches(p_task_id uuid,p_credential_ref text) RETURNS boolean
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $$
 SELECT NOT EXISTS(SELECT 1 FROM local_identity.suanli_h3_endpoint_holds h
  WHERE h.task_id=p_task_id AND (h.credential_version_id::text IS DISTINCT FROM lower(p_credential_ref)
   OR h.endpoint_key IS DISTINCT FROM public.suanli_h3_endpoint_key(p_credential_ref)));
$$;
REVOKE ALL ON FUNCTION local_identity.suanli_h3_hold_matches(uuid,text) FROM PUBLIC,loop_anonymous,loop_owner,loop_app,loop_worker;

-- Fenced reserve_wan_generation holds the task row and either creates a paid
-- reservation or promotes the batch queue reservation. The hold commits with
-- that transition, before new:true can authorize a POST. Queueing itself does
-- not occupy a deployment; retrying a reservation cannot make it new again.
CREATE FUNCTION local_identity.hold_suanli_h3_on_paid_dispatch() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
 DECLARE t public.tasks; credential text; endpoint_key text;
 BEGIN
  IF NEW.kind<>'video' OR NEW.request_state<>'submitting' THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' AND OLD.request_state<>'queued' THEN RETURN NEW; END IF;
  SELECT * INTO t FROM public.tasks WHERE id=NEW.task_id AND provider='suanli';
  IF NOT FOUND THEN RETURN NEW; END IF;
  credential:=t.input_snapshot->>'credential_ref';
  endpoint_key:=public.suanli_h3_endpoint_key(credential);
  IF endpoint_key IS NULL OR t.status<>'running' OR t.lease_token IS NULL THEN
   RAISE EXCEPTION 'Bound Suanli H3 deployment and running lease required' USING ERRCODE='55000';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(endpoint_key,0));
  INSERT INTO local_identity.suanli_h3_endpoint_holds(task_id,endpoint_key,credential_version_id)
   VALUES(t.id,endpoint_key,credential::uuid) ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN
   RAISE EXCEPTION 'Suanli H3 deployment or task already holds a possible submission' USING ERRCODE='55000';
  END IF;
  RETURN NEW;
 END $$;
REVOKE ALL ON FUNCTION local_identity.hold_suanli_h3_on_paid_dispatch() FROM PUBLIC,loop_anonymous,loop_owner,loop_app,loop_worker;
CREATE TRIGGER hold_suanli_h3_on_paid_dispatch BEFORE INSERT OR UPDATE OF request_state
 ON public.paid_generation_reservations FOR EACH ROW EXECUTE FUNCTION local_identity.hold_suanli_h3_on_paid_dispatch();

-- Release in the existing fenced result transaction (never on progress, failed
-- transport, generic rejection, invalidation, or 30-minute lease recovery).
-- A saved ID plus the Worker's explicit terminal poll is sufficient; an HTTP
-- error, missing receipt, download failure, or generic failed result is not.
CREATE OR REPLACE FUNCTION public.report_worker_result(p_task_id uuid,p_attempt integer,p_result jsonb,p_lease_token uuid) RETURNS public.tasks
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
 DECLARE reported public.tasks;
 BEGIN
  PERFORM public.assert_worker_lease(p_task_id,p_attempt,p_lease_token);
  reported:=public.report_worker_result_base(p_task_id,p_attempt,p_result);
  UPDATE public.tasks SET lease_token=NULL WHERE id=p_task_id RETURNING * INTO reported;
  IF reported.provider='suanli' THEN
   UPDATE local_identity.suanli_h3_endpoint_holds h
   SET released_at=clock_timestamp(),release_reason=CASE WHEN reported.status='completed' THEN 'registered_success' ELSE 'provider_terminal_failure' END
   FROM public.paid_generation_reservations r
   WHERE h.task_id=p_task_id AND h.released_at IS NULL AND r.task_id=h.task_id AND r.kind='video' AND r.provider_task_id IS NOT NULL
    AND local_identity.suanli_h3_hold_matches(p_task_id,reported.input_snapshot->>'credential_ref')
    AND (reported.status='completed' AND r.request_state='succeeded' AND r.material_revision_id IS NOT NULL
      OR reported.status='failed' AND r.request_state='submitted' AND p_result#>>'{blockers,0,code}'='VIDEO_PROVIDER_TERMINAL_FAILURE');
  END IF;
  RETURN reported;
 END $$;

DO $migration$
DECLARE
 claim constant regprocedure:='local_identity.claim_scheduled_worker_task(uuid,integer,boolean)'::regprocedure;
 definition text:=pg_get_functiondef(claim);
 capacity_check constant text:=$anchor$      if running_count >= (resource->>'limit')::integer then exit; end if;$anchor$;
 recovery_guard constant text:=$anchor$    runtime := public.worker_runtime_constraints(candidate.input_snapshot, p_worker_capacity);$anchor$;
BEGIN
 IF length(definition)-length(replace(definition,capacity_check,''))<>length(capacity_check) OR
    length(definition)-length(replace(definition,recovery_guard,''))<>length(recovery_guard) THEN
  RAISE EXCEPTION 'Suanli occupancy scheduler migration anchors changed';
 END IF;
 definition:=replace(definition,recovery_guard,$patch$    IF candidate.provider='suanli' AND NOT local_identity.suanli_h3_hold_matches(candidate.id,candidate.input_snapshot->>'credential_ref') THEN CONTINUE; END IF;
$patch$||recovery_guard);
 definition:=replace(definition,capacity_check,$patch$      -- Do not double count a running task and its durable hold. The same task
      -- may reclaim the endpoint for recovery; paid reservation replay is GET-only.
      IF (resource->>'key') LIKE 'connection:suanli:h3:%' AND
       local_identity.suanli_h3_endpoint_held(resource->>'key',candidate.id) THEN
       running_count:=greatest(running_count,(resource->>'limit')::integer);
      END IF;
$patch$||capacity_check);
 EXECUTE definition;
END $migration$;

-- Admin reconciliation is intentionally not a Worker/Owner RPC. With workers
-- quiesced, confirm terminal/no-submit evidence for the exact gateway and task
-- (or prove that the gateway has been destroyed and cannot execute the job).
-- In one admin transaction retain the row, set released_at plus an externally
-- audited release_reason, and never clear the paid reservation or original ID.
COMMENT ON COLUMN local_identity.suanli_h3_endpoint_holds.release_reason IS
 'Automatic values require a fenced terminal result. Admin reconciliation requires independent evidence and a retained audit reference.';
