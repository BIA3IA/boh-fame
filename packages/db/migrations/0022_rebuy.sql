ALTER TYPE "public"."item_origin" ADD VALUE 'restock';--> statement-breakpoint
CREATE TABLE "pantry_staples" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"pantry_id" uuid NOT NULL,
	"ingredient_id" uuid NOT NULL,
	"threshold_quantity" numeric(20, 6),
	"threshold_unit" "unit",
	"created_by_principal_id" uuid,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pantry_staples_threshold" CHECK (("pantry_staples"."threshold_quantity" is null) = ("pantry_staples"."threshold_unit" is null)),
	CONSTRAINT "pantry_staples_threshold_pos" CHECK ("pantry_staples"."threshold_quantity" is null or "pantry_staples"."threshold_quantity" > 0)
);
--> statement-breakpoint
ALTER TABLE "shopping_items" ADD COLUMN "restock" jsonb;--> statement-breakpoint
ALTER TABLE "pantry_staples" ADD CONSTRAINT "pantry_staples_pantry_id_pantries_id_fk" FOREIGN KEY ("pantry_id") REFERENCES "public"."pantries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pantry_staples" ADD CONSTRAINT "pantry_staples_ingredient_id_ingredients_id_fk" FOREIGN KEY ("ingredient_id") REFERENCES "public"."ingredients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pantry_staples" ADD CONSTRAINT "pantry_staples_created_by_principal_id_principals_id_fk" FOREIGN KEY ("created_by_principal_id") REFERENCES "public"."principals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "pantry_staples_ingredient_uq" ON "pantry_staples" USING btree ("pantry_id","ingredient_id");