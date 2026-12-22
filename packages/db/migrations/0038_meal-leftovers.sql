ALTER TABLE "meals" ADD COLUMN "cooked_servings" integer;--> statement-breakpoint
ALTER TABLE "meals" ADD COLUMN "leftovers_of_meal_id" uuid;--> statement-breakpoint
ALTER TABLE "meals" ADD CONSTRAINT "meals_leftovers_of_meal_id_meals_id_fk" FOREIGN KEY ("leftovers_of_meal_id") REFERENCES "public"."meals"("id") ON DELETE set null ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;--> statement-breakpoint
CREATE INDEX "meals_leftovers_of_idx" ON "meals" USING btree ("leftovers_of_meal_id");--> statement-breakpoint
ALTER TABLE "meals" ADD CONSTRAINT "meals_cooked_servings_range" CHECK ("meals"."cooked_servings" is null or "meals"."cooked_servings" >= 1);