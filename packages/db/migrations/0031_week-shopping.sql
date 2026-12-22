ALTER TABLE "list_recipe_selections" ADD COLUMN "meal_id" uuid;--> statement-breakpoint
ALTER TABLE "list_recipe_selections" ADD COLUMN "meal_version" integer;--> statement-breakpoint
ALTER TABLE "list_recipe_selections" ADD COLUMN "meal_servings" integer;--> statement-breakpoint
ALTER TABLE "list_recipe_selections" ADD COLUMN "by_hand" boolean;--> statement-breakpoint
ALTER TABLE "shopping_items" ADD COLUMN "to_check" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "shopping_items" ADD COLUMN "checked_for" jsonb;--> statement-breakpoint
ALTER TABLE "shopping_lists" ADD COLUMN "calendar_id" uuid;--> statement-breakpoint
ALTER TABLE "shopping_lists" ADD COLUMN "plan_days" date[] DEFAULT '{}'::date[] NOT NULL;--> statement-breakpoint
ALTER TABLE "shopping_lists" ADD COLUMN "excluded_meal_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL;--> statement-breakpoint
ALTER TABLE "shopping_lists" ADD COLUMN "free_entries" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "list_recipe_selections" ADD CONSTRAINT "list_recipe_selections_meal_id_meals_id_fk" FOREIGN KEY ("meal_id") REFERENCES "public"."meals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shopping_lists" ADD CONSTRAINT "shopping_lists_calendar_id_calendars_id_fk" FOREIGN KEY ("calendar_id") REFERENCES "public"."calendars"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "inventory_events_operation_idx" ON "inventory_events" USING btree ("operation_id" text_pattern_ops);--> statement-breakpoint
CREATE INDEX "list_recipe_selections_meal_idx" ON "list_recipe_selections" USING btree ("meal_id");--> statement-breakpoint
CREATE INDEX "shopping_lists_calendar_idx" ON "shopping_lists" USING btree ("calendar_id");--> statement-breakpoint
ALTER TABLE "shopping_lists" ADD CONSTRAINT "shopping_lists_plan_days_max" CHECK (cardinality("shopping_lists"."plan_days") <= 28);