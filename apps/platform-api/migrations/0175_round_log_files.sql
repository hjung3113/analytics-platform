CREATE TABLE "log_lifecycle"."round_log_file" (
	"workspace_id" uuid NOT NULL,
	"round_id" uuid NOT NULL,
	"attachment_id" uuid NOT NULL,
	"entry_order" integer NOT NULL,
	"entry_name" text NOT NULL,
	"content_sha256" text NOT NULL,
	"line_count" integer NOT NULL,
	"inflated_bytes" integer NOT NULL,
	CONSTRAINT "round_log_file_pkey" PRIMARY KEY("workspace_id","round_id","entry_order"),
	CONSTRAINT "round_log_file_bounds_check" CHECK ("log_lifecycle"."round_log_file"."entry_order" between 1 and 1000 and char_length("log_lifecycle"."round_log_file"."entry_name") between 1 and 987
      and "log_lifecycle"."round_log_file"."content_sha256" ~ '^[0-9a-f]{64}$' and "log_lifecycle"."round_log_file"."inflated_bytes" between 0 and 134217728
      and "log_lifecycle"."round_log_file"."line_count" between 0 and "log_lifecycle"."round_log_file"."inflated_bytes")
);
--> statement-breakpoint
ALTER TABLE "log_lifecycle"."development_event" DROP CONSTRAINT "development_event_kind_check";--> statement-breakpoint
ALTER TABLE "voc"."voc_attachments" DROP CONSTRAINT "voc_attachments_parent_kind_check";--> statement-breakpoint
ALTER TABLE "log_lifecycle"."round_log_file" ADD CONSTRAINT "round_log_file_attachment_id_voc_attachments_id_fk" FOREIGN KEY ("attachment_id") REFERENCES "voc"."voc_attachments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "log_lifecycle"."round_log_file" ADD CONSTRAINT "round_log_file_round_fk" FOREIGN KEY ("workspace_id","round_id") REFERENCES "log_lifecycle"."validation_round"("workspace_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "log_lifecycle"."development_event" ADD CONSTRAINT "development_event_kind_check" CHECK ("log_lifecycle"."development_event"."kind" in ('created','stage_changed','owner_changed','target_changed','cancelled','reopened','gate_decided','round_logs_opened'));--> statement-breakpoint
ALTER TABLE "voc"."voc_attachments" ADD COLUMN "archive_entries" jsonb;--> statement-breakpoint
ALTER TABLE "voc"."voc_attachments" ADD COLUMN "archive_entry_count" integer;--> statement-breakpoint
ALTER TABLE "voc"."voc_attachments" ADD COLUMN "archive_inflated_bytes" bigint;--> statement-breakpoint
ALTER TABLE "voc"."voc_attachments" ADD CONSTRAINT "voc_attachments_archive_entries_check" CHECK (("voc"."voc_attachments"."archive_entries" is null and "voc"."voc_attachments"."archive_entry_count" is null and "voc"."voc_attachments"."archive_inflated_bytes" is null) or
        ("voc"."voc_attachments"."intake_profile" = 'log-archive' and "voc"."voc_attachments"."archive_entry_count" is not null and "voc"."voc_attachments"."archive_inflated_bytes" is not null and
          "voc"."voc_attachments"."archive_entry_count" between 1 and 100 and
          "voc"."voc_attachments"."archive_inflated_bytes" between 0 and 2147483648 and
          case when jsonb_typeof("voc"."voc_attachments"."archive_entries") = 'array' then jsonb_array_length("voc"."voc_attachments"."archive_entries") = "voc"."voc_attachments"."archive_entry_count" else false end));--> statement-breakpoint
ALTER TABLE "voc"."voc_attachments" ADD CONSTRAINT "voc_attachments_round_log_profile_check" CHECK ("voc"."voc_attachments"."parent_kind" is distinct from 'validation_round_log' or ("voc"."voc_attachments"."intake_profile" = 'log-archive' and "voc"."voc_attachments"."archive_entries" is not null));--> statement-breakpoint
ALTER TABLE "voc"."voc_attachments" ADD CONSTRAINT "voc_attachments_parent_kind_check" CHECK ((("voc"."voc_attachments"."parent_kind" is null and "voc"."voc_attachments"."parent_id" is null)
        or ("voc"."voc_attachments"."parent_kind" = 'voc' and "voc"."voc_attachments"."parent_id" is null)
        or ("voc"."voc_attachments"."parent_kind" in ('validation_round','validation_round_log') and "voc"."voc_attachments"."parent_id" is not null
            and "voc"."voc_attachments"."voc_id" is null and "voc"."voc_attachments"."comment_id" is null)
        or ("voc"."voc_attachments"."parent_kind" = 'validation_issue' and "voc"."voc_attachments"."parent_id" is not null
            and "voc"."voc_attachments"."voc_id" is null and "voc"."voc_attachments"."comment_id" is null)
        or ("voc"."voc_attachments"."parent_kind" = 'knowledge_item' and "voc"."voc_attachments"."parent_id" is not null
            and "voc"."voc_attachments"."voc_id" is null and "voc"."voc_attachments"."comment_id" is null)
        or ("voc"."voc_attachments"."parent_kind" = 'development_project' and "voc"."voc_attachments"."parent_id" is not null
            and "voc"."voc_attachments"."voc_id" is null and "voc"."voc_attachments"."comment_id" is null)) is true);
