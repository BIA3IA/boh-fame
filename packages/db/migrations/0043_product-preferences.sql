CREATE TABLE "product_preferences" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_principal_id" uuid,
	"house_id" uuid,
	"ingredient_id" uuid NOT NULL,
	"retailer_id" uuid,
	"store_id" uuid,
	"product_id" uuid NOT NULL,
	"chosen_by_principal_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_preferences_uq" UNIQUE NULLS NOT DISTINCT("owner_principal_id","house_id","ingredient_id","retailer_id","store_id"),
	CONSTRAINT "product_preferences_one_owner" CHECK (num_nonnulls("product_preferences"."owner_principal_id", "product_preferences"."house_id") = 1),
	CONSTRAINT "product_preferences_one_place" CHECK (num_nonnulls("product_preferences"."retailer_id", "product_preferences"."store_id") = 1)
);
--> statement-breakpoint
ALTER TABLE "product_preferences" ADD CONSTRAINT "product_preferences_owner_principal_id_principals_id_fk" FOREIGN KEY ("owner_principal_id") REFERENCES "public"."principals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_preferences" ADD CONSTRAINT "product_preferences_house_id_houses_id_fk" FOREIGN KEY ("house_id") REFERENCES "public"."houses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_preferences" ADD CONSTRAINT "product_preferences_ingredient_id_ingredients_id_fk" FOREIGN KEY ("ingredient_id") REFERENCES "public"."ingredients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_preferences" ADD CONSTRAINT "product_preferences_retailer_id_retailers_id_fk" FOREIGN KEY ("retailer_id") REFERENCES "public"."retailers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_preferences" ADD CONSTRAINT "product_preferences_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_preferences" ADD CONSTRAINT "product_preferences_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_preferences" ADD CONSTRAINT "product_preferences_chosen_by_principal_id_principals_id_fk" FOREIGN KEY ("chosen_by_principal_id") REFERENCES "public"."principals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "product_preferences_house_idx" ON "product_preferences" USING btree ("house_id");--> statement-breakpoint
CREATE INDEX "product_preferences_ingredient_idx" ON "product_preferences" USING btree ("ingredient_id");--> statement-breakpoint
CREATE INDEX "product_preferences_product_idx" ON "product_preferences" USING btree ("product_id");--> statement-breakpoint
CREATE INDEX "product_preferences_store_idx" ON "product_preferences" USING btree ("store_id");--> statement-breakpoint
CREATE INDEX "product_preferences_chosen_by_idx" ON "product_preferences" USING btree ("chosen_by_principal_id");