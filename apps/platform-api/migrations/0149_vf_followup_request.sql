CREATE TABLE "log_lifecycle"."vf_followup_request" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"creation_command_id" uuid NOT NULL,
	"requested_by_actor_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"creation_input" jsonb NOT NULL,
	"kind" text NOT NULL,
	"verdict_revision" text NOT NULL,
	"decision_set_digest" text,
	"frozen_decisions" jsonb,
	"state" text DEFAULT 'queued' NOT NULL,
	"attempt_no" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 3 NOT NULL,
	"worker_actor_id" uuid,
	"lease_expires_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"cancelled_by_actor_id" uuid,
	"cancel_reason" text,
	"result_digest" text,
	"result_response" jsonb,
	"result_outcome" text,
	"unchanged" boolean DEFAULT false NOT NULL,
	"late" boolean DEFAULT false NOT NULL,
	"export_digest" text,
	"report_ref" jsonb,
	"failure_code" text,
	CONSTRAINT "vf_followup_request_target_uq" UNIQUE("workspace_id","request_id","id"),
	CONSTRAINT "vf_followup_request_command_uq" UNIQUE("workspace_id","creation_command_id"),
	CONSTRAINT "vf_followup_request_pin_check" CHECK (
    ("log_lifecycle"."vf_followup_request"."kind" = 'apply' and "log_lifecycle"."vf_followup_request"."decision_set_digest" is not null and "log_lifecycle"."vf_followup_request"."decision_set_digest" ~ '^[0-9a-f]{64}$'
      and "log_lifecycle"."vf_followup_request"."frozen_decisions" is not null and jsonb_typeof("log_lifecycle"."vf_followup_request"."frozen_decisions") = 'array' and "log_lifecycle"."vf_followup_request"."frozen_decisions" <> '[]'::jsonb)
    or ("log_lifecycle"."vf_followup_request"."kind" = 'remerge' and "log_lifecycle"."vf_followup_request"."decision_set_digest" is null and "log_lifecycle"."vf_followup_request"."frozen_decisions" is null)),
	CONSTRAINT "vf_followup_request_lease_check" CHECK (
    "log_lifecycle"."vf_followup_request"."max_attempts" = 3 and "log_lifecycle"."vf_followup_request"."attempt_no" between 0 and "log_lifecycle"."vf_followup_request"."max_attempts"
    and ("log_lifecycle"."vf_followup_request"."attempt_no" = 0) = ("log_lifecycle"."vf_followup_request"."worker_actor_id" is null)
    and ("log_lifecycle"."vf_followup_request"."state" = 'claimed') = ("log_lifecycle"."vf_followup_request"."lease_expires_at" is not null)
    and ("log_lifecycle"."vf_followup_request"."state" in ('queued', 'cancelled') or "log_lifecycle"."vf_followup_request"."attempt_no" > 0)),
	CONSTRAINT "vf_followup_request_cancel_check" CHECK (
    ("log_lifecycle"."vf_followup_request"."state" = 'cancelled') = ("log_lifecycle"."vf_followup_request"."cancelled_at" is not null)
    and ("log_lifecycle"."vf_followup_request"."state" = 'cancelled') = ("log_lifecycle"."vf_followup_request"."cancelled_by_actor_id" is not null)
    and ("log_lifecycle"."vf_followup_request"."state" = 'cancelled') = ("log_lifecycle"."vf_followup_request"."cancel_reason" is not null)),
	CONSTRAINT "vf_followup_request_result_check" CHECK (
    ("log_lifecycle"."vf_followup_request"."state" in ('succeeded', 'failed')) = ("log_lifecycle"."vf_followup_request"."result_digest" is not null)
    and ("log_lifecycle"."vf_followup_request"."state" in ('succeeded', 'failed')) = ("log_lifecycle"."vf_followup_request"."result_response" is not null)
    and ("log_lifecycle"."vf_followup_request"."state" in ('succeeded', 'failed')) = ("log_lifecycle"."vf_followup_request"."result_outcome" is not null)
    and ("log_lifecycle"."vf_followup_request"."result_outcome" is null or "log_lifecycle"."vf_followup_request"."result_outcome" = "log_lifecycle"."vf_followup_request"."state"
      or ("log_lifecycle"."vf_followup_request"."result_outcome" = 'unchanged' and "log_lifecycle"."vf_followup_request"."kind" = 'remerge' and "log_lifecycle"."vf_followup_request"."state" = 'succeeded'))
    and "log_lifecycle"."vf_followup_request"."unchanged" = ("log_lifecycle"."vf_followup_request"."result_outcome" is not distinct from 'unchanged')
    and (not "log_lifecycle"."vf_followup_request"."late" or "log_lifecycle"."vf_followup_request"."result_digest" is not null)
    and ("log_lifecycle"."vf_followup_request"."state" = 'failed') = ("log_lifecycle"."vf_followup_request"."failure_code" is not null)
    and ("log_lifecycle"."vf_followup_request"."state" = 'succeeded' and "log_lifecycle"."vf_followup_request"."kind" = 'apply') = ("log_lifecycle"."vf_followup_request"."export_digest" is not null)
    and ("log_lifecycle"."vf_followup_request"."state" = 'succeeded' and "log_lifecycle"."vf_followup_request"."kind" = 'apply') = ("log_lifecycle"."vf_followup_request"."report_ref" is not null)
    and ("log_lifecycle"."vf_followup_request"."result_digest" is null or "log_lifecycle"."vf_followup_request"."result_digest" ~ '^[0-9a-f]{64}$')
    and ("log_lifecycle"."vf_followup_request"."export_digest" is null or "log_lifecycle"."vf_followup_request"."export_digest" ~ '^[0-9a-f]{64}$'))
);
--> statement-breakpoint
ALTER TABLE "log_lifecycle"."vf_followup_request" ADD CONSTRAINT "vf_followup_request_requested_by_actor_id_actors_id_fk" FOREIGN KEY ("requested_by_actor_id") REFERENCES "core"."actors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "log_lifecycle"."vf_followup_request" ADD CONSTRAINT "vf_followup_request_worker_actor_id_actors_id_fk" FOREIGN KEY ("worker_actor_id") REFERENCES "core"."actors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "log_lifecycle"."vf_followup_request" ADD CONSTRAINT "vf_followup_request_cancelled_by_actor_id_actors_id_fk" FOREIGN KEY ("cancelled_by_actor_id") REFERENCES "core"."actors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "log_lifecycle"."vf_followup_request" ADD CONSTRAINT "vf_followup_request_original_fk" FOREIGN KEY ("workspace_id","request_id") REFERENCES "log_lifecycle"."execution_request"("workspace_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "vf_followup_request_open_uq" ON "log_lifecycle"."vf_followup_request" USING btree ("workspace_id","request_id") WHERE state in ('queued', 'claimed');--> statement-breakpoint
CREATE INDEX "vf_followup_request_history_idx" ON "log_lifecycle"."vf_followup_request" USING btree ("workspace_id","request_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "vf_followup_request_latest_apply_idx" ON "log_lifecycle"."vf_followup_request" USING btree ("workspace_id","request_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE kind = 'apply' and state = 'succeeded';--> statement-breakpoint
ALTER TABLE "log_lifecycle"."vf_review_snapshot" ADD CONSTRAINT "vf_review_snapshot_followup_fk" FOREIGN KEY ("workspace_id","request_id","followup_id") REFERENCES "log_lifecycle"."vf_followup_request"("workspace_id","request_id","id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
GRANT SELECT, INSERT ON log_lifecycle.vf_followup_request TO platform_app;
--> statement-breakpoint
GRANT UPDATE (
  state, attempt_no, worker_actor_id, lease_expires_at, cancelled_at, cancelled_by_actor_id, cancel_reason,
  result_digest, result_response, result_outcome, unchanged, late, export_digest, report_ref, failure_code
) ON log_lifecycle.vf_followup_request TO platform_app;
--> statement-breakpoint
CREATE FUNCTION log_lifecycle.vf_followup_request_guard() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.state <> 'queued' OR NEW.attempt_no <> 0 THEN
      RAISE EXCEPTION 'VF follow-up must start queued and undelivered' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF (NEW.id, NEW.workspace_id, NEW.request_id, NEW.creation_command_id, NEW.creation_input, NEW.requested_by_actor_id,
      NEW.created_at, NEW.kind, NEW.verdict_revision, NEW.decision_set_digest, NEW.frozen_decisions, NEW.max_attempts)
    IS DISTINCT FROM
     (OLD.id, OLD.workspace_id, OLD.request_id, OLD.creation_command_id, OLD.creation_input, OLD.requested_by_actor_id,
      OLD.created_at, OLD.kind, OLD.verdict_revision, OLD.decision_set_digest, OLD.frozen_decisions, OLD.max_attempts)
  THEN
    RAISE EXCEPTION 'VF follow-up creation data is immutable' USING ERRCODE = '23514';
  END IF;

  -- A claimed heartbeat may extend its lease without creating a new delivery.
  IF OLD.state = 'claimed' AND NEW.state = 'claimed'
    AND (NEW.attempt_no, NEW.worker_actor_id) IS NOT DISTINCT FROM (OLD.attempt_no, OLD.worker_actor_id)
  THEN
    RETURN NEW;
  END IF;

  IF (OLD.state, NEW.state) NOT IN (
    ('queued', 'claimed'), ('queued', 'cancelled'), ('queued', 'succeeded'), ('queued', 'failed'),
    ('claimed', 'succeeded'), ('claimed', 'failed'), ('claimed', 'queued'), ('claimed', 'expired'), ('claimed', 'cancelled'),
    ('expired', 'succeeded'), ('expired', 'failed')
  ) THEN
    RAISE EXCEPTION 'VF follow-up state transition from % to % is illegal', OLD.state, NEW.state USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$fn$;
--> statement-breakpoint
CREATE TRIGGER vf_followup_request_guard BEFORE INSERT OR UPDATE ON log_lifecycle.vf_followup_request
  FOR EACH ROW EXECUTE FUNCTION log_lifecycle.vf_followup_request_guard();
