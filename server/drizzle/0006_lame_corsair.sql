CREATE TYPE "public"."deployment_status" AS ENUM('building', 'success', 'failed', 'offline');--> statement-breakpoint
CREATE TABLE "deployment_files" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"deployment_id" uuid NOT NULL,
	"path" text NOT NULL,
	"content" text NOT NULL,
	"mime" text NOT NULL,
	"size" integer NOT NULL,
	CONSTRAINT "deployment_files_deployment_path_unique" UNIQUE("deployment_id","path")
);
--> statement-breakpoint
CREATE TABLE "deployments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"hash" text NOT NULL,
	"url" text NOT NULL,
	"status" "deployment_status" DEFAULT 'building' NOT NULL,
	"file_count" integer DEFAULT 0 NOT NULL,
	"total_size" integer DEFAULT 0 NOT NULL,
	"build_command" text,
	"output_dir" text,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "deployment_files" ADD CONSTRAINT "deployment_files_deployment_id_deployments_id_fk" FOREIGN KEY ("deployment_id") REFERENCES "public"."deployments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deployments" ADD CONSTRAINT "deployments_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_deployments_project_created" ON "deployments" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_deployments_hash_status" ON "deployments" USING btree ("hash","status");