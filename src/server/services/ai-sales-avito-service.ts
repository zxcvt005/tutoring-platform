import { and, asc, desc, eq, sql } from "drizzle-orm";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

import { getAppBaseUrl } from "@/server/auth/env";
import type { AuthContext } from "@/server/authz/context";
import { requireRoles } from "@/server/authz/require";
import {
  fetchAvitoAccessToken,
  fetchAvitoMessengerChat,
  fetchAvitoMessengerChats,
  fetchAvitoMessengerMessages,
  listAvitoMessengerSubscriptions,
  registerAvitoMessengerWebhook,
  resetAvitoTokenCache,
  sendAvitoMessengerTextMessage,
} from "@/server/avito/client";
import {
  diagnoseAvitoEnv,
  isAvitoOutboundAllowed,
  requireAvitoEnv,
  requireAvitoWebhookSecret,
} from "@/server/avito/env";
import {
  aiSalesAvitoConversations,
  aiSalesAvitoMessages,
  aiSalesAvitoSettings,
  aiSalesAvitoWebhookEvents,
} from "@/server/db/schema";
import type { AppDb } from "@/server/db/types";
import {
  forbidden,
  isMissingRelationError,
  missingRelation,
  notFound,
  validationError,
} from "@/server/errors";

function newId(prefix: string) {
  return `${prefix}_${randomBytes(6).toString("hex")}`;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object"
    ? (value as Record<string, unknown>)
    : null;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function unixToDate(value: unknown): Date | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return new Date(value * 1000);
  }
  if (typeof value === "string" && value.trim()) {
    const asNum = Number(value);
    if (Number.isFinite(asNum) && asNum > 1_000_000_000) {
      return new Date(asNum * 1000);
    }
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) return new Date(parsed);
  }
  return null;
}

function previewFromContent(content: unknown, type: string): string {
  const c = asRecord(content) ?? {};
  if (typeof c.text === "string" && c.text.trim()) return c.text.trim().slice(0, 280);
  if (type === "image") return "[изображение]";
  if (type === "voice") return "[голосовое]";
  if (type === "link") return "[ссылка]";
  if (type === "item") return "[объявление]";
  if (type === "location") return "[геолокация]";
  if (type === "call" || type === "appCall") return "[звонок]";
  if (type === "system") return "[системное]";
  if (type === "deleted") return "[удалено]";
  return "[сообщение]";
}

function textFromContent(content: unknown, type: string): string | null {
  const c = asRecord(content) ?? {};
  if (typeof c.text === "string") return c.text;
  if (type === "text") return null;
  return previewFromContent(content, type);
}

function counterpartFromChat(
  chat: Record<string, unknown>,
  ownUserId: string
): { id: string | null; name: string | null } {
  const users = asArray(chat.users);
  for (const raw of users) {
    const u = asRecord(raw);
    if (!u) continue;
    const id = u.id != null ? String(u.id) : null;
    if (!id || id === ownUserId) continue;
    return {
      id,
      name: typeof u.name === "string" ? u.name : null,
    };
  }
  return { id: null, name: null };
}

function itemFromChat(chat: Record<string, unknown>): {
  itemId: string | null;
  itemTitle: string | null;
  itemUrl: string | null;
  itemPrice: string | null;
} {
  const context = asRecord(chat.context);
  const value = asRecord(context?.value);
  if (!value) {
    return { itemId: null, itemTitle: null, itemUrl: null, itemPrice: null };
  }
  return {
    itemId: value.id != null ? String(value.id) : null,
    itemTitle: typeof value.title === "string" ? value.title : null,
    itemUrl: typeof value.url === "string" ? value.url : null,
    itemPrice:
      typeof value.price_string === "string" ? value.price_string : null,
  };
}

function wrapMissingRelation(err: unknown): never {
  if (
    isMissingRelationError(err, "ai_sales_avito") ||
    isMissingRelationError(err, "ai_sales_avito_conversations") ||
    isMissingRelationError(err, "ai_sales_avito_messages") ||
    isMissingRelationError(err, "ai_sales_avito_settings")
  ) {
    throw missingRelation(
      "ai_sales_avito_*",
      "0063_ai_sales_avito_messenger"
    );
  }
  throw err;
}

