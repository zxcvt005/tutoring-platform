import { and, eq, gt, gte, isNull, sql } from "drizzle-orm";
import { createHash, randomBytes } from "node:crypto";

import { getAppBaseUrl } from "@/server/auth/env";
import { hashPassword } from "@/server/auth/password";
import { rateLimited } from "@/server/auth/rate-limit";
import { revokeAllUserSessions } from "@/server/auth/session";
import type { AuthContext } from "@/server/authz/context";
import { requireRoles } from "@/server/authz/require";
import {
  auditLog,
  loginAttempts,
  memberships,
  passwordResetTokens,
  students,
  users,
} from "@/server/db/schema";
import type { AppDb } from "@/server/db/types";
import { sendMail, smtpConfigured } from "@/server/mail/smtp";
import { badRequest, notFound, validationError } from "@/server/errors";

export const PASSWORD_RESET_TTL_MS = 1000 * 60 * 60; // 1 час
const RESET_WINDOW_MS = 15 * 60 * 1000;
const MAX_RESET_PER_EMAIL = 5;
const MAX_RESET_PER_IP = 12;

const GENERIC_OK =
  "Если аккаунт с таким email существует, мы отправили ссылку для восстановления пароля.";

function newId(prefix: string) {
  return `${prefix}_${randomBytes(6).toString("hex")}`;
}

function createResetToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashResetToken(rawToken: string): string {
  return createHash("sha256").update(rawToken).digest("hex");
}

function normalizeEmail(email: string) {
  const e = email.trim().toLowerCase();
  if (!e.includes("@") || e.length > 320) {
    throw validationError("Некорректный email");
  }
  return e;
}

function assertPasswordsMatch(password: string, passwordConfirm: string) {
  if (!password || !passwordConfirm) {
    throw validationError("Укажите пароль и подтверждение");
  }
  if (password !== passwordConfirm) {
    throw validationError("Пароль и подтверждение не совпадают");
  }
}

export function buildPasswordResetUrl(rawToken: string): string {
  const base = getAppBaseUrl()?.replace(/\/$/, "");
  const path = `/reset-password?token=${encodeURIComponent(rawToken)}`;
  return base ? `${base}${path}` : path;
}

async function assertPasswordResetNotRateLimited(
  db: AppDb,
  input: { email: string; ip?: string | null }
) {
  const since = new Date(Date.now() - RESET_WINDOW_MS);
  const emailKey = `pwreset:email:${input.email}`;
  const [emailCount] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(loginAttempts)
    .where(
      and(
        eq(loginAttempts.key, emailKey),
        eq(loginAttempts.success, false),
        gte(loginAttempts.attemptedAt, since)
      )
    );
  if (Number(emailCount?.n ?? 0) >= MAX_RESET_PER_EMAIL) {
    throw rateLimited();
  }
  if (input.ip) {
    const ipKey = `pwreset:ip:${input.ip}`;
    const [ipCount] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(loginAttempts)
      .where(
        and(
          eq(loginAttempts.key, ipKey),
          eq(loginAttempts.success, false),
          gte(loginAttempts.attemptedAt, since)
        )
      );
    if (Number(ipCount?.n ?? 0) >= MAX_RESET_PER_IP) {
      throw rateLimited("Слишком много попыток с этого адреса");
    }
  }
}

async function recordPasswordResetAttempt(
  db: AppDb,
  input: { email: string; ip?: string | null }
) {
  const rows = [
    {
      id: `la_${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`,
      key: `pwreset:email:${input.email}`,
      email: input.email,
      ip: input.ip ?? null,
      success: false,
    },
  ];
  if (input.ip) {
    rows.push({
      id: `la_${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`,
      key: `pwreset:ip:${input.ip}`,
      email: input.email,
      ip: input.ip,
      success: false,
    });
  }
  await db.insert(loginAttempts).values(rows);
}

/**
 * Выдаёт одноразовый токен восстановления (без отправки письма).
 * Предыдущие неиспользованные токены пользователя отзываются.
 * Сырой токен возвращается только вызывающему коду — в логи не писать.
 */
