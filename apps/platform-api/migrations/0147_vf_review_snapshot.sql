CREATE TABLE "log_lifecycle"."vf_review_item" (
	"workspace_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"verdict_revision" text NOT NULL,
	"item_id" text NOT NULL,
	"ordinal" integer NOT NULL,
	"item_kind" text NOT NULL,
	"review_kind" text NOT NULL,
	"review_state" text NOT NULL,
	"hold_reason_code" text,
	"candidate_reason_code" text,
	"check_ids" text[] NOT NULL,
	"member_count" bigint NOT NULL,
	"claim_digest" text NOT NULL,
	"membership_digest" text NOT NULL,
	"evidence_digest" text NOT NULL,
	"rule_digest" text NOT NULL,
	"content_ref" jsonb NOT NULL,
	"members_ref" jsonb NOT NULL,
	"evidence_refs" jsonb NOT NULL,
	"rule_result_ids" uuid[],
	CONSTRAINT "vf_review_item_pk" PRIMARY KEY("workspace_id","request_id","verdict_revision","item_id"),
	CONSTRAINT "vf_review_item_ordinal_uq" UNIQUE("workspace_id","request_id","verdict_revision","ordinal"),
	CONSTRAINT "vf_review_item_bounds_check" CHECK (
    "log_lifecycle"."vf_review_item"."ordinal" between 0 and 499
    and cardinality("log_lifecycle"."vf_review_item"."check_ids") between 1 and 100
    and jsonb_array_length("log_lifecycle"."vf_review_item"."evidence_refs") between 1 and 20
    and coalesce(cardinality("log_lifecycle"."vf_review_item"."rule_result_ids"), 0) <= 20),
	CONSTRAINT "vf_review_item_kinds_check" CHECK (
    (("log_lifecycle"."vf_review_item"."item_kind" = 'single' and "log_lifecycle"."vf_review_item"."member_count" = 1)
      or ("log_lifecycle"."vf_review_item"."item_kind" = 'group' and "log_lifecycle"."vf_review_item"."member_count" between 2 and 9007199254740991))
    and "log_lifecycle"."vf_review_item"."review_kind" in ('defect_candidate', 'review_candidate')
    and "log_lifecycle"."vf_review_item"."review_state" in ('decidable', 'hold')
    and ("log_lifecycle"."vf_review_item"."review_state" = 'hold') = ("log_lifecycle"."vf_review_item"."hold_reason_code" is not null)),
	CONSTRAINT "vf_review_item_digests_check" CHECK (
    "log_lifecycle"."vf_review_item"."claim_digest" ~ '^[0-9a-f]{64}$' and "log_lifecycle"."vf_review_item"."membership_digest" ~ '^[0-9a-f]{64}$'
    and "log_lifecycle"."vf_review_item"."evidence_digest" ~ '^[0-9a-f]{64}$' and "log_lifecycle"."vf_review_item"."rule_digest" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "log_lifecycle"."vf_review_snapshot" (
	"workspace_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"verdict_revision" text NOT NULL,
	"attempt_id" uuid NOT NULL,
	"predecessor_verdict_revision" text,
	"followup_id" uuid,
	"snapshot_digest" text NOT NULL,
	"payload_digest" text NOT NULL,
	"item_count" integer NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vf_review_snapshot_pk" PRIMARY KEY("workspace_id","request_id","verdict_revision"),
	CONSTRAINT "vf_review_snapshot_successor_uq" UNIQUE("workspace_id","request_id","predecessor_verdict_revision"),
	CONSTRAINT "vf_review_snapshot_predecessor_check" CHECK (
    ("log_lifecycle"."vf_review_snapshot"."predecessor_verdict_revision" is null) = ("log_lifecycle"."vf_review_snapshot"."followup_id" is null)
    and "log_lifecycle"."vf_review_snapshot"."predecessor_verdict_revision" is distinct from "log_lifecycle"."vf_review_snapshot"."verdict_revision"),
	CONSTRAINT "vf_review_snapshot_digests_check" CHECK ("log_lifecycle"."vf_review_snapshot"."snapshot_digest" ~ '^[0-9a-f]{64}$' and "log_lifecycle"."vf_review_snapshot"."payload_digest" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "vf_review_snapshot_count_check" CHECK ("log_lifecycle"."vf_review_snapshot"."item_count" between 0 and 500)
);
--> statement-breakpoint
ALTER TABLE "log_lifecycle"."vf_review_item" ADD CONSTRAINT "vf_review_item_snapshot_fk" FOREIGN KEY ("workspace_id","request_id","verdict_revision") REFERENCES "log_lifecycle"."vf_review_snapshot"("workspace_id","request_id","verdict_revision") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "log_lifecycle"."vf_review_snapshot" ADD CONSTRAINT "vf_review_snapshot_attempt_fk" FOREIGN KEY ("workspace_id","request_id","attempt_id") REFERENCES "log_lifecycle"."execution_attempt"("workspace_id","request_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "log_lifecycle"."vf_review_snapshot" ADD CONSTRAINT "vf_review_snapshot_predecessor_fk" FOREIGN KEY ("workspace_id","request_id","predecessor_verdict_revision") REFERENCES "log_lifecycle"."vf_review_snapshot"("workspace_id","request_id","verdict_revision") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "vf_review_snapshot_root_uq" ON "log_lifecycle"."vf_review_snapshot" USING btree ("workspace_id","request_id") WHERE "log_lifecycle"."vf_review_snapshot"."predecessor_verdict_revision" is null;
--> statement-breakpoint
GRANT SELECT, INSERT ON log_lifecycle.vf_review_snapshot, log_lifecycle.vf_review_item TO platform_app;
--> statement-breakpoint
CREATE FUNCTION log_lifecycle.vf_review_append_only() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = '23514';
END
$fn$;
--> statement-breakpoint
CREATE TRIGGER vf_review_snapshot_append_only BEFORE UPDATE OR DELETE ON log_lifecycle.vf_review_snapshot
  FOR EACH ROW EXECUTE FUNCTION log_lifecycle.vf_review_append_only();
--> statement-breakpoint
CREATE TRIGGER vf_review_item_append_only BEFORE UPDATE OR DELETE ON log_lifecycle.vf_review_item
  FOR EACH ROW EXECUTE FUNCTION log_lifecycle.vf_review_append_only();
