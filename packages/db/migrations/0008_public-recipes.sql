-- Public owned recipes (docs/decisions.md, «Le ricette importate sono di tutti», 18/12/2026).
-- drizzle-kit generated `ALTER TYPE ... ADD VALUE 'public'`, but the migrator applies every pending
-- migration in one transaction and Postgres refuses a value added in the same transaction ("unsafe use
-- of new value"). So the type is recreated with the same four values: a type created in this
-- transaction can be used right away. The end state matches the schema snapshot.
ALTER TABLE "recipes" DROP CONSTRAINT "recipes_owner_visibility";--> statement-breakpoint
ALTER TYPE "public"."recipe_visibility" RENAME TO "recipe_visibility_old";--> statement-breakpoint
CREATE TYPE "public"."recipe_visibility" AS ENUM('public_curated', 'private', 'room_shared', 'public');--> statement-breakpoint
ALTER TABLE "recipes" ALTER COLUMN "visibility" SET DATA TYPE "public"."recipe_visibility" USING "visibility"::text::"public"."recipe_visibility";--> statement-breakpoint
DROP TYPE "public"."recipe_visibility_old";--> statement-breakpoint
ALTER TABLE "recipes" ADD CONSTRAINT "recipes_owner_visibility" CHECK (("recipes"."visibility" = 'public_curated') = ("recipes"."owner_principal_id" is null));--> statement-breakpoint
-- Imports saved before this change become public: one per source page, the first one saved.
-- Later copies of the same page stay private to their owners.
UPDATE "recipes" SET "visibility" = 'public', "updated_at" = now()
WHERE "id" IN (
	SELECT DISTINCT ON (r."canonical_url") r."id"
	FROM "recipes" r
	JOIN "recipe_sources" src ON src."id" = r."source_id"
	WHERE src."key" IN ('giallozafferano', 'tiktok')
		AND r."visibility" = 'private'
		AND r."owner_principal_id" IS NOT NULL
		AND r."canonical_url" IS NOT NULL
	ORDER BY r."canonical_url", r."created_at", r."id"
);--> statement-breakpoint
CREATE UNIQUE INDEX "recipes_public_url_uq" ON "recipes" USING btree ("canonical_url") WHERE "recipes"."visibility" = 'public' and "recipes"."canonical_url" is not null;
