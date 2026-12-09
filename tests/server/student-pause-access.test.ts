import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";

import { resolveAuthContext } from "@/server/authz/context";
import { students } from "@/server/db/schema";
import { loginWithPassword } from "@/server/services/auth-service";
import {
  assertStudentLearningAccess,
  assertStudentsAllowNewLessons,
  resolveLearningAccess,
} from "@/server/services/learning-access";
import { upsertLesson, upsertStudent } from "@/server/services/platform-mutations";
import { physicsDirectionId, seedPaidLessons } from "../helpers/commerce";
import { createTestDb, DEMO_PASSWORD } from "../helpers/pg-test";

describe("student pause learning access", () => {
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

  it("paused student can log in but cannot access materials or new lessons", async () => {
    const t = await createTestDb();
    close = t.close;
    const director = await asRole(t.db, "director@demo.local");
    const anna = await asRole(t.db, "anna@example.com");
    const directionId = await physicsDirectionId(t.db, director.organizationId);
    await seedPaidLessons(t.db, director, "s1", {
      directionId,
      lessons: 24,
      tariffId: "tar_pause_s1",
    });

    const [before] = await t.db
      .select()
      .from(students)
      .where(eq(students.id, "s1"))
      .limit(1);
    expect(before?.status).toBe("active");

    await upsertStudent(t.db, director, {
      id: "s1",
      fullName: before!.fullName,
      grade: before!.grade,
      telegram: before!.telegram,
      phone: before!.phone,
      parentContacts: before!.parentContacts,
      notes: before!.notes,
      status: "paused",
      teacherId: before!.teacherId,
    });

    const [pausedRow] = await t.db
      .select({ status: students.status })
      .from(students)
      .where(eq(students.id, "s1"))
      .limit(1);
    expect(pausedRow?.status).toBe("paused");

    // Вход в кабинет (логин) работает — пауза не блокирует аккаунт.
    const studentCtx = await asRole(t.db, "s1@demo.local");
    expect(studentCtx.role).toBe("student");
    expect(studentCtx.studentId).toBe("s1");

    const access = await resolveLearningAccess(
      t.db,
      director.organizationId,
      "s1",
      "homework"
    );
    expect(access.allowed).toBe(false);
    expect(access.reason).toBe("paused");

    await expect(
      assertStudentLearningAccess(t.db, studentCtx, "s1", "homework")
    ).rejects.toMatchObject({ status: 403 });

    await expect(
      assertStudentsAllowNewLessons(t.db, director.organizationId, ["s1"])
    ).rejects.toMatchObject({ status: 400 });

    const startsAt = new Date(Date.now() + 4 * 86_400_000);
    startsAt.setHours(14, 0, 0, 0);
    const endsAt = new Date(startsAt.getTime() + 60 * 60_000);
    await expect(
      upsertLesson(t.db, anna, {
        teacherId: "t1",
        studentIds: ["s1"],
        directionId,
        startsAt: startsAt.toISOString(),
        endsAt: endsAt.toISOString(),
        status: "planned",
        subject: "Blocked by pause",
      })
    ).rejects.toMatchObject({ status: 400 });
  });
});
