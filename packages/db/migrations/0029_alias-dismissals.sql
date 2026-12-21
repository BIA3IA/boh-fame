CREATE TYPE "public"."alias_proposal_decision" AS ENUM('dismissed', 'restored');--> statement-breakpoint
CREATE TABLE "alias_dismissals" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "alias_dismissals_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"alias_normalized" text NOT NULL,
	"ingredient_id" uuid NOT NULL,
	"decision" "alias_proposal_decision" NOT NULL,
	"actor_principal_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "alias_dismissals" ADD CONSTRAINT "alias_dismissals_ingredient_id_ingredients_id_fk" FOREIGN KEY ("ingredient_id") REFERENCES "public"."ingredients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alias_dismissals" ADD CONSTRAINT "alias_dismissals_actor_principal_id_principals_id_fk" FOREIGN KEY ("actor_principal_id") REFERENCES "public"."principals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "alias_dismissals_pair_idx" ON "alias_dismissals" USING btree ("alias_normalized","ingredient_id","id");--> statement-breakpoint
CREATE INDEX "alias_dismissals_ingredient_idx" ON "alias_dismissals" USING btree ("ingredient_id");