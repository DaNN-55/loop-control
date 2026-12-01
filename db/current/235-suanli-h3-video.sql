-- Register the gateway as a distinct provider and reuse the fenced video lifecycle.
ALTER TABLE public.external_connections
 DROP CONSTRAINT external_connections_provider_adapter_check,
 ADD CONSTRAINT external_connections_provider_adapter_check CHECK (
  (provider,adapter) IN (('pexels','pexels_video'),('freesound','freesound_preview'),('openai','openai_images'),('openai','openai_responses'),('deepseek','deepseek_responses'),('volcengine_tts','volcengine_tts'),('bailian','wan_video'),('volcengine','seedance_video'),('minimax','minimax_video'),('kling','kling_video'),('suanli','suanli_h3_video'))
 ) NOT VALID;

DO $$
DECLARE signature regprocedure; definition text; original text;
BEGIN
 FOREACH signature IN ARRAY ARRAY[
  'public.official_external_connection_endpoint(text,text)'::regprocedure,
  'public.validate_blueprint_external_connections()'::regprocedure,
  'local_identity.apply_connection_intent_v1(uuid)'::regprocedure,
  'local_identity.claim_scheduled_worker_task(uuid,integer,boolean)'::regprocedure,
  'local_identity.execute_managed_worker_command(text,jsonb)'::regprocedure,
  'local_identity.input_media_connection(uuid,integer,uuid,uuid)'::regprocedure,
  'local_identity.record_wan_submission(uuid,integer,uuid,text)'::regprocedure,
  'local_identity.register_wan_material(uuid,integer,uuid,text,text,bigint)'::regprocedure,
  'local_identity.request_workspace_official_visual(uuid,uuid,text,uuid,text,integer,uuid,integer)'::regprocedure,
  'local_identity.reserve_wan_generation(uuid,integer,uuid)'::regprocedure
 ] LOOP
  original:=pg_get_functiondef(signature);
  definition:=replace(original, $match$'minimax','kling')$match$, $match$'minimax','kling','suanli')$match$);
  definition:=replace(definition, $match$WHEN p_provider='kling'$match$, $match$WHEN p_provider='suanli' AND p_adapter='suanli_h3_video' THEN 'https://console.suanli.cn'
 WHEN p_provider='kling'$match$);
  definition:=replace(definition, $match$('kling','kling_video'))$match$, $match$('kling','kling_video'),('suanli','suanli_h3_video'))$match$);
  definition:=replace(definition, $match$('minimax','minimax_video','MiniMax-H3')$match$, $match$('suanli','suanli_h3_video','MiniMax-H3-Turbo'),('minimax','minimax_video','MiniMax-H3')$match$);
  definition:=replace(definition, $match$  IF action='create' THEN$match$, $match$  IF i.metadata->>'provider'='suanli' THEN
   official_endpoint:=i.metadata->>'instanceOrigin';
   IF official_endpoint IS NULL OR official_endpoint !~ '^https://deployment-[a-z0-9-]{3,70}-8765[.]550w[.]link$' THEN
    RAISE EXCEPTION 'Invalid Suanli gateway origin' USING ERRCODE='22023';
   END IF;
  END IF;
  IF action='create' THEN$match$);
  IF signature='local_identity.request_workspace_official_visual(uuid,uuid,text,uuid,text,integer,uuid,integer)'::regprocedure THEN
   definition:=replace(definition, $match$if p_duration < $match$, $match$if provider_name='suanli' and p_duration<>5 then raise exception 'Suanli H3 requires a five-second first-frame request'; end if;
 if p_duration < $match$);
   IF position($match$('suanli','suanli_h3_video','MiniMax-H3-Turbo')$match$ IN definition)=0 THEN
    RAISE EXCEPTION 'Workspace video model registration changed';
   END IF;
  END IF;
  IF definition=original THEN RAISE EXCEPTION 'Provider registration changed in %',signature; END IF;
  EXECUTE definition;
 END LOOP;
END $$;

CREATE UNIQUE INDEX tasks_suanli_visual_request_idx ON public.tasks ((input_snapshot ->> 'wan_request_id')) WHERE provider='suanli';
