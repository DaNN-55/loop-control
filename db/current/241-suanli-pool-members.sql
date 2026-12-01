-- Local operator enrolls explicit connection identities, not ephemeral node IDs.
-- A rotated version must be verified and successfully probed before it is usable.
CREATE TABLE local_identity.suanli_pool_members (
  connection_id uuid PRIMARY KEY REFERENCES public.external_connections(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT true
);
REVOKE ALL ON local_identity.suanli_pool_members FROM PUBLIC, loop_anonymous, loop_owner, loop_app, loop_worker;

CREATE FUNCTION local_identity.owner_has_suanli_pool() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $$
 SELECT EXISTS(SELECT 1 FROM local_identity.suanli_pool_members m
 JOIN public.external_connections c ON c.id=m.connection_id
 WHERE m.enabled AND c.created_by=local_identity.owner_id()
 AND c.provider='suanli' AND c.adapter='suanli_h3_video');
$$;
REVOKE ALL ON FUNCTION local_identity.owner_has_suanli_pool() FROM PUBLIC,loop_anonymous,loop_worker;
GRANT EXECUTE ON FUNCTION local_identity.owner_has_suanli_pool() TO loop_app,loop_owner;

-- Shared eligibility rule for health discovery and the atomic dispatch recheck.
-- Return opaque keychain references only to the authenticated local worker.
CREATE FUNCTION local_identity.suanli_pool_probe_candidates()
RETURNS TABLE(owner_id uuid, version_id uuid, endpoint text, secret_ref text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $$
BEGIN
  IF local_identity.actor_role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Worker service role is required' USING ERRCODE='42501';
  END IF;
  RETURN QUERY
    SELECT c.created_by, v.id, v.endpoint, b.secret_ref::text
    FROM local_identity.suanli_pool_members m
    JOIN public.external_connections c ON c.id=m.connection_id
    JOIN public.external_connection_versions v ON v.id=c.current_version_id AND v.connection_id=c.id
    JOIN local_identity.connection_bindings b ON b.version_id=v.id AND b.owner_id=c.created_by AND b.store_mode='keychain'
    JOIN local_identity.connection_qualifications q ON q.version_id=v.id AND q.owner_id=c.created_by AND q.qualified
    LEFT JOIN local_identity.connection_model_settings ms ON ms.connection_id=c.id
    WHERE m.enabled AND v.provider='suanli' AND v.adapter='suanli_h3_video'
      AND v.revoked_at IS NULL AND b.secret_ref IS NOT NULL
      AND v.endpoint ~ '^https://deployment-[a-z0-9-]{3,70}-8765[.]550w[.]link$'
      AND (ms.connection_id IS NULL OR 'MiniMax-H3-Turbo'=ANY(ms.enabled_models))
      AND EXISTS (SELECT 1 FROM local_identity.connection_probe_evidence p
        WHERE p.version_id=v.id AND p.owner_id=c.created_by AND p.mode='live' AND p.outcome='verified')
    ORDER BY c.created_by,v.endpoint,v.id;
END $$;
REVOKE ALL ON FUNCTION local_identity.suanli_pool_probe_candidates() FROM PUBLIC, loop_anonymous, loop_owner, loop_app;
GRANT EXECUTE ON FUNCTION local_identity.suanli_pool_probe_candidates() TO loop_worker;
