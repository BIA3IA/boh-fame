CREATE TABLE "calendar_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"calendar_id" uuid NOT NULL,
	"slot" "meal_slot" NOT NULL,
	"weekday" smallint,
	"foods" text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "calendar_rules_place_uq" UNIQUE NULLS NOT DISTINCT("calendar_id","slot","weekday"),
	CONSTRAINT "calendar_rules_weekday" CHECK ("calendar_rules"."weekday" between 0 and 6),
	CONSTRAINT "calendar_rules_foods" CHECK (cardinality("calendar_rules"."foods") > 0)
);
--> statement-breakpoint
ALTER TABLE "calendar_rules" ADD CONSTRAINT "calendar_rules_calendar_id_calendars_id_fk" FOREIGN KEY ("calendar_id") REFERENCES "public"."calendars"("id") ON DELETE cascade ON UPDATE no action;