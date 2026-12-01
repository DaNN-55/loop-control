-- Use the frozen connection version, not the mutable connection, as the
-- authority for deployment identity. Explicit/default HTTPS port, host case,
-- and a single trailing slash do not give one deployment another slot.
CREATE FUNCTION public.suanli_h3_endpoint_key(p_credential_ref text) RETURNS text
    LANGUAGE sql STABLE STRICT
    SET search_path TO ''
    AS $$
 SELECT 'connection:suanli:h3:https://' || (
   regexp_match(lower(btrim(v.endpoint) COLLATE pg_catalog."C"),
    '^https://(deployment-[a-z0-9-]{3,70}-8765[.]550w[.]link)(:443)?/?$')
 )[1]
 FROM public.external_connection_versions v
 WHERE v.id=CASE WHEN p_credential_ref COLLATE pg_catalog."C" ~
   '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
   THEN p_credential_ref::uuid END
   AND v.provider='suanli' AND v.adapter='suanli_h3_video';
 $$;
-- The scheduler runs as its own definer; do not expose arbitrary version lookups.
REVOKE ALL ON FUNCTION public.suanli_h3_endpoint_key(text) FROM PUBLIC,loop_app,loop_worker,loop_owner,loop_anonymous;

CREATE OR REPLACE FUNCTION public.worker_resource_limits(p_input jsonb, p_capacity integer) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    SET search_path TO ''
    AS $$
<<resolved_task>>
declare runtime jsonb:=public.worker_runtime_constraints(p_input,p_capacity);
 provider text:=coalesce(nullif(btrim(p_input#>>'{executor,provider}'),''),nullif(btrim(p_input->>'provider'),''),'unknown');
 adapter text:=coalesce(nullif(btrim(p_input#>>'{executor,adapter}'),''),nullif(btrim(p_input#>>'{media,adapter}'),''),'default');
 credential text:=nullif(btrim(p_input->>'credential_ref'),'');
 route public.worker_generation_routes; limits jsonb;
 kind_capacity integer;
 generation_kind text; endpoint_key text;
begin
 limits:=jsonb_build_array(
  jsonb_build_object('key','provider:'||provider,'limit',least(coalesce((runtime#>>'{source,provider_or_connection_limit}')::integer,(runtime#>>'{source,adapter_safety_limit}')::integer),p_capacity)),
  jsonb_build_object('key','adapter:'||provider||':'||adapter,'limit',(runtime->>'effective_concurrency')::integer),
  jsonb_build_object('key','connection:'||coalesce(credential,provider||':'||adapter||':shared'),'limit',(runtime->>'effective_concurrency')::integer)
 );
 SELECT * INTO route FROM public.worker_generation_routes r
 WHERE (r.provider,r.adapter)=(resolved_task.provider,resolved_task.adapter);
 generation_kind:=route.kind;
 IF (provider,adapter)=('suanli','suanli_h3_video') THEN
   -- Old and revoked versions still identify a running lease's deployment.
   -- Whether a Worker may use a version is checked by the execution fence.
   endpoint_key:=public.suanli_h3_endpoint_key(credential);
   limits:=limits||jsonb_build_array(jsonb_build_object(
     'key',coalesce(endpoint_key,'connection:suanli:h3:unbound'),
     'limit',CASE WHEN endpoint_key IS NULL THEN 0 ELSE 1 END));
   -- Even manually bound H3 work without an installed route uses video slots.
   generation_kind:='video';
 END IF;
 IF generation_kind IS NOT NULL THEN
  kind_capacity:=CASE WHEN generation_kind='speech' THEN 1 ELSE 2 END;
  IF generation_kind IN ('video','image') THEN
   SELECT least(capacity,5) INTO kind_capacity
   FROM public.worker_resource_ceilings WHERE resource_key='generation:'||generation_kind;
   kind_capacity:=coalesce(kind_capacity,2);
  END IF;
  limits:=limits||jsonb_build_array(jsonb_build_object('key','generation:'||generation_kind,'limit',
    least(p_capacity,kind_capacity)));
  IF route.quota_key IS NOT NULL THEN
   limits:=limits||jsonb_build_array(jsonb_build_object('key',route.quota_key,'limit',p_capacity));
  END IF;
 END IF;
 if provider in ('ffmpeg','openchatcut','whisperx') then
  limits:=limits||jsonb_build_array(jsonb_build_object('key','host:cpu','limit',1));
 end if;
 if provider in ('ffmpeg','openchatcut') then
  limits:=limits||jsonb_build_array(jsonb_build_object('key','host:render','limit',1));
 end if;
 if provider in ('pexels','freesound') then
  limits:=limits||jsonb_build_array(jsonb_build_object('key','host:download','limit',least(3,p_capacity)));
 end if;
 select jsonb_agg(jsonb_build_object('key',r.value->>'key','limit',
   least((r.value->>'limit')::integer,coalesce(c.capacity,(r.value->>'limit')::integer))) order by r.value->>'key')
 into limits from jsonb_array_elements(limits) r
 left join public.worker_resource_ceilings c on c.resource_key=r.value->>'key';
 return limits;
end $$;
