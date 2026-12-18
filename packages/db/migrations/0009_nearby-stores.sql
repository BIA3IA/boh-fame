CREATE TABLE "place_cache" (
	"key" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"payload" jsonb NOT NULL,
	"fetched_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "place_cache_kind" CHECK ("place_cache"."kind" in ('overpass', 'nominatim'))
);
--> statement-breakpoint
ALTER TABLE "stores" ADD COLUMN "osm_id" text;--> statement-breakpoint
ALTER TABLE "stores" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
CREATE INDEX "place_cache_expires_idx" ON "place_cache" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "place_cache_payload_idx" ON "place_cache" USING gin ("payload" jsonb_path_ops) WHERE "place_cache"."kind" = 'overpass';--> statement-breakpoint
CREATE UNIQUE INDEX "sales_contexts_owner_store_uq" ON "sales_contexts" USING btree ("owner_principal_id","store_id") WHERE "sales_contexts"."owner_principal_id" is not null and "sales_contexts"."store_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "stores_osm_id_uq" ON "stores" USING btree ("osm_id") WHERE "stores"."osm_id" is not null;--> statement-breakpoint
ALTER TABLE "stores" ADD CONSTRAINT "stores_osm_public" CHECK ("stores"."osm_id" is null or "stores"."owner_principal_id" is null);