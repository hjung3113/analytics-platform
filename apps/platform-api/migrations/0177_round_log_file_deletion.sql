CREATE TABLE "log_lifecycle"."round_log_file_deletion" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"round_id" uuid NOT NULL,
	"attachment_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "round_log_file_deletion_attachment_uq" UNIQUE("attachment_id"),
	CONSTRAINT "round_log_file_deletion_reason_check" CHECK (char_length("log_lifecycle"."round_log_file_deletion"."reason") between 1 and 500)
);
--> statement-breakpoint
ALTER TABLE "log_lifecycle"."development_event" DROP CONSTRAINT "development_event_kind_check";--> statement-breakpoint
ALTER TABLE "log_lifecycle"."round_log_file_deletion" ADD CONSTRAINT "round_log_file_deletion_attachment_id_voc_attachments_id_fk" FOREIGN KEY ("attachment_id") REFERENCES "voc"."voc_attachments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "log_lifecycle"."round_log_file_deletion" ADD CONSTRAINT "round_log_file_deletion_actor_id_actors_id_fk" FOREIGN KEY ("actor_id") REFERENCES "core"."actors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "log_lifecycle"."round_log_file_deletion" ADD CONSTRAINT "round_log_file_deletion_round_fk" FOREIGN KEY ("workspace_id","round_id") REFERENCES "log_lifecycle"."validation_round"("workspace_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "log_lifecycle"."development_event" ADD CONSTRAINT "development_event_kind_check" CHECK ("log_lifecycle"."development_event"."kind" in ('created','stage_changed','owner_changed','target_changed','cancelled','reopened','gate_decided','round_logs_opened','round_log_file_deleted'));
--> statement-breakpoint
GRANT SELECT, INSERT ON log_lifecycle.round_log_file_deletion TO platform_app;
--> statement-breakpoint
GRANT ALL ON log_lifecycle.round_log_file_deletion TO platform_migrate;
--> statement-breakpoint
CREATE TRIGGER round_log_file_deletion_append_only BEFORE UPDATE OR DELETE ON log_lifecycle.round_log_file_deletion
  FOR EACH ROW EXECUTE FUNCTION log_lifecycle.validation_issue_append_only_guard();
