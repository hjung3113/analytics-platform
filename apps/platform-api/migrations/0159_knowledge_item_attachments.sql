CREATE TABLE "knowledge"."item_attachment_event" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"attachment_id" uuid NOT NULL,
	"action" text NOT NULL,
	"actor_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "item_attachment_event_action_uq" UNIQUE("attachment_id","action"),
	CONSTRAINT "item_attachment_event_action_check" CHECK ("knowledge"."item_attachment_event"."action" in ('attached'))
);
--> statement-breakpoint
ALTER TABLE "knowledge"."item_revision_evidence" DROP CONSTRAINT "item_revision_evidence_source_kind_check";--> statement-breakpoint
ALTER TABLE "voc"."voc_attachments" DROP CONSTRAINT "voc_attachments_parent_kind_check";--> statement-breakpoint
ALTER TABLE "knowledge"."item_attachment_event" ADD CONSTRAINT "item_attachment_event_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "core"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge"."item_attachment_event" ADD CONSTRAINT "item_attachment_event_attachment_id_voc_attachments_id_fk" FOREIGN KEY ("attachment_id") REFERENCES "voc"."voc_attachments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge"."item_attachment_event" ADD CONSTRAINT "item_attachment_event_actor_id_actors_id_fk" FOREIGN KEY ("actor_id") REFERENCES "core"."actors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge"."item_attachment_event" ADD CONSTRAINT "item_attachment_event_item_fk" FOREIGN KEY ("workspace_id","item_id") REFERENCES "knowledge"."knowledge_item"("workspace_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "item_attachment_event_page_idx" ON "knowledge"."item_attachment_event" USING btree ("workspace_id","item_id","created_at","id");--> statement-breakpoint
ALTER TABLE "knowledge"."item_revision_evidence" ADD CONSTRAINT "item_revision_evidence_source_kind_check" CHECK ("knowledge"."item_revision_evidence"."source_kind" in ('log_file','spec','image','validation_run','other','attachment'));--> statement-breakpoint
ALTER TABLE "voc"."voc_attachments" ADD CONSTRAINT "voc_attachments_parent_kind_check" CHECK ((("voc"."voc_attachments"."parent_kind" is null and "voc"."voc_attachments"."parent_id" is null)
        or ("voc"."voc_attachments"."parent_kind" = 'voc' and "voc"."voc_attachments"."parent_id" is null)
        or ("voc"."voc_attachments"."parent_kind" = 'validation_round' and "voc"."voc_attachments"."parent_id" is not null
            and "voc"."voc_attachments"."voc_id" is null and "voc"."voc_attachments"."comment_id" is null)
        or ("voc"."voc_attachments"."parent_kind" = 'validation_issue' and "voc"."voc_attachments"."parent_id" is not null
            and "voc"."voc_attachments"."voc_id" is null and "voc"."voc_attachments"."comment_id" is null)
        or ("voc"."voc_attachments"."parent_kind" = 'knowledge_item' and "voc"."voc_attachments"."parent_id" is not null
            and "voc"."voc_attachments"."voc_id" is null and "voc"."voc_attachments"."comment_id" is null)) is true);--> statement-breakpoint
-- #3808 f: the attach record of a 지식 Item file is append-only for the app role, like knowledge.item_comment (0155).
GRANT ALL ON knowledge.item_attachment_event TO platform_migrate;
--> statement-breakpoint
GRANT SELECT, INSERT ON knowledge.item_attachment_event TO platform_app;
