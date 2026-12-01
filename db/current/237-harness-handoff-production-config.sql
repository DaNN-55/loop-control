ALTER TABLE local_identity.harness_handoffs
 ADD COLUMN IF NOT EXISTS production_config jsonb
 CHECK (production_config IS NULL OR (episode_id IS NOT NULL AND jsonb_typeof(production_config) = 'object'));
