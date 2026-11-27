CREATE TYPE "public"."thread_status" AS ENUM('pending', 'active', 'archived');--> statement-breakpoint
CREATE TABLE "claude_session_entries" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"thread_id" uuid NOT NULL,
	"claude_project_key" text NOT NULL,
	"claude_session_id" text NOT NULL,
	"claude_subpath" text,
	"claude_subpath_key" text DEFAULT '' NOT NULL,
	"entry_uuid" text,
	"entry" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "user_id" uuid;--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "agent_session_id" text;--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "error" text;--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "input_tokens" integer;--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "output_tokens" integer;--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "cache_read_tokens" integer;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "trace_id" text;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "metadata" jsonb;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "pinned_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "threads" ADD COLUMN "status" "thread_status" DEFAULT 'active' NOT NULL;--> statement-breakpoint
ALTER TABLE "threads" ADD COLUMN "provider_thread_id" text;--> statement-breakpoint
ALTER TABLE "threads" ADD COLUMN "current_conversation_id" uuid;--> statement-breakpoint
ALTER TABLE "threads" ADD COLUMN "last_message_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "claude_session_entries" ADD CONSTRAINT "claude_session_entries_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claude_session_entries" ADD CONSTRAINT "claude_session_entries_thread_id_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_claude_session_entries_scope_key" ON "claude_session_entries" USING btree ("project_id","thread_id","claude_project_key","claude_session_id","claude_subpath","id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_claude_session_entries_entry_uuid" ON "claude_session_entries" USING btree ("project_id","thread_id","claude_project_key","claude_session_id","claude_subpath_key","entry_uuid") WHERE "claude_session_entries"."entry_uuid" is not null;--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_conversations_thread_created" ON "conversations" USING btree ("thread_id","created_at");