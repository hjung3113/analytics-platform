ALTER TABLE "voc"."voc_attachments" ADD COLUMN "erase_requested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "voc"."voc_attachments" ADD COLUMN "bytes_erased_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "voc_attachments_erase_idx" ON "voc"."voc_attachments" USING btree ("id") WHERE "voc"."voc_attachments"."erase_requested_at" IS NOT NULL AND "voc"."voc_attachments"."bytes_erased_at" IS NULL;--> statement-breakpoint
ALTER TABLE "voc"."voc_attachments" ADD CONSTRAINT "voc_attachments_erase_check" CHECK (("voc"."voc_attachments"."erase_requested_at" is null or "voc"."voc_attachments"."archived_at" is not null)
        and ("voc"."voc_attachments"."bytes_erased_at" is null or "voc"."voc_attachments"."erase_requested_at" is not null));