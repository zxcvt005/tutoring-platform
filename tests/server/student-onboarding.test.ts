import { afterEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";

import { resolveAuthContext } from "@/server/authz/context";
import {
  accountInvitations,
  studentAvailabilitySlots,
  students,
  users,
} from "@/server/db/schema";
import { listOrgUsers } from "@/server/services/admin-users-service";
import { loginWithPassword } from "@/server/services/auth-service";
import { buildBootstrap } from "@/server/services/bootstrap-service";
import { acceptInvitation } from "@/server/services/invitation-service";
import {
  createStudentEnrollmentInvitation,
  getStudentAvailabilityForViewer,
  getStudentOnboardingState,
  listStudentEnrollmentInvitations,
  saveStudentOnboardingAvailability,
  saveStudentOnboardingProfile,
  setStudentEnrollmentInvitationHidden,
  updateStudentAvailabilityByStaff,
} from "@/server/services/student-onboarding-service";
import { createTestDb, DEMO_PASSWORD } from "../helpers/pg-test";

describe("student invite onboarding + directory visibility", () => {
  let close: (() => Promise<void>) | undefined;

  afterEach(async () => {
    if (close) await close();
    close = undefined;
  });

  async function asDirector(db: Awaited<ReturnType<typeof createTestDb>>["db"]) {
    const { session } = await loginWithPassword(db, {
      email: "director@demo.local",
      password: DEMO_PASSWORD,
    });
    return resolveAuthContext(db, session.rawToken);
  }

  async function asPress(db: Awaited<ReturnType<typeof createTestDb>>["db"]) {
    const { session } = await loginWithPassword(db, {
      email: "press@demo.local",
      password: DEMO_PASSWORD,
    });
    return resolveAuthContext(db, session.rawToken);
  }

  it("1. creating invite link does not put student in general directory", async () => {
    const t = await createTestDb();
    close = t.close;
    const director = await asDirector(t.db);
    const press = await asPress(t.db);

    const invite = await createStudentEnrollmentInvitation(t.db, director);
    expect(invite.onboardingStatus).toBe("invited");

    const [pending] = await t.db
      .select()
      .from(students)
      .where(eq(students.id, invite.studentId))
      .limit(1);
    expect(pending.onboardingStatus).toBe("invited");
    expect(pending.fullName).toBe("Новый ученик");

    const directorBoot = await buildBootstrap(t.db, director);
    const pressBoot = await buildBootstrap(t.db, press);
    expect(directorBoot.students.some((s) => s.id === invite.studentId)).toBe(
      false
    );
    expect(pressBoot.students.some((s) => s.id === invite.studentId)).toBe(
      false
    );

    const listed = await listStudentEnrollmentInvitations(t.db, director);
    const row = listed.invitations.find((r) => r.studentId === invite.studentId);
    expect(row?.status).toBe("awaiting_registration");
    expect(row?.displayName).toBe("Без имени");
    expect(row?.inviteLabel).toBeNull();
    expect(row?.hidden).toBe(false);
  });

  it("creates invite with internal label without filling questionnaire", async () => {
    const t = await createTestDb();
    close = t.close;
    const director = await asDirector(t.db);

    const invite = await createStudentEnrollmentInvitation(t.db, director, {
      inviteLabel: "  Иван Петров  ",
    });
    expect(invite.inviteLabel).toBe("Иван Петров");
    expect(invite.displayName).toBe("Иван Петров");

    const [pending] = await t.db
      .select()
      .from(students)
      .where(eq(students.id, invite.studentId))
      .limit(1);
    expect(pending.fullName).toBe("Новый ученик");

    const listed = await listStudentEnrollmentInvitations(t.db, director);
    const row = listed.invitations.find((r) => r.studentId === invite.studentId);
    expect(row?.displayName).toBe("Иван Петров");
    expect(row?.inviteLabel).toBe("Иван Петров");

    const rawToken = invite.inviteUrl.split("/invite/")[1]!;
    const accepted = await acceptInvitation(t.db, {
      rawToken,
      email: "labeled.student@example.com",
      password: DEMO_PASSWORD,
      passwordConfirm: DEMO_PASSWORD,
    });
    const studentCtx = await resolveAuthContext(t.db, accepted.session.rawToken);
    const onboarding = await getStudentOnboardingState(t.db, studentCtx);
    expect(onboarding.profile.fullName).toBe("");
    // users.full_name не должен получать технический placeholder.
    expect(accepted.user.fullName).toBe("Иван Петров");

    await saveStudentOnboardingProfile(t.db, studentCtx, {
      fullName: "Иван Сидоров",
      telegram: "@ivan",
      parentName: "Родитель",
      parentContacts: "@parent",
      grade: "9",
      learningGoal: "ЕГЭ",
    });

    const listedAfter = await listStudentEnrollmentInvitations(t.db, director);
    const after = listedAfter.invitations.find(
      (r) => r.studentId === invite.studentId
    );
    expect(after?.displayName).toBe("Иван Сидоров");
    expect(after?.inviteLabel).toBe("Иван Петров");

    const boot = await buildBootstrap(t.db, director);
    const card = boot.students.find((s) => s.id === invite.studentId);
    expect(card?.fullName).toBe("Иван Сидоров");

    const [userRow] = await t.db
      .select({ fullName: users.fullName })
      .from(users)
      .where(eq(users.id, accepted.user.id))
      .limit(1);
    expect(userRow?.fullName).toBe("Иван Сидоров");
  });

  it("hides incomplete enrollment accounts from Доступ user list", async () => {
    const t = await createTestDb();
    close = t.close;
    const director = await asDirector(t.db);

    const invite = await createStudentEnrollmentInvitation(t.db, director);
    const rawToken = invite.inviteUrl.split("/invite/")[1]!;
    const accepted = await acceptInvitation(t.db, {
      rawToken,
      email: "pending.access@example.com",
      password: DEMO_PASSWORD,
      passwordConfirm: DEMO_PASSWORD,
    });

    const beforeProfile = await listOrgUsers(t.db, director);
    expect(
      beforeProfile.some((u) => u.email === "pending.access@example.com")
    ).toBe(false);

    const studentCtx = await resolveAuthContext(t.db, accepted.session.rawToken);
    await saveStudentOnboardingProfile(t.db, studentCtx, {
      fullName: "Готовый Ученик",
      telegram: "@ready",
      parentName: "Родитель",
      parentContacts: "@parent",
      grade: "10",
      learningGoal: "ОГЭ",
    });

    const afterProfile = await listOrgUsers(t.db, director);
    const row = afterProfile.find(
      (u) => u.email === "pending.access@example.com"
    );
    expect(row?.fullName).toBe("Готовый Ученик");
    expect(row?.incompleteEnrollment).toBe(false);
  });

  it("hides and restores enrollment invitations without revoking the link", async () => {
    const t = await createTestDb();
    close = t.close;
    const director = await asDirector(t.db);
    const press = await asPress(t.db);

    const invite = await createStudentEnrollmentInvitation(t.db, director, {
      inviteLabel: "Скрываемый",
    });

    await setStudentEnrollmentInvitationHidden(t.db, press, {
      invitationId: invite.invitationId,
      hidden: true,
    });

    const listedHidden = await listStudentEnrollmentInvitations(t.db, director);
    const hiddenRow = listedHidden.invitations.find(
      (r) => r.studentId === invite.studentId
    );
    expect(hiddenRow?.hidden).toBe(true);
    expect(hiddenRow?.canCopyLink).toBe(true);
    expect(hiddenRow?.inviteUrl).toBeTruthy();

    const [dbInvite] = await t.db
      .select()
      .from(accountInvitations)
      .where(eq(accountInvitations.id, invite.invitationId))
      .limit(1);
    expect(dbInvite.hiddenAt).toBeTruthy();
    expect(dbInvite.revokedAt).toBeNull();
    expect(dbInvite.rawToken).toBeTruthy();

    const rawToken = invite.inviteUrl.split("/invite/")[1]!;
    const accepted = await acceptInvitation(t.db, {
      rawToken,
      email: "hidden.invite@example.com",
      password: DEMO_PASSWORD,
      passwordConfirm: DEMO_PASSWORD,
    });
    expect(accepted.studentId).toBe(invite.studentId);

    await setStudentEnrollmentInvitationHidden(t.db, director, {
      invitationId: invite.invitationId,
      hidden: false,
    });
    const listedRestored = await listStudentEnrollmentInvitations(t.db, press);
    expect(
      listedRestored.invitations.find((r) => r.studentId === invite.studentId)
        ?.hidden
    ).toBe(false);
  });

  it("2. opening invite / accepting without questionnaire keeps student out of directory", async () => {
    const t = await createTestDb();
    close = t.close;
    const director = await asDirector(t.db);
    const invite = await createStudentEnrollmentInvitation(t.db, director);
    const rawToken = invite.inviteUrl.split("/invite/")[1]!;

    const accepted = await acceptInvitation(t.db, {
      rawToken,
      email: "pending.profile@example.com",
      password: DEMO_PASSWORD,
      passwordConfirm: DEMO_PASSWORD,
    });
    expect(accepted.onboardingStatus).toBe("profile_pending");

    const boot = await buildBootstrap(t.db, director);
    expect(boot.students.some((s) => s.id === invite.studentId)).toBe(false);

    const listed = await listStudentEnrollmentInvitations(t.db, director);
    expect(
      listed.invitations.find((r) => r.studentId === invite.studentId)?.status
    ).toBe("filling_profile");
  });

  it("3. submitting questionnaire without availability puts student in directory", async () => {
    const t = await createTestDb();
    close = t.close;
    const director = await asDirector(t.db);
    const press = await asPress(t.db);
    const invite = await createStudentEnrollmentInvitation(t.db, director);
    const rawToken = invite.inviteUrl.split("/invite/")[1]!;

    const accepted = await acceptInvitation(t.db, {
      rawToken,
      email: "profile.only@example.com",
      password: DEMO_PASSWORD,
      passwordConfirm: DEMO_PASSWORD,
    });
    const studentCtx = await resolveAuthContext(
      t.db,
      accepted.session.rawToken
    );

    const profile = await saveStudentOnboardingProfile(t.db, studentCtx, {
      fullName: "Анна Без Времени",
      telegram: "@anna",
      parentName: "Родитель Анны",
      parentContacts: "@parent",
      grade: "9",
      learningGoal: "ОГЭ",
      notes: null,
    });
    expect(profile.onboardingStatus).toBe("complete");

    const slots = await t.db
      .select()
      .from(studentAvailabilitySlots)
      .where(eq(studentAvailabilitySlots.studentId, invite.studentId));
    expect(slots).toHaveLength(0);

    const directorBoot = await buildBootstrap(t.db, director);
    const pressBoot = await buildBootstrap(t.db, press);
    const card = directorBoot.students.find((s) => s.id === invite.studentId);
    expect(card?.fullName).toBe("Анна Без Времени");
    expect(card?.onboardingStatus).toBe("complete");
    expect(card?.parentName).toBe("Родитель Анны");
    expect(card?.learningGoal).toBe("ОГЭ");
    expect(pressBoot.students.some((s) => s.id === invite.studentId)).toBe(
      true
    );
  });

  it("4. submitting questionnaire then optional availability still lists once", async () => {
    const t = await createTestDb();
    close = t.close;
    const director = await asDirector(t.db);
    const invite = await createStudentEnrollmentInvitation(t.db, director);
    const rawToken = invite.inviteUrl.split("/invite/")[1]!;

    const accepted = await acceptInvitation(t.db, {
      rawToken,
      email: "with.slots@example.com",
      password: DEMO_PASSWORD,
      passwordConfirm: DEMO_PASSWORD,
    });
    const studentCtx = await resolveAuthContext(
      t.db,
      accepted.session.rawToken
    );

    await saveStudentOnboardingProfile(t.db, studentCtx, {
      fullName: "Иван Иванов",
      telegram: "@ivan",
      parentName: "Мария Иванова",
      parentContacts: "@mama",
      grade: "10",
      learningGoal: "ЕГЭ",
      notes: "ок",
    });

    const beforeSlots = await buildBootstrap(t.db, director);
    expect(beforeSlots.students.some((s) => s.id === invite.studentId)).toBe(
      true
    );

    const done = await saveStudentOnboardingAvailability(t.db, studentCtx, [
      { weekday: 1, hourStart: 10 },
      { weekday: 2, hourStart: 11 },
      { weekday: 3, hourStart: 12 },
    ]);
    expect(done.onboardingStatus).toBe("complete");
    expect(done.availabilitySlots).toHaveLength(3);

    const after = await buildBootstrap(t.db, director);
    const matches = after.students.filter((s) => s.id === invite.studentId);
    expect(matches).toHaveLength(1);
    expect(matches[0]?.availabilitySlots?.length).toBe(3);
  });

  it("5. resubmitting profile / reusing invite does not create duplicates", async () => {
    const t = await createTestDb();
    close = t.close;
    const director = await asDirector(t.db);
    const invite = await createStudentEnrollmentInvitation(t.db, director);
    const rawToken = invite.inviteUrl.split("/invite/")[1]!;

    const accepted = await acceptInvitation(t.db, {
      rawToken,
      email: "nodupe@example.com",
      password: DEMO_PASSWORD,
      passwordConfirm: DEMO_PASSWORD,
    });
    const studentCtx = await resolveAuthContext(
      t.db,
      accepted.session.rawToken
    );

    await saveStudentOnboardingProfile(t.db, studentCtx, {
      fullName: "Первый",
      telegram: "@one",
      parentName: "Родитель",
      parentContacts: "@p",
      grade: "8",
      learningGoal: "Цель",
    });
    await saveStudentOnboardingProfile(t.db, studentCtx, {
      fullName: "Второй Раз",
      telegram: "@two",
      parentName: "Родитель 2",
      parentContacts: "@p2",
      grade: "9",
      learningGoal: "Цель 2",
    });

    await expect(
      acceptInvitation(t.db, {
        rawToken,
        email: "other@example.com",
        password: DEMO_PASSWORD,
        passwordConfirm: DEMO_PASSWORD,
      })
    ).rejects.toThrow();

    const sameIdRows = await t.db
      .select()
      .from(students)
      .where(eq(students.id, invite.studentId));
    expect(sameIdRows).toHaveLength(1);
    expect(sameIdRows[0]?.fullName).toBe("Второй Раз");

    const boot = await buildBootstrap(t.db, director);
    expect(boot.students.filter((s) => s.id === invite.studentId)).toHaveLength(
      1
    );

    const [invRow] = await t.db
      .select()
      .from(accountInvitations)
      .where(
        and(
          eq(accountInvitations.studentId, invite.studentId),
          eq(accountInvitations.organizationId, director.organizationId)
        )
      )
      .limit(1);
    expect(invRow?.usedAt).toBeTruthy();
  });

  it("lets press create invites visible to director and vice versa", async () => {
    const t = await createTestDb();
    close = t.close;
    const director = await asDirector(t.db);
    const press = await asPress(t.db);

    const fromPress = await createStudentEnrollmentInvitation(t.db, press);
    const fromDirector = await createStudentEnrollmentInvitation(t.db, director);

    const listedByPress = await listStudentEnrollmentInvitations(t.db, press);
    const listedByDirector = await listStudentEnrollmentInvitations(
      t.db,
      director
    );

    expect(
      listedByPress.invitations.some((r) => r.studentId === fromDirector.studentId)
    ).toBe(true);
    expect(
      listedByDirector.invitations.some((r) => r.studentId === fromPress.studentId)
    ).toBe(true);
  });

  it("forbids teacher from creating enrollment invitations", async () => {
    const t = await createTestDb();
    close = t.close;
    const { session } = await loginWithPassword(t.db, {
      email: "anna@example.com",
      password: DEMO_PASSWORD,
    });
    const teacher = await resolveAuthContext(t.db, session.rawToken);
    await expect(
      createStudentEnrollmentInvitation(t.db, teacher)
    ).rejects.toMatchObject({ code: "forbidden" });
  });

  it("hides incomplete students from teacher bootstrap until questionnaire", async () => {
    const t = await createTestDb();
    close = t.close;
    const director = await asDirector(t.db);
    const invite = await createStudentEnrollmentInvitation(t.db, director);

    await t.db
      .update(students)
      .set({
        primaryTeacherId: "t1",
        onboardingStatus: "profile_pending",
        fullName: "Незавершённый",
      })
      .where(eq(students.id, invite.studentId));

    const { session } = await loginWithPassword(t.db, {
      email: "anna@example.com",
      password: DEMO_PASSWORD,
    });
    const teacher = await resolveAuthContext(t.db, session.rawToken);
    const boot = await buildBootstrap(t.db, teacher);
    expect(boot.students.some((s) => s.id === invite.studentId)).toBe(false);

    await expect(
      getStudentAvailabilityForViewer(t.db, teacher, invite.studentId)
    ).rejects.toThrow();

    await t.db
      .update(students)
      .set({ onboardingStatus: "complete", fullName: "Готовый" })
      .where(eq(students.id, invite.studentId));

    const bootAfter = await buildBootstrap(t.db, teacher);
    expect(bootAfter.students.some((s) => s.id === invite.studentId)).toBe(
      true
    );

    await updateStudentAvailabilityByStaff(t.db, director, invite.studentId, [
      { weekday: 5, hourStart: 18 },
    ]);
    const view = await getStudentAvailabilityForViewer(
      t.db,
      teacher,
      invite.studentId
    );
    expect(view.availabilitySlots).toEqual([{ weekday: 5, hourStart: 18 }]);
  });

  it("legacy availability_pending after questionnaire is visible in directory", async () => {
    const t = await createTestDb();
    close = t.close;
    const director = await asDirector(t.db);
    const invite = await createStudentEnrollmentInvitation(t.db, director);

    await t.db
      .update(students)
      .set({
        onboardingStatus: "availability_pending",
        fullName: "Legacy Анкета",
        telegram: "@legacy",
        parentName: "Родитель",
        parentContacts: "@p",
        grade: "10",
        learningGoal: "Цель",
      })
      .where(eq(students.id, invite.studentId));

    const boot = await buildBootstrap(t.db, director);
    expect(boot.students.some((s) => s.id === invite.studentId)).toBe(true);
  });
});
