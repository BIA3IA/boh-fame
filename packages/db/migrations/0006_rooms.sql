CREATE TYPE "public"."room_member_role" AS ENUM('host', 'member');--> statement-breakpoint
CREATE TYPE "public"."room_member_state" AS ENUM('active', 'left', 'removed');--> statement-breakpoint
CREATE TYPE "public"."room_mode" AS ENUM('vote', 'wheel');--> statement-breakpoint
CREATE TYPE "public"."room_state" AS ENUM('lobby', 'voting', 'chosen', 'closed');--> statement-breakpoint
CREATE TYPE "public"."round_status" AS ENUM('voting', 'chosen', 'invalidated');--> statement-breakpoint
CREATE TYPE "public"."vote_value" AS ENUM('yes', 'maybe', 'no');--> statement-breakpoint
CREATE TYPE "public"."wheel_pick_kind" AS ENUM('recipe', 'text');--> statement-breakpoint
CREATE TABLE "room_invites" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"room_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "room_members" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"room_id" uuid NOT NULL,
	"principal_id" uuid NOT NULL,
	"display_name" text NOT NULL,
	"role" "room_member_role" NOT NULL,
	"state" "room_member_state" DEFAULT 'active' NOT NULL,
	"constraints" jsonb DEFAULT '{"diet":null,"excludedIngredientIds":[]}'::jsonb NOT NULL,
	"joined_at" timestamp with time zone DEFAULT now() NOT NULL,
	"left_at" timestamp with time zone,
	"version" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "room_members_name_len" CHECK (char_length("room_members"."display_name") between 1 and 40)
);
--> statement-breakpoint
CREATE TABLE "room_recipe_shares" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"room_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"recipe_id" uuid NOT NULL,
	"recipe_version_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "room_shared_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"room_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"ingredient_id" uuid NOT NULL,
	"quantity_state" "lot_quantity_state" NOT NULL,
	"quantity" numeric(20, 6),
	"unit" "unit",
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "room_shared_items_qty" CHECK (("room_shared_items"."quantity" is null) = ("room_shared_items"."unit" is null))
);
--> statement-breakpoint
CREATE TABLE "rooms" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"host_principal_id" uuid NOT NULL,
	"name" text,
	"mode" "room_mode" DEFAULT 'vote' NOT NULL,
	"state" "room_state" DEFAULT 'lobby' NOT NULL,
	"settings" jsonb NOT NULL,
	"active_round_id" uuid,
	"chosen_candidate_id" uuid,
	"notice" text,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"closed_at" timestamp with time zone,
	CONSTRAINT "rooms_name_len" CHECK ("rooms"."name" is null or char_length("rooms"."name") between 1 and 80)
);
--> statement-breakpoint
CREATE TABLE "round_candidates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"round_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"recipe_id" uuid,
	"recipe_version_id" uuid,
	"summary" jsonb NOT NULL,
	"quote_id" uuid
);
--> statement-breakpoint
CREATE TABLE "round_members" (
	"round_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	CONSTRAINT "round_members_round_id_member_id_pk" PRIMARY KEY("round_id","member_id")
);
--> statement-breakpoint
CREATE TABLE "rounds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"room_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"status" "round_status" DEFAULT 'voting' NOT NULL,
	"settings_snapshot" jsonb NOT NULL,
	"invalidated_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "votes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"round_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"candidate_id" uuid NOT NULL,
	"value" "vote_value" NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wheel_draws" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"room_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"entries" jsonb NOT NULL,
	"winner_index" integer NOT NULL,
	"drawn_by_member_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wheel_draws_winner_nonneg" CHECK ("wheel_draws"."winner_index" >= 0)
);
--> statement-breakpoint
CREATE TABLE "wheel_picks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"room_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"kind" "wheel_pick_kind" NOT NULL,
	"recipe_id" uuid,
	"recipe_version_id" uuid,
	"title" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wheel_picks_title_len" CHECK (char_length("wheel_picks"."title") between 1 and 160),
	CONSTRAINT "wheel_picks_kind_recipe" CHECK (("wheel_picks"."kind" = 'recipe') = ("wheel_picks"."recipe_version_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "shopping_lists" ADD COLUMN "room_id" uuid;--> statement-breakpoint
ALTER TABLE "room_invites" ADD CONSTRAINT "room_invites_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_members" ADD CONSTRAINT "room_members_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_members" ADD CONSTRAINT "room_members_principal_id_principals_id_fk" FOREIGN KEY ("principal_id") REFERENCES "public"."principals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_recipe_shares" ADD CONSTRAINT "room_recipe_shares_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_recipe_shares" ADD CONSTRAINT "room_recipe_shares_member_id_room_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."room_members"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_recipe_shares" ADD CONSTRAINT "room_recipe_shares_recipe_id_recipes_id_fk" FOREIGN KEY ("recipe_id") REFERENCES "public"."recipes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_recipe_shares" ADD CONSTRAINT "room_recipe_shares_recipe_version_id_recipe_versions_id_fk" FOREIGN KEY ("recipe_version_id") REFERENCES "public"."recipe_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_shared_items" ADD CONSTRAINT "room_shared_items_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_shared_items" ADD CONSTRAINT "room_shared_items_member_id_room_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."room_members"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_shared_items" ADD CONSTRAINT "room_shared_items_ingredient_id_ingredients_id_fk" FOREIGN KEY ("ingredient_id") REFERENCES "public"."ingredients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rooms" ADD CONSTRAINT "rooms_host_principal_id_principals_id_fk" FOREIGN KEY ("host_principal_id") REFERENCES "public"."principals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rooms" ADD CONSTRAINT "rooms_active_round_id_rounds_id_fk" FOREIGN KEY ("active_round_id") REFERENCES "public"."rounds"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rooms" ADD CONSTRAINT "rooms_chosen_candidate_id_round_candidates_id_fk" FOREIGN KEY ("chosen_candidate_id") REFERENCES "public"."round_candidates"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "round_candidates" ADD CONSTRAINT "round_candidates_round_id_rounds_id_fk" FOREIGN KEY ("round_id") REFERENCES "public"."rounds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "round_candidates" ADD CONSTRAINT "round_candidates_recipe_id_recipes_id_fk" FOREIGN KEY ("recipe_id") REFERENCES "public"."recipes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "round_candidates" ADD CONSTRAINT "round_candidates_recipe_version_id_recipe_versions_id_fk" FOREIGN KEY ("recipe_version_id") REFERENCES "public"."recipe_versions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "round_candidates" ADD CONSTRAINT "round_candidates_quote_id_quotes_id_fk" FOREIGN KEY ("quote_id") REFERENCES "public"."quotes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "round_members" ADD CONSTRAINT "round_members_round_id_rounds_id_fk" FOREIGN KEY ("round_id") REFERENCES "public"."rounds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "round_members" ADD CONSTRAINT "round_members_member_id_room_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."room_members"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rounds" ADD CONSTRAINT "rounds_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "votes" ADD CONSTRAINT "votes_round_id_rounds_id_fk" FOREIGN KEY ("round_id") REFERENCES "public"."rounds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "votes" ADD CONSTRAINT "votes_member_id_room_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."room_members"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "votes" ADD CONSTRAINT "votes_candidate_id_round_candidates_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."round_candidates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wheel_draws" ADD CONSTRAINT "wheel_draws_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wheel_draws" ADD CONSTRAINT "wheel_draws_drawn_by_member_id_room_members_id_fk" FOREIGN KEY ("drawn_by_member_id") REFERENCES "public"."room_members"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wheel_picks" ADD CONSTRAINT "wheel_picks_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wheel_picks" ADD CONSTRAINT "wheel_picks_member_id_room_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."room_members"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wheel_picks" ADD CONSTRAINT "wheel_picks_recipe_id_recipes_id_fk" FOREIGN KEY ("recipe_id") REFERENCES "public"."recipes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wheel_picks" ADD CONSTRAINT "wheel_picks_recipe_version_id_recipe_versions_id_fk" FOREIGN KEY ("recipe_version_id") REFERENCES "public"."recipe_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "room_invites_token_hash_uq" ON "room_invites" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "room_invites_room_idx" ON "room_invites" USING btree ("room_id");--> statement-breakpoint
CREATE UNIQUE INDEX "room_members_room_principal_uq" ON "room_members" USING btree ("room_id","principal_id");--> statement-breakpoint
CREATE INDEX "room_members_principal_idx" ON "room_members" USING btree ("principal_id");--> statement-breakpoint
CREATE UNIQUE INDEX "room_recipe_shares_version_uq" ON "room_recipe_shares" USING btree ("room_id","recipe_version_id");--> statement-breakpoint
CREATE INDEX "room_recipe_shares_member_idx" ON "room_recipe_shares" USING btree ("member_id");--> statement-breakpoint
CREATE INDEX "room_shared_items_room_idx" ON "room_shared_items" USING btree ("room_id");--> statement-breakpoint
CREATE INDEX "rooms_host_idx" ON "rooms" USING btree ("host_principal_id");--> statement-breakpoint
CREATE INDEX "rooms_expires_idx" ON "rooms" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "round_candidates_position_uq" ON "round_candidates" USING btree ("round_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "rounds_room_revision_uq" ON "rounds" USING btree ("room_id","revision");--> statement-breakpoint
CREATE UNIQUE INDEX "votes_round_member_candidate_uq" ON "votes" USING btree ("round_id","member_id","candidate_id");--> statement-breakpoint
CREATE UNIQUE INDEX "wheel_draws_room_seq_uq" ON "wheel_draws" USING btree ("room_id","seq");--> statement-breakpoint
CREATE UNIQUE INDEX "wheel_picks_room_member_uq" ON "wheel_picks" USING btree ("room_id","member_id");--> statement-breakpoint
ALTER TABLE "shopping_lists" ADD CONSTRAINT "shopping_lists_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "shopping_lists_room_uq" ON "shopping_lists" USING btree ("room_id") WHERE "shopping_lists"."room_id" is not null;