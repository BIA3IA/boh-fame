ALTER TABLE "unit_conversions" DROP CONSTRAINT "unit_conversions_uq";--> statement-breakpoint
ALTER TABLE "ingredients" ADD COLUMN "varieties" text[];