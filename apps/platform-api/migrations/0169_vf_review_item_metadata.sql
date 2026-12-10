-- #3933: Store the optional VF review-item metadata: a recommendation (class and excerpt-class text), the stable key and the log references.
-- A key is unique per workspace, request and revision where set. Existing items read as keyless, without a recommendation.
-- Rollback: none for the backend (additive: three nullable columns and a partial unique index); drop them with the release that removes the fields.
ALTER TABLE "log_lifecycle"."vf_review_item" ADD COLUMN "recommendation" jsonb;--> statement-breakpoint
ALTER TABLE "log_lifecycle"."vf_review_item" ADD COLUMN "stable_key" text;--> statement-breakpoint
ALTER TABLE "log_lifecycle"."vf_review_item" ADD COLUMN "log_refs" jsonb;--> statement-breakpoint
CREATE UNIQUE INDEX "vf_review_item_stable_key_uq" ON "log_lifecycle"."vf_review_item" USING btree ("workspace_id","request_id","verdict_revision","stable_key") WHERE "log_lifecycle"."vf_review_item"."stable_key" is not null;