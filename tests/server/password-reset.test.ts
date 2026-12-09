import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resolveAuthContext } from "@/server/authz/context";
import { passwordResetTokens, sessions, users } from "@/server/db/schema";
import { loginWithPassword } from "@/server/services/auth-service";
import {
  confirmPasswordReset,
  getPasswordResetTokenStatus,
  hashResetToken,
  requestPasswordReset,
} from "@/server/services/password-reset-service";
import { createTestDb, DEMO_PASSWORD } from "../helpers/pg-test";

const sendMail = vi.fn(async () => ({ ok: true as const }));

vi.mock("@/server/mail/smtp", () => ({
  smtpConfigured: () => true,
  sendMail: (...args: unknown[]) => sendMail(...args),
  readSmtpConfig: () => ({
    host: "smtp.test",
    port: 587,
    secure: false,
    user: null,
    pass: null,
    from: "noreply@test.local",
  }),
}));

function extractTokenFromMail(): string {
  const call = sendMail.mock.calls.at(-1)?.[0] as
    | { text?: string }
    | undefined;
  const text = call?.text ?? "";
  const match = text.match(/token=([A-Za-z0-9_-]+)/);
  if (!match?.[1]) throw new Error("Токен не найден в письме");
  return match[1];
}

describe("password reset", () => {
  let close: (() => Promise<void>) | undefined;

  beforeEach(() => {
    sendMail.mockClear();
  });

  afterEach(async () => {
    if (close) await close();
    close = undefined;
  });

  it("does not reveal whether email exists and still returns the same message", async () => {
    const t = await createTestDb();
    close = t.close;

    const known = await requestPasswordReset(t.db, {
      email: "director@demo.local",
      ip: "127.0.0.1",
    });
    const unknown = await requestPasswordReset(t.db, {
      email: "missing@example.com",
      ip: "127.0.0.1",
    });
    expect(known.message).toBe(unknown.message);
    expect(sendMail).toHaveBeenCalledTimes(1);
  });

  it("resets password once, revokes sessions, and rejects reused token", async () => {
    const t = await createTestDb();
    close = t.close;

    const before = await loginWithPassword(t.db, {
      email: "director@demo.local",
      password: DEMO_PASSWORD,
    });
    await expect(
      resolveAuthContext(t.db, before.session.rawToken)
    ).resolves.toMatchObject({ role: "director" });

    await requestPasswordReset(t.db, {
      email: "director@demo.local",
      ip: "10.0.0.1",
    });
    const token = extractTokenFromMail();
    const status = await getPasswordResetTokenStatus(t.db, token);
    expect(status.valid).toBe(true);

    const confirmed = await confirmPasswordReset(t.db, {
      token,
      password: "NewSecurePass99",
      passwordConfirm: "NewSecurePass99",
    });
    expect(confirmed.message).toMatch(/Пароль обновлён/);

    await expect(
      resolveAuthContext(t.db, before.session.rawToken)
    ).rejects.toMatchObject({ status: 401 });

    const rows = await t.db
      .select()
      .from(passwordResetTokens)
      .where(eq(passwordResetTokens.tokenHash, hashResetToken(token)));
    expect(rows[0]?.usedAt).toBeTruthy();

    await expect(
      confirmPasswordReset(t.db, {
        token,
        password: "AnotherPass12",
        passwordConfirm: "AnotherPass12",
      })
    ).rejects.toMatchObject({ status: 400 });

    await expect(
      loginWithPassword(t.db, {
        email: "director@demo.local",
        password: DEMO_PASSWORD,
      })
    ).rejects.toMatchObject({ status: 401 });

    const again = await loginWithPassword(t.db, {
      email: "director@demo.local",
      password: "NewSecurePass99",
    });
    expect(again.user.email).toBe("director@demo.local");

    const openSessions = await t.db
      .select()
      .from(sessions)
      .where(eq(sessions.userId, again.user.id));
    expect(openSessions.length).toBeGreaterThanOrEqual(1);
  });

  it("rejects expired token", async () => {
    const t = await createTestDb();
    close = t.close;
    const [user] = await t.db
      .select()
      .from(users)
      .where(eq(users.email, "director@demo.local"))
      .limit(1);
    const raw = "expiredtokenvalue0000000000000001";
    await t.db.insert(passwordResetTokens).values({
      id: "pwrt_expired",
      userId: user!.id,
      tokenHash: hashResetToken(raw),
      expiresAt: new Date(Date.now() - 60_000),
    });
    const status = await getPasswordResetTokenStatus(t.db, raw);
    expect(status.valid).toBe(false);
    await expect(
      confirmPasswordReset(t.db, {
        token: raw,
        password: "NewSecurePass99",
        passwordConfirm: "NewSecurePass99",
      })
    ).rejects.toMatchObject({ status: 400 });
  });
});
