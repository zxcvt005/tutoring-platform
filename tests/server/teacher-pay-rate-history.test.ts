import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";

import { addAppDateKey, appDateKey } from "@/lib/app-time";
import { resolveAuthContext } from "@/server/authz/context";
import { teacherPayrollEntries } from "@/server/db/schema";
import { loginWithPassword } from "@/server/services/auth-service";
import { setAttendance, upsertLesson } from "@/server/services/platform-mutations";
import { setTeacherPayRates } from "@/server/services/teacher-payroll-service";
import { physicsDirectionId, seedPaidLessons } from "../helpers/commerce";
import { createTestDb, DEMO_PASSWORD } from "../helpers/pg-test";

describe("teacher pay rate history", () => {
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

  function futureSlot(daysAhead: number, hour: number) {
    const startsAt = new Date();
    startsAt.setDate(startsAt.getDate() + daysAhead);
    startsAt.setHours(hour, 0, 0, 0);
    const endsAt = new Date(startsAt.getTime() + 60 * 60_000);
    return { startsAt, endsAt, dateKey: appDateKey(startsAt) };
  }

  it("applies old rate before effective date and new rate after, without rewriting past accruals", async () => {
    const t = await createTestDb();
    close = t.close;
    const director = await asRole(t.db, "director@demo.local");
    const anna = await asRole(t.db, "anna@example.com");
    const directionId = await physicsDirectionId(t.db, director.organizationId);
    await seedPaidLessons(t.db, director, "s1", {
      directionId,
      lessons: 24,
      tariffId: "tar_rate_hist_s1",
    });

    const early = futureSlot(3, 16);
    const late = futureSlot(6, 17);
    const cutover = late.dateKey;

    await setTeacherPayRates(t.db, director, {
      teacherId: "t1",
      rates: { 1: 30_000, 2: 40_000, 3: 50_000, 4: 60_000, 5: 70_000 },
      effectiveFrom: "2000-01-01",
    });

    // Будущая ставка с даты второго слота: 400 ₽. Текущая карточка не обязана меняться.
    await setTeacherPayRates(t.db, director, {
      teacherId: "t1",
      rates: { 1: 40_000, 2: 50_000, 3: 60_000, 4: 70_000, 5: 80_000 },
      effectiveFrom: cutover,
    });

    const earlyLesson = await upsertLesson(t.db, anna, {
      teacherId: "t1",
      studentIds: ["s1"],
      directionId,
      startsAt: early.startsAt.toISOString(),
      endsAt: early.endsAt.toISOString(),
      status: "planned",
      subject: "До смены ставки",
    });
    await setAttendance(t.db, anna, earlyLesson.id, "s1", "present");

    let rows = await t.db
      .select()
      .from(teacherPayrollEntries)
      .where(eq(teacherPayrollEntries.teacherId, "t1"));
    const first = rows.find((r) => r.entryType === "accrual");
    expect(first?.amountKopecks).toBe(30_000);
    expect(first?.slotDate).toBe(early.dateKey);

    const lateLesson = await upsertLesson(t.db, anna, {
      teacherId: "t1",
      studentIds: ["s1"],
      directionId,
      startsAt: late.startsAt.toISOString(),
      endsAt: late.endsAt.toISOString(),
      status: "planned",
      subject: "После смены ставки",
    });
    await setAttendance(t.db, anna, lateLesson.id, "s1", "present");

    rows = await t.db
      .select()
      .from(teacherPayrollEntries)
      .where(eq(teacherPayrollEntries.teacherId, "t1"));
    const accruals = rows.filter((r) => r.entryType === "accrual");
    expect(accruals).toHaveLength(2);
    expect(accruals.map((a) => a.amountKopecks).sort()).toEqual([
      30_000, 40_000,
    ]);
    // Первое начисление не переписано сменой ставки
    expect(rows.find((r) => r.id === first!.id)?.amountKopecks).toBe(30_000);

    // Правка посещаемости «раннего» слота остаётся на снимке 300 ₽
    await setAttendance(t.db, anna, earlyLesson.id, "s1", "absent_unexcused");
    await setAttendance(t.db, anna, earlyLesson.id, "s1", "present");
    rows = await t.db
      .select()
      .from(teacherPayrollEntries)
      .where(eq(teacherPayrollEntries.teacherId, "t1"));
    const earlyNet = rows
      .filter(
        (r) =>
          (r.entryType === "accrual" || r.entryType === "adjustment") &&
          r.slotDate === early.dateKey
      )
      .reduce((s, r) => s + r.amountKopecks, 0);
    expect(earlyNet).toBe(30_000);

    // Ещё более поздняя версия не трогает уже начисленное
    await setTeacherPayRates(t.db, director, {
      teacherId: "t1",
      rates: { 1: 99_000, 2: 99_000, 3: 99_000, 4: 99_000, 5: 99_000 },
      effectiveFrom: addAppDateKey(cutover, 10),
    });
    rows = await t.db
      .select()
      .from(teacherPayrollEntries)
      .where(eq(teacherPayrollEntries.teacherId, "t1"));
    expect(
      rows
        .filter((r) => r.entryType === "accrual")
        .map((a) => a.amountKopecks)
        .sort()
    ).toEqual([30_000, 40_000]);
  });
});
