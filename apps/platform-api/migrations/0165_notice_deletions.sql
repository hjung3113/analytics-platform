-- Notice delete tombstone (#3764, ADR-0183 rule 8). Deleting a notice runs at once and is undone from a toast as a
-- server write, so the row has to survive the delete. It survives HERE, not in `platform.notices`: a delete moves the
-- row into this table (same id and columns, plus `deleted_at` and `deleted_by`) and removes it from `platform.notices`;
-- `POST /api/v1/platform/notices/restore` moves it back with the same id and `revision` + 1.
-- Why not a `deleted_at` column on platform.notices (ADR-0177): an image-only rollback runs the previous backend on
-- this schema, and that backend reads platform.notices without the filter, so a soft-deleted notice would be listed
-- and served to Home again. With the row moved, the previous backend is right after a rollback: a deleted notice is
-- just gone. This table is additive, so the rollback needs no schema step. `platform.notices` is unchanged.
-- The tombstone holds the notice body and has no read path, no audit detail and no receipt body: only restore reads it,
-- and it is scoped to the session's workspace like every notice statement. Tombstones are kept (no purge job).
-- No index: the primary key names the only lookup. platform_app gets SELECT, INSERT, UPDATE, DELETE: restore locks the
-- tombstone with `SELECT ... FOR UPDATE`, which needs the UPDATE privilege (the row lock an edit or delete of a live
-- notice takes on platform.notices); no statement updates a tombstone.
-- Rollback: none for the backend (additive); to drop the table with the release that removes it:
--   DROP TABLE "platform"."notice_deletions";
CREATE TABLE "platform"."notice_deletions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"author_actor_id" uuid NOT NULL,
	"title_ko" text NOT NULL,
	"title_en" text NOT NULL,
	"content_ko" text NOT NULL,
	"content_en" text NOT NULL,
	"scope_id" text,
	"until" timestamp NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone NOT NULL,
	"deleted_by" uuid NOT NULL,
	CONSTRAINT "notice_deletions_revision_check" CHECK ("platform"."notice_deletions"."revision" >= 1),
	CONSTRAINT "notice_deletions_title_ko_check" CHECK (char_length("platform"."notice_deletions"."title_ko") <= 200),
	CONSTRAINT "notice_deletions_title_en_check" CHECK (char_length("platform"."notice_deletions"."title_en") <= 200),
	CONSTRAINT "notice_deletions_content_ko_check" CHECK (char_length("platform"."notice_deletions"."content_ko") <= 10000),
	CONSTRAINT "notice_deletions_content_en_check" CHECK (char_length("platform"."notice_deletions"."content_en") <= 10000)
);
--> statement-breakpoint
ALTER TABLE "platform"."notice_deletions" ADD CONSTRAINT "notice_deletions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "core"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform"."notice_deletions" ADD CONSTRAINT "notice_deletions_author_actor_id_actors_id_fk" FOREIGN KEY ("author_actor_id") REFERENCES "core"."actors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform"."notice_deletions" ADD CONSTRAINT "notice_deletions_deleted_by_actors_id_fk" FOREIGN KEY ("deleted_by") REFERENCES "core"."actors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
GRANT ALL ON platform.notice_deletions TO platform_migrate;
GRANT SELECT, INSERT, UPDATE, DELETE ON platform.notice_deletions TO platform_app;
