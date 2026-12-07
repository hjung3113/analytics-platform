-- #3441: refresh planner statistics on the knowledge search tables after bulk writes (catalog import apply,
-- search index backfill completion, generation switch, retired generation purge).
-- The runtime connects as `platform_app`, which does not own the tables; on PG 16, `ANALYZE` by a non-owner
-- only emits a WARNING and skips the table. This SECURITY DEFINER function runs as the schema owner
-- (`platform_migrate`), fixes search_path to `pg_catalog, pg_temp`, takes no caller-supplied table names,
-- and grants EXECUTE to `platform_app` only.
-- No schema change or snapshot: this migration adds a function and its EXECUTE grant only.
CREATE FUNCTION knowledge.analyze_search_tables()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
	ANALYZE knowledge.search_document;
	ANALYZE knowledge.search_outbox;
	ANALYZE knowledge.knowledge_item;
	ANALYZE knowledge.knowledge_item_revision;
	ANALYZE knowledge.item_event_relation_record;
	ANALYZE knowledge.item_revision_subject;
	ANALYZE knowledge.item_link;
	ANALYZE knowledge.software_version;
	ANALYZE knowledge.equipment_model;
	ANALYZE knowledge.object_access_rule;
	ANALYZE knowledge.spec_concept_mapping;
END
$fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION knowledge.analyze_search_tables() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION knowledge.analyze_search_tables() TO platform_app;
