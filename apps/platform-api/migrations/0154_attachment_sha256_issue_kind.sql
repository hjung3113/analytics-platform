ALTER TABLE "voc"."voc_attachments" DROP CONSTRAINT "voc_attachments_parent_kind_check";--> statement-breakpoint
ALTER TABLE "voc"."voc_attachments" ADD COLUMN "sha256" text;--> statement-breakpoint
ALTER TABLE "voc"."voc_attachments" ADD CONSTRAINT "voc_attachments_sha256_check" CHECK ("voc"."voc_attachments"."sha256" ~ '^[0-9a-f]{64}$');--> statement-breakpoint
ALTER TABLE "voc"."voc_attachments" ADD CONSTRAINT "voc_attachments_parent_kind_check" CHECK ((("voc"."voc_attachments"."parent_kind" is null and "voc"."voc_attachments"."parent_id" is null)
        or ("voc"."voc_attachments"."parent_kind" = 'voc' and "voc"."voc_attachments"."parent_id" is null)
        or ("voc"."voc_attachments"."parent_kind" = 'validation_round' and "voc"."voc_attachments"."parent_id" is not null
            and "voc"."voc_attachments"."voc_id" is null and "voc"."voc_attachments"."comment_id" is null)
        or ("voc"."voc_attachments"."parent_kind" = 'validation_issue' and "voc"."voc_attachments"."parent_id" is not null
            and "voc"."voc_attachments"."voc_id" is null and "voc"."voc_attachments"."comment_id" is null)) is true);