--> statement-breakpoint
CREATE INDEX "round_log_file_attachment_idx" ON "log_lifecycle"."round_log_file" USING btree ("attachment_id");
--> statement-breakpoint
GRANT SELECT, INSERT ON log_lifecycle.round_log_file TO platform_app;
--> statement-breakpoint
GRANT ALL ON log_lifecycle.round_log_file TO platform_migrate;
--> statement-breakpoint
CREATE FUNCTION log_lifecycle.round_log_file_guard() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  RAISE EXCEPTION 'round_log_file is append-only' USING ERRCODE = '23514';
END
$fn$;
--> statement-breakpoint
CREATE TRIGGER round_log_file_append_only BEFORE UPDATE OR DELETE ON log_lifecycle.round_log_file
  FOR EACH ROW EXECUTE FUNCTION log_lifecycle.round_log_file_guard();

--> statement-breakpoint
CREATE FUNCTION log_lifecycle.round_log_file_membership_guard() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  PERFORM 1
    FROM voc.voc_attachments a
    JOIN log_lifecycle.validation_round r ON r.workspace_id = NEW.workspace_id AND r.id = NEW.round_id
    WHERE a.id = NEW.attachment_id
      AND a.storage_key LIKE NEW.workspace_id::text || '/%'
      AND a.parent_kind = 'validation_round_log' AND a.parent_id = NEW.round_id
      AND a.intake_profile = 'log-archive' AND a.archived_at IS NULL
      AND r.sample_set->>'sourceOwner' = 'platform-attachment'
      AND (r.sample_set->'files'->(NEW.entry_order - 1)) @> jsonb_build_object(
        'order', NEW.entry_order,
        'fileRef', NEW.attachment_id::text || '#' || NEW.entry_name,
        'sha256', NEW.content_sha256
      )
    FOR SHARE OF a;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'round_log_file must belong to a linked archive and its Round manifest' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$fn$;
--> statement-breakpoint
CREATE TRIGGER round_log_file_membership BEFORE INSERT ON log_lifecycle.round_log_file
  FOR EACH ROW EXECUTE FUNCTION log_lifecycle.round_log_file_membership_guard();
--> statement-breakpoint
CREATE FUNCTION voc.voc_attachment_archive_metadata_guard() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF (OLD.sha256 IS NOT NULL AND NEW.sha256 IS DISTINCT FROM OLD.sha256)
      OR (OLD.archive_entries IS NOT NULL AND (
        NEW.archive_entries IS DISTINCT FROM OLD.archive_entries
        OR NEW.archive_entry_count IS DISTINCT FROM OLD.archive_entry_count
        OR NEW.archive_inflated_bytes IS DISTINCT FROM OLD.archive_inflated_bytes
      )) THEN
      RAISE EXCEPTION 'attachment archive metadata and digest are immutable once set' USING ERRCODE = '23514';
    END IF;
    IF OLD.archive_entries IS NOT NULL THEN
      RETURN NEW;
    END IF;
  END IF;
  -- Verify the total when the manifest is first stored. Routine updates need only the immutability check.
  IF jsonb_typeof(NEW.archive_entries) = 'array' AND NEW.archive_inflated_bytes IS DISTINCT FROM (
    SELECT sum((entry->>'inflatedBytes')::bigint) FROM jsonb_array_elements(NEW.archive_entries) AS entries(entry)
  ) THEN
    RAISE EXCEPTION 'attachment archive inflated byte total must match its entries' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$fn$;
--> statement-breakpoint
CREATE TRIGGER voc_attachment_archive_metadata_immutable BEFORE INSERT OR UPDATE ON voc.voc_attachments
  FOR EACH ROW EXECUTE FUNCTION voc.voc_attachment_archive_metadata_guard();
