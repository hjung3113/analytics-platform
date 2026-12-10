-- #3933: Store the decision class beside the VF choice and match the waiting-time trigger to the four item digests (ADR-0185 decisions 5 and 14).
-- A decision stored before this migration keeps its row (no class); the class check passes on NULL. The trigger function is replaced for new inserts only.
-- Rollback: none for the backend (additive: one nullable column and a check that passes on NULL); restore the 0150 function body with the release that removes the class.
ALTER TABLE "log_lifecycle"."vf_item_decision" ADD COLUMN "classification" text;--> statement-breakpoint
ALTER TABLE "log_lifecycle"."vf_item_decision" ADD CONSTRAINT "vf_item_decision_class_check" CHECK (
    "log_lifecycle"."vf_item_decision"."classification" is null or case "log_lifecycle"."vf_item_decision"."classification"
      when 'defect' then "log_lifecycle"."vf_item_decision"."choice" = 'confirm'
      when 'practice' then "log_lifecycle"."vf_item_decision"."choice" = 'reject'
      when 'false_positive' then "log_lifecycle"."vf_item_decision"."choice" = 'reject'
      when 'close_unverified' then "log_lifecycle"."vf_item_decision"."choice" = 'close_unverified'
      else false end);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION log_lifecycle.vf_review_item_set_waiting_since() RETURNS trigger LANGUAGE plpgsql AS $fn$
DECLARE
  curr_recorded_at timestamp with time zone;
  pred_rev text;
  pred_waiting_since timestamp with time zone;
BEGIN
  SELECT s.recorded_at, s.predecessor_verdict_revision
    INTO curr_recorded_at, pred_rev
    FROM log_lifecycle.vf_review_snapshot s
   WHERE s.workspace_id = NEW.workspace_id
     AND s.request_id = NEW.request_id
     AND s.verdict_revision = NEW.verdict_revision;

  NEW.waiting_since := date_trunc('milliseconds', curr_recorded_at);

  IF NEW.review_state = 'decidable' AND pred_rev IS NOT NULL THEN
    SELECT date_trunc('milliseconds', coalesce(pi.waiting_since, ps.recorded_at))
      INTO pred_waiting_since
      FROM log_lifecycle.vf_review_item pi
      JOIN log_lifecycle.vf_review_snapshot ps USING (workspace_id, request_id, verdict_revision)
     WHERE pi.workspace_id = NEW.workspace_id
       AND pi.request_id = NEW.request_id
       AND pi.verdict_revision = pred_rev
       AND pi.item_id = NEW.item_id
       AND pi.review_state = 'decidable'
       AND pi.claim_digest = NEW.claim_digest
       AND pi.membership_digest = NEW.membership_digest
       AND pi.evidence_digest = NEW.evidence_digest
       AND pi.rule_digest = NEW.rule_digest;

    IF pred_waiting_since IS NOT NULL THEN
      NEW.waiting_since := pred_waiting_since;
    END IF;
  END IF;

  RETURN NEW;
END
$fn$;
