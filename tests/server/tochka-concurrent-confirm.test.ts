import { and, eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";

import { resolveAuthContext } from "@/server/authz/context";
import {
  payments,
  studentLessonLedger,
} from "@/server/db/schema";
import { insertPendingLessonOrder } from "@/server/db/seed-commerce";
import { loginWithPassword } from "@/server/services/auth-service";
import { getDirectionBalance } from "@/server/services/lesson-balance";
import {
  confirmPaidFromBank,
  findPaymentForWebhook,
} from "@/server/services/lesson-orders-service";
import { physicsDirectionId, seedPaidLessons } from "../helpers/commerce";
import { createTestDb, DEMO_PASSWORD } from "../helpers/pg-test";

describe("tochka concurrent confirmPaid", () => {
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

  async function seedPendingCheckout(
    db: Awaited<ReturnType<typeof createTestDb>>["db"],
    director: Awaited<ReturnType<typeof asRole>>,
    opts: {
      orderId: string;
      paymentId: string;
      amount: number;
      lessons: number;
      externalId: string;
      paymentLinkId: string;
      priorOperationIds?: string[];
      priorPaymentLinkIds?: string[];
    }
  ) {
    const student = await asRole(db, "s11@demo.local");
    const directionId = await physicsDirectionId(db, director.organizationId);
    const base = await seedPaidLessons(db, director, "s11", {
      directionId,
      lessons: 1,
      tariffId: `tar_${opts.orderId}`,
    });
    const before = await getDirectionBalance(
      db,
      director.organizationId,
      "s11",
      directionId
    );

    const now = new Date();
    await insertPendingLessonOrder(db, {
      orderId: opts.orderId,
      organizationId: director.organizationId,
      studentId: "s11",
      payerUserId: student.userId!,
      tariffId: base.tariffId,
      optionId: base.optionId,
      directionId,
      tariffName: "Concurrent confirm",
      lessonsCount: opts.lessons,
      totalAmount: String(opts.amount),
      features: ["individual_lessons", "homework"],
      productIds: [],
      createdAt: now,
      paymentId: opts.paymentId,
      paymentProvider: "tochka",
    });

    await db
      .update(payments)
      .set({
        externalId: opts.externalId,
        paymentLinkId: opts.paymentLinkId,
        metadata: {
          source: "student_checkout",
          priorOperationIds: opts.priorOperationIds ?? [],
          priorPaymentLinkIds: opts.priorPaymentLinkIds ?? [],
        },
        updatedAt: now,
      })
      .where(eq(payments.id, opts.paymentId));

    return { directionId, balanceBefore: before.remaining };
  }

  it("credits once under parallel identical webhooks", async () => {
    const t = await createTestDb();
    close = t.close;
    const director = await asRole(t.db, "director@demo.local");
    const amount = 3000;
    const lessons = 3;
    const paymentId = "pay_conc_same";
    const { directionId, balanceBefore } = await seedPendingCheckout(
      t.db,
      director,
      {
        orderId: "lord_conc_same",
        paymentId,
        amount,
        lessons,
        externalId: "op_conc_same",
        paymentLinkId: "link_conc_same",
      }
    );

    const actor = {
      organizationId: director.organizationId,
      userId: director.userId,
    };

    // Имитация двух webhook: find → confirm с одним paymentId.
    const foundA = await findPaymentForWebhook(t.db, {
      operationId: "op_conc_same",
    });
    const foundB = await findPaymentForWebhook(t.db, {
      paymentLinkId: "link_conc_same",
    });
    expect(foundA?.id).toBe(paymentId);
    expect(foundB?.id).toBe(paymentId);

    const results = await Promise.all([
      confirmPaidFromBank(t.db, actor, {
        paymentId: foundA!.id,
        operationId: "op_conc_same",
        amount,
        raw: { webhook: 1 },
      }),
      confirmPaidFromBank(t.db, actor, {
        paymentId: foundB!.id,
        operationId: "op_conc_same",
        amount,
        raw: { webhook: 2 },
      }),
    ]);

    expect(results.every((r) => r.ok)).toBe(true);
    expect(results.filter((r) => r.alreadyPaid).length).toBeGreaterThanOrEqual(
      1
    );
    expect(results.filter((r) => !r.alreadyPaid).length).toBeLessThanOrEqual(1);

    const purchases = await t.db
      .select()
      .from(studentLessonLedger)
      .where(
        and(
          eq(studentLessonLedger.orderId, "lord_conc_same"),
          eq(studentLessonLedger.reason, "purchase")
        )
      );
    expect(purchases).toHaveLength(1);
    expect(purchases[0]!.delta).toBe(lessons);

    const after = await getDirectionBalance(
      t.db,
      director.organizationId,
      "s11",
      directionId
    );
    expect(after.remaining).toBe(balanceBefore + lessons);
  });

  it("credits once when one webhook uses current id and another uses prior id", async () => {
    const t = await createTestDb();
    close = t.close;
    const director = await asRole(t.db, "director@demo.local");
    const amount = 4000;
    const lessons = 4;
    const paymentId = "pay_conc_prior";
    const oldOp = "op_prior_stale";
    const newOp = "op_prior_current";
    const { directionId, balanceBefore } = await seedPendingCheckout(
      t.db,
      director,
      {
        orderId: "lord_conc_prior",
        paymentId,
        amount,
        lessons,
        externalId: newOp,
        paymentLinkId: "link_prior_current",
        priorOperationIds: [oldOp],
        priorPaymentLinkIds: ["link_prior_stale"],
      }
    );

    const actor = {
      organizationId: director.organizationId,
      userId: director.userId,
    };

    const byNew = await findPaymentForWebhook(t.db, { operationId: newOp });
    const byOld = await findPaymentForWebhook(t.db, { operationId: oldOp });
    expect(byNew?.id).toBe(paymentId);
    expect(byOld?.id).toBe(paymentId);

    const results = await Promise.all([
      confirmPaidFromBank(t.db, actor, {
        paymentId: byNew!.id,
        operationId: newOp,
        amount,
      }),
      // Только prior operationId — как запоздавший webhook по старой операции.
      confirmPaidFromBank(t.db, actor, {
        operationId: oldOp,
        amount,
      }),
    ]);

    expect(results.every((r) => r.ok)).toBe(true);

    const purchases = await t.db
      .select()
      .from(studentLessonLedger)
      .where(
        and(
          eq(studentLessonLedger.orderId, "lord_conc_prior"),
          eq(studentLessonLedger.reason, "purchase")
        )
      );
    expect(purchases).toHaveLength(1);

    const after = await getDirectionBalance(
      t.db,
      director.organizationId,
      "s11",
      directionId
    );
    expect(after.remaining).toBe(balanceBefore + lessons);
  });
});
