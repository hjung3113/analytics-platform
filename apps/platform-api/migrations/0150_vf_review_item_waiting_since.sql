ALTER TABLE "log_lifecycle"."vf_review_item" ADD COLUMN "waiting_since" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "log_lifecycle"."vf_review_item" DISABLE TRIGGER vf_review_item_append_only;
--> statement-breakpoint
WITH RECURSIVE chain AS (
  SELECT workspace_id, request_id, verdict_revision, snapshot_digest, recorded_at, 0 AS depth
  FROM log_lifecycle.vf_review_snapshot
  WHERE predecessor_verdict_revision IS NULL
  UNION ALL
  SELECT s.workspace_id, s.request_id, s.verdict_revision, s.snapshot_digest, s.recorded_at, c.depth + 1
  FROM log_lifecycle.vf_review_snapshot s
  JOIN chain c
    ON c.workspace_id = s.workspace_id
   AND c.request_id = s.request_id
   AND s.predecessor_verdict_revision = c.verdict_revision
),
ordered AS (
  SELECT
    i.workspace_id,
    i.request_id,
    i.verdict_revision,
    i.item_id,
    c.depth,
    c.recorded_at,
    CASE
      WHEN i.review_state = 'decidable'
        AND lag(c.depth) OVER w = c.depth - 1
        AND lag(i.review_state) OVER w = 'decidable'
        AND lag(c.snapshot_digest) OVER w = c.snapshot_digest
        AND lag(i.claim_digest) OVER w = i.claim_digest
        AND lag(i.membership_digest) OVER w = i.membership_digest
        AND lag(i.evidence_digest) OVER w = i.evidence_digest
        AND lag(i.rule_digest) OVER w = i.rule_digest
      THEN 0
      ELSE 1
    END AS run_start
  FROM log_lifecycle.vf_review_item i
  JOIN chain c
    ON c.workspace_id = i.workspace_id
   AND c.request_id = i.request_id
   AND c.verdict_revision = i.verdict_revision
  WINDOW w AS (PARTITION BY i.workspace_id, i.request_id, i.item_id ORDER BY c.depth)
),
runs AS (
  SELECT
    workspace_id,
    request_id,
    verdict_revision,
    item_id,
    depth,
    recorded_at,
    sum(run_start) OVER (PARTITION BY workspace_id, request_id, item_id ORDER BY depth) AS run_id
  FROM ordered
),
computed AS (
  SELECT
    workspace_id,
    request_id,
    verdict_revision,
    item_id,
    first_value(recorded_at) OVER (
      PARTITION BY workspace_id, request_id, item_id, run_id
      ORDER BY depth
    ) AS waiting_since
  FROM runs
)
UPDATE log_lifecycle.vf_review_item AS target
SET waiting_since = computed.waiting_since
FROM computed
WHERE target.workspace_id = computed.workspace_id
  AND target.request_id = computed.request_id
  AND target.verdict_revision = computed.verdict_revision
  AND target.item_id = computed.item_id
  AND target.waiting_since IS NULL;
--> statement-breakpoint
ALTER TABLE "log_lifecycle"."vf_review_item" ENABLE TRIGGER vf_review_item_append_only;
--> statement-breakpoint
CREATE FUNCTION log_lifecycle.vf_review_item_set_waiting_since() RETURNS trigger LANGUAGE plpgsql AS $fn$
DECLARE
  curr_recorded_at timestamp with time zone;
  curr_snapshot_digest text;
  pred_rev text;
  pred_snapshot_digest text;
  pred_recorded_at timestamp with time zone;
  pred_waiting_since timestamp with time zone;
BEGIN
  SELECT s.recorded_at, s.snapshot_digest, s.predecessor_verdict_revision
    INTO curr_recorded_at, curr_snapshot_digest, pred_rev
    FROM log_lifecycle.vf_review_snapshot s
   WHERE s.workspace_id = NEW.workspace_id
     AND s.request_id = NEW.request_id
     AND s.verdict_revision = NEW.verdict_revision;

  NEW.waiting_since := curr_recorded_at;

  IF NEW.review_state = 'decidable' AND pred_rev IS NOT NULL THEN
    SELECT ps.snapshot_digest, ps.recorded_at
      INTO pred_snapshot_digest, pred_recorded_at
      FROM log_lifecycle.vf_review_snapshot ps
     WHERE ps.workspace_id = NEW.workspace_id
       AND ps.request_id = NEW.request_id
       AND ps.verdict_revision = pred_rev;

    IF pred_snapshot_digest = curr_snapshot_digest THEN
      SELECT coalesce(pi.waiting_since, pred_recorded_at)
        INTO pred_waiting_since
        FROM log_lifecycle.vf_review_item pi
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
  END IF;

  RETURN NEW;
END
$fn$;
--> statement-breakpoint
CREATE TRIGGER vf_review_item_set_waiting_since
  BEFORE INSERT ON log_lifecycle.vf_review_item
  FOR EACH ROW
  WHEN (NEW.waiting_since IS NULL)
  EXECUTE FUNCTION log_lifecycle.vf_review_item_set_waiting_since();
--> statement-breakpoint
CREATE INDEX "vf_item_decision_confirm_time_idx" ON "log_lifecycle"."vf_item_decision" USING btree ("workspace_id",date_trunc('milliseconds', "recorded_at" at time zone 'UTC') desc,"request_id","item_id" collate "C") WHERE "log_lifecycle"."vf_item_decision"."choice" = 'confirm';
--> statement-breakpoint
CREATE INDEX "vf_review_item_waiting_idx" ON "log_lifecycle"."vf_review_item" USING btree ("workspace_id","request_id","verdict_revision",date_trunc('milliseconds', "waiting_since" at time zone 'UTC'),"item_id" collate "C") INCLUDE ("waiting_since","review_state","review_kind","claim_digest","membership_digest","evidence_digest","rule_digest") WHERE "log_lifecycle"."vf_review_item"."review_state" = 'decidable';
--> statement-breakpoint
CREATE STATISTICS "vf_review_item_snapshot_stats" (dependencies, ndistinct) ON "workspace_id", "request_id", "verdict_revision" FROM "log_lifecycle"."vf_review_item";
