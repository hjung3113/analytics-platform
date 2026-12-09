-- #3764: Keep deleted saved views and their shares and defaults in separate tables for undo.
-- Tombstones have no foreign keys so they can outlive the rows they reference.
-- Rollback: none for the backend (additive). Drop the four tombstone tables in the release that removes them.
CREATE TABLE "platform"."saved_view_deletion_defaults" (
	"view_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"menu_key" text NOT NULL,
	CONSTRAINT "saved_view_deletion_defaults_pkey" PRIMARY KEY("view_id","workspace_id","actor_id","menu_key")
);
--> statement-breakpoint
CREATE TABLE "platform"."saved_view_deletion_group_shares" (
	"view_id" uuid NOT NULL,
	"group_id" uuid NOT NULL,
	CONSTRAINT "saved_view_deletion_group_shares_view_id_group_id_pk" PRIMARY KEY("view_id","group_id")
);
--> statement-breakpoint
CREATE TABLE "platform"."saved_view_deletion_people" (
	"view_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	CONSTRAINT "saved_view_deletion_people_view_id_actor_id_pk" PRIMARY KEY("view_id","actor_id")
);
--> statement-breakpoint
CREATE TABLE "platform"."saved_view_deletions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"owner_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"menu_id" text,
	"my_menu" boolean DEFAULT false NOT NULL,
	"name" text NOT NULL,
	"content" jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_at_ms" bigint NOT NULL,
	"visibility_kind" text DEFAULT 'private' NOT NULL,
	"approval" text DEFAULT 'none' NOT NULL,
	"approval_note" text,
	"pending" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone NOT NULL,
	"deleted_by" uuid NOT NULL
);
--> statement-breakpoint
REVOKE ALL ON platform.saved_view_deletions, platform.saved_view_deletion_people,
  platform.saved_view_deletion_group_shares, platform.saved_view_deletion_defaults FROM PUBLIC;
--> statement-breakpoint
GRANT ALL ON platform.saved_view_deletions, platform.saved_view_deletion_people,
  platform.saved_view_deletion_group_shares, platform.saved_view_deletion_defaults TO platform_migrate;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON platform.saved_view_deletions, platform.saved_view_deletion_people,
  platform.saved_view_deletion_group_shares, platform.saved_view_deletion_defaults TO platform_app;
