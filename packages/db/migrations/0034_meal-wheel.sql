CREATE TABLE "meal_wheel_draws" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"meal_id" uuid NOT NULL,
	"round" smallint NOT NULL,
	"seq" integer NOT NULL,
	"scope" text NOT NULL,
	"entries" jsonb NOT NULL,
	"winner_index" smallint NOT NULL,
	"automatic" boolean DEFAULT false NOT NULL,
	"drawn_by_principal_id" uuid,
	"undone_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "meal_wheel_draws_scope" CHECK ("meal_wheel_draws"."scope" in ('tied', 'all')),
	CONSTRAINT "meal_wheel_draws_entries" CHECK (jsonb_typeof("meal_wheel_draws"."entries") = 'array' and jsonb_array_length("meal_wheel_draws"."entries") between 2 and 6),
	CONSTRAINT "meal_wheel_draws_winner" CHECK ("meal_wheel_draws"."winner_index" >= 0 and "meal_wheel_draws"."winner_index" < jsonb_array_length("meal_wheel_draws"."entries")),
	CONSTRAINT "meal_wheel_draws_automatic" CHECK (not "meal_wheel_draws"."automatic" or "meal_wheel_draws"."drawn_by_principal_id" is null)
);
--> statement-breakpoint
ALTER TABLE "meal_wheel_draws" ADD CONSTRAINT "meal_wheel_draws_meal_id_meals_id_fk" FOREIGN KEY ("meal_id") REFERENCES "public"."meals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meal_wheel_draws" ADD CONSTRAINT "meal_wheel_draws_drawn_by_principal_id_principals_id_fk" FOREIGN KEY ("drawn_by_principal_id") REFERENCES "public"."principals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "meal_wheel_draws_seq_uq" ON "meal_wheel_draws" USING btree ("meal_id","seq");--> statement-breakpoint
CREATE INDEX "meal_wheel_draws_drawn_by_idx" ON "meal_wheel_draws" USING btree ("drawn_by_principal_id");