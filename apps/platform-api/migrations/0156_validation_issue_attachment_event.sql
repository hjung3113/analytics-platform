CREATE TABLE "log_lifecycle"."validation_issue_attachment_event" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"issue_id" uuid NOT NULL,
	"attachment_id" uuid NOT NULL,
	"action" text NOT NULL,
	"reason" text,
	"actor_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "validation_issue_attachment_event_action_uq" UNIQUE("attachment_id","action"),
	CONSTRAINT "validation_issue_attachment_event_action_check" CHECK ("log_lifecycle"."validation_issue_attachment_event"."action" in ('attached','deleted')),
	CONSTRAINT "validation_issue_attachment_event_reason_check" CHECK (("log_lifecycle"."validation_issue_attachment_event"."action" = 'deleted') = ("log_lifecycle"."validation_issue_attachment_event"."reason" is not null) and ("log_lifecycle"."validation_issue_attachment_event"."reason" is null or char_length("log_lifecycle"."validation_issue_attachment_event"."reason") between 1 and 500))
);
--> statement-breakpoint
ALTER TABLE "log_lifecycle"."validation_issue_attachment_event" ADD CONSTRAINT "validation_issue_attachment_event_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "core"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "log_lifecycle"."validation_issue_attachment_event" ADD CONSTRAINT "validation_issue_attachment_event_attachment_id_voc_attachments_id_fk" FOREIGN KEY ("attachment_id") REFERENCES "voc"."voc_attachments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "log_lifecycle"."validation_issue_attachment_event" ADD CONSTRAINT "validation_issue_attachment_event_actor_id_actors_id_fk" FOREIGN KEY ("actor_id") REFERENCES "core"."actors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "log_lifecycle"."validation_issue_attachment_event" ADD CONSTRAINT "validation_issue_attachment_event_issue_fk" FOREIGN KEY ("workspace_id","issue_id") REFERENCES "log_lifecycle"."validation_issue"("workspace_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "validation_issue_attachment_event_page_idx" ON "log_lifecycle"."validation_issue_attachment_event" USING btree ("workspace_id","issue_id","created_at","id");--> statement-breakpoint
-- #3807 b: the attach / delete record is a human validation record; insert-only for the app role like its neighbours.
GRANT ALL ON log_lifecycle.validation_issue_attachment_event TO platform_migrate;--> statement-breakpoint
GRANT SELECT, INSERT ON log_lifecycle.validation_issue_attachment_event TO platform_app;--> statement-breakpoint
CREATE TRIGGER validation_issue_attachment_event_append_only BEFORE UPDATE OR DELETE ON log_lifecycle.validation_issue_attachment_event FOR EACH ROW EXECUTE FUNCTION log_lifecycle.validation_issue_append_only_guard();
