-- Notice soft delete (#3764, ADR-0183 rule 8). Deleting a notice runs at once and is undone from a toast as a server
-- write, so the row stays with `deleted_at` stamped instead of being removed; `POST /api/v1/platform/notices/restore`
-- clears it. Every read filters `deleted_at is null`. No index: the table is small and every read is scoped by workspace.
-- Additive only (ADR-0177). platform_app already holds table-level UPDATE on platform.notices (0079), so no grant is added.
-- Rollback: ALTER TABLE "platform"."notices" DROP COLUMN "deleted_at";
ALTER TABLE "platform"."notices" ADD COLUMN "deleted_at" timestamp with time zone;
