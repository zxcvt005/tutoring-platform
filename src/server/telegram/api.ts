import { requireTelegramEnv } from "@/server/telegram/env";
import { validationError } from "@/server/errors";

type TelegramApiOk<T> = { ok: true; result: T };
type TelegramApiErr = { ok: false; description?: string; error_code?: number };

async function telegramCall<T>(
  method: string,
  body?: Record<string, unknown>,
  env: NodeJS.ProcessEnv = process.env
): Promise<T> {
  const { botToken } = requireTelegramEnv(env);
  const url = `https://api.telegram.org/bot${botToken}/${method}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data: TelegramApiOk<T> | TelegramApiErr;
  try {
    data = (await res.json()) as TelegramApiOk<T> | TelegramApiErr;
  } catch {
    throw validationError(`Telegram API ${method}: некорректный ответ`);
  }
  if (!data.ok) {
    throw validationError(
      `Telegram API ${method}: ${data.description ?? "ошибка"}`
    );
  }
  return data.result;
}

export type TelegramUser = {
  id: number;
  is_bot?: boolean;
  first_name?: string;
  username?: string;
};

export type TelegramChat = {
  id: number;
  type: string;
};

export type TelegramMessage = {
  message_id: number;
  date: number;
  chat: TelegramChat;
  from?: TelegramUser;
  text?: string;
};

export type TelegramCallbackQuery = {
  id: string;
  from: TelegramUser;
  message?: TelegramMessage;
  data?: string;
};

export type TelegramUpdate = {
  update_id: number;
  message?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
};

export async function telegramGetMe(
  env: NodeJS.ProcessEnv = process.env
): Promise<TelegramUser & { username?: string }> {
  return telegramCall("getMe", undefined, env);
}

export async function telegramSendMessage(
  input: {
    chatId: string | number;
    text: string;
    parseMode?: "HTML" | "Markdown";
    replyMarkup?: unknown;
  },
  env: NodeJS.ProcessEnv = process.env
): Promise<TelegramMessage> {
  return telegramCall(
    "sendMessage",
    {
      chat_id: input.chatId,
      text: input.text,
      parse_mode: input.parseMode,
      reply_markup: input.replyMarkup,
      disable_web_page_preview: true,
    },
    env
  );
}

export async function telegramAnswerCallbackQuery(
  input: { callbackQueryId: string; text?: string; showAlert?: boolean },
  env: NodeJS.ProcessEnv = process.env
): Promise<boolean> {
  return telegramCall(
    "answerCallbackQuery",
    {
      callback_query_id: input.callbackQueryId,
      text: input.text,
      show_alert: input.showAlert ?? false,
    },
    env
  );
}

export async function telegramSetWebhook(
  input: { url: string; secretToken: string },
  env: NodeJS.ProcessEnv = process.env
): Promise<boolean> {
  return telegramCall(
    "setWebhook",
    {
      url: input.url,
      secret_token: input.secretToken,
      allowed_updates: ["message", "callback_query"],
      drop_pending_updates: false,
    },
    env
  );
}

export async function telegramGetWebhookInfo(
  env: NodeJS.ProcessEnv = process.env
): Promise<{
  url: string;
  has_custom_certificate?: boolean;
  pending_update_count?: number;
  last_error_message?: string;
  last_error_date?: number;
}> {
  return telegramCall("getWebhookInfo", undefined, env);
}
