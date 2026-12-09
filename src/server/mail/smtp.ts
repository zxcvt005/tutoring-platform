import nodemailer from "nodemailer";

export type SmtpConfig = {
  host: string;
  port: number;
  secure: boolean;
  user: string | null;
  pass: string | null;
  from: string;
};

/** Читает SMTP из окружения. Значения не подставляем — только то, что задано. */
export function readSmtpConfig(
  env: NodeJS.ProcessEnv = process.env
): SmtpConfig | null {
  const host = env.SMTP_HOST?.trim();
  const from = (env.SMTP_FROM ?? env.MAIL_FROM)?.trim();
  if (!host || !from) return null;

  const portRaw = env.SMTP_PORT?.trim();
  const port = portRaw ? Number(portRaw) : 587;
  if (!Number.isInteger(port) || port <= 0) return null;

  const secure =
    env.SMTP_SECURE === "1" ||
    env.SMTP_SECURE === "true" ||
    port === 465;

  return {
    host,
    port,
    secure,
    user: env.SMTP_USER?.trim() || null,
    pass: env.SMTP_PASS?.trim() || null,
    from,
  };
}

export function smtpConfigured(
  env: NodeJS.ProcessEnv = process.env
): boolean {
  return readSmtpConfig(env) != null;
}

export async function sendMail(input: {
  to: string;
  subject: string;
  text: string;
  html?: string;
}): Promise<{ ok: true } | { ok: false; reason: string }> {
  const config = readSmtpConfig();
  if (!config) {
    return {
      ok: false,
      reason:
        "Почта не настроена: задайте SMTP_HOST, SMTP_FROM (или MAIL_FROM), при необходимости SMTP_PORT, SMTP_USER, SMTP_PASS, SMTP_SECURE",
    };
  }

  const transporter = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    auth:
      config.user && config.pass
        ? { user: config.user, pass: config.pass }
        : undefined,
  });

  await transporter.sendMail({
    from: config.from,
    to: input.to,
    subject: input.subject,
    text: input.text,
    html: input.html,
  });

  return { ok: true };
}
