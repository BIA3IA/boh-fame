CREATE TABLE "meal_absences" (
	"meal_id" uuid NOT NULL,
	"house_member_id" uuid NOT NULL,
	"set_by_principal_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "meal_absences_meal_id_house_member_id_pk" PRIMARY KEY("meal_id","house_member_id")
);
--> statement-breakpoint
CREATE TABLE "meal_guests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"meal_id" uuid NOT NULL,
	"name" text,
	"needs" jsonb,
	"written_by_principal_id" uuid,
	"needs_cleared_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "meal_guests_name_len" CHECK ("meal_guests"."name" is null or char_length("meal_guests"."name") between 1 and 40)
);
--> statement-breakpoint
ALTER TABLE "meal_absences" ADD CONSTRAINT "meal_absences_meal_id_meals_id_fk" FOREIGN KEY ("meal_id") REFERENCES "public"."meals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meal_absences" ADD CONSTRAINT "meal_absences_house_member_id_house_members_id_fk" FOREIGN KEY ("house_member_id") REFERENCES "public"."house_members"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meal_absences" ADD CONSTRAINT "meal_absences_set_by_principal_id_principals_id_fk" FOREIGN KEY ("set_by_principal_id") REFERENCES "public"."principals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meal_guests" ADD CONSTRAINT "meal_guests_meal_id_meals_id_fk" FOREIGN KEY ("meal_id") REFERENCES "public"."meals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meal_guests" ADD CONSTRAINT "meal_guests_written_by_principal_id_principals_id_fk" FOREIGN KEY ("written_by_principal_id") REFERENCES "public"."principals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "meal_absences_member_idx" ON "meal_absences" USING btree ("house_member_id");--> statement-breakpoint
CREATE INDEX "meal_guests_meal_idx" ON "meal_guests" USING btree ("meal_id");--> statement-breakpoint
CREATE INDEX "meal_guests_written_by_idx" ON "meal_guests" USING btree ("written_by_principal_id");