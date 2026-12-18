CREATE TYPE "public"."allergen" AS ENUM('glutine', 'lattosio', 'uova', 'frutta_a_guscio', 'arachidi', 'soia', 'pesce', 'crostacei', 'molluschi', 'sedano', 'senape', 'sesamo', 'solfiti', 'lupini');--> statement-breakpoint
CREATE TABLE "avoided_ingredients" (
	"principal_id" uuid NOT NULL,
	"ingredient_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "avoided_ingredients_principal_id_ingredient_id_pk" PRIMARY KEY("principal_id","ingredient_id")
);
--> statement-breakpoint
ALTER TABLE "ingredients" ADD COLUMN "allergens" "allergen"[];--> statement-breakpoint
ALTER TABLE "ingredients" ADD COLUMN "may_contain" "allergen"[] DEFAULT '{}'::allergen[] NOT NULL;--> statement-breakpoint
ALTER TABLE "preferences" ADD COLUMN "allergens" "allergen"[] DEFAULT '{}'::allergen[] NOT NULL;--> statement-breakpoint
ALTER TABLE "avoided_ingredients" ADD CONSTRAINT "avoided_ingredients_principal_id_principals_id_fk" FOREIGN KEY ("principal_id") REFERENCES "public"."principals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "avoided_ingredients" ADD CONSTRAINT "avoided_ingredients_ingredient_id_ingredients_id_fk" FOREIGN KEY ("ingredient_id") REFERENCES "public"."ingredients"("id") ON DELETE cascade ON UPDATE no action;