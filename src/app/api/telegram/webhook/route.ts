/**
 * Webhook Telegram Bot API. Без CSRF: вызывается серверами Telegram.
 * Защита: заголовок X-Telegram-Bot-Api-Secret-Token.
 */
import { getDb } from "@/server/db/runtime";
import {
  handleTelegramUpdate,
  verifyTelegramWebhookSecret,
} from "@/server/services/ai-sales-telegram-service";
import type { TelegramUpdate } from "@/server/telegram/api";
import { isTelegramConfigured } from "@/server/telegram/env";

export const runtime = "nodejs";

export async function POST(request: Request) {
  if (!isTelegramConfigured()) {
    return new Response("telegram not configured", { status: 503 });
  }

  const secret = request.headers.get("x-telegram-bot-api-secret-token");
  try {
    if (!verifyTelegramWebhookSecret(secret)) {
      return new Response("unauthorized", { status: 401 });
    }
  } catch {
    return new Response("unauthorized", { status: 401 });
  }

  let update: TelegramUpdate;
  try {
    update = (await request.json()) as TelegramUpdate;
  } catch {
    return new Response("bad json", { status: 400 });
  }

  if (
    !update ||
    typeof update.update_id !== "number" ||
    !Number.isFinite(update.update_id)
  ) {
    return new Response("bad update", { status: 400 });
  }

  try {
    const db = getDb();
    await handleTelegramUpdate(db, update);
    return new Response("ok", { status: 200 });
  } catch (err) {
    console.error(
      "[telegram/webhook]",
      err instanceof Error ? err.message : "error"
    );
    const message = err instanceof Error ? err.message : String(err);
    if (/не настроен|TELEGRAM_/i.test(message)) {
      return new Response("misconfigured", { status: 503 });
    }
    // 5xx → Telegram повторит доставку; claim update_id уже снят в handleTelegramUpdate.
    return new Response("temporary error", { status: 500 });
  }
}
