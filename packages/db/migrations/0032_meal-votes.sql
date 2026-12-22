CREATE TYPE "public"."meal_vote_close_rule" AS ENUM('evening_before', 'morning_of', 'manual');--> statement-breakpoint
CREATE TABLE "meal_option_votes" (
	"option_id" uuid NOT NULL,
	"house_member_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "meal_option_votes_option_id_house_member_id_pk" PRIMARY KEY("option_id","house_member_id")
);
--> statement-breakpoint
ALTER TABLE "meal_option_rounds" ADD COLUMN "close_rule" "meal_vote_close_rule";--> statement-breakpoint
ALTER TABLE "meal_option_rounds" ADD COLUMN "closes_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "meal_option_votes" ADD CONSTRAINT "meal_option_votes_option_id_meal_options_id_fk" FOREIGN KEY ("option_id") REFERENCES "public"."meal_options"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meal_option_votes" ADD CONSTRAINT "meal_option_votes_house_member_id_house_members_id_fk" FOREIGN KEY ("house_member_id") REFERENCES "public"."house_members"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "meal_option_votes_member_idx" ON "meal_option_votes" USING btree ("house_member_id");--> statement-breakpoint
CREATE INDEX "meal_option_rounds_closes_idx" ON "meal_option_rounds" USING btree ("closes_at") WHERE "meal_option_rounds"."closed_at" is null and "meal_option_rounds"."closes_at" is not null;--> statement-breakpoint
ALTER TABLE "meal_option_rounds" ADD CONSTRAINT "meal_option_rounds_deadline" CHECK (("meal_option_rounds"."closes_at" is null) = ("meal_option_rounds"."close_rule" is null or "meal_option_rounds"."close_rule" = 'manual'));