import {
  requireTelegramEnv,
  assertTelegramWebhookSecretFormat,
} from "@/server/telegram/env";
import { serviceUnavailable, validationError } from "@/server/errors";

type TelegramApiOk<T> = { ok: true; result: T };
type TelegramApiErr = { ok: false; description?: string; error_code?: number };

const TELEGRAM_FETCH_TIMEOUT_MS = 15_000;

function readErrorCode(err: unknown): string {
  const cause =
    err instanceof Error && err.cause && typeof err.cause === "object"
      ? err.cause
      : err;
  if (cause && typeof cause === "object" && "code" in cause) {
    return String((cause as { code?: unknown }).code ?? "");
  }
  return "";
}

function isTlsTransportError(err: unknown): boolean {
  const code = readErrorCode(err);
  if (
    /SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_VERIFY_LEAF_SIGNATURE|UNABLE_TO_GET_ISSUER_CERT|CERT_HAS_EXPIRED|ERR_TLS_CERT_ALTNAME_INVALID|DEPTH_ZERO_SELF_SIGNED_CERT/i.test(
      code
    )
  ) {
    return true;
  }
  const message = err instanceof Error ? err.message : String(err ?? "");
  const causeMessage =
    err instanceof Error && err.cause instanceof Error
      ? err.cause.message
      : "";
  return /self[- ]signed certificate|unable to verify|certificate chain|unable to get local issuer/i.test(
    `${message} ${causeMessage}`
  );
}

/** Лог без токенов/секретов — только метод и код транспорта. */
function logTelegramTransport(fields: Record<string, string | boolean>) {
  console.warn("[telegram-api]", fields);
}

async function telegramCall<T>(
  method: string,
  body?: Record<string, unknown>,
  env: NodeJS.ProcessEnv = process.env
): Promise<T> {
  const { botToken } = requireTelegramEnv(env);
  // Токен только в path Bot API; в логи/сообщения клиенту не попадает.
  const url = `https://api.telegram.org/bot${botToken}/${method}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TELEGRAM_FETCH_TIMEOUT_MS);

  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
      cache: "no-store",
    });
  } catch (err) {
    const code = readErrorCode(err) || "network_error";
    if (err instanceof Error && err.name === "AbortError") {
      logTelegramTransport({ method, kind: "timeout", code: "ABORT" });
      throw serviceUnavailable(
        `Telegram API ${method}: таймаут запроса к api.telegram.org`
      );
    }
    if (isTlsTransportError(err)) {
      logTelegramTransport({
        method,
        kind: "tls",
        code,
        hasNodeExtraCa: Boolean(env.NODE_EXTRA_CA_CERTS?.trim()),
      });
      throw serviceUnavailable(
        `Telegram API ${method}: ошибка TLS при обращении к api.telegram.org`
      );
    }
    logTelegramTransport({ method, kind: "network", code });
    throw serviceUnavailable(
      `Telegram API ${method}: api.telegram.org недоступен (${code})`
    );
  } finally {
    clearTimeout(timer);
  }

  let data: unknown;
  try {
    data = await res.json();
  } catch {
    throw validationError(
      `Telegram API ${method}: некорректный ответ (HTTP ${res.status})`
    );
  }

  if (!data || typeof data !== "object") {
    throw validationError(
      `Telegram API ${method}: некорректный ответ (HTTP ${res.status})`
    );
  }

  const payload = data as TelegramApiOk<T> | TelegramApiErr;
  if (!("ok" in payload) || typeof payload.ok !== "boolean") {
    throw validationError(
      `Telegram API ${method}: некорректный ответ (HTTP ${res.status})`
    );
  }
  if (!payload.ok) {
    throw validationError(
      `Telegram API ${method}: ${payload.description ?? "ошибка"}`
    );
  }
  return payload.result;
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
  // Telegram принимает только A–Z a–z 0–9 _ -; иначе setWebhook падает.
  assertTelegramWebhookSecretFormat(input.secretToken);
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
