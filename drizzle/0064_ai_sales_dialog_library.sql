-- Библиотека диалогов ИИ-агента (примеры переписок, не факты и не Avito).
-- Применить вручную: npm run db:migrate (после деплоя кода). Без DROP.

CREATE TABLE IF NOT EXISTS "ai_sales_dialog_categories" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"name" text NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ai_sales_dialog_examples" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"category_id" text,
	"title" text NOT NULL,
	"situation" text DEFAULT '' NOT NULL,
	"goal" text DEFAULT '' NOT NULL,
	"ai_notes" text DEFAULT '' NOT NULL,
	"funnel_stage_key" text,
	"funnel_stage_title" text,
	"status" text DEFAULT 'draft' NOT NULL,
	"is_featured" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ai_sales_dialog_turns" (
	"id" text PRIMARY KEY NOT NULL,
	"example_id" text NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"author" text NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"is_featured" boolean DEFAULT false NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "ai_sales_dialog_categories"
    ADD CONSTRAINT "ai_sales_dialog_categories_organization_id_organizations_id_fk"
    FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id")
    ON DELETE cascade ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "ai_sales_dialog_examples"
    ADD CONSTRAINT "ai_sales_dialog_examples_organization_id_organizations_id_fk"
    FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id")
    ON DELETE cascade ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "ai_sales_dialog_examples"
    ADD CONSTRAINT "ai_sales_dialog_examples_category_id_ai_sales_dialog_categories_id_fk"
    FOREIGN KEY ("category_id") REFERENCES "public"."ai_sales_dialog_categories"("id")
    ON DELETE set null ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "ai_sales_dialog_turns"
    ADD CONSTRAINT "ai_sales_dialog_turns_example_id_ai_sales_dialog_examples_id_fk"
    FOREIGN KEY ("example_id") REFERENCES "public"."ai_sales_dialog_examples"("id")
    ON DELETE cascade ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "ai_sales_dialog_examples"
    ADD CONSTRAINT "ai_sales_dialog_ex_status_check"
    CHECK ("status" in ('draft', 'active', 'archived'));
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "ai_sales_dialog_turns"
    ADD CONSTRAINT "ai_sales_dialog_turn_author_check"
    CHECK ("author" in ('parent', 'manager'));
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ai_sales_dialog_cat_org_name_uidx"
  ON "ai_sales_dialog_categories" USING btree ("organization_id","name");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ai_sales_dialog_cat_org_sort_idx"
  ON "ai_sales_dialog_categories" USING btree ("organization_id","sort_order");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ai_sales_dialog_ex_org_status_idx"
  ON "ai_sales_dialog_examples" USING btree ("organization_id","status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ai_sales_dialog_ex_org_cat_idx"
  ON "ai_sales_dialog_examples" USING btree ("organization_id","category_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ai_sales_dialog_ex_org_featured_idx"
  ON "ai_sales_dialog_examples" USING btree ("organization_id","is_featured");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ai_sales_dialog_turn_ex_sort_idx"
  ON "ai_sales_dialog_turns" USING btree ("example_id","sort_order");
