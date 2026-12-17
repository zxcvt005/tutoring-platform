import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  aiSalesTelegramLinkTokens,
  aiSalesTelegramOperators,
  memberships,
  users,
} from "@/server/db/schema";
import type { AuthContext } from "@/server/authz/context";
import {
  createAiSalesTelegramLinkToken,
  getAiSalesTelegramStatus,
  handleTelegramUpdate,
  hashTelegramLinkToken,
  unlinkAiSalesTelegram,
  verifyTelegramWebhookSecret,
} from "@/server/services/ai-sales-telegram-service";
import { diagnoseTelegramEnv } from "@/server/telegram/env";
import { createTestDb } from "../helpers/pg-test";

const telegramApi = vi.hoisted(() => ({
  sendMessage: vi.fn(async () => ({ message_id: 1 })),
  answerCallback: vi.fn(async () => true),
  getMe: vi.fn(async () => ({ id: 1, is_bot: true, username: "neodin_test_bot" })),
  getWebhookInfo: vi.fn(async () => ({ url: "" })),
  setWebhook: vi.fn(async () => true),
}));

vi.mock("@/server/telegram/api", () => ({
  telegramSendMessage: (...args: unknown[]) =>
    telegramApi.sendMessage(...args),
  telegramAnswerCallbackQuery: (...args: unknown[]) =>
    telegramApi.answerCallback(...args),
  telegramGetMe: (...args: unknown[]) => telegramApi.getMe(...args),
  telegramGetWebhookInfo: (...args: unknown[]) =>
    telegramApi.getWebhookInfo(...args),
  telegramSetWebhook: (...args: unknown[]) => telegramApi.setWebhook(...args),
}));

describe("ai-sales telegram", () => {
  const closes: Array<() => Promise<void>> = [];

  afterEach(async () => {
    vi.clearAllMocks();
    while (closes.length) {
      const close = closes.pop();
      if (close) await close();
    }
    delete process.env.TELEGRAM_BOT_TOKEN;
    delete process.env.TELEGRAM_WEBHOOK_SECRET;
  });

  async function directorCtx(
    db: Awaited<ReturnType<typeof createTestDb>>["db"]
  ): Promise<AuthContext> {
    const [row] = await db
      .select({
        userId: users.id,
        email: users.email,
        fullName: users.fullName,
        organizationId: memberships.organizationId,
      })
      .from(users)
      .innerJoin(memberships, eq(memberships.userId, users.id))
      .where(eq(memberships.role, "director"))
      .limit(1);
    if (!row) throw new Error("director not seeded");
    return {
      userId: row.userId,
      email: row.email,
      fullName: row.fullName,
      organizationId: row.organizationId,
      role: "director",
      teacherId: null,
      studentId: null,
      sessionId: "sess_test",
      impersonation: null,
    };
  }

  it("diagnoses missing telegram env without leaking secrets", () => {
    const d = diagnoseTelegramEnv({});
    expect(d.configured).toBe(false);
    expect(d.missingKeys).toContain("TELEGRAM_BOT_TOKEN");
    expect(d.missingKeys).toContain("TELEGRAM_WEBHOOK_SECRET");
  });

  it("rejects webhook secrets with characters Telegram does not allow", () => {
    process.env.TELEGRAM_BOT_TOKEN = "123:test-token";
    process.env.TELEGRAM_WEBHOOK_SECRET = `${"a".repeat(20)}+/=`;
    const d = diagnoseTelegramEnv();
    expect(d.hasWebhookSecret).toBe(true);
    expect(d.webhookSecretCharsetOk).toBe(false);
    expect(d.configured).toBe(false);
  });

  it("verifies webhook secret with timing-safe compare", () => {
    process.env.TELEGRAM_BOT_TOKEN = "123:test-token";
    process.env.TELEGRAM_WEBHOOK_SECRET = "x".repeat(24);
    expect(verifyTelegramWebhookSecret("x".repeat(24))).toBe(true);
    expect(verifyTelegramWebhookSecret("y".repeat(24))).toBe(false);
    expect(verifyTelegramWebhookSecret(null)).toBe(false);
  });

  it("links telegram via /start token and rejects strangers", async () => {
    process.env.TELEGRAM_BOT_TOKEN = "123:test-token";
    process.env.TELEGRAM_WEBHOOK_SECRET = "s".repeat(24);

    const t = await createTestDb();
    closes.push(t.close);
    const ctx = await directorCtx(t.db);

    const status0 = await getAiSalesTelegramStatus(t.db, ctx);
    expect(status0.operator.linked).toBe(false);
    expect(status0.bot.configured).toBe(true);

    const link = await createAiSalesTelegramLinkToken(t.db, ctx);
    expect(link.command.startsWith("/start ")).toBe(true);
    const raw = link.command.slice("/start ".length);

    const [tokenRow] = await t.db
      .select()
      .from(aiSalesTelegramLinkTokens)
      .where(
        eq(
          aiSalesTelegramLinkTokens.tokenHash,
          hashTelegramLinkToken(raw)
        )
      );
    expect(tokenRow).toBeTruthy();

    const linked = await handleTelegramUpdate(t.db, {
      update_id: 1001,
      message: {
        message_id: 1,
        date: Math.floor(Date.now() / 1000),
        chat: { id: 777001, type: "private" },
        from: { id: 777001, username: "owner_tg" },
        text: `/start ${raw}`,
      },
    });
    expect(linked).toMatchObject({ ok: true, kind: "linked" });

    const ops = await t.db.select().from(aiSalesTelegramOperators);
    expect(ops).toHaveLength(1);
    expect(ops[0]?.telegramUserId).toBe("777001");
    expect(ops[0]?.userId).toBe(ctx.userId);

    const status1 = await getAiSalesTelegramStatus(t.db, ctx);
    expect(status1.operator.linked).toBe(true);

    telegramApi.sendMessage.mockClear();
    await handleTelegramUpdate(t.db, {
      update_id: 1002,
      message: {
        message_id: 2,
        date: Math.floor(Date.now() / 1000),
        chat: { id: 999999, type: "private" },
        from: { id: 999999 },
        text: "привет",
      },
    });
    expect(telegramApi.sendMessage).toHaveBeenCalled();
    const strangerText = String(
      telegramApi.sendMessage.mock.calls[0]?.[0]?.text ?? ""
    );
    expect(strangerText).toMatch(/привязанным/i);

    await unlinkAiSalesTelegram(t.db, ctx);
    const after = await t.db.select().from(aiSalesTelegramOperators);
    expect(after).toHaveLength(0);
  });

  it("dedupes telegram updates by update_id", async () => {
    process.env.TELEGRAM_BOT_TOKEN = "123:test-token";
    process.env.TELEGRAM_WEBHOOK_SECRET = "s".repeat(24);
    const t = await createTestDb();
    closes.push(t.close);

    const update = {
      update_id: 55,
      message: {
        message_id: 1,
        date: 1,
        chat: { id: 1, type: "private" as const },
        from: { id: 1 },
        text: "/start",
      },
    };
    const first = await handleTelegramUpdate(t.db, update);
    const second = await handleTelegramUpdate(t.db, update);
    expect(first).toMatchObject({ ok: true });
    expect(second).toMatchObject({ ignored: true, reason: "duplicate" });
  });
});
