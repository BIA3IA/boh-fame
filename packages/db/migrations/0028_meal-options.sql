CREATE TYPE "public"."meal_decided_how" AS ENUM('chosen', 'vote', 'wheel', 'deadline', 'deadline_wheel');--> statement-breakpoint
CREATE TYPE "public"."meal_option_kind" AS ENUM('recipe', 'free');--> statement-breakpoint
CREATE TYPE "public"."meal_option_status" AS ENUM('open', 'chosen', 'discarded', 'withdrawn');--> statement-breakpoint
ALTER TYPE "public"."meal_comment_kind" ADD VALUE 'vote_opened';--> statement-breakpoint
ALTER TYPE "public"."meal_comment_kind" ADD VALUE 'meal_undecided';--> statement-breakpoint
ALTER TYPE "public"."meal_comment_kind" ADD VALUE 'option_added';--> statement-breakpoint
ALTER TYPE "public"."meal_comment_kind" ADD VALUE 'decided';--> statement-breakpoint
ALTER TYPE "public"."meal_comment_kind" ADD VALUE 'vote_unresolved';--> statement-breakpoint
ALTER TYPE "public"."meal_comment_kind" ADD VALUE 'decision_undone';--> statement-breakpoint
ALTER TYPE "public"."meal_kind" ADD VALUE 'undecided';--> statement-breakpoint
CREATE TABLE "meal_option_rounds" (
	"meal_id" uuid NOT NULL,
	"round" smallint NOT NULL,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	"opened_by_principal_id" uuid,
	"closed_at" timestamp with time zone,
	"decided_how" "meal_decided_how",
	"decided_by_principal_id" uuid,
	"chosen_option_id" uuid,
	"decision_snapshot" jsonb,
	"undone_at" timestamp with time zone,
	CONSTRAINT "meal_option_rounds_meal_id_round_pk" PRIMARY KEY("meal_id","round"),
	CONSTRAINT "meal_option_rounds_range" CHECK ("meal_option_rounds"."round" between 1 and 10),
	CONSTRAINT "meal_option_rounds_closed" CHECK (num_nonnulls("meal_option_rounds"."closed_at", "meal_option_rounds"."decided_how", "meal_option_rounds"."decision_snapshot") in (0, 3))
);
--> statement-breakpoint
CREATE TABLE "meal_options" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"meal_id" uuid NOT NULL,
	"round" smallint NOT NULL,
	"position" smallint NOT NULL,
	"kind" "meal_option_kind" NOT NULL,
	"recipe_id" uuid,
	"title" text NOT NULL,
	"dedupe_key" text NOT NULL,
	"was_meal" boolean DEFAULT false NOT NULL,
	"proposed_by_principal_id" uuid,
	"from_option_id" uuid,
	"status" "meal_option_status" DEFAULT 'open' NOT NULL,
	"withdrawn_by_principal_id" uuid,
	"keep_in_history" boolean DEFAULT false NOT NULL,
	"closed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "meal_options_title_len" CHECK (char_length("meal_options"."title") between 1 and case when "meal_options"."kind" = 'free' then 80 else 200 end),
	CONSTRAINT "meal_options_free_shape" CHECK ("meal_options"."kind" <> 'free' or "meal_options"."recipe_id" is null),
	CONSTRAINT "meal_options_closed" CHECK (("meal_options"."status" = 'open') = ("meal_options"."closed_at" is null)),
	CONSTRAINT "meal_options_withdrawn_by" CHECK ("meal_options"."withdrawn_by_principal_id" is null or "meal_options"."status" = 'withdrawn')
);
--> statement-breakpoint
ALTER TABLE "meals" ADD COLUMN "vote_round" smallint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "meals" ADD COLUMN "decided_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "meals" ADD COLUMN "decided_by_principal_id" uuid;--> statement-breakpoint
ALTER TABLE "meals" ADD COLUMN "decided_how" "meal_decided_how";--> statement-breakpoint
ALTER TABLE "meals" ADD COLUMN "decided_version" integer;--> statement-breakpoint
ALTER TABLE "meal_option_rounds" ADD CONSTRAINT "meal_option_rounds_meal_id_meals_id_fk" FOREIGN KEY ("meal_id") REFERENCES "public"."meals"("id") ON DELETE cascade ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;--> statement-breakpoint
ALTER TABLE "meal_option_rounds" ADD CONSTRAINT "meal_option_rounds_opened_by_principal_id_principals_id_fk" FOREIGN KEY ("opened_by_principal_id") REFERENCES "public"."principals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meal_option_rounds" ADD CONSTRAINT "meal_option_rounds_decided_by_principal_id_principals_id_fk" FOREIGN KEY ("decided_by_principal_id") REFERENCES "public"."principals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meal_option_rounds" ADD CONSTRAINT "meal_option_rounds_chosen_option_id_meal_options_id_fk" FOREIGN KEY ("chosen_option_id") REFERENCES "public"."meal_options"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meal_options" ADD CONSTRAINT "meal_options_meal_id_meals_id_fk" FOREIGN KEY ("meal_id") REFERENCES "public"."meals"("id") ON DELETE cascade ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;--> statement-breakpoint
ALTER TABLE "meal_options" ADD CONSTRAINT "meal_options_recipe_id_recipes_id_fk" FOREIGN KEY ("recipe_id") REFERENCES "public"."recipes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meal_options" ADD CONSTRAINT "meal_options_proposed_by_principal_id_principals_id_fk" FOREIGN KEY ("proposed_by_principal_id") REFERENCES "public"."principals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meal_options" ADD CONSTRAINT "meal_options_from_option_id_meal_options_id_fk" FOREIGN KEY ("from_option_id") REFERENCES "public"."meal_options"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meal_options" ADD CONSTRAINT "meal_options_withdrawn_by_principal_id_principals_id_fk" FOREIGN KEY ("withdrawn_by_principal_id") REFERENCES "public"."principals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meal_options" ADD CONSTRAINT "meal_options_round_fk" FOREIGN KEY ("meal_id","round") REFERENCES "public"."meal_option_rounds"("meal_id","round") ON DELETE cascade ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;--> statement-breakpoint
CREATE INDEX "meal_option_rounds_opened_by_idx" ON "meal_option_rounds" USING btree ("opened_by_principal_id");--> statement-breakpoint
CREATE INDEX "meal_option_rounds_decided_by_idx" ON "meal_option_rounds" USING btree ("decided_by_principal_id");--> statement-breakpoint
CREATE INDEX "meal_option_rounds_chosen_idx" ON "meal_option_rounds" USING btree ("chosen_option_id");--> statement-breakpoint
CREATE INDEX "meal_options_meal_idx" ON "meal_options" USING btree ("meal_id","round","position");--> statement-breakpoint
CREATE UNIQUE INDEX "meal_options_open_uq" ON "meal_options" USING btree ("meal_id","dedupe_key") WHERE "meal_options"."status" = 'open';--> statement-breakpoint
CREATE UNIQUE INDEX "meal_options_was_meal_uq" ON "meal_options" USING btree ("meal_id","round") WHERE "meal_options"."was_meal";--> statement-breakpoint
CREATE INDEX "meal_options_proposed_by_idx" ON "meal_options" USING btree ("proposed_by_principal_id");--> statement-breakpoint
CREATE INDEX "meal_options_withdrawn_by_idx" ON "meal_options" USING btree ("withdrawn_by_principal_id");--> statement-breakpoint
CREATE INDEX "meal_options_recipe_idx" ON "meal_options" USING btree ("recipe_id");--> statement-breakpoint
CREATE INDEX "meal_options_from_idx" ON "meal_options" USING btree ("from_option_id");--> statement-breakpoint
CREATE INDEX "meal_options_withdrawn_idx" ON "meal_options" USING btree ("closed_at") WHERE "meal_options"."status" = 'withdrawn';--> statement-breakpoint
ALTER TABLE "meals" ADD CONSTRAINT "meals_decided_by_principal_id_principals_id_fk" FOREIGN KEY ("decided_by_principal_id") REFERENCES "public"."principals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "meals_decided_by_idx" ON "meals" USING btree ("decided_by_principal_id");--> statement-breakpoint
ALTER TABLE "meals" ADD CONSTRAINT "meals_undecided_shape" CHECK ("meals"."kind"::text <> 'undecided' or ("meals"."recipe_id" is null and "meals"."title" = 'Da decidere' and "meals"."decided_at" is null));--> statement-breakpoint
ALTER TABLE "meals" ADD CONSTRAINT "meals_decided_together" CHECK (num_nonnulls("meals"."decided_at", "meals"."decided_how", "meals"."decided_version") in (0, 3));--> statement-breakpoint
ALTER TABLE "meals" ADD CONSTRAINT "meals_vote_round_range" CHECK ("meals"."vote_round" between 0 and 10);