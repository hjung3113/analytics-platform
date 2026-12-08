CREATE TABLE "log_lifecycle"."vf_item_issue_link" (
	"workspace_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"item_id" text NOT NULL,
	"issue_id" uuid NOT NULL,
	"linker_actor_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vf_item_issue_link_pk" PRIMARY KEY("workspace_id","request_id","item_id"),
	CONSTRAINT "vf_item_issue_link_item_id_check" CHECK (char_length("log_lifecycle"."vf_item_issue_link"."item_id") between 1 and 200 and "log_lifecycle"."vf_item_issue_link"."item_id" ~ '^[A-Za-z0-9][A-Za-z0-9._:-]*$')
);
--> statement-breakpoint
ALTER TABLE "log_lifecycle"."vf_item_issue_link" ADD CONSTRAINT "vf_item_issue_link_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "core"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "log_lifecycle"."vf_item_issue_link" ADD CONSTRAINT "vf_item_issue_link_linker_actor_id_actors_id_fk" FOREIGN KEY ("linker_actor_id") REFERENCES "core"."actors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "log_lifecycle"."vf_item_issue_link" ADD CONSTRAINT "vf_item_issue_link_request_fk" FOREIGN KEY ("workspace_id","request_id") REFERENCES "log_lifecycle"."execution_request"("workspace_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "log_lifecycle"."vf_item_issue_link" ADD CONSTRAINT "vf_item_issue_link_issue_fk" FOREIGN KEY ("workspace_id","issue_id") REFERENCES "log_lifecycle"."validation_issue"("workspace_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
-- #3809 d: the VF item ↔ 사람 등록 항목 link is a human validation record; insert-only for the app role like its neighbours.
GRANT ALL ON log_lifecycle.vf_item_issue_link TO platform_migrate;--> statement-breakpoint
GRANT SELECT, INSERT ON log_lifecycle.vf_item_issue_link TO platform_app;--> statement-breakpoint
CREATE TRIGGER vf_item_issue_link_append_only BEFORE UPDATE OR DELETE ON log_lifecycle.vf_item_issue_link FOR EACH ROW EXECUTE FUNCTION log_lifecycle.validation_issue_append_only_guard();
