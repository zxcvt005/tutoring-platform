import { validationError } from "@/server/errors";

const TELEGRAM_KEYS = ["TELEGRAM_BOT_TOKEN", "TELEGRAM_WEBHOOK_SECRET"] as const;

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
  configured: boolean;
  missingKeys: TelegramEnvKey[];
};

function readEnv(env: NodeJS.ProcessEnv, key: TelegramEnvKey): string {
  return String(env[key] ?? "").trim();
}

export function diagnoseTelegramEnv(
  env: NodeJS.ProcessEnv = process.env
): TelegramEnvDiagnosis {
  const botToken = readEnv(env, "TELEGRAM_BOT_TOKEN");
  const webhookSecret = readEnv(env, "TELEGRAM_WEBHOOK_SECRET");
  const hasBotToken = botToken.length > 0;
  const hasWebhookSecret = webhookSecret.length > 0;
  const webhookSecretLongEnough = webhookSecret.length >= 24;
  const missingKeys = TELEGRAM_KEYS.filter((key) => !readEnv(env, key));
  return {
    hasBotToken,
    hasWebhookSecret,
    webhookSecretLongEnough,
    configured: missingKeys.length === 0 && webhookSecretLongEnough,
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
  if (!diagnosis.webhookSecretLongEnough) {
    throw validationError(
      "TELEGRAM_WEBHOOK_SECRET должен быть не короче 24 символов"
    );
  }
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
