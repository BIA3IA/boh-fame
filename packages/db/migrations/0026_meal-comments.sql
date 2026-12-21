CREATE TYPE "public"."meal_comment_kind" AS ENUM('text', 'moved', 'recipe_changed');--> statement-breakpoint
CREATE TABLE "meal_comment_reads" (
	"meal_id" uuid NOT NULL,
	"house_member_id" uuid NOT NULL,
	"seen_at" timestamp with time zone NOT NULL,
	CONSTRAINT "meal_comment_reads_meal_id_house_member_id_pk" PRIMARY KEY("meal_id","house_member_id")
);
--> statement-breakpoint
CREATE TABLE "meal_comments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"meal_id" uuid NOT NULL,
	"author_member_id" uuid,
	"actor_member_id" uuid,
	"kind" "meal_comment_kind" NOT NULL,
	"body" text,
	"payload" jsonb,
	"edited_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	"removed_at" timestamp with time zone,
	"removed_by_member_id" uuid,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "meal_comments_text_shape" CHECK ("meal_comments"."kind" <> 'text' or ("meal_comments"."author_member_id" is not null and "meal_comments"."actor_member_id" is null and ("meal_comments"."body" is not null or "meal_comments"."removed_at" is not null))),
	CONSTRAINT "meal_comments_system_shape" CHECK ("meal_comments"."kind" = 'text' or ("meal_comments"."author_member_id" is null and "meal_comments"."body" is null)),
	CONSTRAINT "meal_comments_body_len" CHECK ("meal_comments"."body" is null or char_length("meal_comments"."body") between 1 and 500)
);
--> statement-breakpoint
ALTER TABLE "meal_comment_reads" ADD CONSTRAINT "meal_comment_reads_meal_id_meals_id_fk" FOREIGN KEY ("meal_id") REFERENCES "public"."meals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meal_comment_reads" ADD CONSTRAINT "meal_comment_reads_house_member_id_house_members_id_fk" FOREIGN KEY ("house_member_id") REFERENCES "public"."house_members"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meal_comments" ADD CONSTRAINT "meal_comments_meal_id_meals_id_fk" FOREIGN KEY ("meal_id") REFERENCES "public"."meals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meal_comments" ADD CONSTRAINT "meal_comments_author_member_id_house_members_id_fk" FOREIGN KEY ("author_member_id") REFERENCES "public"."house_members"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meal_comments" ADD CONSTRAINT "meal_comments_actor_member_id_house_members_id_fk" FOREIGN KEY ("actor_member_id") REFERENCES "public"."house_members"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meal_comments" ADD CONSTRAINT "meal_comments_removed_by_member_id_house_members_id_fk" FOREIGN KEY ("removed_by_member_id") REFERENCES "public"."house_members"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "meal_comment_reads_member_idx" ON "meal_comment_reads" USING btree ("house_member_id");--> statement-breakpoint
CREATE INDEX "meal_comments_meal_created_idx" ON "meal_comments" USING btree ("meal_id","created_at");--> statement-breakpoint
CREATE INDEX "meal_comments_author_idx" ON "meal_comments" USING btree ("author_member_id");--> statement-breakpoint
CREATE INDEX "meal_comments_actor_idx" ON "meal_comments" USING btree ("actor_member_id");--> statement-breakpoint
CREATE INDEX "meal_comments_removed_by_idx" ON "meal_comments" USING btree ("removed_by_member_id");--> statement-breakpoint
CREATE INDEX "meal_comments_deleted_idx" ON "meal_comments" USING btree ("deleted_at");--> statement-breakpoint
CREATE INDEX "meal_comments_removed_idx" ON "meal_comments" USING btree ("removed_at");