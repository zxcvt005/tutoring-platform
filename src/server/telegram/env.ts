import { validationError } from "@/server/errors";

const TELEGRAM_KEYS = ["TELEGRAM_BOT_TOKEN", "TELEGRAM_WEBHOOK_SECRET"] as const;

/** Telegram Bot API: secret_token — 1–256 символов, только A–Z a–z 0–9 _ - */
const WEBHOOK_SECRET_RE = /^[A-Za-z0-9_-]+$/;
const WEBHOOK_SECRET_MIN = 24;
const WEBHOOK_SECRET_MAX = 256;

/** Токен BotFather: `<digits>:<secret>` без пробелов. */
const BOT_TOKEN_RE = /^\d+:\S+$/;

export type TelegramEnvKey = (typeof TELEGRAM_KEYS)[number];

export type TelegramEnvConfig = {
  botToken: string;
  webhookSecret: string;
};

/** Безопасная диагностика: только наличие/формат, без значений. */
export type TelegramEnvDiagnosis = {
  hasBotToken: boolean;
  hasWebhookSecret: boolean;
  webhookSecretLongEnough: boolean;
  webhookSecretCharsetOk: boolean;
  botTokenFormatOk: boolean;
  configured: boolean;
  missingKeys: TelegramEnvKey[];
};

function readEnv(env: NodeJS.ProcessEnv, key: TelegramEnvKey): string {
  return String(env[key] ?? "").trim();
}

export function isTelegramWebhookSecretFormatOk(secret: string): boolean {
  return (
    secret.length >= WEBHOOK_SECRET_MIN &&
    secret.length <= WEBHOOK_SECRET_MAX &&
    WEBHOOK_SECRET_RE.test(secret)
  );
}

export function assertTelegramWebhookSecretFormat(secret: string): void {
  if (secret.length < WEBHOOK_SECRET_MIN) {
    throw validationError(
      `TELEGRAM_WEBHOOK_SECRET должен быть не короче ${WEBHOOK_SECRET_MIN} символов`
    );
  }
  if (secret.length > WEBHOOK_SECRET_MAX) {
    throw validationError(
      `TELEGRAM_WEBHOOK_SECRET должен быть не длиннее ${WEBHOOK_SECRET_MAX} символов`
    );
  }
  if (!WEBHOOK_SECRET_RE.test(secret)) {
    throw validationError(
      "TELEGRAM_WEBHOOK_SECRET: только латиница, цифры, _ и - (требование Telegram secret_token). Перегенерируйте, например: node -e \"console.log(require('crypto').randomBytes(24).toString('base64url'))\""
    );
  }
}

export function diagnoseTelegramEnv(
  env: NodeJS.ProcessEnv = process.env
): TelegramEnvDiagnosis {
  const botToken = readEnv(env, "TELEGRAM_BOT_TOKEN");
  const webhookSecret = readEnv(env, "TELEGRAM_WEBHOOK_SECRET");
  const hasBotToken = botToken.length > 0;
  const hasWebhookSecret = webhookSecret.length > 0;
  const webhookSecretLongEnough = webhookSecret.length >= WEBHOOK_SECRET_MIN;
  const webhookSecretCharsetOk =
    hasWebhookSecret && isTelegramWebhookSecretFormatOk(webhookSecret);
  const botTokenFormatOk = hasBotToken && BOT_TOKEN_RE.test(botToken);
  const missingKeys = TELEGRAM_KEYS.filter((key) => !readEnv(env, key));
  return {
    hasBotToken,
    hasWebhookSecret,
    webhookSecretLongEnough,
    webhookSecretCharsetOk,
    botTokenFormatOk,
    configured:
      missingKeys.length === 0 &&
      webhookSecretCharsetOk &&
      botTokenFormatOk,
    missingKeys: [...missingKeys],
  };
}

export function readTelegramEnv(
  env: NodeJS.ProcessEnv = process.env
): TelegramEnvConfig | null {
  const diagnosis = diagnoseTelegramEnv(env);
  if (!diagnosis.configured) return null;
  return {
    botToken: readEnv(env, "TELEGRAM_BOT_TOKEN"),
    webhookSecret: readEnv(env, "TELEGRAM_WEBHOOK_SECRET"),
  };
}

export function requireTelegramEnv(
  env: NodeJS.ProcessEnv = process.env
): TelegramEnvConfig {
  const diagnosis = diagnoseTelegramEnv(env);
  if (diagnosis.missingKeys.length > 0) {
    throw validationError(
      `Telegram-бот не настроен: задайте ${diagnosis.missingKeys.join(", ")}`
    );
  }
  const botToken = readEnv(env, "TELEGRAM_BOT_TOKEN");
  if (!BOT_TOKEN_RE.test(botToken)) {
    throw validationError(
      "TELEGRAM_BOT_TOKEN имеет неверный формат (ожидается вид 123456:AA… от BotFather)"
    );
  }
  assertTelegramWebhookSecretFormat(readEnv(env, "TELEGRAM_WEBHOOK_SECRET"));
  const cfg = readTelegramEnv(env);
  if (!cfg) {
    throw validationError(
      "Telegram-бот не настроен: задайте TELEGRAM_BOT_TOKEN и TELEGRAM_WEBHOOK_SECRET"
    );
  }
  return cfg;
}

export function isTelegramConfigured(
  env: NodeJS.ProcessEnv = process.env
): boolean {
  return diagnoseTelegramEnv(env).configured;
}

function stripWrappingQuotes(value: string): string {
  const v = value.trim();
  if (
    (v.startsWith('"') && v.endsWith('"')) ||
    (v.startsWith("'") && v.endsWith("'"))
  ) {
    return v.slice(1, -1).trim();
  }
  return v;
}

/** База Bot API. По умолчанию прямой Telegram; для Timeweb — HTTPS URL шлюза. */
export function readTelegramApiBase(env: NodeJS.ProcessEnv = process.env): string {
  return stripWrappingQuotes(String(env.TELEGRAM_API_BASE ?? ""))
    .replace(/\/+$/, "");
}

/** Bearer-токен аутентификации Неодин → VPS-шлюз (не путать с TELEGRAM_BOT_TOKEN). */
export function readTelegramGatewayToken(
  env: NodeJS.ProcessEnv = process.env
): string {
  return stripWrappingQuotes(String(env.TELEGRAM_GATEWAY_TOKEN ?? ""));
}

/**
 * PEM сертификата (или CA) шлюза для TLS trust.
 * В env допускается литерал `\n` вместо переносов строк и обёртка в кавычки.
 */
export function readTelegramGatewayCaPem(
  env: NodeJS.ProcessEnv = process.env
): string {
  const raw = stripWrappingQuotes(String(env.TELEGRAM_GATEWAY_CA_PEM ?? ""));
  if (!raw) return "";
  return raw.includes("\\n") ? raw.replace(/\\n/g, "\n") : raw;
}

/**
 * Публичный HTTPS origin, на который Telegram шлёт webhook
 * (например https://tg-hook.neodinschool.ru). Без path.
 * Если не задан — используется APP_BASE_URL приложения.
 */
export function readTelegramWebhookPublicBase(
  env: NodeJS.ProcessEnv = process.env
): string {
  return stripWrappingQuotes(String(env.TELEGRAM_WEBHOOK_PUBLIC_BASE ?? ""))
    .replace(/\/+$/, "");
}
