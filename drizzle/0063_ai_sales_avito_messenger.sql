-- ИИ-агент: диалоги Avito Messenger (чаты, сообщения, дедуп webhook).
-- Применить вручную: npm run db:migrate (локально или Timeweb /app).
-- Секреты Avito только в env; outbound отправка по умолчанию выключена (AVITO_ALLOW_OUTBOUND).

CREATE TABLE IF NOT EXISTS "ai_sales_avito_settings" (
	"organization_id" text PRIMARY KEY NOT NULL,
	"webhook_registered_url" text,
	"webhook_registered_at" timestamp with time zone,
	"last_sync_at" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ai_sales_avito_conversations" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"avito_chat_id" text NOT NULL,
	"chat_type" text DEFAULT 'u2i' NOT NULL,
	"item_id" text,
	"item_title" text,
	"item_url" text,
	"item_price" text,
	"counterpart_user_id" text,
	"counterpart_name" text,
	"last_message_at" timestamp with time zone,
	"last_message_preview" text,
	"last_direction" text,
	"status" text DEFAULT 'new' NOT NULL,
	"owner" text DEFAULT 'ai_assisted' NOT NULL,
	"agent_paused" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ai_sales_avito_messages" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"conversation_id" text NOT NULL,
	"avito_message_id" text NOT NULL,
	"direction" text NOT NULL,
	"author_id" text,
	"message_type" text DEFAULT 'text' NOT NULL,
	"text_body" text,
	"content_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"avito_created_at" timestamp with time zone NOT NULL,
	"is_read" boolean DEFAULT false NOT NULL,
	"source" text DEFAULT 'sync' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ai_sales_avito_webhook_events" (
	"event_id" text PRIMARY KEY NOT NULL,
	"organization_id" text,
	"processed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "ai_sales_avito_settings"
    ADD CONSTRAINT "ai_sales_avito_settings_organization_id_organizations_id_fk"
    FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id")
    ON DELETE cascade ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "ai_sales_avito_conversations"
    ADD CONSTRAINT "ai_sales_avito_conversations_organization_id_organizations_id_fk"
    FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id")
    ON DELETE cascade ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "ai_sales_avito_messages"
    ADD CONSTRAINT "ai_sales_avito_messages_organization_id_organizations_id_fk"
    FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id")
    ON DELETE cascade ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "ai_sales_avito_messages"
    ADD CONSTRAINT "ai_sales_avito_messages_conversation_id_ai_sales_avito_conversations_id_fk"
    FOREIGN KEY ("conversation_id") REFERENCES "public"."ai_sales_avito_conversations"("id")
    ON DELETE cascade ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "ai_sales_avito_conversations"
    ADD CONSTRAINT "ai_sales_avito_conv_chat_type_check"
    CHECK ("chat_type" in ('u2i', 'u2u', 'a2u'));
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "ai_sales_avito_conversations"
    ADD CONSTRAINT "ai_sales_avito_conv_status_check"
    CHECK ("status" in ('new', 'active', 'awaiting_approval', 'paused', 'human', 'closed'));
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "ai_sales_avito_conversations"
    ADD CONSTRAINT "ai_sales_avito_conv_owner_check"
    CHECK ("owner" in ('ai_assisted', 'human'));
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "ai_sales_avito_conversations"
    ADD CONSTRAINT "ai_sales_avito_conv_direction_check"
    CHECK ("last_direction" is null or "last_direction" in ('in', 'out'));
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "ai_sales_avito_messages"
    ADD CONSTRAINT "ai_sales_avito_msg_direction_check"
    CHECK ("direction" in ('in', 'out'));
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "ai_sales_avito_messages"
    ADD CONSTRAINT "ai_sales_avito_msg_source_check"
    CHECK ("source" in ('sync', 'webhook', 'outbound'));
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ai_sales_avito_conv_org_chat_uidx"
  ON "ai_sales_avito_conversations" USING btree ("organization_id","avito_chat_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ai_sales_avito_conv_org_last_idx"
  ON "ai_sales_avito_conversations" USING btree ("organization_id","last_message_at");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ai_sales_avito_msg_org_mid_uidx"
  ON "ai_sales_avito_messages" USING btree ("organization_id","avito_message_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ai_sales_avito_msg_conv_created_idx"
  ON "ai_sales_avito_messages" USING btree ("conversation_id","avito_created_at");
