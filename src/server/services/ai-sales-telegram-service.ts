import { and, eq, gt, isNull } from "drizzle-orm";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

import { getAppBaseUrl } from "@/server/auth/env";
import type { AuthContext } from "@/server/authz/context";
import { requireRoles } from "@/server/authz/require";
import {
  aiSalesTelegramLinkTokens,
  aiSalesTelegramOperators,
  aiSalesTelegramProcessedUpdates,
} from "@/server/db/schema";
import type { AppDb } from "@/server/db/types";
import {
  badRequest,
  conflict,
  forbidden,
  isMissingRelationError,
  missingRelation,
  notFound,
  validationError,
} from "@/server/errors";
import {
  telegramAnswerCallbackQuery,
  telegramGetMe,
  telegramGetWebhookInfo,
  telegramSendMessage,
  telegramSetWebhook,
  type TelegramUpdate,
} from "@/server/telegram/api";
import {
  diagnoseTelegramEnv,
  isTelegramConfigured,
  readTelegramWebhookPublicBase,
  requireTelegramEnv,
} from "@/server/telegram/env";

const LINK_TTL_MS = 1000 * 60 * 30; // 30 минут

function newId(prefix: string) {
  return `${prefix}_${randomBytes(6).toString("hex")}`;
}

function createLinkToken(): string {
  // Короткий payload для t.me/bot?start=… (лимит 64 символа)
  return randomBytes(16).toString("base64url");
}

export function hashTelegramLinkToken(rawToken: string): string {
  return createHash("sha256").update(rawToken).digest("hex");
}

