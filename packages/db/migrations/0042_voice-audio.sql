CREATE TABLE "voice_audio" (
	"key" text PRIMARY KEY NOT NULL,
	"data" "bytea" NOT NULL,
	"bytes" integer NOT NULL,
	"duration_ms" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "voice_audio_bytes" CHECK ("voice_audio"."bytes" between 1 and 1048576 and octet_length("voice_audio"."data") = "voice_audio"."bytes")
);
--> statement-breakpoint
CREATE TABLE "voice_days" (
	"day" date PRIMARY KEY NOT NULL,
	"seconds" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "voice_requests" (
	"recipe_id" uuid PRIMARY KEY NOT NULL,
	"asked_at" timestamp with time zone NOT NULL,
	"last_asked_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "voice_texts" (
	"key" text PRIMARY KEY NOT NULL,
	"version" text NOT NULL,
	"text_hash" text NOT NULL,
	"seconds" integer NOT NULL,
	"handed_at" timestamp with time zone NOT NULL,
	"reserved_until" timestamp with time zone,
	"failures" integer DEFAULT 0 NOT NULL,
	"orphan_since" timestamp with time zone,
	CONSTRAINT "voice_texts_key" CHECK ("voice_texts"."key" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "voice_texts_seconds" CHECK ("voice_texts"."seconds" > 0),
	CONSTRAINT "voice_texts_failures" CHECK ("voice_texts"."failures" >= 0)
);
--> statement-breakpoint
CREATE TABLE "voice_versions" (
	"version" text PRIMARY KEY NOT NULL,
	"first_asked_at" timestamp with time zone NOT NULL,
	"last_asked_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "voice_audio" ADD CONSTRAINT "voice_audio_key_voice_texts_key_fk" FOREIGN KEY ("key") REFERENCES "public"."voice_texts"("key") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voice_requests" ADD CONSTRAINT "voice_requests_recipe_id_recipes_id_fk" FOREIGN KEY ("recipe_id") REFERENCES "public"."recipes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voice_texts" ADD CONSTRAINT "voice_texts_version_voice_versions_version_fk" FOREIGN KEY ("version") REFERENCES "public"."voice_versions"("version") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "voice_texts_version_hash_idx" ON "voice_texts" USING btree ("version","text_hash");