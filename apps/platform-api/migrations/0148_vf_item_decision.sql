CREATE TABLE "log_lifecycle"."vf_item_decision_current" (
	"workspace_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"item_id" text NOT NULL,
	"decision_id" uuid NOT NULL,
	"decision_version" bigint NOT NULL,
	CONSTRAINT "vf_item_decision_current_pk" PRIMARY KEY("workspace_id","request_id","item_id")
);
--> statement-breakpoint
CREATE TABLE "log_lifecycle"."vf_item_decision" (
	"workspace_id" uuid NOT NULL,
	"decision_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"item_id" text NOT NULL,
	"verdict_revision" text NOT NULL,
	"snapshot_digest" text NOT NULL,
	"claim_digest" text NOT NULL,
	"membership_digest" text NOT NULL,
	"evidence_digest" text NOT NULL,
	"rule_digest" text NOT NULL,
	"actor_id" uuid NOT NULL,
	"recorded_at" timestamp with time zone NOT NULL,
	"choice" text NOT NULL,
	"reason" text NOT NULL,
	"previous_decision_id" uuid,
	"decision_version" bigint NOT NULL,
	"decision_digest" text NOT NULL,
	"receipt" jsonb NOT NULL,
	CONSTRAINT "vf_item_decision_pk" PRIMARY KEY("workspace_id","decision_id"),
	CONSTRAINT "vf_item_decision_version_uq" UNIQUE("workspace_id","request_id","item_id","decision_version"),
	CONSTRAINT "vf_item_decision_pointer_uq" UNIQUE("workspace_id","request_id","item_id","decision_version","decision_id"),
	CONSTRAINT "vf_item_decision_body_check" CHECK (
    "log_lifecycle"."vf_item_decision"."choice" in ('confirm', 'reject', 'close_unverified') and char_length("log_lifecycle"."vf_item_decision"."reason") between 1 and 1000
    and "log_lifecycle"."vf_item_decision"."decision_version" between 1 and 9007199254740991
    and ("log_lifecycle"."vf_item_decision"."previous_decision_id" is null) = ("log_lifecycle"."vf_item_decision"."decision_version" = 1)),
	CONSTRAINT "vf_item_decision_digests_check" CHECK (
    "log_lifecycle"."vf_item_decision"."snapshot_digest" ~ '^[0-9a-f]{64}$' and "log_lifecycle"."vf_item_decision"."claim_digest" ~ '^[0-9a-f]{64}$'
    and "log_lifecycle"."vf_item_decision"."membership_digest" ~ '^[0-9a-f]{64}$' and "log_lifecycle"."vf_item_decision"."evidence_digest" ~ '^[0-9a-f]{64}$'
    and "log_lifecycle"."vf_item_decision"."rule_digest" ~ '^[0-9a-f]{64}$' and "log_lifecycle"."vf_item_decision"."decision_digest" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "log_lifecycle"."vf_item_decision_current" ADD CONSTRAINT "vf_item_decision_current_decision_fk" FOREIGN KEY ("workspace_id","request_id","item_id","decision_version","decision_id") REFERENCES "log_lifecycle"."vf_item_decision"("workspace_id","request_id","item_id","decision_version","decision_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "log_lifecycle"."vf_item_decision" ADD CONSTRAINT "vf_item_decision_actor_id_actors_id_fk" FOREIGN KEY ("actor_id") REFERENCES "core"."actors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "log_lifecycle"."vf_item_decision" ADD CONSTRAINT "vf_item_decision_item_fk" FOREIGN KEY ("workspace_id","request_id","verdict_revision","item_id") REFERENCES "log_lifecycle"."vf_review_item"("workspace_id","request_id","verdict_revision","item_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "log_lifecycle"."vf_item_decision" ADD CONSTRAINT "vf_item_decision_previous_fk" FOREIGN KEY ("workspace_id","previous_decision_id") REFERENCES "log_lifecycle"."vf_item_decision"("workspace_id","decision_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
GRANT SELECT, INSERT ON log_lifecycle.vf_item_decision, log_lifecycle.vf_item_decision_current TO platform_app;
--> statement-breakpoint
GRANT UPDATE (decision_id, decision_version) ON log_lifecycle.vf_item_decision_current TO platform_app;
--> statement-breakpoint
CREATE TRIGGER vf_item_decision_append_only BEFORE UPDATE OR DELETE ON log_lifecycle.vf_item_decision
  FOR EACH ROW EXECUTE FUNCTION log_lifecycle.vf_review_append_only();
--> statement-breakpoint
CREATE FUNCTION log_lifecycle.vf_item_decision_current_guard() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.decision_version <> 1 THEN
      RAISE EXCEPTION 'VF decision pointer must start at version 1' USING ERRCODE = '23514';
    END IF;
  ELSIF (NEW.workspace_id, NEW.request_id, NEW.item_id) IS DISTINCT FROM (OLD.workspace_id, OLD.request_id, OLD.item_id)
    OR NEW.decision_version <> OLD.decision_version + 1
    OR NOT EXISTS (
      SELECT 1 FROM log_lifecycle.vf_item_decision d
      WHERE d.workspace_id = NEW.workspace_id AND d.decision_id = NEW.decision_id
        AND d.previous_decision_id = OLD.decision_id
    )
  THEN
    RAISE EXCEPTION 'VF decision pointer must advance to the next version' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$fn$;
--> statement-breakpoint
CREATE TRIGGER vf_item_decision_current_guard BEFORE INSERT OR UPDATE ON log_lifecycle.vf_item_decision_current
  FOR EACH ROW EXECUTE FUNCTION log_lifecycle.vf_item_decision_current_guard();
