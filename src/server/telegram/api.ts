import https from "node:https";
import { URL } from "node:url";
import {
  requireTelegramEnv,
  assertTelegramWebhookSecretFormat,
  readTelegramApiBase,
  readTelegramGatewayToken,
  readTelegramGatewayCaPem,
} from "@/server/telegram/env";
import { serviceUnavailable, validationError } from "@/server/errors";

type TelegramApiOk<T> = { ok: true; result: T };
type TelegramApiErr = { ok: false; description?: string; error_code?: number };

const TELEGRAM_FETCH_TIMEOUT_MS = 15_000;
const DEFAULT_TELEGRAM_API_BASE = "https://api.telegram.org";

function readErrorCode(err: unknown): string {
  const cause =
    err instanceof Error && err.cause && typeof err.cause === "object"
      ? err.cause
      : err;
  if (cause && typeof cause === "object" && "code" in cause) {
    return String((cause as { code?: unknown }).code ?? "");
  }
  if (err && typeof err === "object" && "code" in err) {
    return String((err as { code?: unknown }).code ?? "");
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

function resolveApiBase(env: NodeJS.ProcessEnv): string {
  const configured = readTelegramApiBase(env);
  return configured || DEFAULT_TELEGRAM_API_BASE;
}

function postTelegramJson(input: {
  url: string;
  body?: Record<string, unknown>;
  gatewayToken: string;
  caPem: string;
  timeoutMs: number;
}): Promise<{ status: number; json: unknown }> {
  const u = new URL(input.url);
  if (u.protocol !== "https:") {
    return Promise.reject(
      Object.assign(new Error("telegram_api_base_must_be_https"), {
        code: "INVALID_API_BASE",
      })
    );
  }

  const payload = Buffer.from(
    JSON.stringify(input.body ?? {}),
    "utf8"
  );
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "Content-Length": String(payload.length),
    Accept: "application/json",
    Connection: "close",
  };
  if (input.gatewayToken) {
    headers.Authorization = `Bearer ${input.gatewayToken}`;
  }

  const agentOptions: https.RequestOptions = {
    hostname: u.hostname,
    port: u.port ? Number(u.port) : 443,
    path: `${u.pathname}${u.search}`,
    method: "POST",
    headers,
    servername: u.hostname,
    timeout: input.timeoutMs,
  };

  if (input.caPem) {
    agentOptions.ca = [input.caPem];
    // Самоподписанный сертификат шлюза: доверяем только переданному CA/cert.
    agentOptions.rejectUnauthorized = true;
  }

  return new Promise((resolve, reject) => {
    const req = https.request(agentOptions, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        let json: unknown;
        try {
          json = raw ? JSON.parse(raw) : null;
        } catch {
          reject(
            Object.assign(new Error("invalid_json_response"), {
              code: "INVALID_JSON",
              status: res.statusCode ?? 0,
            })
          );
          return;
        }
        resolve({ status: res.statusCode ?? 0, json });
      });
    });
    req.on("timeout", () => {
      req.destroy(
        Object.assign(new Error("timeout"), { code: "ABORT", name: "AbortError" })
      );
    });
    req.on("error", reject);
    req.write(payload);
    req.end();
  });
}

async function telegramCall<T>(
  method: string,
  body?: Record<string, unknown>,
  env: NodeJS.ProcessEnv = process.env
): Promise<T> {
  const { botToken } = requireTelegramEnv(env);
  const apiBase = resolveApiBase(env).replace(/\/+$/, "");
  const gatewayToken = readTelegramGatewayToken(env);
  const caPem = readTelegramGatewayCaPem(env);
  const viaGateway = apiBase !== DEFAULT_TELEGRAM_API_BASE;

  if (viaGateway && !gatewayToken) {
    throw validationError(
      "TELEGRAM_API_BASE задан: нужен TELEGRAM_GATEWAY_TOKEN для шлюза"
    );
  }
  if (viaGateway && !caPem) {
    throw validationError(
      "TELEGRAM_API_BASE задан: нужен TELEGRAM_GATEWAY_CA_PEM (PEM сертификата шлюза)"
    );
  }

  // Токен только в path Bot API; в логи/сообщения клиенту не попадает.
  const url = `${apiBase}/bot${botToken}/${method}`;

  let status: number;
  let data: unknown;
  try {
    const res = await postTelegramJson({
      url,
      body,
      gatewayToken,
      caPem,
      timeoutMs: TELEGRAM_FETCH_TIMEOUT_MS,
    });
    status = res.status;
    data = res.json;
  } catch (err) {
    const code = readErrorCode(err) || "network_error";
    if (
      (err instanceof Error && err.name === "AbortError") ||
      code === "ABORT"
    ) {
      logTelegramTransport({
        method,
        kind: "timeout",
        code: "ABORT",
        viaGateway,
      });
      throw serviceUnavailable(
        viaGateway
          ? `Telegram API ${method}: таймаут запроса через шлюз`
          : `Telegram API ${method}: таймаут запроса к api.telegram.org`
      );
    }
    if (isTlsTransportError(err)) {
      logTelegramTransport({
        method,
        kind: "tls",
        code,
        viaGateway,
        hasGatewayCa: Boolean(caPem),
      });
      throw serviceUnavailable(
        viaGateway
          ? `Telegram API ${method}: ошибка TLS при обращении к шлюзу`
          : `Telegram API ${method}: ошибка TLS при обращении к api.telegram.org`
      );
    }
    logTelegramTransport({ method, kind: "network", code, viaGateway });
    throw serviceUnavailable(
      viaGateway
        ? `Telegram API ${method}: шлюз недоступен (${code})`
        : `Telegram API ${method}: api.telegram.org недоступен (${code})`
    );
  }

  if (status === 401 || status === 403) {
    logTelegramTransport({
      method,
      kind: "gateway_auth",
      code: String(status),
      viaGateway,
    });
    throw serviceUnavailable(
      `Telegram API ${method}: шлюз отклонил запрос (HTTP ${status})`
    );
  }

  if (data === null || data === undefined) {
    throw validationError(
      `Telegram API ${method}: некорректный ответ (HTTP ${status})`
    );
  }

  if (!data || typeof data !== "object") {
    throw validationError(
      `Telegram API ${method}: некорректный ответ (HTTP ${status})`
    );
  }

  const payload = data as TelegramApiOk<T> | TelegramApiErr;
  if (!("ok" in payload) || typeof payload.ok !== "boolean") {
    throw validationError(
      `Telegram API ${method}: некорректный ответ (HTTP ${status})`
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
