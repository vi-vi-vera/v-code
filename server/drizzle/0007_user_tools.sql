CREATE TABLE "mcp_installations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"catalog_id" text,
	"name" text NOT NULL,
	"command" text NOT NULL,
	"args" jsonb NOT NULL,
	"env" jsonb NOT NULL,
	"status" text DEFAULT 'installed' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mcp_installations_user_name_unique" UNIQUE("user_id","name")
);
--> statement-breakpoint
CREATE TABLE "skill_installations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"skill_id" text NOT NULL,
	"name" text NOT NULL,
	"content" text NOT NULL,
	"status" text DEFAULT 'installed' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "skill_installations_user_skill_unique" UNIQUE("user_id","skill_id")
);
--> statement-breakpoint
ALTER TABLE "mcp_installations" ADD CONSTRAINT "mcp_installations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_installations" ADD CONSTRAINT "skill_installations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_mcp_installations_user_status" ON "mcp_installations" USING btree ("user_id","status");--> statement-breakpoint
CREATE INDEX "idx_skill_installations_user_status" ON "skill_installations" USING btree ("user_id","status");