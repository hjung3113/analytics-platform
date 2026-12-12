CREATE OR REPLACE FUNCTION log_lifecycle.project_guard() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
	IF NEW.id IS DISTINCT FROM OLD.id OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id OR NEW.model_id IS DISTINCT FROM OLD.model_id
		OR NEW.kind IS DISTINCT FROM OLD.kind OR NEW.created_at IS DISTINCT FROM OLD.created_at OR NEW.created_by IS DISTINCT FROM OLD.created_by THEN
		RAISE EXCEPTION 'development project % identity columns cannot change', OLD.id USING ERRCODE = '23514';
	END IF;
	IF NEW.row_version IS DISTINCT FROM OLD.row_version + 1 THEN
		RAISE EXCEPTION 'development project % update must raise row_version by exactly 1', OLD.id USING ERRCODE = '23514';
	END IF;
	IF NEW.stage IS DISTINCT FROM OLD.stage AND NOT (
		-- LEGAL_STAGE_PAIRS begin
		(OLD.stage = 'registered' AND NEW.stage IN ('kickoff', 'cancelled'))
		OR (OLD.stage = 'kickoff' AND NEW.stage IN ('alpha', 'cancelled'))
		OR (OLD.stage = 'alpha' AND NEW.stage IN ('beta', 'cancelled'))
		OR (OLD.stage = 'beta' AND NEW.stage IN ('completed', 'cancelled'))
		OR (OLD.stage = 'cancelled' AND NEW.stage IN ('registered', 'kickoff', 'alpha', 'beta'))
		OR (OLD.stage = 'completed' AND NEW.stage IN ('beta'))
		-- LEGAL_STAGE_PAIRS end
	) THEN
		RAISE EXCEPTION 'development project % cannot move from % to %', OLD.id, OLD.stage, NEW.stage USING ERRCODE = '23514';
	END IF;
	-- This guard keeps forward moves from stranding a Round. The app role can insert a qualifying decision in the same transaction, so the app enforces Gate authorization.
	-- Reopen restores the pre-cancel stage or returns completed to beta, so the app never revisits a guarded source stage after approval.
	-- Writers are assumed to use Read Committed (the app's isolation).
	IF OLD.stage IN ('registered', 'kickoff', 'alpha') AND NEW.stage NOT IN (OLD.stage, 'cancelled') AND EXISTS (
		SELECT 1 FROM log_lifecycle.validation_round r
		WHERE r.workspace_id = OLD.workspace_id AND r.project_id = OLD.id AND r.stage = OLD.stage AND r.status = 'open'
		AND NOT EXISTS (
			SELECT 1 FROM log_lifecycle.gate_decision d
			WHERE d.workspace_id = r.workspace_id AND d.round_id = r.id
				AND d.from_stage = OLD.stage AND d.target_stage = NEW.stage
				AND d.decision IN ('approved', 'exception')
		)
	) THEN
		RAISE EXCEPTION 'development project % has an open Round at %', OLD.id, OLD.stage
			USING ERRCODE = '23514', CONSTRAINT = 'project_open_round_stage_guard';
	END IF;
	RETURN NEW;
END
$fn$;