export async function issuePasswordResetToken(
  db: AppDb,
  input: {
    userId: string;
    ip?: string | null;
    userAgent?: string | null;
  }
): Promise<{ rawToken: string; expiresAt: Date; resetUrl: string }> {
  const rawToken = createResetToken();
  const tokenHash = hashResetToken(rawToken);
  const expiresAt = new Date(Date.now() + PASSWORD_RESET_TTL_MS);

  await db.transaction(async (tx) => {
    await tx
      .update(passwordResetTokens)
      .set({ usedAt: new Date() })
      .where(
        and(
          eq(passwordResetTokens.userId, input.userId),
          isNull(passwordResetTokens.usedAt)
        )
      );

    await tx.insert(passwordResetTokens).values({
      id: newId("pwrt"),
      userId: input.userId,
      tokenHash,
      expiresAt,
      requestIp: input.ip ?? null,
      userAgent: input.userAgent ?? null,
    });
  });

  return {
    rawToken,
    expiresAt,
    resetUrl: buildPasswordResetUrl(rawToken),
  };
}

/**
 * Запрос восстановления. Не раскрывает, существует ли email.
 * При отсутствии SMTP возвращает понятную ошибку конфигурации (без утечки email).
 */
export async function requestPasswordReset(
  db: AppDb,
  input: {
    email: string;
    ip?: string | null;
    userAgent?: string | null;
  }
): Promise<{ message: string }> {
  const email = normalizeEmail(input.email);

  await assertPasswordResetNotRateLimited(db, { email, ip: input.ip });
  await recordPasswordResetAttempt(db, { email, ip: input.ip });

  if (!smtpConfigured()) {
    throw badRequest(
      "Отправка писем не настроена. Обратитесь к администратору платформы."
    );
  }

  const [user] = await db
    .select()
    .from(users)
    .where(eq(users.email, email))
    .limit(1);

  if (!user || user.status !== "active") {
    return { message: GENERIC_OK };
  }

  const issued = await issuePasswordResetToken(db, {
    userId: user.id,
    ip: input.ip,
    userAgent: input.userAgent,
  });

  const sent = await sendMail({
    to: user.email,
    subject: "Восстановление пароля — Неодин",
    text:
      `Здравствуйте!\n\n` +
      `Чтобы задать новый пароль в кабинете «Неодин», откройте ссылку (действует 1 час, одноразовая):\n\n` +
      `${issued.resetUrl}\n\n` +
      `Если вы не запрашивали восстановление, просто проигнорируйте это письмо.\n`,
    html:
      `<p>Здравствуйте!</p>` +
      `<p>Чтобы задать новый пароль в кабинете «Неодин», перейдите по ссылке ниже. Ссылка действует <strong>1 час</strong> и одноразовая.</p>` +
      `<p><a href="${issued.resetUrl}">${issued.resetUrl}</a></p>` +
      `<p>Если вы не запрашивали восстановление, просто проигнорируйте это письмо.</p>`,
  });

  if (!sent.ok) {
    throw badRequest(sent.reason);
  }

  return { message: GENERIC_OK };
}

/**
 * Пресса: ссылка восстановления для ученика без SMTP.
 * Только профили учеников своей организации с учётной записью роли student.
 */
export async function createPressStudentPasswordResetLink(
  db: AppDb,
  ctx: AuthContext,
  input: {
    studentId: string;
    ip?: string | null;
    userAgent?: string | null;
  }
): Promise<{
  studentId: string;
  fullName: string;
  accountEmail: string;
  resetUrl: string;
  expiresAt: string;
  ttlMinutes: number;
}> {
  requireRoles(ctx, ["press"]);
  const studentId = input.studentId.trim();
  if (!studentId) throw validationError("Укажите ученика");

  const [student] = await db
    .select({
      id: students.id,
      fullName: students.fullName,
      userId: students.userId,
      status: students.status,
    })
    .from(students)
    .where(
      and(
        eq(students.id, studentId),
        eq(students.organizationId, ctx.organizationId)
      )
    )
    .limit(1);
  if (!student) throw notFound("Ученик не найден");
  if (!student.userId) {
    throw badRequest(
      "У ученика нет учётной записи для входа. Сначала оформите приглашение или регистрацию."
    );
  }

  const [mem] = await db
    .select({ role: memberships.role })
    .from(memberships)
    .where(
      and(
        eq(memberships.userId, student.userId),
        eq(memberships.organizationId, ctx.organizationId),
        eq(memberships.role, "student")
      )
    )
    .limit(1);
  if (!mem) {
    throw badRequest(
      "Связанный аккаунт не является учеником этой организации"
    );
  }

  const [user] = await db
    .select({
      id: users.id,
      email: users.email,
      status: users.status,
    })
    .from(users)
    .where(eq(users.id, student.userId))
    .limit(1);
  if (!user || user.status !== "active") {
    throw badRequest("Учётная запись ученика недоступна");
  }

  const issued = await issuePasswordResetToken(db, {
    userId: user.id,
    ip: input.ip,
    userAgent: input.userAgent,
  });

  await db.insert(auditLog).values({
    id: newId("audit"),
    organizationId: ctx.organizationId,
    actorUserId: ctx.userId,
    action: "password_reset_link_created",
    entityType: "student",
    entityId: student.id,
    payload: {
      channel: "press",
      studentId: student.id,
      userId: user.id,
      expiresAt: issued.expiresAt.toISOString(),
      // Сырой токен и полный URL намеренно не пишем.
    },
  });

  return {
    studentId: student.id,
    fullName: student.fullName,
    accountEmail: user.email,
    resetUrl: issued.resetUrl,
    expiresAt: issued.expiresAt.toISOString(),
    ttlMinutes: Math.round(PASSWORD_RESET_TTL_MS / 60_000),
  };
}

