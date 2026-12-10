CREATE TABLE "log_lifecycle"."project_material_deletion" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"attachment_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "project_material_deletion_attachment_uq" UNIQUE("attachment_id"),
	CONSTRAINT "project_material_deletion_reason_check" CHECK (char_length("log_lifecycle"."project_material_deletion"."reason") between 1 and 500)
);
--> statement-breakpoint
ALTER TABLE "voc"."voc_attachments" DROP CONSTRAINT "voc_attachments_parent_kind_check";--> statement-breakpoint
ALTER TABLE "log_lifecycle"."project_material_deletion" ADD CONSTRAINT "project_material_deletion_attachment_id_voc_attachments_id_fk" FOREIGN KEY ("attachment_id") REFERENCES "voc"."voc_attachments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "log_lifecycle"."project_material_deletion" ADD CONSTRAINT "project_material_deletion_actor_id_actors_id_fk" FOREIGN KEY ("actor_id") REFERENCES "core"."actors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "log_lifecycle"."project_material_deletion" ADD CONSTRAINT "project_material_deletion_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "log_lifecycle"."development_project"("workspace_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voc"."voc_attachments" ADD CONSTRAINT "voc_attachments_parent_kind_check" CHECK ((("voc"."voc_attachments"."parent_kind" is null and "voc"."voc_attachments"."parent_id" is null)
        or ("voc"."voc_attachments"."parent_kind" = 'voc' and "voc"."voc_attachments"."parent_id" is null)
        or ("voc"."voc_attachments"."parent_kind" = 'validation_round' and "voc"."voc_attachments"."parent_id" is not null
            and "voc"."voc_attachments"."voc_id" is null and "voc"."voc_attachments"."comment_id" is null)
        or ("voc"."voc_attachments"."parent_kind" = 'validation_issue' and "voc"."voc_attachments"."parent_id" is not null
            and "voc"."voc_attachments"."voc_id" is null and "voc"."voc_attachments"."comment_id" is null)
        or ("voc"."voc_attachments"."parent_kind" = 'knowledge_item' and "voc"."voc_attachments"."parent_id" is not null
            and "voc"."voc_attachments"."voc_id" is null and "voc"."voc_attachments"."comment_id" is null)
        or ("voc"."voc_attachments"."parent_kind" = 'development_project' and "voc"."voc_attachments"."parent_id" is not null
            and "voc"."voc_attachments"."voc_id" is null and "voc"."voc_attachments"."comment_id" is null)) is true);
--> statement-breakpoint
GRANT SELECT, INSERT ON log_lifecycle.project_material_deletion TO platform_app;
--> statement-breakpoint
GRANT ALL ON log_lifecycle.project_material_deletion TO platform_migrate;
--> statement-breakpoint
CREATE FUNCTION log_lifecycle.project_material_deletion_guard() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  RAISE EXCEPTION 'project_material_deletion is append-only' USING ERRCODE = '23514';
END
$fn$;
--> statement-breakpoint
CREATE TRIGGER project_material_deletion_append_only BEFORE UPDATE OR DELETE ON log_lifecycle.project_material_deletion
  FOR EACH ROW EXECUTE FUNCTION log_lifecycle.project_material_deletion_guard();
