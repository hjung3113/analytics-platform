CREATE TABLE "platform"."share_snapshots" (
	"id" varchar(16) PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"menu_id" text NOT NULL,
	"href" text NOT NULL,
	"issuer_id" uuid NOT NULL,
	"issued_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "platform"."share_snapshots" ADD CONSTRAINT "share_snapshots_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "core"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform"."share_snapshots" ADD CONSTRAINT "share_snapshots_issuer_id_actors_id_fk" FOREIGN KEY ("issuer_id") REFERENCES "core"."actors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "share_snapshots_expiry_idx" ON "platform"."share_snapshots" USING btree ("workspace_id","expires_at");--> statement-breakpoint
CREATE INDEX "share_snapshots_issuer_idx" ON "platform"."share_snapshots" USING btree ("workspace_id","issuer_id");
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON platform.share_snapshots TO platform_app;