export async function getPasswordResetTokenStatus(
  db: AppDb,
  rawToken: string
): Promise<{ valid: boolean; message: string }> {
  const token = rawToken.trim();
  if (!token) {
    return { valid: false, message: "Ссылка восстановления недействительна." };
  }
  const tokenHash = hashResetToken(token);
  const [row] = await db
    .select()
    .from(passwordResetTokens)
    .where(eq(passwordResetTokens.tokenHash, tokenHash))
    .limit(1);

  if (!row) {
    return { valid: false, message: "Ссылка восстановления недействительна." };
  }
  if (row.usedAt) {
    return {
      valid: false,
      message: "Эта ссылка уже использована. Запросите восстановление снова.",
    };
  }
  if (row.expiresAt.getTime() <= Date.now()) {
    return {
      valid: false,
      message: "Срок действия ссылки истёк. Запросите восстановление снова.",
    };
  }
  return { valid: true, message: "Укажите новый пароль." };
}

/**
 * Устанавливает новый пароль, помечает токен использованным,
 * отзывает все сессии пользователя.
 */
export async function confirmPasswordReset(
  db: AppDb,
  input: {
    token: string;
    password: string;
    passwordConfirm: string;
    ip?: string | null;
  }
): Promise<{ message: string }> {
  assertPasswordsMatch(input.password, input.passwordConfirm);
  const token = input.token.trim();
  if (!token) throw validationError("Ссылка восстановления недействительна");

  const tokenHash = hashResetToken(token);
  const [row] = await db
    .select()
    .from(passwordResetTokens)
    .where(
      and(
        eq(passwordResetTokens.tokenHash, tokenHash),
        isNull(passwordResetTokens.usedAt),
        gt(passwordResetTokens.expiresAt, new Date())
      )
    )
    .limit(1);

  if (!row) {
    throw badRequest(
      "Ссылка восстановления недействительна или уже использована."
    );
  }

  const passwordHash = await hashPassword(input.password);

  await db.transaction(async (tx) => {
    const [stillValid] = await tx
      .select()
      .from(passwordResetTokens)
      .where(
        and(
          eq(passwordResetTokens.id, row.id),
          isNull(passwordResetTokens.usedAt),
          gt(passwordResetTokens.expiresAt, new Date())
        )
      )
      .limit(1);
    if (!stillValid) {
      throw badRequest(
        "Ссылка восстановления недействительна или уже использована."
      );
    }

    await tx
      .update(users)
      .set({ passwordHash, updatedAt: new Date() })
      .where(eq(users.id, row.userId));

    await tx
      .update(passwordResetTokens)
      .set({ usedAt: new Date() })
      .where(eq(passwordResetTokens.id, row.id));

    // На всякий случай гасим остальные активные reset-токены пользователя.
    await tx
      .update(passwordResetTokens)
      .set({ usedAt: new Date() })
      .where(
        and(
          eq(passwordResetTokens.userId, row.userId),
          isNull(passwordResetTokens.usedAt)
        )
      );
  });

  await revokeAllUserSessions(db, row.userId);

  return {
    message: "Пароль обновлён. Теперь можно войти с новым паролем.",
  };
}
