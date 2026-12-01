-- Existing installations retain two image slots until explicitly configured.
ALTER TABLE public.worker_generation_routes
 DROP CONSTRAINT worker_generation_routes_capacity_check,
 ADD CONSTRAINT worker_generation_routes_capacity_check
 CHECK (capacity BETWEEN 1 AND CASE WHEN kind IN ('video','image') THEN 5 ELSE 2 END);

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
begin
 limits:=jsonb_build_array(
  jsonb_build_object('key','provider:'||provider,'limit',least(coalesce((runtime#>>'{source,provider_or_connection_limit}')::integer,(runtime#>>'{source,adapter_safety_limit}')::integer),p_capacity)),
  jsonb_build_object('key','adapter:'||provider||':'||adapter,'limit',(runtime->>'effective_concurrency')::integer),
  jsonb_build_object('key','connection:'||coalesce(credential,provider||':'||adapter||':shared'),'limit',(runtime->>'effective_concurrency')::integer)
 );
 SELECT * INTO route FROM public.worker_generation_routes r
 WHERE (r.provider,r.adapter)=(resolved_task.provider,resolved_task.adapter);
 IF FOUND THEN
  kind_capacity:=CASE WHEN route.kind='speech' THEN 1 ELSE 2 END;
  IF route.kind IN ('video','image') THEN
   SELECT least(capacity,5) INTO kind_capacity
   FROM public.worker_resource_ceilings WHERE resource_key='generation:'||route.kind;
   kind_capacity:=coalesce(kind_capacity,2);
  END IF;
  limits:=limits||jsonb_build_array(jsonb_build_object('key','generation:'||route.kind,'limit',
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
