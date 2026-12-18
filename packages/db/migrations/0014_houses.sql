-- Houses (docs/algoritmi/condivisione.md §9.1): additions only. Every pantry and list of today stays
-- personal (an owner, no house); the backfill statements below were added by hand before this file was
-- ever applied, and running them twice changes nothing.
CREATE TYPE "public"."house_member_role" AS ENUM('admin', 'member');--> statement-breakpoint
CREATE TYPE "public"."house_member_state" AS ENUM('active', 'left', 'removed');--> statement-breakpoint
CREATE TABLE "house_invites" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"house_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"created_by_member_id" uuid NOT NULL,
	"max_uses" integer DEFAULT 1 NOT NULL,
	"uses" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "house_invites_max_uses" CHECK ("house_invites"."max_uses" between 1 and 5),
	CONSTRAINT "house_invites_uses" CHECK ("house_invites"."uses" >= 0 and "house_invites"."uses" <= "house_invites"."max_uses")
);
--> statement-breakpoint
CREATE TABLE "house_members" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"house_id" uuid NOT NULL,
	"principal_id" uuid NOT NULL,
	"display_name" text NOT NULL,
	"role" "house_member_role" DEFAULT 'member' NOT NULL,
	"state" "house_member_state" DEFAULT 'active' NOT NULL,
	"invited_by_member_id" uuid,
	"joined_at" timestamp with time zone DEFAULT now() NOT NULL,
	"left_at" timestamp with time zone,
	"removed_at" timestamp with time zone,
	"version" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "house_members_name_len" CHECK (char_length("house_members"."display_name") between 1 and 40)
);
--> statement-breakpoint
CREATE TABLE "houses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"settings" jsonb DEFAULT '{"membersCanInvite":false}'::jsonb NOT NULL,
	"created_by_principal_id" uuid,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "houses_name_len" CHECK (char_length("houses"."name") between 1 and 60)
);
--> statement-breakpoint
ALTER TABLE "pantries" ALTER COLUMN "owner_principal_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "shopping_lists" ALTER COLUMN "owner_principal_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "pantries" ADD COLUMN "house_id" uuid;--> statement-breakpoint
ALTER TABLE "pantries" ADD COLUMN "created_by_principal_id" uuid;--> statement-breakpoint
ALTER TABLE "room_invites" ADD COLUMN "max_uses" integer;--> statement-breakpoint
ALTER TABLE "room_invites" ADD COLUMN "uses" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "room_invites" ADD COLUMN "created_by_member_id" uuid;--> statement-breakpoint
ALTER TABLE "shopping_items" ADD COLUMN "checked_by_principal_id" uuid;--> statement-breakpoint
ALTER TABLE "shopping_items" ADD COLUMN "created_by_principal_id" uuid;--> statement-breakpoint
ALTER TABLE "shopping_items" ADD COLUMN "check_version" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "shopping_lists" ADD COLUMN "house_id" uuid;--> statement-breakpoint
ALTER TABLE "shopping_lists" ADD COLUMN "created_by_principal_id" uuid;--> statement-breakpoint
ALTER TABLE "shopping_lists" ADD COLUMN "notice" text;--> statement-breakpoint
ALTER TABLE "house_invites" ADD CONSTRAINT "house_invites_house_id_houses_id_fk" FOREIGN KEY ("house_id") REFERENCES "public"."houses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_invites" ADD CONSTRAINT "house_invites_created_by_member_id_house_members_id_fk" FOREIGN KEY ("created_by_member_id") REFERENCES "public"."house_members"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_members" ADD CONSTRAINT "house_members_house_id_houses_id_fk" FOREIGN KEY ("house_id") REFERENCES "public"."houses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_members" ADD CONSTRAINT "house_members_principal_id_principals_id_fk" FOREIGN KEY ("principal_id") REFERENCES "public"."principals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_members" ADD CONSTRAINT "house_members_invited_by_member_id_house_members_id_fk" FOREIGN KEY ("invited_by_member_id") REFERENCES "public"."house_members"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "houses" ADD CONSTRAINT "houses_created_by_principal_id_principals_id_fk" FOREIGN KEY ("created_by_principal_id") REFERENCES "public"."principals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "house_invites_token_hash_uq" ON "house_invites" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "house_invites_house_idx" ON "house_invites" USING btree ("house_id");--> statement-breakpoint
CREATE UNIQUE INDEX "house_members_house_principal_uq" ON "house_members" USING btree ("house_id","principal_id");--> statement-breakpoint
CREATE INDEX "house_members_principal_state_idx" ON "house_members" USING btree ("principal_id","state");--> statement-breakpoint
CREATE INDEX "house_members_house_state_idx" ON "house_members" USING btree ("house_id","state");--> statement-breakpoint
ALTER TABLE "pantries" ADD CONSTRAINT "pantries_house_id_houses_id_fk" FOREIGN KEY ("house_id") REFERENCES "public"."houses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pantries" ADD CONSTRAINT "pantries_created_by_principal_id_principals_id_fk" FOREIGN KEY ("created_by_principal_id") REFERENCES "public"."principals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_invites" ADD CONSTRAINT "room_invites_created_by_member_id_room_members_id_fk" FOREIGN KEY ("created_by_member_id") REFERENCES "public"."room_members"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shopping_items" ADD CONSTRAINT "shopping_items_checked_by_principal_id_principals_id_fk" FOREIGN KEY ("checked_by_principal_id") REFERENCES "public"."principals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shopping_items" ADD CONSTRAINT "shopping_items_created_by_principal_id_principals_id_fk" FOREIGN KEY ("created_by_principal_id") REFERENCES "public"."principals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shopping_lists" ADD CONSTRAINT "shopping_lists_house_id_houses_id_fk" FOREIGN KEY ("house_id") REFERENCES "public"."houses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shopping_lists" ADD CONSTRAINT "shopping_lists_created_by_principal_id_principals_id_fk" FOREIGN KEY ("created_by_principal_id") REFERENCES "public"."principals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
-- Who created each pantry and list: its owner.
UPDATE "pantries" SET "created_by_principal_id" = "owner_principal_id" WHERE "created_by_principal_id" IS NULL AND "owner_principal_id" IS NOT NULL;--> statement-breakpoint
UPDATE "shopping_lists" SET "created_by_principal_id" = "owner_principal_id" WHERE "created_by_principal_id" IS NULL AND "owner_principal_id" IS NOT NULL;--> statement-breakpoint
-- Who added each manual row of a personal list: the list's owner. Rows of a room list stay without
-- an author (any room member may have written them), and recipe rows never have one.
UPDATE "shopping_items" si SET "created_by_principal_id" = sl."owner_principal_id"
FROM "shopping_lists" sl
WHERE si."created_by_principal_id" IS NULL AND si."origin" = 'manual' AND si."list_id" = sl."id" AND sl."room_id" IS NULL AND sl."owner_principal_id" IS NOT NULL;--> statement-breakpoint
-- Room links get the shared invite model with values that change nothing: no use limit, made by the host.
UPDATE "room_invites" ri SET "created_by_member_id" = rm."id"
FROM "room_members" rm
WHERE ri."created_by_member_id" IS NULL AND rm."room_id" = ri."room_id" AND rm."role" = 'host';--> statement-breakpoint
CREATE INDEX "pantries_house_idx" ON "pantries" USING btree ("house_id");--> statement-breakpoint
CREATE INDEX "shopping_lists_house_updated_idx" ON "shopping_lists" USING btree ("house_id","updated_at");--> statement-breakpoint
ALTER TABLE "pantries" ADD CONSTRAINT "pantries_one_owner" CHECK (num_nonnulls("pantries"."owner_principal_id", "pantries"."house_id") = 1);--> statement-breakpoint
ALTER TABLE "room_invites" ADD CONSTRAINT "room_invites_uses" CHECK ("room_invites"."uses" >= 0 and ("room_invites"."max_uses" is null or "room_invites"."uses" <= "room_invites"."max_uses"));--> statement-breakpoint
ALTER TABLE "shopping_lists" ADD CONSTRAINT "shopping_lists_one_owner" CHECK (num_nonnulls("shopping_lists"."owner_principal_id", "shopping_lists"."house_id") = 1);--> statement-breakpoint
ALTER TABLE "shopping_lists" ADD CONSTRAINT "shopping_lists_house_or_room" CHECK ("shopping_lists"."house_id" is null or "shopping_lists"."room_id" is null);