import { and, asc, desc, eq, ilike, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";

import type { AuthContext } from "@/server/authz/context";
import { requireRoles } from "@/server/authz/require";
import {
  aiSalesDialogCategories,
  aiSalesDialogExamples,
  aiSalesDialogTurns,
} from "@/server/db/schema";
import type { AppDb } from "@/server/db/types";
import {
  isMissingRelationError,
  missingRelation,
  notFound,
  validationError,
} from "@/server/errors";

const DEFAULT_CATEGORIES = [
  "Первое обращение",
  "Знакомство",
  "Выявление потребности",
  "Стоимость",
  "Возражения",
  "Сомнения и недоверие",
  "Сравнение с другими преподавателями",
  "Формат занятий",
  "Результаты учеников",
  "Принятие решения",
  "Закрытие на следующий шаг",
  "Повторное обращение",
] as const;

const STATUSES = ["draft", "active", "archived"] as const;
const AUTHORS = ["parent", "manager"] as const;

export type DialogExampleStatus = (typeof STATUSES)[number];
export type DialogTurnAuthor = (typeof AUTHORS)[number];

export type DialogTurnInput = {
  id?: string;
  author: DialogTurnAuthor;
  body: string;
  isFeatured?: boolean;
  note?: string;
};

function newId(prefix: string) {
  return `${prefix}_${randomBytes(6).toString("hex")}`;
}

function rethrowMissing(err: unknown): never {
  if (
    isMissingRelationError(err, "ai_sales_dialog") ||
    isMissingRelationError(err, "ai_sales_dialog_categories") ||
    isMissingRelationError(err, "ai_sales_dialog_examples") ||
    isMissingRelationError(err, "ai_sales_dialog_turns")
  ) {
    throw missingRelation(
      "ai_sales_dialog_*",
      "0064_ai_sales_dialog_library"
    );
  }
  throw err;
}

function assertStatus(value: string): DialogExampleStatus {
  if (!(STATUSES as readonly string[]).includes(value)) {
    throw validationError("Некорректный статус диалога");
  }
  return value as DialogExampleStatus;
}

function assertAuthor(value: string): DialogTurnAuthor {
  if (!(AUTHORS as readonly string[]).includes(value)) {
    throw validationError("Некорректный автор реплики");
  }
  return value as DialogTurnAuthor;
}

async function ensureDefaultCategories(db: AppDb, organizationId: string) {
  const existing = await db
    .select({ id: aiSalesDialogCategories.id })
    .from(aiSalesDialogCategories)
    .where(eq(aiSalesDialogCategories.organizationId, organizationId))
    .limit(1);
  if (existing.length > 0) return;

  await db.insert(aiSalesDialogCategories).values(
    DEFAULT_CATEGORIES.map((name, i) => ({
      id: newId("dcat"),
      organizationId,
      name,
      sortOrder: i,
    }))
  );
}

export async function listAiSalesDialogCategories(db: AppDb, ctx: AuthContext) {
  requireRoles(ctx, ["director"]);
  try {
    await ensureDefaultCategories(db, ctx.organizationId);
    const rows = await db
      .select()
      .from(aiSalesDialogCategories)
      .where(eq(aiSalesDialogCategories.organizationId, ctx.organizationId))
      .orderBy(
        asc(aiSalesDialogCategories.sortOrder),
        asc(aiSalesDialogCategories.name)
      );
    return {
      categories: rows.map((r) => ({
        id: r.id,
        name: r.name,
        sortOrder: r.sortOrder,
        updatedAt: r.updatedAt.toISOString(),
      })),
    };
  } catch (err) {
    rethrowMissing(err);
  }
}

export async function upsertAiSalesDialogCategory(
  db: AppDb,
  ctx: AuthContext,
  input: { id?: string; name: string; sortOrder?: number }
) {
  requireRoles(ctx, ["director"]);
  const name = String(input.name ?? "").trim();
  if (!name) throw validationError("Укажите название категории");
  if (name.length > 120) throw validationError("Слишком длинное название");

  try {
    await ensureDefaultCategories(db, ctx.organizationId);
    if (input.id) {
      const [row] = await db
        .select()
        .from(aiSalesDialogCategories)
        .where(
          and(
            eq(aiSalesDialogCategories.id, input.id),
            eq(aiSalesDialogCategories.organizationId, ctx.organizationId)
          )
        )
        .limit(1);
      if (!row) throw notFound("Категория не найдена");
      await db
        .update(aiSalesDialogCategories)
        .set({
          name,
          sortOrder:
            typeof input.sortOrder === "number"
              ? input.sortOrder
              : row.sortOrder,
          updatedAt: new Date(),
        })
        .where(eq(aiSalesDialogCategories.id, row.id));
      return { ok: true as const, id: row.id };
    }

    const id = newId("dcat");
    const sortOrder =
      typeof input.sortOrder === "number"
        ? input.sortOrder
        : (
            await db
              .select({
                max: sql<number>`coalesce(max(${aiSalesDialogCategories.sortOrder}), -1)`,
              })
              .from(aiSalesDialogCategories)
              .where(
                eq(aiSalesDialogCategories.organizationId, ctx.organizationId)
              )
          )[0]?.max ?? -1;
    await db.insert(aiSalesDialogCategories).values({
      id,
      organizationId: ctx.organizationId,
      name,
      sortOrder: Number(sortOrder) + 1,
    });
    return { ok: true as const, id };
  } catch (err) {
    rethrowMissing(err);
  }
}

export async function deleteAiSalesDialogCategory(
  db: AppDb,
  ctx: AuthContext,
  input: { id: string }
) {
  requireRoles(ctx, ["director"]);
  try {
    const [row] = await db
      .select()
      .from(aiSalesDialogCategories)
      .where(
        and(
          eq(aiSalesDialogCategories.id, input.id),
          eq(aiSalesDialogCategories.organizationId, ctx.organizationId)
        )
      )
      .limit(1);
    if (!row) throw notFound("Категория не найдена");
    await db
      .delete(aiSalesDialogCategories)
      .where(eq(aiSalesDialogCategories.id, row.id));
    return { ok: true as const };
  } catch (err) {
    rethrowMissing(err);
  }
}

export async function listAiSalesDialogExamples(
  db: AppDb,
  ctx: AuthContext,
  input: {
    query?: string;
    categoryId?: string | null;
    status?: string | null;
    featuredOnly?: boolean;
    funnelStageKey?: string | null;
  } = {}
) {
  requireRoles(ctx, ["director"]);
  try {
    await ensureDefaultCategories(db, ctx.organizationId);
    const conditions = [
      eq(aiSalesDialogExamples.organizationId, ctx.organizationId),
    ];
    if (input.categoryId) {
      conditions.push(eq(aiSalesDialogExamples.categoryId, input.categoryId));
    }
    if (input.status) {
      conditions.push(
        eq(aiSalesDialogExamples.status, assertStatus(input.status))
      );
    }
    if (input.featuredOnly) {
      conditions.push(eq(aiSalesDialogExamples.isFeatured, true));
    }
    if (input.funnelStageKey) {
      conditions.push(
        eq(aiSalesDialogExamples.funnelStageKey, input.funnelStageKey)
      );
    }

    const q = String(input.query ?? "").trim();
    let rows = await db
      .select({
        id: aiSalesDialogExamples.id,
        title: aiSalesDialogExamples.title,
        categoryId: aiSalesDialogExamples.categoryId,
        status: aiSalesDialogExamples.status,
        isFeatured: aiSalesDialogExamples.isFeatured,
        funnelStageKey: aiSalesDialogExamples.funnelStageKey,
        funnelStageTitle: aiSalesDialogExamples.funnelStageTitle,
        updatedAt: aiSalesDialogExamples.updatedAt,
        situation: aiSalesDialogExamples.situation,
        goal: aiSalesDialogExamples.goal,
      })
      .from(aiSalesDialogExamples)
      .where(and(...conditions))
      .orderBy(
        desc(aiSalesDialogExamples.isFeatured),
        desc(aiSalesDialogExamples.updatedAt)
      )
      .limit(200);

    if (q) {
      const pattern = `%${q}%`;
      const turnHits = await db
        .selectDistinct({ exampleId: aiSalesDialogTurns.exampleId })
        .from(aiSalesDialogTurns)
        .innerJoin(
          aiSalesDialogExamples,
          eq(aiSalesDialogTurns.exampleId, aiSalesDialogExamples.id)
        )
        .where(
          and(
            eq(aiSalesDialogExamples.organizationId, ctx.organizationId),
            ilike(aiSalesDialogTurns.body, pattern)
          )
        );
      const hitIds = new Set(turnHits.map((t) => t.exampleId));
      rows = rows.filter(
        (r) =>
          hitIds.has(r.id) ||
          r.title.toLowerCase().includes(q.toLowerCase()) ||
          r.situation.toLowerCase().includes(q.toLowerCase()) ||
          r.goal.toLowerCase().includes(q.toLowerCase())
      );
    }

    return {
      examples: rows.map((r) => ({
        id: r.id,
        title: r.title,
        categoryId: r.categoryId,
        status: r.status,
        isFeatured: r.isFeatured,
        funnelStageKey: r.funnelStageKey,
        funnelStageTitle: r.funnelStageTitle,
        updatedAt: r.updatedAt.toISOString(),
      })),
    };
  } catch (err) {
    rethrowMissing(err);
  }
}

export async function getAiSalesDialogExample(
  db: AppDb,
  ctx: AuthContext,
  input: { id: string }
) {
  requireRoles(ctx, ["director"]);
  try {
    const [row] = await db
      .select()
      .from(aiSalesDialogExamples)
      .where(
        and(
          eq(aiSalesDialogExamples.id, input.id),
          eq(aiSalesDialogExamples.organizationId, ctx.organizationId)
        )
      )
      .limit(1);
    if (!row) throw notFound("Диалог не найден");

    const turns = await db
      .select()
      .from(aiSalesDialogTurns)
      .where(eq(aiSalesDialogTurns.exampleId, row.id))
      .orderBy(asc(aiSalesDialogTurns.sortOrder), asc(aiSalesDialogTurns.id));

    return {
      example: {
        id: row.id,
        title: row.title,
        categoryId: row.categoryId,
        situation: row.situation,
        goal: row.goal,
        aiNotes: row.aiNotes,
        funnelStageKey: row.funnelStageKey,
        funnelStageTitle: row.funnelStageTitle,
        status: row.status,
        isFeatured: row.isFeatured,
        updatedAt: row.updatedAt.toISOString(),
        turns: turns.map((t) => ({
          id: t.id,
          author: t.author,
          body: t.body,
          isFeatured: t.isFeatured,
          note: t.note,
          sortOrder: t.sortOrder,
        })),
      },
    };
  } catch (err) {
    rethrowMissing(err);
  }
}

export async function saveAiSalesDialogExample(
  db: AppDb,
  ctx: AuthContext,
  input: {
    id?: string;
    title: string;
    categoryId?: string | null;
    situation?: string;
    goal?: string;
    aiNotes?: string;
    funnelStageKey?: string | null;
    funnelStageTitle?: string | null;
    status?: string;
    isFeatured?: boolean;
    turns: DialogTurnInput[];
  }
) {
  requireRoles(ctx, ["director"]);
  const title = String(input.title ?? "").trim();
  if (!title) throw validationError("Укажите название диалога");
  const status = assertStatus(input.status ?? "draft");
  const turns = Array.isArray(input.turns) ? input.turns : [];

  try {
    await ensureDefaultCategories(db, ctx.organizationId);

    if (input.categoryId) {
      const [cat] = await db
        .select({ id: aiSalesDialogCategories.id })
        .from(aiSalesDialogCategories)
        .where(
          and(
            eq(aiSalesDialogCategories.id, input.categoryId),
            eq(aiSalesDialogCategories.organizationId, ctx.organizationId)
          )
        )
        .limit(1);
      if (!cat) throw validationError("Категория не найдена");
    }

    const payload = {
      title,
      categoryId: input.categoryId || null,
      situation: String(input.situation ?? "").trim(),
      goal: String(input.goal ?? "").trim(),
      aiNotes: String(input.aiNotes ?? "").trim(),
      funnelStageKey: input.funnelStageKey
        ? String(input.funnelStageKey).trim() || null
        : null,
      funnelStageTitle: input.funnelStageTitle
        ? String(input.funnelStageTitle).trim() || null
        : null,
      status,
      isFeatured: Boolean(input.isFeatured),
      updatedAt: new Date(),
    };

    let exampleId = input.id;
    if (exampleId) {
      const [existing] = await db
        .select({ id: aiSalesDialogExamples.id })
        .from(aiSalesDialogExamples)
        .where(
          and(
            eq(aiSalesDialogExamples.id, exampleId),
            eq(aiSalesDialogExamples.organizationId, ctx.organizationId)
          )
        )
        .limit(1);
      if (!existing) throw notFound("Диалог не найден");
      await db
        .update(aiSalesDialogExamples)
        .set(payload)
        .where(eq(aiSalesDialogExamples.id, exampleId));
      await db
        .delete(aiSalesDialogTurns)
        .where(eq(aiSalesDialogTurns.exampleId, exampleId));
    } else {
      exampleId = newId("dex");
      await db.insert(aiSalesDialogExamples).values({
        id: exampleId,
        organizationId: ctx.organizationId,
        ...payload,
      });
    }

    if (turns.length > 0) {
      await db.insert(aiSalesDialogTurns).values(
        turns.map((t, i) => ({
          id: t.id && String(t.id).startsWith("dturn_") ? t.id : newId("dturn"),
          exampleId: exampleId!,
          sortOrder: i,
          author: assertAuthor(t.author),
          body: String(t.body ?? "").trim(),
          isFeatured: Boolean(t.isFeatured),
          note: String(t.note ?? "").trim(),
        }))
      );
    }

    return { ok: true as const, id: exampleId };
  } catch (err) {
    rethrowMissing(err);
  }
}

export async function deleteAiSalesDialogExample(
  db: AppDb,
  ctx: AuthContext,
  input: { id: string }
) {
  requireRoles(ctx, ["director"]);
  try {
    const [row] = await db
      .select({ id: aiSalesDialogExamples.id })
      .from(aiSalesDialogExamples)
      .where(
        and(
          eq(aiSalesDialogExamples.id, input.id),
          eq(aiSalesDialogExamples.organizationId, ctx.organizationId)
        )
      )
      .limit(1);
    if (!row) throw notFound("Диалог не найден");
    await db
      .delete(aiSalesDialogExamples)
      .where(eq(aiSalesDialogExamples.id, row.id));
    return { ok: true as const };
  } catch (err) {
    rethrowMissing(err);
  }
}

/** Для будущего LLM: только active (+ опционально featured priority). */
export async function listActiveDialogExamplesForAgent(
  db: AppDb,
  organizationId: string,
  opts: { limit?: number; categoryId?: string; funnelStageKey?: string } = {}
) {
  const limit = Math.min(Math.max(opts.limit ?? 20, 1), 50);
  const conditions = [
    eq(aiSalesDialogExamples.organizationId, organizationId),
    eq(aiSalesDialogExamples.status, "active"),
  ];
  if (opts.categoryId) {
    conditions.push(eq(aiSalesDialogExamples.categoryId, opts.categoryId));
  }
  if (opts.funnelStageKey) {
    conditions.push(
      eq(aiSalesDialogExamples.funnelStageKey, opts.funnelStageKey)
    );
  }
  return db
    .select({
      id: aiSalesDialogExamples.id,
      title: aiSalesDialogExamples.title,
      categoryId: aiSalesDialogExamples.categoryId,
      situation: aiSalesDialogExamples.situation,
      goal: aiSalesDialogExamples.goal,
      aiNotes: aiSalesDialogExamples.aiNotes,
      isFeatured: aiSalesDialogExamples.isFeatured,
      funnelStageKey: aiSalesDialogExamples.funnelStageKey,
      funnelStageTitle: aiSalesDialogExamples.funnelStageTitle,
    })
    .from(aiSalesDialogExamples)
    .where(and(...conditions))
    .orderBy(
      desc(aiSalesDialogExamples.isFeatured),
      desc(aiSalesDialogExamples.updatedAt)
    )
    .limit(limit);
}
