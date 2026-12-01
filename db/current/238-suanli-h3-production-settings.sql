-- Extend only the installed Suanli adapter's input contract. Both individual and
-- batch candidates call this fenced sealer before shot_video_snapshot renames
-- the media payload, so neither path can reread editable settings at execution.
DO $migration$
DECLARE
 signature constant regprocedure:='local_identity.request_workspace_official_visual(uuid,uuid,text,uuid,text,integer,uuid,integer)'::regprocedure;
 definition text:=pg_get_functiondef(signature);
 before_patches text[]:=ARRAY[
  $part$if provider_name='suanli' and p_duration<>5 then raise exception 'Suanli H3 requires a five-second first-frame request'; end if;
 $part$,
  $part$model_name text;$part$,
  $part$ select request_snapshot->'visualInputs',request_snapshot->>'videoMode' into visual_inputs,visual_mode from local_identity.workspace_visual_candidates where id=p_request_id and episode_id=e.id;$part$,
  $part$),false) or jsonb_typeof(visual_inputs)<>'array' or jsonb_array_length(visual_inputs) not between 1 and 40 then$part$,
  $part$input_files:=coalesce(input_files,jsonb_build_array(image));
 s:=jsonb_set(s,'{inputBasis}',(select jsonb_agg(jsonb_build_object('relativePath',f->>'relativePath','sha256',f->>'sha256')) from jsonb_array_elements(input_files) f));$part$,
  $part$'reference_ratio',(select request_snapshot->>'referenceRatio' from local_identity.workspace_visual_candidates where id=p_request_id)) end),$part$
 ];
 after_patches text[]:=ARRAY[
  '',
  $part$model_name text; suanli_settings jsonb;$part$,
  $part$ select request_snapshot->'visualInputs',request_snapshot->>'videoMode',request_snapshot->'suanliSettings'
  into visual_inputs,visual_mode,suanli_settings from local_identity.workspace_visual_candidates where id=p_request_id and episode_id=e.id;
 if provider_name='suanli' then
  if suanli_settings is not null and jsonb_typeof(suanli_settings) is distinct from 'object' then
   raise exception 'Invalid Suanli production settings' using errcode='22023';
  end if;
  if visual_inputs is null then
   if visual_mode is distinct from 'first-frame' and visual_mode is not null then
    raise exception 'Suanli video mode requires explicit inputs' using errcode='22023';
   end if;
  elsif jsonb_typeof(visual_inputs) is distinct from 'array' then
   raise exception 'Invalid Suanli video inputs' using errcode='22023';
  elsif not coalesce(case visual_mode
   when 'text' then p_first_frame_id is null and jsonb_array_length(visual_inputs)=0
   when 'last-frame' then p_first_frame_id is null and jsonb_array_length(visual_inputs)=1
     and visual_inputs @> '[{"role":"lastFrame"}]'::jsonb
   when 'keyframes' then jsonb_array_length(visual_inputs)=2
     and visual_inputs @> '[{"role":"firstFrame"},{"role":"lastFrame"}]'::jsonb
     and (p_first_frame_id is null or visual_inputs @> jsonb_build_array(jsonb_build_object('role','firstFrame','materialRevisionId',p_first_frame_id)))
   when 'references' then p_first_frame_id is null and jsonb_array_length(visual_inputs) between 1 and 40
     and not exists(select 1 from jsonb_array_elements(visual_inputs) v where coalesce(v->>'role','') not in ('referenceImages','referenceVideos','referenceAudios'))
  end,false) then
   raise exception 'Invalid Suanli mode inputs' using errcode='22023';
  end if;
 end if;$part$,
  $part$     or (provider_name='suanli' and model_name='MiniMax-H3-Turbo' and visual_mode in ('text','last-frame','keyframes','references'))
    ),false) or jsonb_typeof(visual_inputs)<>'array' or jsonb_array_length(visual_inputs) not between
      (case when provider_name='suanli' and visual_mode='text' then 0 else 1 end) and 40 then$part$,
  $part$  input_files:=case when provider_name='suanli' and visual_mode='text' then '[]'::jsonb else coalesce(input_files,jsonb_build_array(image)) end;
  s:=jsonb_set(s,'{inputBasis}',coalesce((select jsonb_agg(jsonb_build_object('relativePath',f->>'relativePath','sha256',f->>'sha256')) from jsonb_array_elements(input_files) f),'[]'::jsonb));$part$,
  $part$'reference_ratio',(select request_snapshot->>'referenceRatio' from local_identity.workspace_visual_candidates where id=p_request_id)) end||
   case when provider_name='suanli' and suanli_settings is not null then jsonb_build_object('suanli_settings',suanli_settings) else '{}'::jsonb end),$part$
 ];
 anchor text;
BEGIN
 FOR i IN 1..array_length(before_patches,1) LOOP
  anchor:=before_patches[i];
  IF length(definition)-length(replace(definition,anchor,''))<>length(anchor) THEN
   RAISE EXCEPTION 'Suanli workspace video migration anchor % changed',i;
  END IF;
  definition:=replace(definition,anchor,after_patches[i]);
 END LOOP;
 EXECUTE definition;
END $migration$;
