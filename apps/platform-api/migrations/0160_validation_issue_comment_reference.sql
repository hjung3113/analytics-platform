CREATE TABLE "log_lifecycle"."validation_issue_comment_reference" (
	"workspace_id" uuid NOT NULL,
	"issue_id" uuid NOT NULL,
	"comment_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"attachment_id" uuid NOT NULL,
	"sha256" text NOT NULL,
	"sheet" text,
	"row_from" integer NOT NULL,
	"row_to" integer NOT NULL,
	"delimiter" text,
	CONSTRAINT "validation_issue_comment_reference_pk" PRIMARY KEY("comment_id","ordinal"),
	CONSTRAINT "validation_issue_comment_reference_ordinal_check" CHECK ("log_lifecycle"."validation_issue_comment_reference"."ordinal" between 1 and 10),
	CONSTRAINT "validation_issue_comment_reference_sha256_check" CHECK ("log_lifecycle"."validation_issue_comment_reference"."sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "validation_issue_comment_reference_rows_check" CHECK ("log_lifecycle"."validation_issue_comment_reference"."row_from" >= 1 and "log_lifecycle"."validation_issue_comment_reference"."row_to" >= "log_lifecycle"."validation_issue_comment_reference"."row_from" and "log_lifecycle"."validation_issue_comment_reference"."row_to" - "log_lifecycle"."validation_issue_comment_reference"."row_from" + 1 <= 1000),
	CONSTRAINT "validation_issue_comment_reference_format_check" CHECK (("log_lifecycle"."validation_issue_comment_reference"."sheet" is null) <> ("log_lifecycle"."validation_issue_comment_reference"."delimiter" is null)
      and ("log_lifecycle"."validation_issue_comment_reference"."sheet" is null or char_length("log_lifecycle"."validation_issue_comment_reference"."sheet") between 1 and 128)
      and ("log_lifecycle"."validation_issue_comment_reference"."delimiter" is null or "log_lifecycle"."validation_issue_comment_reference"."delimiter" in ('comma','tab','none')))
);
--> statement-breakpoint
ALTER TABLE "log_lifecycle"."validation_issue_comment_reference" ADD CONSTRAINT "validation_issue_comment_reference_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "core"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "log_lifecycle"."validation_issue_comment_reference" ADD CONSTRAINT "validation_issue_comment_reference_attachment_id_voc_attachments_id_fk" FOREIGN KEY ("attachment_id") REFERENCES "voc"."voc_attachments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "log_lifecycle"."validation_issue_comment_reference" ADD CONSTRAINT "validation_issue_comment_reference_comment_fk" FOREIGN KEY ("workspace_id","issue_id","comment_id") REFERENCES "log_lifecycle"."validation_issue_comment"("workspace_id","issue_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "validation_issue_comment_reference_attachment_idx" ON "log_lifecycle"."validation_issue_comment_reference" USING btree ("attachment_id");--> statement-breakpoint
-- #3807 d: a comment's row citations are written with the comment and never change; insert-only for the app role like it.
GRANT ALL ON log_lifecycle.validation_issue_comment_reference TO platform_migrate;--> statement-breakpoint
GRANT SELECT, INSERT ON log_lifecycle.validation_issue_comment_reference TO platform_app;--> statement-breakpoint
CREATE TRIGGER validation_issue_comment_reference_append_only BEFORE UPDATE OR DELETE ON log_lifecycle.validation_issue_comment_reference FOR EACH ROW EXECUTE FUNCTION log_lifecycle.validation_issue_append_only_guard();
