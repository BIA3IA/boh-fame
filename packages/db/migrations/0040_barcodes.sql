CREATE TYPE "public"."barcode_outcome" AS ENUM('found', 'not_found');--> statement-breakpoint
CREATE TABLE "barcode_foods" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scope" "scope" NOT NULL,
	"owner_principal_id" uuid,
	"gtin" text NOT NULL,
	"retailer_id" uuid,
	"ingredient_id" uuid,
	"is_food" boolean NOT NULL,
	"name" text,
	"brand" text,
	"quantity" numeric(20, 6),
	"unit" "unit",
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "barcode_foods_uq" UNIQUE NULLS NOT DISTINCT("owner_principal_id","gtin","retailer_id"),
	CONSTRAINT "barcode_foods_private_owner" CHECK (("barcode_foods"."scope" = 'public') = ("barcode_foods"."owner_principal_id" is null)),
	CONSTRAINT "barcode_foods_gtin" CHECK ("barcode_foods"."gtin" ~ '^([0-9]{8}|[0-9]{13,14})$'),
	CONSTRAINT "barcode_foods_food" CHECK ("barcode_foods"."is_food" = ("barcode_foods"."ingredient_id" is not null)),
	CONSTRAINT "barcode_foods_qty" CHECK (("barcode_foods"."quantity" is null) = ("barcode_foods"."unit" is null) and ("barcode_foods"."quantity" is null or "barcode_foods"."quantity" > 0)),
	CONSTRAINT "barcode_foods_name_len" CHECK ("barcode_foods"."name" is null or char_length("barcode_foods"."name") between 1 and 160),
	CONSTRAINT "barcode_foods_brand_len" CHECK ("barcode_foods"."brand" is null or char_length("barcode_foods"."brand") between 1 and 80)
);
--> statement-breakpoint
CREATE TABLE "off_category_ingredients" (
	"category" text PRIMARY KEY NOT NULL,
	"ingredient_id" uuid NOT NULL
);
--> statement-breakpoint
CREATE TABLE "off_products" (
	"gtin" text PRIMARY KEY NOT NULL,
	"outcome" "barcode_outcome" NOT NULL,
	"name" text,
	"brand" text,
	"quantity_label" text,
	"net_quantity" numeric(20, 6),
	"net_unit" "unit",
	"categories" text[] DEFAULT '{}'::text[] NOT NULL,
	"allergens" text[] DEFAULT '{}'::text[] NOT NULL,
	"traces" text[] DEFAULT '{}'::text[] NOT NULL,
	"lang" text,
	"source_modified_at" timestamp with time zone,
	"checked_at" timestamp with time zone NOT NULL,
	CONSTRAINT "off_products_gtin" CHECK ("off_products"."gtin" ~ '^([0-9]{8}|[0-9]{13,14})$'),
	CONSTRAINT "off_products_name" CHECK (("off_products"."outcome" = 'found') = ("off_products"."name" is not null)),
	CONSTRAINT "off_products_net" CHECK (("off_products"."net_quantity" is null) = ("off_products"."net_unit" is null) and ("off_products"."net_quantity" is null or "off_products"."net_quantity" > 0))
);
--> statement-breakpoint
ALTER TABLE "pantry_lots" ADD COLUMN "gtin" text;--> statement-breakpoint
ALTER TABLE "pantry_lots" ADD COLUMN "declared_allergens" jsonb;--> statement-breakpoint
ALTER TABLE "shopping_items" ADD COLUMN "purchased_gtin" text;--> statement-breakpoint
ALTER TABLE "barcode_foods" ADD CONSTRAINT "barcode_foods_owner_principal_id_principals_id_fk" FOREIGN KEY ("owner_principal_id") REFERENCES "public"."principals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "barcode_foods" ADD CONSTRAINT "barcode_foods_retailer_id_retailers_id_fk" FOREIGN KEY ("retailer_id") REFERENCES "public"."retailers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "barcode_foods" ADD CONSTRAINT "barcode_foods_ingredient_id_ingredients_id_fk" FOREIGN KEY ("ingredient_id") REFERENCES "public"."ingredients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "off_category_ingredients" ADD CONSTRAINT "off_category_ingredients_ingredient_id_ingredients_id_fk" FOREIGN KEY ("ingredient_id") REFERENCES "public"."ingredients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "barcode_foods_gtin_idx" ON "barcode_foods" USING btree ("gtin");--> statement-breakpoint
CREATE INDEX "barcode_foods_ingredient_idx" ON "barcode_foods" USING btree ("ingredient_id");--> statement-breakpoint
CREATE INDEX "products_gtin_idx" ON "products" USING btree ("gtin") WHERE "products"."gtin" is not null;--> statement-breakpoint
ALTER TABLE "pantry_lots" ADD CONSTRAINT "pantry_lots_gtin" CHECK ("pantry_lots"."gtin" is null or "pantry_lots"."gtin" ~ '^([0-9]{8}|[0-9]{13,14})$');--> statement-breakpoint
ALTER TABLE "shopping_items" ADD CONSTRAINT "shopping_items_purchased_gtin" CHECK ("shopping_items"."purchased_gtin" is null or "shopping_items"."purchased_gtin" ~ '^([0-9]{8}|[0-9]{13,14})$');