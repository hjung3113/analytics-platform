-- #3441: refresh planner statistics on the knowledge search tables after bulk writes (catalog import apply,
-- search index backfill completion, generation switch, retired generation purge).
-- The runtime connects as `platform_app`, which does not own the tables; on PG 16, `ANALYZE` by a non-owner
-- only emits a WARNING and skips the table. This SECURITY DEFINER function runs as the schema owner
-- (`platform_migrate`), fixes search_path to `pg_catalog, pg_temp`, takes no caller-supplied table names,
-- and grants EXECUTE to `platform_app` only.
-- Backfill membership survives the outbox's pending-row coalescing and ops retries.
ALTER TABLE knowledge.search_outbox ADD COLUMN backfill_generation integer;
--> statement-breakpoint
-- Keep unfinished pre-upgrade backfill rows in their workspace's current progress generation.
-- Every unfinished row counts: before 0153 a backfill notice merged into a pending row kept that row's reason
-- (e.g. 'published'), so the reason cannot tell backfill rows apart. A queued single-Item row that matches may
-- trigger one extra idempotent ANALYZE, and if it goes dead the backfill refresh waits for its ops requeue.
-- BACKFILL_SEARCH_OUTBOX begin
UPDATE knowledge.search_outbox AS o
SET backfill_generation = p.generation
FROM knowledge.search_backfill_progress AS p
WHERE o.workspace_id = p.workspace_id
  AND o.state <> 'done';
-- BACKFILL_SEARCH_OUTBOX end
--> statement-breakpoint
GRANT UPDATE (backfill_generation) ON knowledge.search_outbox TO platform_app;
--> statement-breakpoint
CREATE FUNCTION knowledge.analyze_search_tables()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
SET lock_timeout = '100ms'
AS $fn$
BEGIN
	-- Skip a busy table and keep refreshing the others. Bound any additional lock waits during sampling.
	ANALYZE (SKIP_LOCKED) knowledge.search_document;
	ANALYZE (SKIP_LOCKED) knowledge.search_outbox;
	ANALYZE (SKIP_LOCKED) knowledge.knowledge_item;
	ANALYZE (SKIP_LOCKED) knowledge.knowledge_item_revision;
	ANALYZE (SKIP_LOCKED) knowledge.item_event_relation_record;
	ANALYZE (SKIP_LOCKED) knowledge.item_revision_subject;
	ANALYZE (SKIP_LOCKED) knowledge.item_link;
	ANALYZE (SKIP_LOCKED) knowledge.software_version;
	ANALYZE (SKIP_LOCKED) knowledge.equipment_model;
	ANALYZE (SKIP_LOCKED) knowledge.object_access_rule;
	ANALYZE (SKIP_LOCKED) knowledge.spec_concept_mapping;
END
$fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION knowledge.analyze_search_tables() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION knowledge.analyze_search_tables() TO platform_app;
