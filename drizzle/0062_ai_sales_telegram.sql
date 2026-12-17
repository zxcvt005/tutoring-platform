-- ИИ-отдел продаж: привязка Telegram-операторов и дедуп webhook updates.
-- Применить: npm run db:migrate (локально или на Timeweb после деплоя кода).
-- Не содержит секретов бота — токен только в env.

CREATE TABLE IF NOT EXISTS "ai_sales_telegram_operators" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL,
	"telegram_user_id" text NOT NULL,
	"telegram_chat_id" text NOT NULL,
	"telegram_username" text,
	"role" text DEFAULT 'owner' NOT NULL,
	"notifications_enabled" boolean DEFAULT true NOT NULL,
	"linked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ai_sales_telegram_link_tokens" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ai_sales_telegram_processed_updates" (
	"update_id" text PRIMARY KEY NOT NULL,
	"processed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "ai_sales_telegram_operators"
    ADD CONSTRAINT "ai_sales_telegram_operators_organization_id_organizations_id_fk"
    FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id")
    ON DELETE cascade ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "ai_sales_telegram_operators"
    ADD CONSTRAINT "ai_sales_telegram_operators_user_id_users_id_fk"
    FOREIGN KEY ("user_id") REFERENCES "public"."users"("id")
    ON DELETE cascade ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "ai_sales_telegram_link_tokens"
    ADD CONSTRAINT "ai_sales_telegram_link_tokens_organization_id_organizations_id_fk"
    FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id")
    ON DELETE cascade ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "ai_sales_telegram_link_tokens"
    ADD CONSTRAINT "ai_sales_telegram_link_tokens_user_id_users_id_fk"
    FOREIGN KEY ("user_id") REFERENCES "public"."users"("id")
    ON DELETE cascade ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "ai_sales_telegram_operators"
    ADD CONSTRAINT "ai_sales_tg_ops_role_check"
    CHECK ("role" in ('owner', 'manager'));
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ai_sales_tg_ops_org_user_uidx"
  ON "ai_sales_telegram_operators" USING btree ("organization_id","user_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ai_sales_tg_ops_org_tg_uidx"
  ON "ai_sales_telegram_operators" USING btree ("organization_id","telegram_user_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ai_sales_tg_ops_tg_user_uidx"
  ON "ai_sales_telegram_operators" USING btree ("telegram_user_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ai_sales_tg_ops_org_idx"
  ON "ai_sales_telegram_operators" USING btree ("organization_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ai_sales_tg_link_token_hash_uidx"
  ON "ai_sales_telegram_link_tokens" USING btree ("token_hash");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ai_sales_tg_link_org_user_idx"
  ON "ai_sales_telegram_link_tokens" USING btree ("organization_id","user_id");
