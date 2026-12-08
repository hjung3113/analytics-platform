CREATE TABLE "knowledge"."item_comment_reference" (
	"workspace_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"comment_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"attachment_id" uuid NOT NULL,
	"sha256" text NOT NULL,
	"sheet" text,
	"row_from" integer NOT NULL,
	"row_to" integer NOT NULL,
	"delimiter" text,
	CONSTRAINT "item_comment_reference_pk" PRIMARY KEY("comment_id","ordinal"),
	CONSTRAINT "item_comment_reference_ordinal_check" CHECK ("knowledge"."item_comment_reference"."ordinal" between 1 and 10),
	CONSTRAINT "item_comment_reference_sha256_check" CHECK ("knowledge"."item_comment_reference"."sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "item_comment_reference_rows_check" CHECK ("knowledge"."item_comment_reference"."row_from" >= 1 and "knowledge"."item_comment_reference"."row_to" >= "knowledge"."item_comment_reference"."row_from" and "knowledge"."item_comment_reference"."row_to" - "knowledge"."item_comment_reference"."row_from" + 1 <= 1000),
	CONSTRAINT "item_comment_reference_format_check" CHECK (("knowledge"."item_comment_reference"."sheet" is null) <> ("knowledge"."item_comment_reference"."delimiter" is null)
      and ("knowledge"."item_comment_reference"."sheet" is null or char_length("knowledge"."item_comment_reference"."sheet") between 1 and 128)
      and ("knowledge"."item_comment_reference"."delimiter" is null or "knowledge"."item_comment_reference"."delimiter" in ('comma','tab','none')))
);
--> statement-breakpoint
ALTER TABLE "knowledge"."item_comment_reference" ADD CONSTRAINT "item_comment_reference_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "core"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge"."item_comment_reference" ADD CONSTRAINT "item_comment_reference_attachment_id_voc_attachments_id_fk" FOREIGN KEY ("attachment_id") REFERENCES "voc"."voc_attachments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- #3808 f: hand-moved ahead of the citation FK that names this key (drizzle-kit emits it last).
ALTER TABLE "knowledge"."item_comment" ADD CONSTRAINT "item_comment_item_comment_uq" UNIQUE("workspace_id","item_id","id");--> statement-breakpoint
ALTER TABLE "knowledge"."item_comment_reference" ADD CONSTRAINT "item_comment_reference_comment_fk" FOREIGN KEY ("workspace_id","item_id","comment_id") REFERENCES "knowledge"."item_comment"("workspace_id","item_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "item_comment_reference_attachment_idx" ON "knowledge"."item_comment_reference" USING btree ("attachment_id");--> statement-breakpoint
-- #3808 f: a comment's row citations are written with the comment and never change; insert-only for the app role like
-- knowledge.item_comment (0155), and no UPDATE or DELETE for any role, like log_lifecycle.validation_issue_comment_reference (0160).
GRANT ALL ON knowledge.item_comment_reference TO platform_migrate;--> statement-breakpoint
GRANT SELECT, INSERT ON knowledge.item_comment_reference TO platform_app;--> statement-breakpoint
CREATE FUNCTION knowledge.item_comment_reference_append_only() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
	RAISE EXCEPTION 'item_comment_reference is append-only (% refused)', TG_OP USING ERRCODE = '23514';
END
$fn$;--> statement-breakpoint
CREATE TRIGGER item_comment_reference_append_only BEFORE UPDATE OR DELETE ON knowledge.item_comment_reference FOR EACH ROW EXECUTE FUNCTION knowledge.item_comment_reference_append_only();
