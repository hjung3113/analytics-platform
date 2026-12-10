-- Workspace catalog for Round requests. The 20-entry and 200-code-point limits match worker declarations.
CREATE FUNCTION log_lifecycle.valid_engine_profiles(profiles text[])
RETURNS boolean
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT cardinality(profiles) <= 20
    AND coalesce(array_ndims(profiles), 1) = 1
    AND (
      SELECT count(DISTINCT profile COLLATE "C")
      FROM unnest(profiles) AS entries(profile)
      WHERE char_length(profile) BETWEEN 1 AND 200
    ) = cardinality(profiles)
$$;
--> statement-breakpoint
ALTER TABLE log_lifecycle.queue_settings
  ADD COLUMN engine_profiles text[] NOT NULL DEFAULT '{}',
  ADD COLUMN default_engine_profile text,
  ADD CONSTRAINT queue_settings_engine_profiles_check CHECK (
    log_lifecycle.valid_engine_profiles(engine_profiles)
    AND (default_engine_profile IS NULL OR default_engine_profile COLLATE "C" = ANY(engine_profiles))
  );
--> statement-breakpoint
GRANT UPDATE (engine_profiles, default_engine_profile) ON log_lifecycle.queue_settings TO platform_app;
