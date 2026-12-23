CREATE TABLE "two_stores_settings" (
	"principal_id" uuid PRIMARY KEY NOT NULL,
	"enabled" boolean NOT NULL,
	"min_saving_cents" integer NOT NULL,
	"max_distance_meters" integer NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "two_stores_settings_amounts" CHECK ("two_stores_settings"."min_saving_cents" >= 0 and "two_stores_settings"."max_distance_meters" > 0)
);
--> statement-breakpoint
ALTER TABLE "stores" ADD COLUMN "latitude" double precision;--> statement-breakpoint
ALTER TABLE "stores" ADD COLUMN "longitude" double precision;--> statement-breakpoint
ALTER TABLE "two_stores_settings" ADD CONSTRAINT "two_stores_settings_principal_id_principals_id_fk" FOREIGN KEY ("principal_id") REFERENCES "public"."principals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stores" ADD CONSTRAINT "stores_position" CHECK (("stores"."latitude" is null) = ("stores"."longitude" is null));--> statement-breakpoint
-- The shops chosen before this migration get their position from the areas still in the cache.
UPDATE "stores" SET "latitude" = shop."lat", "longitude" = shop."lon"
FROM (
	SELECT DISTINCT ON (x->>'osmId') x->>'osmId' AS "osm_id", (x->>'lat')::double precision AS "lat", (x->>'lon')::double precision AS "lon"
	FROM "place_cache" c CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(c."payload") = 'array' THEN c."payload" ELSE '[]'::jsonb END) x
	WHERE c."kind" = 'overpass' AND jsonb_typeof(x->'lat') = 'number' AND jsonb_typeof(x->'lon') = 'number'
	ORDER BY x->>'osmId', c."fetched_at" DESC
) shop
WHERE "stores"."osm_id" = shop."osm_id" AND "stores"."latitude" IS NULL;
