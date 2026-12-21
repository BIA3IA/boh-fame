CREATE TYPE "public"."lot_expiry_source" AS ENUM('user', 'suggested');--> statement-breakpoint
CREATE TYPE "public"."lot_storage" AS ENUM('fridge', 'freezer', 'pantry');--> statement-breakpoint
ALTER TABLE "pantry_lots" ADD COLUMN "storage" "lot_storage";--> statement-breakpoint
ALTER TABLE "pantry_lots" ADD COLUMN "opened_on" date;--> statement-breakpoint
ALTER TABLE "pantry_lots" ADD COLUMN "expiry_source" "lot_expiry_source";--> statement-breakpoint
ALTER TABLE "pantry_lots" ADD COLUMN "package_quantity" numeric(20, 6);--> statement-breakpoint
ALTER TABLE "pantry_lots" ADD CONSTRAINT "pantry_lots_pkg_qty_pos" CHECK ("pantry_lots"."package_quantity" is null or "pantry_lots"."package_quantity" > 0);