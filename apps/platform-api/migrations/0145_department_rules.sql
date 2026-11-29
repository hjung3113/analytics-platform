CREATE TABLE "permission"."department_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"department" text NOT NULL,
	"group_id" uuid NOT NULL,
	"includes_managed_system" boolean NOT NULL,
	"managed_system_id" uuid,
	"scope_kind" text NOT NULL,
	"scope_site" text,
	"scope_room" text,
	"created_by_actor_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "department_rules_department_check" CHECK (
    "permission"."department_rules"."department" <> '' AND "permission"."department_rules"."department" = btrim("permission"."department_rules"."department", U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF')
  ),
	CONSTRAINT "department_rules_scope_check" CHECK ((
    ("permission"."department_rules"."includes_managed_system" OR "permission"."department_rules"."managed_system_id" IS NULL) AND (
      ("permission"."department_rules"."scope_kind" = 'managed_system' AND "permission"."department_rules"."includes_managed_system" AND "permission"."department_rules"."scope_site" IS NULL AND "permission"."department_rules"."scope_room" IS NULL)
      OR ("permission"."department_rules"."scope_kind" = 'site' AND "permission"."department_rules"."scope_site" IS NOT NULL AND btrim("permission"."department_rules"."scope_site") <> '' AND "permission"."department_rules"."scope_room" IS NULL)
      OR ("permission"."department_rules"."scope_kind" = 'site_room' AND "permission"."department_rules"."scope_site" IS NOT NULL AND btrim("permission"."department_rules"."scope_site") <> ''
        AND "permission"."department_rules"."scope_room" IS NOT NULL AND btrim("permission"."department_rules"."scope_room") <> '')
    )
  ))
);
--> statement-breakpoint
ALTER TABLE "core"."actors" ADD COLUMN "department" text;--> statement-breakpoint
ALTER TABLE "permission"."permission_grants" ADD COLUMN "department_rule_id" uuid;--> statement-breakpoint
ALTER TABLE "permission"."department_rules" ADD CONSTRAINT "department_rules_group_id_permission_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "permission"."permission_groups"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "department_rules_live_uq" ON "permission"."department_rules" USING btree ("workspace_id","department","group_id","includes_managed_system","scope_kind",coalesce("managed_system_id"::text, ''),coalesce("scope_site", ''),coalesce("scope_room", '')) WHERE "permission"."department_rules"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "department_rules_live_group_idx" ON "permission"."department_rules" USING btree ("workspace_id","group_id") WHERE "permission"."department_rules"."deleted_at" IS NULL;--> statement-breakpoint
ALTER TABLE "permission"."permission_grants" ADD CONSTRAINT "permission_grants_department_rule_id_department_rules_id_fk" FOREIGN KEY ("department_rule_id") REFERENCES "permission"."department_rules"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE permission.department_rules ADD CONSTRAINT department_rules_workspace_fk FOREIGN KEY (workspace_id) REFERENCES core.workspaces(id);
--> statement-breakpoint
ALTER TABLE permission.department_rules ADD CONSTRAINT department_rules_creator_fk FOREIGN KEY (created_by_actor_id) REFERENCES core.actors(id);
--> statement-breakpoint
GRANT ALL ON permission.department_rules TO platform_migrate;
--> statement-breakpoint
GRANT SELECT, INSERT ON permission.department_rules TO platform_app;
--> statement-breakpoint
GRANT UPDATE (deleted_at) ON permission.department_rules TO platform_app;
