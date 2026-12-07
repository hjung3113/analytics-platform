CREATE TABLE "log_lifecycle"."validation_issue_counter" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"last_issue_no" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "log_lifecycle"."validation_issue_number" (
	"workspace_id" uuid NOT NULL,
	"issue_id" uuid PRIMARY KEY NOT NULL,
	"display_no" integer NOT NULL,
	CONSTRAINT "validation_issue_number_workspace_display_no_uq" UNIQUE("workspace_id","display_no"),
	CONSTRAINT "validation_issue_number_display_no_check" CHECK ("log_lifecycle"."validation_issue_number"."display_no" > 0)
);
--> statement-breakpoint
ALTER TABLE "log_lifecycle"."validation_issue_comment" ADD COLUMN "body_rich_content" jsonb;--> statement-breakpoint
ALTER TABLE "log_lifecycle"."validation_issue_counter" ADD CONSTRAINT "validation_issue_counter_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "core"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "log_lifecycle"."validation_issue_number" ADD CONSTRAINT "validation_issue_number_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "core"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "log_lifecycle"."validation_issue_number" ADD CONSTRAINT "validation_issue_number_issue_fk" FOREIGN KEY ("workspace_id","issue_id") REFERENCES "log_lifecycle"."validation_issue"("workspace_id","id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
-- #3763a: per-workspace VI-n counter and append-only display numbers (ADR-0177: no UPDATE on validation_issue).
GRANT ALL ON log_lifecycle.validation_issue_counter TO platform_migrate;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE (last_issue_no) ON log_lifecycle.validation_issue_counter TO platform_app;
--> statement-breakpoint
GRANT ALL ON log_lifecycle.validation_issue_number TO platform_migrate;
--> statement-breakpoint
GRANT SELECT, INSERT ON log_lifecycle.validation_issue_number TO platform_app;
--> statement-breakpoint
CREATE TRIGGER validation_issue_number_append_only BEFORE UPDATE OR DELETE ON log_lifecycle.validation_issue_number FOR EACH ROW EXECUTE FUNCTION log_lifecycle.validation_issue_append_only_guard();
--> statement-breakpoint
-- BACKFILL_ISSUE_NUMBERS begin
INSERT INTO log_lifecycle.validation_issue_number (workspace_id, issue_id, display_no)
SELECT workspace_id, id, row_number() OVER (PARTITION BY workspace_id ORDER BY created_at, id)::integer
FROM log_lifecycle.validation_issue;
--> statement-breakpoint
INSERT INTO log_lifecycle.validation_issue_counter (workspace_id, last_issue_no)
SELECT workspace_id, max(display_no)::integer
FROM log_lifecycle.validation_issue_number
GROUP BY workspace_id
ON CONFLICT (workspace_id) DO UPDATE
  SET last_issue_no = GREATEST(log_lifecycle.validation_issue_counter.last_issue_no, EXCLUDED.last_issue_no);
-- BACKFILL_ISSUE_NUMBERS end
--> statement-breakpoint
-- Runs as the inserting role (no SECURITY DEFINER); app grants on counter + number suffice so a rolled-back previous backend still numbers inserts.
CREATE FUNCTION log_lifecycle.validation_issue_assign_number() RETURNS trigger LANGUAGE plpgsql AS $fn$
DECLARE
  next_no integer;
BEGIN
  INSERT INTO log_lifecycle.validation_issue_counter (workspace_id, last_issue_no)
  VALUES (NEW.workspace_id, 1)
  ON CONFLICT (workspace_id) DO UPDATE
    SET last_issue_no = log_lifecycle.validation_issue_counter.last_issue_no + 1
  RETURNING last_issue_no INTO next_no;

  INSERT INTO log_lifecycle.validation_issue_number (workspace_id, issue_id, display_no)
  VALUES (NEW.workspace_id, NEW.id, next_no);

  RETURN NEW;
END
$fn$;
--> statement-breakpoint
CREATE TRIGGER validation_issue_assign_number AFTER INSERT ON log_lifecycle.validation_issue FOR EACH ROW EXECUTE FUNCTION log_lifecycle.validation_issue_assign_number();
