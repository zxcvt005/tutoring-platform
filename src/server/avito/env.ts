import { validationError } from "@/server/errors";

export type AvitoEnvConfig = {
  clientId: string;
  clientSecret: string;
  userId: string;
};

const AVITO_KEYS = [
  "AVITO_CLIENT_ID",
  "AVITO_CLIENT_SECRET",
  "AVITO_USER_ID",
] as const;

export type AvitoEnvKey = (typeof AVITO_KEYS)[number];

/** Path-secret для URL webhook Avito (в OpenAPI нет header secret). */
const WEBHOOK_SECRET_RE = /^[A-Za-z0-9_-]+$/;

/** Безопасная диагностика: только наличие и формат, без значений. */
export type AvitoEnvDiagnosis = {
  hasClientId: boolean;
  hasClientSecret: boolean;
  hasUserId: boolean;
  userIdIsNumeric: boolean;
  hasWebhookSecret: boolean;
  webhookSecretFormatOk: boolean;
  allowOutbound: boolean;
  configured: boolean;
  missingKeys: AvitoEnvKey[];
};

function readAvitoEnvValue(
  env: NodeJS.ProcessEnv,
  key: AvitoEnvKey
): string {
  // Dynamic lookup keeps values runtime-resolvable (not build-time inlined).
  return String(env[key] ?? "").trim();
}

export function readAvitoWebhookSecret(
  env: NodeJS.ProcessEnv = process.env
): string {
  return String(env.AVITO_WEBHOOK_SECRET ?? "").trim();
}

export function isAvitoOutboundAllowed(
  env: NodeJS.ProcessEnv = process.env
): boolean {
  return env.AVITO_ALLOW_OUTBOUND === "1";
}

export function diagnoseAvitoEnv(
  env: NodeJS.ProcessEnv = process.env
): AvitoEnvDiagnosis {
  const clientId = readAvitoEnvValue(env, "AVITO_CLIENT_ID");
  const clientSecret = readAvitoEnvValue(env, "AVITO_CLIENT_SECRET");
  const userId = readAvitoEnvValue(env, "AVITO_USER_ID");
  const webhookSecret = readAvitoWebhookSecret(env);
  const hasClientId = clientId.length > 0;
  const hasClientSecret = clientSecret.length > 0;
  const hasUserId = userId.length > 0;
  const userIdIsNumeric = hasUserId && /^\d+$/.test(userId);
  const hasWebhookSecret = webhookSecret.length > 0;
  const webhookSecretFormatOk =
    hasWebhookSecret &&
    webhookSecret.length >= 24 &&
    webhookSecret.length <= 128 &&
    WEBHOOK_SECRET_RE.test(webhookSecret);
  const missingKeys = AVITO_KEYS.filter((key) => !readAvitoEnvValue(env, key));
  return {
    hasClientId,
    hasClientSecret,
    hasUserId,
    userIdIsNumeric,
    hasWebhookSecret,
    webhookSecretFormatOk,
    allowOutbound: isAvitoOutboundAllowed(env),
    configured: missingKeys.length === 0 && userIdIsNumeric,
    missingKeys: [...missingKeys],
  };
}

export function requireAvitoWebhookSecret(
  env: NodeJS.ProcessEnv = process.env
): string {
  const diagnosis = diagnoseAvitoEnv(env);
  if (!diagnosis.webhookSecretFormatOk) {
    throw validationError(
      "Задайте AVITO_WEBHOOK_SECRET (24–128 символов: A–Z a–z 0–9 _ -) для URL webhook"
    );
  }
  return readAvitoWebhookSecret(env);
}

export function readAvitoEnv(
  env: NodeJS.ProcessEnv = process.env
): AvitoEnvConfig | null {
  const clientId = readAvitoEnvValue(env, "AVITO_CLIENT_ID");
  const clientSecret = readAvitoEnvValue(env, "AVITO_CLIENT_SECRET");
  const userId = readAvitoEnvValue(env, "AVITO_USER_ID");
  if (!clientId || !clientSecret || !userId) return null;
  return { clientId, clientSecret, userId };
}

export function requireAvitoEnv(
  env: NodeJS.ProcessEnv = process.env
): AvitoEnvConfig {
  const diagnosis = diagnoseAvitoEnv(env);
  if (diagnosis.missingKeys.length > 0) {
    throw validationError(
      `Avito API не настроен: задайте ${diagnosis.missingKeys.join(", ")}`
    );
  }
  const cfg = readAvitoEnv(env);
  if (!cfg) {
    throw validationError(
      "Avito API не настроен: задайте AVITO_CLIENT_ID, AVITO_CLIENT_SECRET и AVITO_USER_ID"
    );
  }
  if (!diagnosis.userIdIsNumeric) {
    throw validationError("AVITO_USER_ID должен быть числовым идентификатором");
  }
  return cfg;
}

export function isAvitoConfigured(
  env: NodeJS.ProcessEnv = process.env
): boolean {
  return diagnoseAvitoEnv(env).configured;
}
