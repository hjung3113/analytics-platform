CREATE TABLE "platform"."address_states" (
	"workspace_id" uuid NOT NULL,
	"id" varchar(16) NOT NULL,
	"menu_id" text NOT NULL,
	"href" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"last_used_at" timestamp with time zone NOT NULL,
	CONSTRAINT "address_states_workspace_id_id_pk" PRIMARY KEY("workspace_id","id")
);
--> statement-breakpoint
ALTER TABLE "platform"."address_states" ADD CONSTRAINT "address_states_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "core"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "address_states_expiry_idx" ON "platform"."address_states" USING btree ("workspace_id","last_used_at");
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON platform.address_states TO platform_app;
--> statement-breakpoint
GRANT UPDATE (last_used_at) ON platform.address_states TO platform_app;
--> statement-breakpoint
INSERT INTO pgboss.queue (
  name, policy, retry_limit, retry_delay, retry_backoff, retry_delay_max,
  expire_seconds, retention_seconds, deletion_seconds, warning_queued,
  dead_letter, partition, table_name, heartbeat_seconds
) VALUES (
  'platform.address_states_purge', 'standard', 5, 30, true, NULL,
  900, 1209600, 604800, 0, NULL, false, 'job_common', NULL
)
ON CONFLICT DO NOTHING;
