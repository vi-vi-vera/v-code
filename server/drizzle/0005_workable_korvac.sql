CREATE TYPE "public"."version_change_type" AS ENUM('added', 'modified', 'deleted');--> statement-breakpoint
CREATE TABLE "version_file_changes" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"version_id" uuid NOT NULL,
	"path" text NOT NULL,
	"change_type" "version_change_type" NOT NULL,
	"old_content" text,
	"new_content" text,
	"lines_added" integer DEFAULT 0 NOT NULL,
	"lines_deleted" integer DEFAULT 0 NOT NULL,
	"is_binary" boolean DEFAULT false NOT NULL,
	"too_large" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "versions" ADD COLUMN "parent_version_id" uuid;--> statement-breakpoint
ALTER TABLE "versions" ADD COLUMN "diff_ready" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "version_file_changes" ADD CONSTRAINT "version_file_changes_version_id_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_version_file_changes_version" ON "version_file_changes" USING btree ("version_id");