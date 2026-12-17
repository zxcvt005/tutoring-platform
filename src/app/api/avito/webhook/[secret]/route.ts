/**
 * Avito Messenger webhook V3.
 * Без CSRF: вызывается серверами Avito.
 * Защита: секрет в path (AVITO_WEBHOOK_SECRET). Ответ 200 быстро; обработка в after().
 * Автоответов клиентам нет.
 */
import { after } from "next/server";

import { getDb } from "@/server/db/runtime";
import {
  handleAvitoMessengerWebhookEvent,
  verifyAvitoWebhookPathSecret,
} from "@/server/services/ai-sales-avito-service";
import { isAvitoConfigured } from "@/server/avito/env";

export const runtime = "nodejs";
export const maxDuration = 60;

type RouteParams = { params: Promise<{ secret: string }> };

export async function POST(request: Request, context: RouteParams) {
  const { secret } = await context.params;

  if (!isAvitoConfigured()) {
    return new Response("avito not configured", { status: 503 });
  }
  if (!verifyAvitoWebhookPathSecret(secret)) {
    return new Response("unauthorized", { status: 401 });
  }

  let body: {
    id?: string;
    payload?: unknown;
    timestamp?: number;
    version?: string;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return new Response("bad json", { status: 400 });
  }

  // Быстрый ACK (<2s по требованиям Avito); тяжёлая работа — после ответа.
  after(async () => {
    try {
      const db = getDb();
      await handleAvitoMessengerWebhookEvent(db, body);
    } catch (err) {
      console.error(
        "[avito/webhook]",
        err instanceof Error ? err.message : "error"
      );
    }
  });

  return new Response("ok", { status: 200 });
}
