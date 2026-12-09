import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";

import { appDateKey } from "@/lib/app-time";
import { resolveAuthContext } from "@/server/authz/context";
import { teacherPayrollEntries } from "@/server/db/schema";
import { loginWithPassword } from "@/server/services/auth-service";
import { setAttendance, upsertLesson } from "@/server/services/platform-mutations";
import {
  applyUnpaidPayrollRateRecalc,
  createTeacherPayout,
  previewUnpaidPayrollRateRecalc,
  setTeacherPayRates,
} from "@/server/services/teacher-payroll-service";
import { physicsDirectionId, seedPaidLessons } from "../helpers/commerce";
import { createTestDb, DEMO_PASSWORD } from "../helpers/pg-test";

describe("unpaid payroll rate recalc", () => {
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

  it("previews and applies delta only for unpaid slots; paid stay untouched; replay is idempotent", async () => {
    const t = await createTestDb();
    close = t.close;
    const director = await asRole(t.db, "director@demo.local");
    const anna = await asRole(t.db, "anna@example.com");
    const directionId = await physicsDirectionId(t.db, director.organizationId);
    await seedPaidLessons(t.db, director, "s1", {
      directionId,
      lessons: 24,
      tariffId: "tar_recalc_s1",
    });

    const slotA = futureSlot(4, 15);
    const slotB = futureSlot(5, 16);

    await setTeacherPayRates(t.db, director, {
      teacherId: "t1",
      rates: { 1: 30_000, 2: 40_000, 3: 50_000, 4: 60_000, 5: 70_000 },
      effectiveFrom: "2000-01-01",
    });

    const lessonA = await upsertLesson(t.db, anna, {
      teacherId: "t1",
      studentIds: ["s1"],
      directionId,
      startsAt: slotA.startsAt.toISOString(),
      endsAt: slotA.endsAt.toISOString(),
      status: "planned",
      subject: "Recalc A",
    });
    await setAttendance(t.db, anna, lessonA.id, "s1", "present");

    const lessonB = await upsertLesson(t.db, anna, {
      teacherId: "t1",
      studentIds: ["s1"],
      directionId,
      startsAt: slotB.startsAt.toISOString(),
      endsAt: slotB.endsAt.toISOString(),
      status: "planned",
      subject: "Recalc B",
    });
    await setAttendance(t.db, anna, lessonB.id, "s1", "present");

    // Полностью выплачиваем первый слот (FIFO).
    await createTeacherPayout(t.db, director, {
      teacherId: "t1",
      amountKopecks: 30_000,
      occurredAt: new Date().toISOString(),
      idempotencyKey: `payout_recalc_${Date.now()}`,
    });

    // Новая ставка с даты обоих слотов — старые accruals не переписываются сами.
    await setTeacherPayRates(t.db, director, {
      teacherId: "t1",
      rates: { 1: 45_000, 2: 55_000, 3: 65_000, 4: 75_000, 5: 85_000 },
      effectiveFrom: slotA.dateKey,
    });

    const preview = await previewUnpaidPayrollRateRecalc(t.db, director, "t1");
    const adjustItems = preview.items.filter((i) => i.status === "will_adjust");
    expect(adjustItems).toHaveLength(1);
    expect(adjustItems[0]!.currentNetKopecks).toBe(30_000);
    expect(adjustItems[0]!.targetKopecks).toBe(45_000);
    expect(adjustItems[0]!.deltaKopecks).toBe(15_000);
    expect(preview.willAdjustCount).toBe(1);
    expect(preview.totalDeltaKopecks).toBe(15_000);

    // Выплаченный слот не в will_adjust и не должен меняться.
    const paidStill = await t.db
      .select()
      .from(teacherPayrollEntries)
      .where(eq(teacherPayrollEntries.teacherId, "t1"));
    const paidSlotNet = paidStill
      .filter(
        (r) =>
          (r.entryType === "accrual" || r.entryType === "adjustment") &&
          r.slotDate === slotA.dateKey
      )
      .reduce((s, r) => s + r.amountKopecks, 0);
    expect(paidSlotNet).toBe(30_000);

    const applied = await applyUnpaidPayrollRateRecalc(t.db, director, {
      teacherId: "t1",
      confirm: true,
    });
    expect(applied.report.adjusted).toBe(1);

    let rows = await t.db
      .select()
      .from(teacherPayrollEntries)
      .where(eq(teacherPayrollEntries.teacherId, "t1"));
    const unpaidNet = rows
      .filter(
        (r) =>
          (r.entryType === "accrual" || r.entryType === "adjustment") &&
          r.slotDate === slotB.dateKey
      )
      .reduce((s, r) => s + r.amountKopecks, 0);
    expect(unpaidNet).toBe(45_000);

    const paidNetAfter = rows
      .filter(
        (r) =>
          (r.entryType === "accrual" || r.entryType === "adjustment") &&
          r.slotDate === slotA.dateKey
      )
      .reduce((s, r) => s + r.amountKopecks, 0);
    expect(paidNetAfter).toBe(30_000);

    // После успешного пересчёта net = target → preview пустой, повтор ничего не меняет.
    const replayPreview = await previewUnpaidPayrollRateRecalc(
      t.db,
      director,
      "t1"
    );
    expect(replayPreview.willAdjustCount).toBe(0);
    const replay = await applyUnpaidPayrollRateRecalc(t.db, director, {
      teacherId: "t1",
      confirm: true,
    });
    expect(replay.report.adjusted).toBe(0);

    rows = await t.db
      .select()
      .from(teacherPayrollEntries)
      .where(eq(teacherPayrollEntries.teacherId, "t1"));
    const adjustments = rows.filter(
      (r) =>
        r.entryType === "adjustment" &&
        r.idempotencyKey?.startsWith("rate_recalc:")
    );
    expect(adjustments).toHaveLength(1);
    expect(adjustments[0]!.amountKopecks).toBe(15_000);
  });

  it("skips partially paid FIFO slots", async () => {
    const t = await createTestDb();
    close = t.close;
    const director = await asRole(t.db, "director@demo.local");
    const anna = await asRole(t.db, "anna@example.com");
    const directionId = await physicsDirectionId(t.db, director.organizationId);
    await seedPaidLessons(t.db, director, "s1", {
      directionId,
      lessons: 24,
      tariffId: "tar_recalc_partial",
    });

    const slot = futureSlot(4, 18);
    await setTeacherPayRates(t.db, director, {
      teacherId: "t1",
      rates: { 1: 30_000, 2: 40_000, 3: 50_000, 4: 60_000, 5: 70_000 },
      effectiveFrom: "2000-01-01",
    });

    const lesson = await upsertLesson(t.db, anna, {
      teacherId: "t1",
      studentIds: ["s1"],
      directionId,
      startsAt: slot.startsAt.toISOString(),
      endsAt: slot.endsAt.toISOString(),
      status: "planned",
      subject: "Partial",
    });
    await setAttendance(t.db, anna, lesson.id, "s1", "present");

    await createTeacherPayout(t.db, director, {
      teacherId: "t1",
      amountKopecks: 10_000,
      occurredAt: new Date().toISOString(),
      idempotencyKey: `payout_partial_${Date.now()}`,
    });

    await setTeacherPayRates(t.db, director, {
      teacherId: "t1",
      rates: { 1: 50_000, 2: 60_000, 3: 70_000, 4: 80_000, 5: 90_000 },
      effectiveFrom: slot.dateKey,
    });

    const preview = await previewUnpaidPayrollRateRecalc(t.db, director, "t1");
    expect(preview.willAdjustCount).toBe(0);
    const skipped = preview.items.filter(
      (i) => i.status === "skipped_partially_paid"
    );
    expect(skipped).toHaveLength(1);
    expect(skipped[0]!.reason).toMatch(/Частично оплачено/i);
    expect(skipped[0]!.deltaKopecks).toBe(0);

    const before = await t.db
      .select()
      .from(teacherPayrollEntries)
      .where(eq(teacherPayrollEntries.teacherId, "t1"));
    const netBefore = before
      .filter((r) => r.entryType === "accrual" || r.entryType === "adjustment")
      .reduce((s, r) => s + r.amountKopecks, 0);
    expect(netBefore).toBe(30_000);

    const applied = await applyUnpaidPayrollRateRecalc(t.db, director, {
      teacherId: "t1",
      confirm: true,
    });
    expect(applied.report.adjusted).toBe(0);

    const after = await t.db
      .select()
      .from(teacherPayrollEntries)
      .where(eq(teacherPayrollEntries.teacherId, "t1"));
    const netAfter = after
      .filter((r) => r.entryType === "accrual" || r.entryType === "adjustment")
      .reduce((s, r) => s + r.amountKopecks, 0);
    expect(netAfter).toBe(30_000);
    expect(
      after.filter((r) => r.idempotencyKey?.startsWith("rate_recalc:"))
    ).toHaveLength(0);

    const again = await applyUnpaidPayrollRateRecalc(t.db, director, {
      teacherId: "t1",
      confirm: true,
    });
    expect(again.report.adjusted).toBe(0);
    expect(again.preview.willAdjustCount).toBe(0);
  });
});
