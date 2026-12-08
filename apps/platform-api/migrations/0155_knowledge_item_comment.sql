CREATE TABLE "knowledge"."item_comment" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"author_actor_id" uuid NOT NULL,
	"body" text NOT NULL,
	"body_rich_content" jsonb NOT NULL,
	"corrects_comment_id" uuid,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "item_comment_target_uq" UNIQUE("workspace_id","item_id","author_actor_id","id"),
	CONSTRAINT "item_comment_body_check" CHECK (char_length("knowledge"."item_comment"."body") between 1 and 4000),
	CONSTRAINT "item_comment_self_check" CHECK ("knowledge"."item_comment"."corrects_comment_id" <> "knowledge"."item_comment"."id")
);
--> statement-breakpoint
ALTER TABLE "knowledge"."item_comment" ADD CONSTRAINT "item_comment_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "core"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge"."item_comment" ADD CONSTRAINT "item_comment_author_actor_id_actors_id_fk" FOREIGN KEY ("author_actor_id") REFERENCES "core"."actors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge"."item_comment" ADD CONSTRAINT "item_comment_item_fk" FOREIGN KEY ("workspace_id","item_id") REFERENCES "knowledge"."knowledge_item"("workspace_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge"."item_comment" ADD CONSTRAINT "item_comment_correction_fk" FOREIGN KEY ("workspace_id","item_id","author_actor_id","corrects_comment_id") REFERENCES "knowledge"."item_comment"("workspace_id","item_id","author_actor_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "item_comment_page_idx" ON "knowledge"."item_comment" USING btree ("workspace_id","item_id","created_at","id");
--> statement-breakpoint
GRANT ALL ON knowledge.item_comment TO platform_migrate;
--> statement-breakpoint
GRANT SELECT, INSERT ON knowledge.item_comment TO platform_app;
