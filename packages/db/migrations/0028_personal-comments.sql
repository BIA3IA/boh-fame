ALTER TABLE "meal_comments" DROP CONSTRAINT "meal_comments_text_shape";--> statement-breakpoint
ALTER TABLE "meal_comments" DROP CONSTRAINT "meal_comments_system_shape";--> statement-breakpoint
ALTER TABLE "meal_comment_reads" DROP CONSTRAINT "meal_comment_reads_meal_id_house_member_id_pk";--> statement-breakpoint
ALTER TABLE "meal_comment_reads" ALTER COLUMN "house_member_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "meal_comment_reads" ADD COLUMN "principal_id" uuid;--> statement-breakpoint
ALTER TABLE "meal_comments" ADD COLUMN "author_principal_id" uuid;--> statement-breakpoint
ALTER TABLE "meal_comment_reads" ADD CONSTRAINT "meal_comment_reads_principal_id_principals_id_fk" FOREIGN KEY ("principal_id") REFERENCES "public"."principals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meal_comments" ADD CONSTRAINT "meal_comments_author_principal_id_principals_id_fk" FOREIGN KEY ("author_principal_id") REFERENCES "public"."principals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "meal_comment_reads_member_uq" ON "meal_comment_reads" USING btree ("meal_id","house_member_id");--> statement-breakpoint
CREATE UNIQUE INDEX "meal_comment_reads_principal_uq" ON "meal_comment_reads" USING btree ("meal_id","principal_id");--> statement-breakpoint
CREATE INDEX "meal_comments_principal_idx" ON "meal_comments" USING btree ("author_principal_id");--> statement-breakpoint
ALTER TABLE "meal_comment_reads" ADD CONSTRAINT "meal_comment_reads_reader" CHECK (num_nonnulls("meal_comment_reads"."house_member_id", "meal_comment_reads"."principal_id") = 1);--> statement-breakpoint
ALTER TABLE "meal_comments" ADD CONSTRAINT "meal_comments_text_shape" CHECK ("meal_comments"."kind" <> 'text' or (num_nonnulls("meal_comments"."author_member_id", "meal_comments"."author_principal_id") = 1 and "meal_comments"."actor_member_id" is null and ("meal_comments"."body" is not null or "meal_comments"."removed_at" is not null)));--> statement-breakpoint
ALTER TABLE "meal_comments" ADD CONSTRAINT "meal_comments_system_shape" CHECK ("meal_comments"."kind" = 'text' or ("meal_comments"."author_member_id" is null and "meal_comments"."author_principal_id" is null and "meal_comments"."body" is null));