function safeEqualSecret(provided: string, expected: string): boolean {
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function verifyTelegramWebhookSecret(
  headerValue: string | null,
  env: NodeJS.ProcessEnv = process.env
): boolean {
  const cfg = requireTelegramEnv(env);
  if (!headerValue) return false;
  return safeEqualSecret(headerValue, cfg.webhookSecret);
}

async function findOperatorByTelegramUserId(db: AppDb, telegramUserId: string) {
  const [row] = await db
    .select()
    .from(aiSalesTelegramOperators)
    .where(eq(aiSalesTelegramOperators.telegramUserId, telegramUserId))
    .limit(1);
  return row ?? null;
}

async function findOperatorForUser(
  db: AppDb,
  organizationId: string,
  userId: string
) {
  const [row] = await db
    .select()
    .from(aiSalesTelegramOperators)
    .where(
      and(
        eq(aiSalesTelegramOperators.organizationId, organizationId),
        eq(aiSalesTelegramOperators.userId, userId)
      )
    )
    .limit(1);
  return row ?? null;
}

export async function getAiSalesTelegramStatus(db: AppDb, ctx: AuthContext) {
  requireRoles(ctx, ["director"]);
  const diagnosis = diagnoseTelegramEnv();
  let botUsername: string | null = null;
  let webhookUrl: string | null = null;
  let webhookPendingUpdates: number | null = null;
  let webhookLastError: string | null = null;
  let telegramApiError: string | null = null;

  if (diagnosis.configured) {
    try {
      const me = await telegramGetMe();
      botUsername = me.username ?? null;
      const info = await telegramGetWebhookInfo();
      webhookUrl = info.url || null;
      webhookPendingUpdates = info.pending_update_count ?? null;
      webhookLastError = info.last_error_message ?? null;
    } catch (err) {
      botUsername = null;
      telegramApiError =
        err instanceof Error ? err.message : "Ошибка обращения к Telegram API";
    }
  }

  let operator;
  let pending;
  try {
    operator = await findOperatorForUser(
      db,
      ctx.organizationId,
      ctx.userId
    );

    [pending] = await db
      .select()
      .from(aiSalesTelegramLinkTokens)
      .where(
        and(
          eq(aiSalesTelegramLinkTokens.organizationId, ctx.organizationId),
          eq(aiSalesTelegramLinkTokens.userId, ctx.userId),
          isNull(aiSalesTelegramLinkTokens.consumedAt),
          gt(aiSalesTelegramLinkTokens.expiresAt, new Date())
        )
      )
      .limit(1);
  } catch (err) {
    if (isMissingRelationError(err, "ai_sales_telegram")) {
      throw missingRelation(
        "ai_sales_telegram_*",
        "0062_ai_sales_telegram"
      );
    }
    throw err;
  }

  const appBaseUrl = getAppBaseUrl();
  const webhookPublicBase = readTelegramWebhookPublicBase();
  let expectedWebhook: string | null = null;
  try {
    expectedWebhook = resolveTelegramWebhookPublicUrl();
  } catch {
    expectedWebhook = null;
  }

  return {
    bot: {
      configured: diagnosis.configured,
      hasBotToken: diagnosis.hasBotToken,
      hasWebhookSecret: diagnosis.hasWebhookSecret,
      webhookSecretLongEnough: diagnosis.webhookSecretLongEnough,
      webhookSecretCharsetOk: diagnosis.webhookSecretCharsetOk,
      botTokenFormatOk: diagnosis.botTokenFormatOk,
      missingKeys: diagnosis.missingKeys,
      username: botUsername,
      telegramApiError,
    },
    webhook: {
      appBaseUrlConfigured: Boolean(appBaseUrl),
      webhookPublicBaseConfigured: Boolean(webhookPublicBase),
      expectedUrl: expectedWebhook,
      registeredUrl: webhookUrl,
      pendingUpdateCount: webhookPendingUpdates,
      lastErrorMessage: webhookLastError,
      matchesExpected:
        expectedWebhook != null &&
        webhookUrl != null &&
        webhookUrl.replace(/\/$/, "") === expectedWebhook.replace(/\/$/, ""),
    },
    operator: operator
      ? {
          linked: true as const,
          telegramUsername: operator.telegramUsername,
          telegramUserId: operator.telegramUserId,
          notificationsEnabled: operator.notificationsEnabled,
          linkedAt: operator.linkedAt.toISOString(),
          role: operator.role,
        }
      : { linked: false as const },
    pendingLink: pending
      ? { expiresAt: pending.expiresAt.toISOString() }
      : null,
  };
}

export async function createAiSalesTelegramLinkToken(
  db: AppDb,
  ctx: AuthContext
) {
  requireRoles(ctx, ["director"]);
  if (!isTelegramConfigured()) {
    throw validationError(
      "Сначала задайте TELEGRAM_BOT_TOKEN и TELEGRAM_WEBHOOK_SECRET"
    );
  }

  const existing = await findOperatorForUser(
    db,
    ctx.organizationId,
    ctx.userId
  );
  if (existing) {
    throw conflict(
      "Telegram уже привязан. Сначала отвяжите аккаунт, если нужно перепривязать."
    );
  }

  // Инвалидируем предыдущие неиспользованные токены пользователя
  const open = await db
    .select()
    .from(aiSalesTelegramLinkTokens)
    .where(
      and(
        eq(aiSalesTelegramLinkTokens.organizationId, ctx.organizationId),
        eq(aiSalesTelegramLinkTokens.userId, ctx.userId),
        isNull(aiSalesTelegramLinkTokens.consumedAt)
      )
    );
  for (const row of open) {
    await db
      .update(aiSalesTelegramLinkTokens)
      .set({ consumedAt: new Date() })
      .where(eq(aiSalesTelegramLinkTokens.id, row.id));
  }

  const rawToken = createLinkToken();
  const expiresAt = new Date(Date.now() + LINK_TTL_MS);
  await db.insert(aiSalesTelegramLinkTokens).values({
    id: newId("tg_link"),
    organizationId: ctx.organizationId,
    userId: ctx.userId,
    tokenHash: hashTelegramLinkToken(rawToken),
    expiresAt,
  });

  let botUsername: string | null = null;
  try {
    const me = await telegramGetMe();
    botUsername = me.username ?? null;
  } catch {
    botUsername = null;
  }

  const deepLink = botUsername
    ? `https://t.me/${botUsername}?start=${encodeURIComponent(rawToken)}`
    : null;

  return {
    command: `/start ${rawToken}`,
    deepLink,
    expiresAt: expiresAt.toISOString(),
    botUsername,
  };
}

export async function unlinkAiSalesTelegram(db: AppDb, ctx: AuthContext) {
  requireRoles(ctx, ["director"]);
  const operator = await findOperatorForUser(
    db,
    ctx.organizationId,
    ctx.userId
  );
  if (!operator) throw notFound("Привязка Telegram не найдена");
  await db
    .delete(aiSalesTelegramOperators)
    .where(eq(aiSalesTelegramOperators.id, operator.id));
  return { ok: true as const };
}

export async function setAiSalesTelegramNotifications(
  db: AppDb,
  ctx: AuthContext,
  enabled: boolean
) {
  requireRoles(ctx, ["director"]);
  const operator = await findOperatorForUser(
    db,
    ctx.organizationId,
    ctx.userId
  );
  if (!operator) {
    throw validationError("Сначала привяжите Telegram-аккаунт");
  }
  await db
    .update(aiSalesTelegramOperators)
    .set({
      notificationsEnabled: enabled,
      updatedAt: new Date(),
    })
    .where(eq(aiSalesTelegramOperators.id, operator.id));
  return { notificationsEnabled: enabled };
}

export async function sendAiSalesTelegramTest(db: AppDb, ctx: AuthContext) {
  requireRoles(ctx, ["director"]);
  requireTelegramEnv();
  const operator = await findOperatorForUser(
    db,
    ctx.organizationId,
    ctx.userId
  );
  if (!operator) {
    throw validationError("Сначала привяжите Telegram-аккаунт");
  }
  if (!operator.notificationsEnabled) {
    throw validationError(
      "Уведомления отключены. Включите их в настройках Telegram."
    );
  }

  const text = [
    "Неодин · ИИ-агент",
    "",
    "Тестовое уведомление: связь с ботом работает.",
    `Пользователь: ${ctx.fullName}`,
    "",
    "Карточки черновиков ответов Авито появятся после следующего этапа.",
  ].join("\n");

  await telegramSendMessage({
    chatId: operator.telegramChatId,
    text,
  });

  return { ok: true as const };
}

function resolveTelegramWebhookPublicUrl(): string {
  // Prefer dedicated ingress origin (EU VPS); fall back to app base.
  const dedicated = readTelegramWebhookPublicBase();
  const base = (dedicated || getAppBaseUrl()?.replace(/\/$/, "") || "").replace(
    /\/+$/,
    ""
  );
  if (!base) {
    throw validationError(
      "Задайте TELEGRAM_WEBHOOK_PUBLIC_BASE (например https://tg-hook.neodinschool.ru) или APP_BASE_URL"
    );
  }
  if (/localhost|127\.0\.0\.1/i.test(base)) {
    throw validationError(
      "Webhook URL указывает на localhost — Telegram не сможет достучаться. Используйте публичный HTTPS (tg-hook или Timeweb)."
    );
  }
  if (!/^https:\/\//i.test(base)) {
    throw validationError(
      "Webhook URL должен начинаться с https://"
    );
  }
  return `${base}/api/telegram/webhook`;
}

export async function registerAiSalesTelegramWebhook(
  db: AppDb,
  ctx: AuthContext
) {
  requireRoles(ctx, ["director"]);
  void db;
  const cfg = requireTelegramEnv();
  const url = resolveTelegramWebhookPublicUrl();
  await telegramSetWebhook({
    url,
    secretToken: cfg.webhookSecret,
  });
  const info = await telegramGetWebhookInfo();
  return {
    ok: true as const,
    url,
    registeredUrl: info.url ?? url,
    pendingUpdateCount: info.pending_update_count ?? 0,
  };
}

function isUniqueViolation(err: unknown): boolean {
  const candidate = err as {
    code?: string;
    cause?: { code?: string };
    message?: string;
  };
  const code = candidate.code ?? candidate.cause?.code;
  if (code === "23505") return true;
  return /unique|duplicate key/i.test(String(candidate.message ?? ""));
}

async function markUpdateProcessed(db: AppDb, updateId: number): Promise<boolean> {
  try {
    await db.insert(aiSalesTelegramProcessedUpdates).values({
      updateId: String(updateId),
    });
    return true;
  } catch (err) {
    if (isUniqueViolation(err)) return false;
    throw err;
  }
}

/** Снимаем claim, чтобы Telegram мог безопасно повторить update после сбоя. */
async function releaseUpdateClaim(db: AppDb, updateId: number): Promise<void> {
  await db
    .delete(aiSalesTelegramProcessedUpdates)
    .where(eq(aiSalesTelegramProcessedUpdates.updateId, String(updateId)));
}

async function consumeLinkToken(
  db: AppDb,
  rawToken: string,
  telegram: {
    userId: string;
    chatId: string;
    username: string | null;
  }
) {
  const tokenHash = hashTelegramLinkToken(rawToken);
  const TG_TAKEN = "TELEGRAM_LINK_TG_TAKEN";

  try {
    return await db.transaction(async (tx) => {
      const [tokenRow] = await tx
        .select()
        .from(aiSalesTelegramLinkTokens)
        .where(eq(aiSalesTelegramLinkTokens.tokenHash, tokenHash))
        .limit(1);

      if (!tokenRow) {
        return { ok: false as const, reason: "invalid" as const };
      }
      if (tokenRow.consumedAt) {
        return { ok: false as const, reason: "used" as const };
      }
      if (tokenRow.expiresAt.getTime() < Date.now()) {
        return { ok: false as const, reason: "expired" as const };
      }

      const [alreadyTg] = await tx
        .select()
        .from(aiSalesTelegramOperators)
        .where(eq(aiSalesTelegramOperators.telegramUserId, telegram.userId))
        .limit(1);
      if (alreadyTg && alreadyTg.userId !== tokenRow.userId) {
        return { ok: false as const, reason: "tg_taken" as const };
      }

      const claimed = await tx
        .update(aiSalesTelegramLinkTokens)
        .set({ consumedAt: new Date() })
        .where(
          and(
            eq(aiSalesTelegramLinkTokens.id, tokenRow.id),
            isNull(aiSalesTelegramLinkTokens.consumedAt),
            gt(aiSalesTelegramLinkTokens.expiresAt, new Date())
          )
        )
        .returning();

      if (claimed.length === 0) {
        return { ok: false as const, reason: "used" as const };
      }

      const [alreadyUser] = await tx
        .select()
        .from(aiSalesTelegramOperators)
        .where(
          and(
            eq(
              aiSalesTelegramOperators.organizationId,
              tokenRow.organizationId
            ),
            eq(aiSalesTelegramOperators.userId, tokenRow.userId)
          )
        )
        .limit(1);

      try {
        if (alreadyUser) {
          await tx
            .update(aiSalesTelegramOperators)
            .set({
              telegramUserId: telegram.userId,
              telegramChatId: telegram.chatId,
              telegramUsername: telegram.username,
              linkedAt: new Date(),
              updatedAt: new Date(),
            })
            .where(eq(aiSalesTelegramOperators.id, alreadyUser.id));
        } else {
          await tx.insert(aiSalesTelegramOperators).values({
            id: newId("tg_op"),
            organizationId: tokenRow.organizationId,
            userId: tokenRow.userId,
            telegramUserId: telegram.userId,
            telegramChatId: telegram.chatId,
            telegramUsername: telegram.username,
            role: "owner",
            notificationsEnabled: true,
          });
        }
      } catch (err) {
        // Откатываем consume токена вместе с транзакцией.
        if (isUniqueViolation(err)) {
          throw new Error(TG_TAKEN);
        }
        throw err;
      }

      return { ok: true as const };
    });
  } catch (err) {
    if (err instanceof Error && err.message === TG_TAKEN) {
      return { ok: false as const, reason: "tg_taken" as const };
    }
    throw err;
  }
}

/**
 * Обработка update от Telegram.
 * Неавторизованные аккаунты не получают рабочих команд (кроме /start с токеном).
 * При сбое после claim update_id освобождается — Telegram может повторить доставку.
 */
export async function handleTelegramUpdate(db: AppDb, update: TelegramUpdate) {
  const first = await markUpdateProcessed(db, update.update_id);
  if (!first) return { ignored: true as const, reason: "duplicate" };

  try {
    return await processTelegramUpdate(db, update);
  } catch (err) {
    await releaseUpdateClaim(db, update.update_id);
    throw err;
  }
}

async function processTelegramUpdate(db: AppDb, update: TelegramUpdate) {
  if (update.callback_query) {
    const cq = update.callback_query;
    const tgUserId = String(cq.from.id);
    const operator = await findOperatorByTelegramUserId(db, tgUserId);
    if (!operator) {
      await telegramAnswerCallbackQuery({
        callbackQueryId: cq.id,
        text: "Аккаунт не привязан к Неодин",
        showAlert: true,
      });
      return { ignored: true as const, reason: "unauthorized_callback" };
    }
    await telegramAnswerCallbackQuery({
      callbackQueryId: cq.id,
      text: "Черновиков пока нет — Авито ещё не подключено",
    });
    return { ok: true as const, kind: "callback" as const };
  }

  const message = update.message;
  if (!message?.from || message.chat.type !== "private") {
    return { ignored: true as const, reason: "unsupported" };
  }

  const text = (message.text ?? "").trim();
  const tgUserId = String(message.from.id);
  const chatId = String(message.chat.id);
  const username = message.from.username ?? null;

  if (text.startsWith("/start")) {
    const payload = text.replace(/^\/start(@\w+)?/, "").trim();
    if (!payload) {
      await telegramSendMessage({
        chatId,
        text: "Чтобы привязать аккаунт, откройте раздел «ИИ-агент → Telegram» в Дирекции Неодин и нажмите «Сгенерировать код привязки».",
      });
      return { ok: true as const, kind: "start_help" as const };
    }

    const result = await consumeLinkToken(db, payload, {
      userId: tgUserId,
      chatId,
      username,
    });

    if (!result.ok) {
      const map = {
        invalid: "Код привязки недействителен.",
        used: "Этот код уже использован. Сгенерируйте новый в кабинете.",
        expired: "Срок кода истёк. Сгенерируйте новый в кабинете.",
        tg_taken:
          "Этот Telegram уже привязан к другому пользователю Неодин.",
      } as const;
      await telegramSendMessage({ chatId, text: map[result.reason] });
      return { ok: true as const, kind: "start_failed" as const };
    }

    await telegramSendMessage({
      chatId,
      text: [
        "Готово: Telegram привязан к Неодин.",
        "Теперь можно отправить тестовое уведомление из раздела «ИИ-агент → Telegram».",
        "Карточки черновиков ответов появятся после подключения Авито.",
      ].join("\n"),
    });
    return { ok: true as const, kind: "linked" as const };
  }

  const operator = await findOperatorByTelegramUserId(db, tgUserId);
  if (!operator) {
    await telegramSendMessage({
      chatId,
      text: "Этот бот отвечает только привязанным аккаунтам Неодин. Получите код привязки в Дирекции.",
    });
    return { ignored: true as const, reason: "unauthorized" };
  }

  if (text === "/status" || text === "/help") {
    await telegramSendMessage({
      chatId,
      text: [
        "Неодин · ИИ-агент",
        `Уведомления: ${operator.notificationsEnabled ? "вкл" : "выкл"}`,
        "Команды: /status",
        "Черновики Авито пока не подключены.",
      ].join("\n"),
    });
    return { ok: true as const, kind: "status" as const };
  }

  await telegramSendMessage({
    chatId,
    text: "Бот на связи. Ожидайте карточки черновиков после подключения Авито — или отправьте тестовое уведомление из кабинета.",
  });
  return { ok: true as const, kind: "ack" as const };
}

/** Утилита для будущих черновиков: только привязанный оператор с notifications. */
export async function assertTelegramOperatorMayAct(
  db: AppDb,
  telegramUserId: string
) {
  const operator = await findOperatorByTelegramUserId(db, telegramUserId);
  if (!operator) throw forbidden("Telegram-аккаунт не авторизован");
  return operator;
}

export async function requireLinkedOperatorChat(
  db: AppDb,
  ctx: AuthContext
) {
  requireRoles(ctx, ["director"]);
  const operator = await findOperatorForUser(
    db,
    ctx.organizationId,
    ctx.userId
  );
  if (!operator) throw badRequest("Telegram не привязан");
  return operator;
}
