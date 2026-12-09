import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";

import { resolveAuthContext } from "@/server/authz/context";
import { payments } from "@/server/db/schema";
import { insertPendingLessonOrder } from "@/server/db/seed-commerce";
import { loginWithPassword } from "@/server/services/auth-service";
import {
  confirmPaidFromBank,
  findPaymentForWebhook,
} from "@/server/services/lesson-orders-service";
import { physicsDirectionId, seedPaidLessons } from "../helpers/commerce";
import { createTestDb, DEMO_PASSWORD } from "../helpers/pg-test";

describe("tochka prior webhook lookup", () => {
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

  it("finds payment by priorOperationIds / priorPaymentLinkIds after link refresh", async () => {
    const t = await createTestDb();
    close = t.close;
    const director = await asRole(t.db, "director@demo.local");
    const student = await asRole(t.db, "s11@demo.local");
    const directionId = await physicsDirectionId(t.db, director.organizationId);
    const base = await seedPaidLessons(t.db, director, "s11", {
      directionId,
      lessons: 2,
      tariffId: "tar_prior_webhook",
    });

    const orderId = "lord_prior_wh";
    const paymentId = "pay_prior_wh";
    const oldOp = "op_old_stale";
    const oldLink = "link_old_stale";
    const newOp = "op_new_active";
    const newLink = "link_new_active";
    const amount = 2000;
    const now = new Date();

    await insertPendingLessonOrder(t.db, {
      orderId,
      organizationId: director.organizationId,
      studentId: "s11",
      payerUserId: student.userId!,
      tariffId: base.tariffId,
      optionId: base.optionId,
      directionId,
      tariffName: "Prior webhook",
      lessonsCount: 2,
      totalAmount: String(amount),
      features: ["individual_lessons"],
      productIds: [],
      createdAt: now,
      paymentId,
      paymentProvider: "tochka",
    });

    await t.db
      .update(payments)
      .set({
        externalId: newOp,
        paymentLinkId: newLink,
        metadata: {
          source: "student_checkout",
          priorOperationIds: [oldOp],
          priorPaymentLinkIds: [oldLink],
        },
        updatedAt: now,
      })
      .where(eq(payments.id, paymentId));

    const byOldOp = await findPaymentForWebhook(t.db, {
      operationId: oldOp,
    });
    expect(byOldOp?.id).toBe(paymentId);

    const byOldLink = await findPaymentForWebhook(t.db, {
      paymentLinkId: oldLink,
    });
    expect(byOldLink?.id).toBe(paymentId);

    const byNew = await findPaymentForWebhook(t.db, {
      operationId: newOp,
      paymentLinkId: newLink,
    });
    expect(byNew?.id).toBe(paymentId);

    const confirmed = await confirmPaidFromBank(t.db, director, {
      paymentId,
      amount,
    });
    expect(confirmed.ok).toBe(true);

    const replay = await confirmPaidFromBank(t.db, director, {
      paymentId,
      amount,
    });
    expect(replay.alreadyPaid).toBe(true);
  });
});
