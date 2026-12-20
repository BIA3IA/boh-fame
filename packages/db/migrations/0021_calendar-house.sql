CREATE TABLE "house_recipe_shares" (
	"house_id" uuid NOT NULL,
	"recipe_id" uuid NOT NULL,
	"shared_by_member_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "house_recipe_shares_house_id_recipe_id_pk" PRIMARY KEY("house_id","recipe_id")
);
--> statement-breakpoint
ALTER TABLE "house_recipe_shares" ADD CONSTRAINT "house_recipe_shares_house_id_houses_id_fk" FOREIGN KEY ("house_id") REFERENCES "public"."houses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_recipe_shares" ADD CONSTRAINT "house_recipe_shares_recipe_id_recipes_id_fk" FOREIGN KEY ("recipe_id") REFERENCES "public"."recipes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_recipe_shares" ADD CONSTRAINT "house_recipe_shares_shared_by_member_id_house_members_id_fk" FOREIGN KEY ("shared_by_member_id") REFERENCES "public"."house_members"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "house_recipe_shares_recipe_idx" ON "house_recipe_shares" USING btree ("recipe_id");--> statement-breakpoint
CREATE INDEX "house_recipe_shares_member_idx" ON "house_recipe_shares" USING btree ("shared_by_member_id");