import { and, eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";

import { resolveAuthContext } from "@/server/authz/context";
import { auditLog, passwordResetTokens, students } from "@/server/db/schema";
import { loginWithPassword } from "@/server/services/auth-service";
import {
  confirmPasswordReset,
  createPressStudentPasswordResetLink,
  getPasswordResetTokenStatus,
  hashResetToken,
} from "@/server/services/password-reset-service";
import { createTestDb, DEMO_PASSWORD } from "../helpers/pg-test";

describe("press password reset links", () => {
  let close: (() => Promise<void>) | undefined;

  afterEach(async () => {
    if (close) await close();
    close = undefined;
  });

  async function asRole(
    db: Awaited<ReturnType<typeof createTestDb>>["db"],
    email: string
  ) {
    const { session } = await loginWithPassword(db, {
      email,
      password: DEMO_PASSWORD,
    });
    return resolveAuthContext(db, session.rawToken);
  }

  function tokenFromUrl(url: string): string {
    const match = url.match(/token=([^&]+)/);
    if (!match?.[1]) throw new Error("token missing in url");
    return decodeURIComponent(match[1]);
  }

  it("creates a one-time link for a student without SMTP and confirms password change", async () => {
    const t = await createTestDb();
    close = t.close;
    const press = await asRole(t.db, "press@demo.local");
    const [student] = await t.db
      .select()
      .from(students)
      .where(eq(students.id, "s1"))
      .limit(1);
    expect(student?.userId).toBeTruthy();

    const beforeLogin = await loginWithPassword(t.db, {
      email: "s1@demo.local",
      password: DEMO_PASSWORD,
    });

    const created = await createPressStudentPasswordResetLink(t.db, press, {
      studentId: "s1",
      ip: "127.0.0.1",
    });
    expect(created.studentId).toBe("s1");
    expect(created.accountEmail).toBe("s1@demo.local");
    expect(created.resetUrl).toContain("/reset-password?token=");
    expect(created.ttlMinutes).toBe(60);

    const audits = await t.db
      .select()
      .from(auditLog)
      .where(
        and(
          eq(auditLog.action, "password_reset_link_created"),
          eq(auditLog.entityId, "s1")
        )
      );
    expect(audits.length).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(audits[0]?.payload ?? {})).not.toContain(
      tokenFromUrl(created.resetUrl)
    );

    const token = tokenFromUrl(created.resetUrl);
    expect(await getPasswordResetTokenStatus(t.db, token)).toMatchObject({
      valid: true,
    });

    await confirmPasswordReset(t.db, {
      token,
      password: "StudentNew99",
      passwordConfirm: "StudentNew99",
    });

    expect(await getPasswordResetTokenStatus(t.db, token)).toMatchObject({
      valid: false,
    });
    await expect(
      confirmPasswordReset(t.db, {
        token,
        password: "StudentNew99",
        passwordConfirm: "StudentNew99",
      })
    ).rejects.toMatchObject({ status: 400 });

    await expect(
      resolveAuthContext(t.db, beforeLogin.session.rawToken)
    ).rejects.toMatchObject({ status: 401 });

    await expect(
      loginWithPassword(t.db, {
        email: "s1@demo.local",
        password: DEMO_PASSWORD,
      })
    ).rejects.toMatchObject({ status: 401 });

    const again = await loginWithPassword(t.db, {
      email: "s1@demo.local",
      password: "StudentNew99",
    });
    expect(again.user.email).toBe("s1@demo.local");
  });

  it("revokes previous unused links when a new one is created", async () => {
    const t = await createTestDb();
    close = t.close;
    const press = await asRole(t.db, "press@demo.local");

    const first = await createPressStudentPasswordResetLink(t.db, press, {
      studentId: "s1",
    });
    const firstToken = tokenFromUrl(first.resetUrl);
    const second = await createPressStudentPasswordResetLink(t.db, press, {
      studentId: "s1",
    });
    const secondToken = tokenFromUrl(second.resetUrl);

    expect(await getPasswordResetTokenStatus(t.db, firstToken)).toMatchObject({
      valid: false,
    });
    expect(await getPasswordResetTokenStatus(t.db, secondToken)).toMatchObject({
      valid: true,
    });

    const rows = await t.db
      .select()
      .from(passwordResetTokens)
      .where(eq(passwordResetTokens.tokenHash, hashResetToken(firstToken)));
    expect(rows[0]?.usedAt).toBeTruthy();
  });

  it("rejects non-press roles and non-student targets", async () => {
    const t = await createTestDb();
    close = t.close;
    const teacher = await asRole(t.db, "anna@example.com");
    const director = await asRole(t.db, "director@demo.local");
    const press = await asRole(t.db, "press@demo.local");

    await expect(
      createPressStudentPasswordResetLink(t.db, teacher, { studentId: "s1" })
    ).rejects.toMatchObject({ status: 403 });

    await expect(
      createPressStudentPasswordResetLink(t.db, director, { studentId: "s1" })
    ).rejects.toMatchObject({ status: 403 });

    await expect(
      createPressStudentPasswordResetLink(t.db, press, {
        studentId: "missing_student",
      })
    ).rejects.toMatchObject({ status: 404 });
  });

  it("rejects expired staff-issued tokens", async () => {
    const t = await createTestDb();
    close = t.close;
    const press = await asRole(t.db, "press@demo.local");
    const created = await createPressStudentPasswordResetLink(t.db, press, {
      studentId: "s1",
    });
    const token = tokenFromUrl(created.resetUrl);
    await t.db
      .update(passwordResetTokens)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(passwordResetTokens.tokenHash, hashResetToken(token)));

    expect(await getPasswordResetTokenStatus(t.db, token)).toMatchObject({
      valid: false,
    });
    await expect(
      confirmPasswordReset(t.db, {
        token,
        password: "StudentNew99",
        passwordConfirm: "StudentNew99",
      })
    ).rejects.toMatchObject({ status: 400 });
  });
});