async function ensureSettings(db: AppDb, organizationId: string) {
  const [row] = await db
    .select()
    .from(aiSalesAvitoSettings)
    .where(eq(aiSalesAvitoSettings.organizationId, organizationId))
    .limit(1);
  if (row) return row;
  await db.insert(aiSalesAvitoSettings).values({
    organizationId,
  });
  const [created] = await db
    .select()
    .from(aiSalesAvitoSettings)
    .where(eq(aiSalesAvitoSettings.organizationId, organizationId))
    .limit(1);
  return created!;
}

function buildExpectedWebhookUrl(): string | null {
  const base = getAppBaseUrl()?.replace(/\/$/, "");
  if (!base || !/^https:\/\//i.test(base)) return null;
  if (/localhost|127\.0\.0\.1/i.test(base)) return null;
  try {
    const secret = requireAvitoWebhookSecret();
    return `${base}/api/avito/webhook/${secret}`;
  } catch {
    return null;
  }
}

export function verifyAvitoWebhookPathSecret(
  pathSecret: string | null | undefined
): boolean {
  const expected = String(process.env.AVITO_WEBHOOK_SECRET ?? "").trim();
  const provided = String(pathSecret ?? "").trim();
  if (!expected || !provided) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export async function getAiSalesAvitoStatus(db: AppDb, ctx: AuthContext) {
  requireRoles(ctx, ["director"]);
  const diagnosis = diagnoseAvitoEnv();
  let settings = null;
  let conversationCount = 0;
  try {
    settings = await ensureSettings(db, ctx.organizationId);
    const [countRow] = await db
      .select({
        count: sql<number>`count(*)::int`,
      })
      .from(aiSalesAvitoConversations)
      .where(
        eq(aiSalesAvitoConversations.organizationId, ctx.organizationId)
      );
    conversationCount = Number(countRow?.count ?? 0);
  } catch (err) {
    wrapMissingRelation(err);
  }

  const expectedWebhookUrl = buildExpectedWebhookUrl();
  return {
    env: {
      configured: diagnosis.configured,
      hasClientId: diagnosis.hasClientId,
      hasClientSecret: diagnosis.hasClientSecret,
      hasUserId: diagnosis.hasUserId,
      userIdIsNumeric: diagnosis.userIdIsNumeric,
      hasWebhookSecret: diagnosis.hasWebhookSecret,
      webhookSecretFormatOk: diagnosis.webhookSecretFormatOk,
      allowOutbound: diagnosis.allowOutbound,
      missingKeys: diagnosis.missingKeys,
    },
    webhook: {
      expectedUrl: expectedWebhookUrl,
      registeredUrl: settings?.webhookRegisteredUrl ?? null,
      registeredAt: settings?.webhookRegisteredAt?.toISOString() ?? null,
      matchesExpected:
        expectedWebhookUrl != null &&
        settings?.webhookRegisteredUrl != null &&
        expectedWebhookUrl === settings.webhookRegisteredUrl,
    },
    sync: {
      lastSyncAt: settings?.lastSyncAt?.toISOString() ?? null,
      lastError: settings?.lastError ?? null,
      conversationCount,
    },
  };
}

export async function testAiSalesAvitoConnection(db: AppDb, ctx: AuthContext) {
  requireRoles(ctx, ["director"]);
  void db;
  const cfg = requireAvitoEnv();
  resetAvitoTokenCache();
  await fetchAvitoAccessToken(cfg);
  // Лёгкая проверка Messenger: список чатов limit=1.
  const raw = await fetchAvitoMessengerChats(cfg, { limit: 1, offset: 0 });
  const body = asRecord(raw);
  const chats = asArray(body?.chats);
  return {
    ok: true as const,
    chatsSampleSize: chats.length,
  };
}

async function upsertConversationFromChat(
  db: AppDb,
  organizationId: string,
  chat: Record<string, unknown>,
  ownUserId: string
) {
  const avitoChatId = typeof chat.id === "string" ? chat.id : null;
  if (!avitoChatId) return null;

  const item = itemFromChat(chat);
  const counterpart = counterpartFromChat(chat, ownUserId);
  const last = asRecord(chat.last_message);
  const lastType = typeof last?.type === "string" ? last.type : "text";
  const lastDirection =
    last?.direction === "in" || last?.direction === "out"
      ? last.direction
      : null;
  const lastAt =
    unixToDate(last?.created) ??
    unixToDate(chat.updated) ??
    unixToDate(chat.created);
  const preview = last
    ? previewFromContent(last.content, lastType)
    : null;
  const chatType =
    typeof chat.context === "object" &&
    asRecord(chat.context)?.type === "item"
      ? "u2i"
      : "u2i";

  const [existing] = await db
    .select()
    .from(aiSalesAvitoConversations)
    .where(
      and(
        eq(aiSalesAvitoConversations.organizationId, organizationId),
        eq(aiSalesAvitoConversations.avitoChatId, avitoChatId)
      )
    )
    .limit(1);

  if (existing) {
    await db
      .update(aiSalesAvitoConversations)
      .set({
        chatType,
        itemId: item.itemId,
        itemTitle: item.itemTitle,
        itemUrl: item.itemUrl,
        itemPrice: item.itemPrice,
        counterpartUserId: counterpart.id,
        counterpartName: counterpart.name,
        lastMessageAt: lastAt,
        lastMessagePreview: preview,
        lastDirection,
        status: existing.status === "new" ? "active" : existing.status,
        updatedAt: new Date(),
      })
      .where(eq(aiSalesAvitoConversations.id, existing.id));
    return existing.id;
  }

  const id = newId("av_chat");
  await db.insert(aiSalesAvitoConversations).values({
    id,
    organizationId,
    avitoChatId,
    chatType,
    itemId: item.itemId,
    itemTitle: item.itemTitle,
    itemUrl: item.itemUrl,
    itemPrice: item.itemPrice,
    counterpartUserId: counterpart.id,
    counterpartName: counterpart.name,
    lastMessageAt: lastAt,
    lastMessagePreview: preview,
    lastDirection,
    status: "new",
    owner: "ai_assisted",
    agentPaused: false,
  });
  return id;
}

async function upsertMessage(
  db: AppDb,
  input: {
    organizationId: string;
    conversationId: string;
    avitoMessageId: string;
    direction: "in" | "out";
    authorId: string | null;
    messageType: string;
    content: unknown;
    avitoCreatedAt: Date;
    isRead: boolean;
    source: "sync" | "webhook" | "outbound";
  }
) {
  const [existing] = await db
    .select({ id: aiSalesAvitoMessages.id })
    .from(aiSalesAvitoMessages)
    .where(
      and(
        eq(aiSalesAvitoMessages.organizationId, input.organizationId),
        eq(aiSalesAvitoMessages.avitoMessageId, input.avitoMessageId)
      )
    )
    .limit(1);
  if (existing) return { id: existing.id, inserted: false as const };

  const id = newId("av_msg");
  const contentJson = asRecord(input.content) ?? {};
  try {
    await db.insert(aiSalesAvitoMessages).values({
      id,
      organizationId: input.organizationId,
      conversationId: input.conversationId,
      avitoMessageId: input.avitoMessageId,
      direction: input.direction,
      authorId: input.authorId,
      messageType: input.messageType,
      textBody: textFromContent(input.content, input.messageType),
      contentJson,
      avitoCreatedAt: input.avitoCreatedAt,
      isRead: input.isRead,
      source: input.source,
    });
  } catch (err) {
    const code =
      err && typeof err === "object" && "code" in err
        ? String((err as { code?: unknown }).code ?? "")
        : "";
    if (code === "23505") return { id, inserted: false as const };
    throw err;
  }
  return { id, inserted: true as const };
}

export async function syncAiSalesAvitoDialogs(db: AppDb, ctx: AuthContext) {
  requireRoles(ctx, ["director"]);
  const cfg = requireAvitoEnv();
  let importedChats = 0;
  let importedMessages = 0;

  try {
    await ensureSettings(db, ctx.organizationId);

    let offset = 0;
    const limit = 50;
    for (let page = 0; page < 20; page += 1) {
      const raw = await fetchAvitoMessengerChats(cfg, {
        limit,
        offset,
        chatTypes: "u2i,u2u",
      });
      const chats = asArray(asRecord(raw)?.chats);
      if (chats.length === 0) break;

      for (const rawChat of chats) {
        const chat = asRecord(rawChat);
        if (!chat) continue;
        const conversationId = await upsertConversationFromChat(
          db,
          ctx.organizationId,
          chat,
          cfg.userId
        );
        if (!conversationId) continue;
        importedChats += 1;

        const chatId = String(chat.id);
        const messagesRaw = await fetchAvitoMessengerMessages(cfg, chatId, {
          limit: 100,
          offset: 0,
        });
        // OpenAPI: Messages is a top-level array
        const messages = Array.isArray(messagesRaw)
          ? messagesRaw
          : asArray(asRecord(messagesRaw)?.messages);

        for (const rawMsg of messages) {
          const msg = asRecord(rawMsg);
          if (!msg || typeof msg.id !== "string") continue;
          const direction =
            msg.direction === "out" ? "out" : ("in" as const);
          const created =
            unixToDate(msg.created) ?? new Date();
          const result = await upsertMessage(db, {
            organizationId: ctx.organizationId,
            conversationId,
            avitoMessageId: msg.id,
            direction,
            authorId: msg.author_id != null ? String(msg.author_id) : null,
            messageType: typeof msg.type === "string" ? msg.type : "text",
            content: msg.content,
            avitoCreatedAt: created,
            isRead: Boolean(msg.is_read),
            source: "sync",
          });
          if (result.inserted) importedMessages += 1;
        }
      }

      if (chats.length < limit) break;
      offset += limit;
    }

    await db
      .update(aiSalesAvitoSettings)
      .set({
        lastSyncAt: new Date(),
        lastError: null,
        updatedAt: new Date(),
      })
      .where(eq(aiSalesAvitoSettings.organizationId, ctx.organizationId));
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Ошибка синхронизации Avito";
    try {
      await db
        .update(aiSalesAvitoSettings)
        .set({
          lastError: message.slice(0, 500),
          updatedAt: new Date(),
        })
        .where(eq(aiSalesAvitoSettings.organizationId, ctx.organizationId));
    } catch {
      /* ignore secondary */
    }
    wrapMissingRelation(err);
  }

  return {
    ok: true as const,
    importedChats,
    importedMessages,
  };
}

export async function registerAiSalesAvitoWebhook(db: AppDb, ctx: AuthContext) {
  requireRoles(ctx, ["director"]);
  const cfg = requireAvitoEnv();
  const url = buildExpectedWebhookUrl();
  if (!url) {
    throw validationError(
      "Нужны публичный HTTPS APP_BASE_URL и AVITO_WEBHOOK_SECRET для регистрации webhook"
    );
  }
  await registerAvitoMessengerWebhook(cfg, url);
  try {
    await ensureSettings(db, ctx.organizationId);
    await db
      .update(aiSalesAvitoSettings)
      .set({
        webhookRegisteredUrl: url,
        webhookRegisteredAt: new Date(),
        lastError: null,
        updatedAt: new Date(),
      })
      .where(eq(aiSalesAvitoSettings.organizationId, ctx.organizationId));
  } catch (err) {
    wrapMissingRelation(err);
  }
  let subscriptions: unknown = null;
  try {
    subscriptions = await listAvitoMessengerSubscriptions(cfg);
  } catch {
    subscriptions = null;
  }
  return {
    ok: true as const,
    url,
    subscriptions,
  };
}

export async function listAiSalesAvitoDialogs(db: AppDb, ctx: AuthContext) {
  requireRoles(ctx, ["director"]);
  try {
    const rows = await db
      .select()
      .from(aiSalesAvitoConversations)
      .where(
        eq(aiSalesAvitoConversations.organizationId, ctx.organizationId)
      )
      .orderBy(desc(aiSalesAvitoConversations.lastMessageAt))
      .limit(200);
    return {
      dialogs: rows.map((row) => ({
        id: row.id,
        avitoChatId: row.avitoChatId,
        chatType: row.chatType,
        status: row.status,
        owner: row.owner,
        agentPaused: row.agentPaused,
        counterpartName: row.counterpartName,
        counterpartUserId: row.counterpartUserId,
        itemId: row.itemId,
        itemTitle: row.itemTitle,
        itemUrl: row.itemUrl,
        itemPrice: row.itemPrice,
        lastMessageAt: row.lastMessageAt?.toISOString() ?? null,
        lastMessagePreview: row.lastMessagePreview,
        lastDirection: row.lastDirection,
      })),
    };
  } catch (err) {
    wrapMissingRelation(err);
  }
}

export async function getAiSalesAvitoDialog(
  db: AppDb,
  ctx: AuthContext,
  conversationId: string
) {
  requireRoles(ctx, ["director"]);
  try {
    const [row] = await db
      .select()
      .from(aiSalesAvitoConversations)
      .where(
        and(
          eq(aiSalesAvitoConversations.id, conversationId),
          eq(aiSalesAvitoConversations.organizationId, ctx.organizationId)
        )
      )
      .limit(1);
    if (!row) throw notFound("Диалог не найден");

    const messages = await db
      .select()
      .from(aiSalesAvitoMessages)
      .where(eq(aiSalesAvitoMessages.conversationId, row.id))
      .orderBy(asc(aiSalesAvitoMessages.avitoCreatedAt))
      .limit(500);

    return {
      dialog: {
        id: row.id,
        avitoChatId: row.avitoChatId,
        chatType: row.chatType,
        status: row.status,
        owner: row.owner,
        agentPaused: row.agentPaused,
        counterpartName: row.counterpartName,
        counterpartUserId: row.counterpartUserId,
        itemId: row.itemId,
        itemTitle: row.itemTitle,
        itemUrl: row.itemUrl,
        itemPrice: row.itemPrice,
        lastMessageAt: row.lastMessageAt?.toISOString() ?? null,
        lastMessagePreview: row.lastMessagePreview,
        lastDirection: row.lastDirection,
      },
      messages: messages.map((m) => ({
        id: m.id,
        direction: m.direction,
        messageType: m.messageType,
        textBody: m.textBody,
        authorId: m.authorId,
        avitoCreatedAt: m.avitoCreatedAt.toISOString(),
        isRead: m.isRead,
        source: m.source,
      })),
    };
  } catch (err) {
    wrapMissingRelation(err);
  }
}

export async function updateAiSalesAvitoDialogControl(
  db: AppDb,
  ctx: AuthContext,
  input: {
    conversationId: string;
    agentPaused?: boolean;
    owner?: "ai_assisted" | "human";
  }
) {
  requireRoles(ctx, ["director"]);
  try {
    const [row] = await db
      .select()
      .from(aiSalesAvitoConversations)
      .where(
        and(
          eq(aiSalesAvitoConversations.id, input.conversationId),
          eq(aiSalesAvitoConversations.organizationId, ctx.organizationId)
        )
      )
      .limit(1);
    if (!row) throw notFound("Диалог не найден");

    await db
      .update(aiSalesAvitoConversations)
      .set({
        agentPaused:
          input.agentPaused !== undefined
            ? input.agentPaused
            : row.agentPaused,
        owner: input.owner ?? row.owner,
        status:
          input.owner === "human"
            ? "human"
            : input.agentPaused
              ? "paused"
              : row.status === "human" || row.status === "paused"
                ? "active"
                : row.status,
        updatedAt: new Date(),
      })
      .where(eq(aiSalesAvitoConversations.id, row.id));

    return { ok: true as const };
  } catch (err) {
    wrapMissingRelation(err);
  }
}

/**
 * Ручная отправка текста в Avito.
 * Требует AVITO_ALLOW_OUTBOUND=1 — по умолчанию выключено (защита от случайной отправки клиентам).
 * Не вызывается автоматически ИИ.
 */
export async function sendAiSalesAvitoMessage(
  db: AppDb,
  ctx: AuthContext,
  input: { conversationId: string; text: string }
) {
  requireRoles(ctx, ["director"]);
  if (!isAvitoOutboundAllowed()) {
    throw forbidden(
      "Исходящие в Avito выключены. Задайте AVITO_ALLOW_OUTBOUND=1 только для осознанной ручной отправки."
    );
  }
  const text = input.text.trim();
  if (!text) throw validationError("Пустой текст сообщения");
  if (text.length > 1000) {
    throw validationError("Текст сообщения длиннее 1000 символов");
  }

  const cfg = requireAvitoEnv();
  try {
    const [row] = await db
      .select()
      .from(aiSalesAvitoConversations)
      .where(
        and(
          eq(aiSalesAvitoConversations.id, input.conversationId),
          eq(aiSalesAvitoConversations.organizationId, ctx.organizationId)
        )
      )
      .limit(1);
    if (!row) throw notFound("Диалог не найден");

    const sent = asRecord(
      await sendAvitoMessengerTextMessage(cfg, row.avitoChatId, text)
    );
    const messageId =
      typeof sent?.id === "string"
        ? sent.id
        : `local_${createHash("sha256").update(`${row.id}:${text}:${Date.now()}`).digest("hex").slice(0, 24)}`;
    const created = unixToDate(sent?.created) ?? new Date();

    await upsertMessage(db, {
      organizationId: ctx.organizationId,
      conversationId: row.id,
      avitoMessageId: messageId,
      direction: "out",
      authorId: cfg.userId,
      messageType: "text",
      content: { text },
      avitoCreatedAt: created,
      isRead: true,
      source: "outbound",
    });

    await db
      .update(aiSalesAvitoConversations)
      .set({
        lastMessageAt: created,
        lastMessagePreview: text.slice(0, 280),
        lastDirection: "out",
        updatedAt: new Date(),
      })
      .where(eq(aiSalesAvitoConversations.id, row.id));

    return { ok: true as const, avitoMessageId: messageId };
  } catch (err) {
    wrapMissingRelation(err);
  }
}

/** Resolve organization for inbound webhook (single active settings row expected). */
async function resolveWebhookOrganizationId(db: AppDb): Promise<string | null> {
  const rows = await db.select().from(aiSalesAvitoSettings).limit(2);
  if (rows.length === 1) return rows[0]!.organizationId;
  if (rows.length === 0) return null;
  // Несколько org — берём с зарегистрированным webhook.
  const withHook = rows.find((r) => r.webhookRegisteredUrl);
  return withHook?.organizationId ?? rows[0]!.organizationId;
}

export async function handleAvitoMessengerWebhookEvent(
  db: AppDb,
  event: {
    id?: string;
    payload?: unknown;
    timestamp?: number;
    version?: string;
  }
) {
  const eventId =
    typeof event.id === "string" && event.id.trim()
      ? event.id.trim()
      : null;
  if (!eventId) {
    console.warn("[avito-webhook]", JSON.stringify({ event: "missing_id" }));
    return { ok: false as const, reason: "missing_id" as const };
  }

  try {
    const claimed = await db
      .insert(aiSalesAvitoWebhookEvents)
      .values({ eventId })
      .onConflictDoNothing()
      .returning();
    if (claimed.length === 0) {
      return { ok: true as const, duplicate: true as const };
    }
  } catch (err) {
    wrapMissingRelation(err);
  }

  const payload = asRecord(event.payload);
  const type = typeof payload?.type === "string" ? payload.type : null;
  if (type && type !== "message") {
    return { ok: true as const, ignored: true as const, type };
  }

  const value = asRecord(payload?.value) ?? payload;
  if (!value) return { ok: true as const, ignored: true as const };

  const chatId = typeof value.chat_id === "string" ? value.chat_id : null;
  const messageId = typeof value.id === "string" ? value.id : null;
  if (!chatId || !messageId) {
    return { ok: false as const, reason: "bad_payload" as const };
  }

  const cfg = requireAvitoEnv();
  const organizationId = await resolveWebhookOrganizationId(db);
  if (!organizationId) {
    console.warn(
      "[avito-webhook]",
      JSON.stringify({ event: "no_organization_settings" })
    );
    return { ok: false as const, reason: "no_org" as const };
  }

  // Подтягиваем карточку чата для item/counterpart (безопасно при ошибке).
  let chat: Record<string, unknown> = { id: chatId };
  try {
    const rawChat = await fetchAvitoMessengerChat(cfg, chatId);
    chat = asRecord(rawChat) ?? chat;
  } catch {
    chat = {
      id: chatId,
      context:
        value.item_id != null
          ? { type: "item", value: { id: value.item_id } }
          : undefined,
    };
  }

  const conversationId = await upsertConversationFromChat(
    db,
    organizationId,
    chat,
    cfg.userId
  );
  if (!conversationId) {
    return { ok: false as const, reason: "no_conversation" as const };
  }

  const authorId =
    value.author_id != null ? String(value.author_id) : null;
  const direction: "in" | "out" =
    authorId && authorId === cfg.userId ? "out" : "in";
  const messageType = typeof value.type === "string" ? value.type : "text";
  const created =
    unixToDate(value.created) ??
    unixToDate(value.published_at) ??
    new Date();

  const result = await upsertMessage(db, {
    organizationId,
    conversationId,
    avitoMessageId: messageId,
    direction,
    authorId,
    messageType,
    content: value.content,
    avitoCreatedAt: created,
    isRead: Boolean(value.read),
    source: "webhook",
  });

  if (result.inserted) {
    await db
      .update(aiSalesAvitoConversations)
      .set({
        lastMessageAt: created,
        lastMessagePreview: previewFromContent(value.content, messageType),
        lastDirection: direction,
        ...(direction === "in" ? { status: "active" as const } : {}),
        updatedAt: new Date(),
      })
      .where(eq(aiSalesAvitoConversations.id, conversationId));
  }

  await db
    .update(aiSalesAvitoWebhookEvents)
    .set({ organizationId })
    .where(eq(aiSalesAvitoWebhookEvents.eventId, eventId));

  // Важно: здесь НЕТ автоответа клиенту и НЕТ вызова LLM.
  return {
    ok: true as const,
    inserted: result.inserted,
    direction,
  };
}
