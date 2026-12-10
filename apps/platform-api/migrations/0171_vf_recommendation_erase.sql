-- #3933: Erase the free text of a VF recommendation (rationale, checks[].expected/observed) with the same retention job and the
-- administrator's deletion that empty log excerpts (ADR-0185 decision 11). The class, similar cases, check IDs, stable key and log
-- references stay; an erased recommendation carries `textErased: true`. vf_review_item stays append-only except for exactly this
-- change, which only `log_lifecycle.erase_excerpts` (the definer function) makes: the guard accepts an UPDATE only when the new
-- recommendation equals the erased form of the old one and every other column is unchanged.
-- Rollback: none for the backend (additive). The previous backend never reads `recommendation`; restore the 0147 trigger function
-- and the 0134 erase_excerpts body with the release that removes this.
CREATE FUNCTION log_lifecycle.vf_recommendation_has_text(rec jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $fn$
  SELECT rec ? 'rationale' OR EXISTS (
    SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(rec -> 'checks') = 'array' THEN rec -> 'checks' ELSE '[]'::jsonb END) c
    WHERE c ? 'expected' OR c ? 'observed')
$fn$;
--> statement-breakpoint
CREATE FUNCTION log_lifecycle.vf_recommendation_erased(rec jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $fn$
  SELECT (rec - 'rationale')
    || CASE WHEN jsonb_typeof(rec -> 'checks') = 'array' THEN jsonb_build_object('checks', (
      SELECT coalesce(jsonb_agg(c - 'expected' - 'observed' ORDER BY n), '[]'::jsonb) FROM jsonb_array_elements(rec -> 'checks') WITH ORDINALITY AS t(c, n)))
    ELSE '{}'::jsonb END
    || '{"textErased": true}'::jsonb
$fn$;
--> statement-breakpoint
CREATE FUNCTION log_lifecycle.vf_review_item_guard() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.recommendation IS NOT NULL AND log_lifecycle.vf_recommendation_has_text(OLD.recommendation)
      AND NEW.recommendation = log_lifecycle.vf_recommendation_erased(OLD.recommendation)
      AND (to_jsonb(NEW) - 'recommendation') = (to_jsonb(OLD) - 'recommendation') THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = '23514';
END
$fn$;
--> statement-breakpoint
DROP TRIGGER vf_review_item_append_only ON log_lifecycle.vf_review_item;
--> statement-breakpoint
CREATE TRIGGER vf_review_item_append_only BEFORE UPDATE OR DELETE ON log_lifecycle.vf_review_item
  FOR EACH ROW EXECUTE FUNCTION log_lifecycle.vf_review_item_guard();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION log_lifecycle.erase_excerpts(
	p_workspace uuid, p_round uuid, p_attempt uuid, p_closed_before timestamptz, p_reason text, p_limit integer
) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $fn$
DECLARE
	erased integer;
  diagnostic_erased integer;
  vf_erased integer;
BEGIN
	IF p_workspace IS NULL OR p_reason IS NULL OR p_limit IS NULL OR p_limit < 1
		OR (p_round IS NOT NULL)::int + (p_attempt IS NOT NULL)::int + (p_closed_before IS NOT NULL)::int <> 1 THEN
		RAISE EXCEPTION 'erase_excerpts needs a workspace, a reason, a limit and exactly one scope' USING ERRCODE = '22023';
	END IF;
	WITH due AS (
		SELECT e.id
		FROM log_lifecycle.rule_result_excerpt e
		JOIN log_lifecycle.rule_result rr ON rr.workspace_id = e.workspace_id AND rr.id = e.rule_result_id
		JOIN log_lifecycle.execution_attempt att ON att.workspace_id = rr.workspace_id AND att.id = rr.attempt_id
		JOIN log_lifecycle.execution_request rq ON rq.workspace_id = att.workspace_id AND rq.id = att.request_id
		LEFT JOIN log_lifecycle.validation_round vr ON vr.workspace_id = rq.workspace_id AND vr.id = rq.round_id
		WHERE e.workspace_id = p_workspace AND e.deleted_at IS NULL
			AND (p_round IS NULL OR vr.id = p_round)
			AND (p_attempt IS NULL OR att.id = p_attempt)
			AND (p_closed_before IS NULL
				OR (rq.round_id IS NOT NULL AND vr.status = 'closed' AND vr.closed_at < p_closed_before)
				-- A suite subject has no Round close event: its clock is the FINISH of its suite run (every item request ended, the latest ended_at).
				OR (rq.suite_run_id IS NOT NULL
					AND NOT EXISTS (SELECT 1 FROM log_lifecycle.execution_request s WHERE s.workspace_id = rq.workspace_id AND s.suite_run_id = rq.suite_run_id AND s.state IN ('queued', 'claimed'))
					AND (SELECT max(s.ended_at) FROM log_lifecycle.execution_request s WHERE s.workspace_id = rq.workspace_id AND s.suite_run_id = rq.suite_run_id) < p_closed_before))
		ORDER BY e.id
		LIMIT p_limit
		FOR UPDATE OF e SKIP LOCKED
	)
	UPDATE log_lifecycle.rule_result_excerpt x
	SET excerpt = '', deleted_at = now(), deleted_reason = p_reason
	FROM due WHERE x.id = due.id;
	GET DIAGNOSTICS erased = ROW_COUNT;

  WITH due AS (
    SELECT e.id FROM log_lifecycle.attempt_diagnostic_item e
    JOIN log_lifecycle.execution_attempt att ON att.workspace_id = e.workspace_id AND att.id = e.attempt_id
    JOIN log_lifecycle.execution_request rq ON rq.workspace_id = att.workspace_id AND rq.id = att.request_id
    LEFT JOIN log_lifecycle.validation_round vr ON vr.workspace_id = rq.workspace_id AND vr.id = rq.round_id
    WHERE e.workspace_id = p_workspace AND e.erased_at IS NULL
      AND (p_round IS NULL OR vr.id = p_round) AND (p_attempt IS NULL OR att.id = p_attempt)
      AND (p_closed_before IS NULL
        OR (rq.round_id IS NOT NULL AND vr.status = 'closed' AND vr.closed_at < p_closed_before)
        OR (rq.suite_run_id IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM log_lifecycle.execution_request s WHERE s.workspace_id = rq.workspace_id AND s.suite_run_id = rq.suite_run_id AND s.state IN ('queued','claimed'))
          AND (SELECT max(s.ended_at) FROM log_lifecycle.execution_request s WHERE s.workspace_id = rq.workspace_id AND s.suite_run_id = rq.suite_run_id) < p_closed_before))
    ORDER BY e.id LIMIT greatest(p_limit - erased, 0) FOR UPDATE OF e SKIP LOCKED
  )
  UPDATE log_lifecycle.attempt_diagnostic_item x SET title = NULL, explanation = NULL,
    tables = log_lifecycle.diagnostic_erased_tables(x.tables), erased_at = now(),
    erased_cause = (CASE WHEN p_closed_before IS NOT NULL THEN 'retention' ELSE 'admin' END)
  FROM due WHERE x.id = due.id;
  GET DIAGNOSTICS diagnostic_erased = ROW_COUNT;


  -- The free text of a VF recommendation is excerpt class (ADR-0185 decision 11): the same scopes erase it and keep the class,
  -- the similar cases, the check IDs, the stable key and the log references. A Round is the only owner (suites have no VF review).
  WITH due AS (
    SELECT i.workspace_id, i.request_id, i.verdict_revision, i.item_id
    FROM log_lifecycle.vf_review_item i
    JOIN log_lifecycle.vf_review_snapshot s ON s.workspace_id = i.workspace_id AND s.request_id = i.request_id AND s.verdict_revision = i.verdict_revision
    JOIN log_lifecycle.execution_request rq ON rq.workspace_id = i.workspace_id AND rq.id = i.request_id
    JOIN log_lifecycle.validation_round vr ON vr.workspace_id = rq.workspace_id AND vr.id = rq.round_id
    WHERE i.workspace_id = p_workspace AND i.recommendation IS NOT NULL AND log_lifecycle.vf_recommendation_has_text(i.recommendation)
      AND (p_round IS NULL OR vr.id = p_round) AND (p_attempt IS NULL OR s.attempt_id = p_attempt)
      AND (p_closed_before IS NULL OR (vr.status = 'closed' AND vr.closed_at < p_closed_before))
    ORDER BY i.request_id, i.verdict_revision, i.item_id LIMIT greatest(p_limit - erased - diagnostic_erased, 0) FOR UPDATE OF i SKIP LOCKED
  )
  UPDATE log_lifecycle.vf_review_item x SET recommendation = log_lifecycle.vf_recommendation_erased(x.recommendation)
  FROM due WHERE x.workspace_id = due.workspace_id AND x.request_id = due.request_id AND x.verdict_revision = due.verdict_revision AND x.item_id = due.item_id;
  GET DIAGNOSTICS vf_erased = ROW_COUNT;

	RETURN erased + diagnostic_erased + vf_erased;
END
$fn$;
