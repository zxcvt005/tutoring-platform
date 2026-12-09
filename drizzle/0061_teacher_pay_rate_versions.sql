-- История ставок преподавателя с датой начала действия (день по Москве).
-- Уже созданные начисления не переписываются — у них rates_snapshot.

CREATE TABLE IF NOT EXISTS "teacher_pay_rate_versions" (
	"id" text PRIMARY KEY NOT NULL,
	"teacher_id" text NOT NULL,
	"organization_id" text NOT NULL,
	"effective_from" text NOT NULL,
	"rates" jsonb NOT NULL,
	"created_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint

ALTER TABLE "teacher_pay_rate_versions"
  ADD CONSTRAINT "teacher_pay_rate_versions_teacher_id_teachers_id_fk"
  FOREIGN KEY ("teacher_id") REFERENCES "public"."teachers"("id")
  ON DELETE cascade ON UPDATE no action;--> statement-breakpoint

ALTER TABLE "teacher_pay_rate_versions"
  ADD CONSTRAINT "teacher_pay_rate_versions_organization_id_organizations_id_fk"
  FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id")
  ON DELETE cascade ON UPDATE no action;--> statement-breakpoint

ALTER TABLE "teacher_pay_rate_versions"
  ADD CONSTRAINT "teacher_pay_rate_versions_created_by_user_id_users_id_fk"
  FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id")
  ON DELETE set null ON UPDATE no action;--> statement-breakpoint

ALTER TABLE "teacher_pay_rate_versions"
  ADD CONSTRAINT "tprv_effective_from_check"
  CHECK ("effective_from" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$');--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "tprv_teacher_effective_uidx"
  ON "teacher_pay_rate_versions" ("teacher_id", "effective_from");--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "tprv_teacher_effective_idx"
  ON "teacher_pay_rate_versions" ("teacher_id", "effective_from");--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "tprv_org_idx"
  ON "teacher_pay_rate_versions" ("organization_id");--> statement-breakpoint

-- Бэкап текущих ставок как «действовали с 2000-01-01», чтобы прошлые слоты
-- без версий продолжали считаться по актуальным на момент миграции ставкам.
INSERT INTO "teacher_pay_rate_versions" (
  "id",
  "teacher_id",
  "organization_id",
  "effective_from",
  "rates",
  "created_by_user_id",
  "created_at"
)
SELECT
  'tprv_legacy_' || t."teacher_id",
  t."teacher_id",
  tea."organization_id",
  '2000-01-01',
  jsonb_object_agg(t."present_count"::text, t."amount_kopecks"),
  NULL,
  now()
FROM "teacher_pay_rates" t
INNER JOIN "teachers" tea ON tea."id" = t."teacher_id"
GROUP BY t."teacher_id", tea."organization_id"
ON CONFLICT ("teacher_id", "effective_from") DO NOTHING;
