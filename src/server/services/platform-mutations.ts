import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";

import { parseAppInstant } from "@/lib/app-time";
import { dateKeyLocal } from "@/lib/calendar-month";
import { matchSystemSubject } from "@/lib/folders/system-kb-structure";
import { newId } from "@/lib/format";
import {
  isFinalAttendanceStatus,
  lessonHasOccurred,
} from "@/lib/kafedra-today";
import { LESSON_MARK_CONTENT_ERROR } from "@/lib/lesson-mark-requirements";
import {
  findStudentScheduleConflict,
  uniqueStudentIds,
} from "@/lib/schedule";
import {
  SLOT_STUDENT_LIMIT_ERROR,
  wouldExceedSlotStudentLimit,
} from "@/lib/teacher-slot";
import { normalizeGrade } from "@/lib/student-contacts";
import { restoredTestStatus } from "@/lib/tests/archive";
import { normalizeOptionalDescription } from "@/lib/tests/optional-description";
import { computeMaxScore, questionHasBody } from "@/lib/tests/helpers";
import type {
  AttendanceStatus,
  Homework,
  Lesson,
  LessonTopicLink,
  LibraryScope,
  Student,
  StudentArchiveReason,
  Teacher,
  TestQuestion,
  Topic,
  TopicSection,
} from "@/lib/types";
import {
  canManageSchoolKnowledgeBase,
  isOrgKnowledgeStaff,
} from "@/lib/auth/school-knowledge";
import { assertMemoryRateLimit } from "@/server/auth/rate-limit";
import type { AuthContext } from "@/server/authz/context";
import {
  assertDirectorSeesTeacher,
  requireRoles,
  requireStudentProfile,
  requireTeacherProfile,
} from "@/server/authz/require";
import { splitQuestions } from "@/server/db/question-split";
import { revokeAllUserSessions } from "@/server/auth/session";
import {
  attendances,
  learningDirections,
  lessonStudents,
  lessonTopics,
  lessons,
  materialFolders,
  memberships,
  students,
  tariffs,
  teachers,
  testAnswerKeys,
  testAssignments,
  tests,
  topicSections,
  topics,
  users,
} from "@/server/db/schema";
import {
  applyAttendanceBalance,
  attendanceDebitsLesson,
  recordScheduleException,
  reverseLessonDebits,
} from "@/server/services/lesson-balance";
import {
  attendanceEventTitle,
  recordChatSystemEventSafe,
} from "@/server/services/chat-events";
import type { AppDb } from "@/server/db/types";
import {
  ApiError,
  badRequest,
  conflict,
  forbidden,
  notFound,
  validationError,
} from "@/server/errors";
import {
  settleLessonPayroll,
  settleTeacherSlotPayroll,
} from "@/server/services/teacher-payroll-service";
import {
  reviewAssignment,
  saveDraft,
  submitAssignment,
} from "@/server/services/assignments-service";
import type { StudentAnswer } from "@/lib/types";

function num(n?: number | null) {
  return n == null ? null : String(n);
}

async function loadLessonsAsDomain(db: AppDb, orgId: string): Promise<Lesson[]> {
  const rows = await db.select().from(lessons).where(eq(lessons.organizationId, orgId));
  const ids = rows.map((r) => r.id);
  const ls =
    ids.length > 0
      ? await db.select().from(lessonStudents).where(inArray(lessonStudents.lessonId, ids))
      : [];
  const map = new Map<string, string[]>();
  for (const x of ls) {
    const arr = map.get(x.lessonId) ?? [];
    arr.push(x.studentId);
    map.set(x.lessonId, arr);
  }
  const topicMap = await loadLessonTopicsMap(db, ids);
  return rows.map((l) => ({
    id: l.id,
    teacherId: l.teacherId,
    studentIds: map.get(l.id) ?? [],
    subject: l.subject ?? undefined,
    startsAt: l.startsAt.toISOString(),
    endsAt: l.endsAt.toISOString(),
    status: l.status as Lesson["status"],
    topicId: l.topicId ?? undefined,
    lessonTopics: topicMap.get(l.id) ?? [],
  }));
}

export async function loadLessonTopicsMap(
  db: AppDb,
  lessonIds: string[]
): Promise<Map<string, LessonTopicLink[]>> {
  const map = new Map<string, LessonTopicLink[]>();
  if (lessonIds.length === 0) return map;
  const rows = await db
    .select()
    .from(lessonTopics)
    .where(inArray(lessonTopics.lessonId, lessonIds));
  for (const r of rows) {
    const list = map.get(r.lessonId) ?? [];
    list.push({
      id: r.id,
      topicId: r.topicId,
      title: r.title,
      sortOrder: r.sortOrder,
    });
    map.set(r.lessonId, list);
  }
  for (const list of map.values()) {
    list.sort((a, b) => a.sortOrder - b.sortOrder);
  }
  return map;
}

async function writeLessonTopics(
  db: AppDb,
  organizationId: string,
  lessonId: string,
  items: { topicId?: string | null; title: string }[]
): Promise<{ saved: LessonTopicLink[]; changed: boolean }> {
  const previous = await db
    .select({ title: lessonTopics.title, topicId: lessonTopics.topicId })
    .from(lessonTopics)
    .where(eq(lessonTopics.lessonId, lessonId));
  const prevKey = previous
    .map((item) => `${item.topicId ?? ""}:${item.title}`)
    .join("|");
  const cleaned = items
    .map((item) => ({
      topicId: item.topicId?.trim() || null,
      title: item.title.trim(),
    }))
    .filter((item) => item.title.length > 0)
    .slice(0, 20);
  await db.delete(lessonTopics).where(eq(lessonTopics.lessonId, lessonId));
  const saved: LessonTopicLink[] = [];
  for (let i = 0; i < cleaned.length; i++) {
    const row = {
      id: newId("lt"),
      organizationId,
      lessonId,
      topicId: cleaned[i]!.topicId,
      title: cleaned[i]!.title,
      sortOrder: i,
    };
    await db.insert(lessonTopics).values(row);
    saved.push({
      id: row.id,
      topicId: row.topicId,
      title: row.title,
      sortOrder: i,
    });
  }
  const firstCatalog = saved.find((t) => t.topicId)?.topicId ?? null;
  const firstTitle = saved[0]?.title ?? null;
  // Не затираем системный предмет (Физика/Математика) свободным названием темы —
  // иначе клиентский классовый фильтр каталога ДЗ обнуляется после сохранения темы.
  const [existingLesson] = await db
    .select({ subject: lessons.subject })
    .from(lessons)
    .where(eq(lessons.id, lessonId))
    .limit(1);
  const nextSubject =
    firstTitle == null
      ? existingLesson?.subject ?? null
      : matchSystemSubject(firstTitle)
        ? firstTitle
        : matchSystemSubject(existingLesson?.subject)
          ? existingLesson!.subject
          : firstTitle;
  await db
    .update(lessons)
    .set({
      topicId: firstCatalog,
      subject: nextSubject,
      updatedAt: new Date(),
    })
    .where(eq(lessons.id, lessonId));
  const nextKey = saved
    .map((item) => `${item.topicId ?? ""}:${item.title}`)
    .join("|");
  return { saved, changed: prevKey !== nextKey };
}

function topicUsableForLesson(
  topic:
    | {
        organizationId: string;
        teacherId: string | null;
        libraryScope: string;
      }
    | null
    | undefined,
  organizationId: string,
  lessonTeacherId: string
): boolean {
  if (!topic || topic.organizationId !== organizationId) return false;
  if (topic.libraryScope === "school") return true;
  return topic.teacherId === lessonTeacherId;
}

async function resolveLessonTopicItems(
  db: AppDb,
  organizationId: string,
  teacherId: string,
  items: { topicId?: string | null; title?: string | null }[]
): Promise<{ topicId: string | null; title: string }[]> {
  const out: { topicId: string | null; title: string }[] = [];
  for (const item of items) {
    const requestedId = item.topicId?.trim() || "";
    const title = (item.title ?? "").trim();
    if (requestedId) {
      const [topic] = await db
        .select()
        .from(topics)
        .where(eq(topics.id, requestedId))
        .limit(1);
      if (!topicUsableForLesson(topic, organizationId, teacherId)) {
        throw badRequest("Тема не принадлежит этому преподавателю");
      }
      out.push({ topicId: topic!.id, title: topic!.title });
    } else if (title) {
      const [match] = await db
        .select()
        .from(topics)
        .where(
          and(
            eq(topics.organizationId, organizationId),
            eq(topics.status, "active"),
            sql`lower(${topics.title}) = ${title.toLowerCase()}`,
            or(
              eq(topics.teacherId, teacherId),
              eq(topics.libraryScope, "school")
            )
          )
        )
        .limit(1);
      if (match) {
        out.push({ topicId: match.id, title: match.title });
      } else {
        out.push({ topicId: null, title });
      }
    }
  }
  return out;
}

export async function upsertTeacher(
  db: AppDb,
  ctx: AuthContext,
  teacher: Omit<Teacher, "id"> & { id?: string }
) {
  // Преподаватель может править только свой профиль (без ставок и adminNotes)
  if (ctx.role === "teacher") {
    const tid = await requireTeacherProfile(ctx);
    if (teacher.id && teacher.id !== tid) throw forbidden();
    const [existing] = await db
      .select()
      .from(teachers)
      .where(eq(teachers.id, tid))
      .limit(1);
    if (!existing || existing.organizationId !== ctx.organizationId) {
      throw notFound();
    }
    const fullName = teacher.fullName.trim();
    if (!fullName) throw badRequest("Укажите ФИО");
    await db
      .update(teachers)
      .set({
        fullName,
        avatarInitials: teacher.avatarInitials ?? existing.avatarInitials,
        bio: teacher.bio !== undefined ? teacher.bio || null : existing.bio,
        subjects: teacher.subjects ?? existing.subjects,
        specializations:
          teacher.specializations !== undefined
            ? teacher.specializations
            : existing.specializations,
        phone: teacher.phone ?? null,
        email: teacher.email ?? existing.email,
        defaultDurationMin:
          teacher.defaultDurationMin ?? existing.defaultDurationMin,
        workDays: teacher.workDays ?? existing.workDays,
        workIntervals: teacher.workIntervals ?? existing.workIntervals,
        updatedAt: new Date(),
      })
      .where(eq(teachers.id, tid));
    if (existing.userId) {
      await db
        .update(users)
        .set({
          fullName,
          phone: teacher.phone ?? null,
          updatedAt: new Date(),
        })
        .where(eq(users.id, existing.userId));
    }
    return { id: tid };
  }

  requireRoles(ctx, ["director"]);
  const id = teacher.id ?? newId("t");
  const existing = await db.select().from(teachers).where(eq(teachers.id, id)).limit(1);
  const values = {
    id,
    organizationId: ctx.organizationId,
    fullName: teacher.fullName,
    avatarInitials: teacher.avatarInitials ?? null,
    bio: teacher.bio ?? null,
    subjects: teacher.subjects ?? [],
    specializations: teacher.specializations ?? null,
    phone: teacher.phone ?? null,
    email: teacher.email ?? null,
    startedAt: teacher.startedAt ? new Date(teacher.startedAt) : null,
    status: teacher.status,
    lessonPrice: num(teacher.lessonPrice),
    teacherPay: num(teacher.teacherPay),
    defaultDurationMin: teacher.defaultDurationMin ?? null,
    workDays: teacher.workDays ?? null,
    workIntervals: teacher.workIntervals ?? null,
    adminNotes: teacher.adminNotes ?? null,
    updatedAt: new Date(),
  };
  if (existing[0]) {
    if (existing[0].organizationId !== ctx.organizationId) throw forbidden();
    await db.update(teachers).set(values).where(eq(teachers.id, id));
    if (existing[0].userId) {
      await db
        .update(users)
        .set({
          fullName: teacher.fullName,
          phone: teacher.phone ?? null,
          updatedAt: new Date(),
        })
        .where(eq(users.id, existing[0].userId));
    }
  } else {
    await db.insert(teachers).values({ ...values, createdAt: new Date() });
  }
  return { id };
}

export async function deleteTeacher(db: AppDb, ctx: AuthContext, id: string) {
  requireRoles(ctx, ["director"]);
  const [row] = await db.select().from(teachers).where(eq(teachers.id, id)).limit(1);
  if (!row || row.organizationId !== ctx.organizationId) throw notFound();
  await db
    .update(students)
    .set({ primaryTeacherId: null, updatedAt: new Date() })
    .where(
      and(
        eq(students.organizationId, ctx.organizationId),
        eq(students.primaryTeacherId, id)
      )
    );
  await db.delete(teachers).where(eq(teachers.id, id));
  // Drop org membership + sessions so a leftover login cannot bootstrap org-wide data
  // after teacherId becomes null (see buildBootstrap teacher filter).
  if (row.userId) {
    await db
      .delete(memberships)
      .where(
        and(
          eq(memberships.userId, row.userId),
          eq(memberships.organizationId, ctx.organizationId)
        )
      );
    await revokeAllUserSessions(db, row.userId);
  }
  return { ok: true };
}

export async function upsertStudent(
  db: AppDb,
  ctx: AuthContext,
  student: Omit<Student, "id"> & { id?: string }
) {
  const grade = normalizeGrade(student.grade);
  const telegram =
    student.telegram != null ? student.telegram.trim() || null : null;
  const phone = student.phone != null ? student.phone.trim() || null : null;

  // Ученик — только личные контакты; имя/класс/преподавателя/заметки не меняет
  if (ctx.role === "student") {
    const sid = await requireStudentProfile(ctx);
    if (student.id && student.id !== sid) throw forbidden();
    const [existing] = await db
      .select()
      .from(students)
      .where(eq(students.id, sid))
      .limit(1);
    if (!existing || existing.organizationId !== ctx.organizationId) {
      throw notFound();
    }
    await db
      .update(students)
      .set({
        telegram:
          student.telegram !== undefined ? telegram : existing.telegram,
        phone: student.phone !== undefined ? phone : existing.phone,
        updatedAt: new Date(),
      })
      .where(eq(students.id, sid));
    return { id: sid };
  }

  requireRoles(ctx, ["director", "teacher", "press"]);
  const id = student.id ?? newId("s");
  if (ctx.role === "teacher") {
    const tid = await requireTeacherProfile(ctx);
    if (student.teacherId && student.teacherId !== tid) throw forbidden();
    student = { ...student, teacherId: tid };
  }
  const existing = await db.select().from(students).where(eq(students.id, id)).limit(1);
  const parentContacts =
    student.parentContacts != null
      ? student.parentContacts.trim() || null
      : null;
  const parentName =
    student.parentName != null ? student.parentName.trim() || null : null;
  const learningGoal =
    student.learningGoal != null ? student.learningGoal.trim() || null : null;

  // Назначение тарифа — только дирекция и пресса.
  let assignedTariffId: string | null | undefined = undefined;
  if (student.assignedTariffId !== undefined) {
    if (ctx.role === "teacher") {
      throw forbidden("Назначать тариф может только дирекция или пресса");
    }
    if (ctx.role !== "director" && ctx.role !== "press") {
      throw forbidden();
    }
    const raw =
      student.assignedTariffId == null
        ? ""
        : String(student.assignedTariffId).trim();
    if (!raw) {
      assignedTariffId = null;
    } else {
      const [tariff] = await db
        .select({
          id: tariffs.id,
          status: tariffs.status,
        })
        .from(tariffs)
        .where(
          and(
            eq(tariffs.id, raw),
            eq(tariffs.organizationId, ctx.organizationId)
          )
        )
        .limit(1);
      if (!tariff) throw badRequest("Тариф не найден");
      if (tariff.status !== "active") {
        throw badRequest("Можно назначить только активный тариф");
      }
      assignedTariffId = tariff.id;
    }
  }

  const values = {
    id,
    organizationId: ctx.organizationId,
    fullName: student.fullName,
    grade,
    contacts: student.contacts ?? null,
    telegram,
    phone,
    parentName,
    parentContacts,
    learningGoal,
    status: student.status === "archived" ? "active" : student.status,
    primaryTeacherId: student.teacherId || null,
    notes: student.notes ?? null,
    updatedAt: new Date(),
  };
  if (existing[0]) {
    if (existing[0].organizationId !== ctx.organizationId) throw forbidden();
    if (existing[0].status === "archived") {
      throw badRequest("Ученик в архиве. Сначала верните его в работу.");
    }
    if (
      ctx.role === "teacher" &&
      existing[0].primaryTeacherId !== ctx.teacherId
    ) {
      throw forbidden();
    }
    // Не затираем анкетные поля, если клиент их не прислал (старые формы).
    await db
      .update(students)
      .set({
        ...values,
        parentName:
          student.parentName !== undefined
            ? parentName
            : existing[0].parentName,
        learningGoal:
          student.learningGoal !== undefined
            ? learningGoal
            : existing[0].learningGoal,
        parentContacts:
          student.parentContacts !== undefined
            ? parentContacts
            : existing[0].parentContacts,
        assignedTariffId:
          assignedTariffId !== undefined
            ? assignedTariffId
            : existing[0].assignedTariffId,
      })
      .where(eq(students.id, id));
    if (
      existing[0].userId &&
      (ctx.role === "director" || ctx.role === "press")
    ) {
      await db
        .update(users)
        .set({ fullName: student.fullName, updatedAt: new Date() })
        .where(eq(users.id, existing[0].userId));
    }
  } else {
    await db.insert(students).values({
      ...values,
      assignedTariffId: assignedTariffId ?? null,
      onboardingStatus: "complete",
      createdAt: new Date(),
    });
  }
  return { id };
}

const ARCHIVE_REASONS = new Set<StudentArchiveReason>([
  "trial_not_continued",
  "stopped",
  "other",
]);

export async function archiveStudent(
  db: AppDb,
  ctx: AuthContext,
  input: {
    id: string;
    reason: StudentArchiveReason;
    comment?: string | null;
  }
) {
  requireRoles(ctx, ["director"]);
  if (!ARCHIVE_REASONS.has(input.reason)) {
    throw badRequest("Укажите причину архивации");
  }
  const comment = input.comment?.trim() || null;
  if (input.reason === "other" && comment && comment.length > 500) {
    throw badRequest("Комментарий слишком длинный");
  }
  const [row] = await db.select().from(students).where(eq(students.id, input.id)).limit(1);
  if (!row || row.organizationId !== ctx.organizationId) throw notFound();
  if (row.status === "archived") return { ok: true, alreadyArchived: true };

  const now = new Date();
  await db
    .update(students)
    .set({
      status: "archived",
      previousTeacherId: row.primaryTeacherId ?? row.previousTeacherId,
      primaryTeacherId: null,
      archivedAt: now,
      archivedReason: input.reason,
      archivedComment: comment,
      archivedByUserId: ctx.userId,
      updatedAt: now,
    })
    .where(eq(students.id, input.id));
  return { ok: true, alreadyArchived: false };
}

export async function restoreStudent(db: AppDb, ctx: AuthContext, id: string) {
  requireRoles(ctx, ["director"]);
  const [row] = await db.select().from(students).where(eq(students.id, id)).limit(1);
  if (!row || row.organizationId !== ctx.organizationId) throw notFound();
  if (row.status !== "archived") return { ok: true, alreadyActive: true };

  await db
    .update(students)
    .set({
      status: "active",
      archivedAt: null,
      archivedReason: null,
      archivedComment: null,
      archivedByUserId: null,
      updatedAt: new Date(),
    })
    .where(eq(students.id, id));
  return { ok: true, alreadyActive: false };
}

export async function deleteStudent(
  db: AppDb,
  ctx: AuthContext,
  input: { id: string; confirmFullName: string }
) {
  const { permanentlyDeleteStudent } = await import(
    "@/server/services/student-permanent-delete"
  );
  return permanentlyDeleteStudent(db, ctx, input);
}

export async function upsertLesson(
  db: AppDb,
  ctx: AuthContext,
  lesson: Omit<Lesson, "id"> & { id?: string }
) {
  requireRoles(ctx, ["director", "teacher"]);
  const id = lesson.id ?? newId("l");
  if (ctx.role === "teacher") {
    const tid = await requireTeacherProfile(ctx);
    if (lesson.teacherId !== tid) throw forbidden();
  }
  const studentIds = uniqueStudentIds(lesson.studentIds);
  if (studentIds.length === 0) throw badRequest("Выберите ученика");
  if (studentIds.length > 1) {
    throw badRequest(
      "Занятие может быть только с одним учеником. Для параллельных уроков создайте отдельные записи."
    );
  }
  if (new Date(lesson.endsAt) <= new Date(lesson.startsAt)) {
    throw badRequest("Конец занятия должен быть позже начала");
  }

  const [existing] = await db.select().from(lessons).where(eq(lessons.id, id)).limit(1);
  // Новые занятия и добавление новых учеников — не для paused/archived.
  // Существующие занятия paused-ученика можно править (история/перенос).
  {
    const { assertStudentsAllowNewLessons } = await import(
      "@/server/services/learning-access"
    );
    if (!existing) {
      if (lesson.status !== "cancelled") {
        await assertStudentsAllowNewLessons(
          db,
          ctx.organizationId,
          studentIds
        );
      }
    } else if (lesson.status !== "cancelled") {
      const prevLinks = await db
        .select({ studentId: lessonStudents.studentId })
        .from(lessonStudents)
        .where(eq(lessonStudents.lessonId, id));
      const prev = new Set(prevLinks.map((l) => l.studentId));
      const added = studentIds.filter((sid) => !prev.has(sid));
      if (added.length > 0) {
        await assertStudentsAllowNewLessons(db, ctx.organizationId, added);
      }
    }
  }
  // Новое planned-занятие нельзя ставить в прошлое
  if (
    !existing &&
    lesson.status === "planned" &&
    new Date(lesson.startsAt).getTime() <= Date.now()
  ) {
    throw badRequest(
      "Нельзя создать занятие в прошлом. Выберите будущее время или регулярное расписание."
    );
  }

  const existingLessons = await loadLessonsAsDomain(db, ctx.organizationId);
  const draft: Lesson = { ...lesson, id, studentIds };
  const conflictLesson = findStudentScheduleConflict(existingLessons, draft);
  if (conflictLesson) {
    throw conflict("Конфликт расписания у ученика");
  }
  if (
    lesson.status !== "cancelled" &&
    wouldExceedSlotStudentLimit(existingLessons, {
      teacherId: lesson.teacherId,
      startsAt: lesson.startsAt,
      studentIds,
      excludeLessonId: existing?.id,
    })
  ) {
    throw badRequest(SLOT_STUDENT_LIMIT_ERROR);
  }

  const values: {
    id: string;
    organizationId: string;
    teacherId: string;
    topicId: string | null;
    subject: string | null;
    directionId: string | null;
    startsAt: Date;
    endsAt: Date;
    status: Lesson["status"];
    scheduleOccurrenceKey?: string | null;
    updatedAt: Date;
  } = {
    id,
    organizationId: ctx.organizationId,
    teacherId: lesson.teacherId,
    topicId: lesson.topicId ?? null,
    subject: lesson.subject ?? null,
    directionId: lesson.directionId?.trim() || null,
    startsAt: new Date(lesson.startsAt),
    endsAt: new Date(lesson.endsAt),
    status: lesson.status,
    updatedAt: new Date(),
  };
  const previousSlot =
    existing &&
    (existing.teacherId !== lesson.teacherId ||
      existing.startsAt.getTime() !== new Date(lesson.startsAt).getTime())
      ? { teacherId: existing.teacherId, startsAt: existing.startsAt }
      : null;

  if (existing) {
    if (existing.organizationId !== ctx.organizationId) throw forbidden();
    if (existing.scheduleId && existing.scheduleOccurrenceKey) {
      const newKey = dateKeyLocal(new Date(lesson.startsAt));
      if (newKey !== existing.scheduleOccurrenceKey) {
        await recordScheduleException(db, {
          scheduleId: existing.scheduleId,
          occurrenceKey: existing.scheduleOccurrenceKey,
          reason: "moved",
          lessonId: existing.id,
        });
        values.scheduleOccurrenceKey = newKey;
      }
    }
    if (lesson.status === "cancelled" && existing.status !== "cancelled") {
      await reverseLessonDebits(db, ctx, id);
      if (existing.scheduleId && existing.scheduleOccurrenceKey) {
        await recordScheduleException(db, {
          scheduleId: existing.scheduleId,
          occurrenceKey: existing.scheduleOccurrenceKey,
          reason: "cancelled",
          lessonId: existing.id,
        });
      }
    }
    await db.update(lessons).set(values).where(eq(lessons.id, id));
    if (lesson.status === "cancelled" && existing.status !== "cancelled") {
      await emitLessonCancelled(db, existing);
    }
    await db.delete(lessonStudents).where(eq(lessonStudents.lessonId, id));
  } else {
    await db.insert(lessons).values({ ...values, createdAt: new Date() });
  }
  if (studentIds.length) {
    await db.insert(lessonStudents).values(
      studentIds.map((studentId) => ({ lessonId: id, studentId }))
    );
  }
  if (lesson.status === "cancelled") {
    await settleLessonPayroll(db, ctx, id);
  } else if (previousSlot) {
    // Перенос слота: закрыть/пересчитать старый ключ зарплаты и новый.
    await settleTeacherSlotPayroll(db, ctx, previousSlot);
    await settleLessonPayroll(db, ctx, id);
  }
  return { ok: true, id };
}

export async function createRecurringScheduleAction(
  db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  const { createLessonSchedule } = await import(
    "@/server/services/schedule-service"
  );
  const directionRaw = payload.directionId;
  const directionId =
    typeof directionRaw === "string" && directionRaw.trim()
      ? directionRaw.trim()
      : undefined;
  return createLessonSchedule(db, ctx, {
    teacherId: String(payload.teacherId),
    studentIds: (payload.studentIds as string[]) ?? [],
    weekdays: (payload.weekdays as number[]) ?? [],
    startTime: String(payload.startTime ?? ""),
    durationMin: Number(payload.durationMin ?? 60),
    subject: payload.subject as string | undefined,
    directionId,
    activeFrom: payload.activeFrom as string | undefined,
    activeUntil: payload.activeUntil as string | undefined,
  });
}

export async function deleteLesson(
  db: AppDb,
  ctx: AuthContext,
  id: string,
  scope: "this" | "thisAndFollowing" = "this"
) {
  requireRoles(ctx, ["director", "teacher"]);
  const [row] = await db.select().from(lessons).where(eq(lessons.id, id)).limit(1);
  if (!row || row.organizationId !== ctx.organizationId) throw notFound();
  if (ctx.role === "teacher" && row.teacherId !== ctx.teacherId) throw forbidden();

  if (
    scope === "thisAndFollowing" &&
    row.scheduleId &&
    row.scheduleOccurrenceKey
  ) {
    const { endRecurringScheduleFromOccurrence } = await import(
      "@/server/services/schedule-service"
    );
    await endRecurringScheduleFromOccurrence(db, ctx, {
      scheduleId: row.scheduleId,
      fromOccurrenceKey: row.scheduleOccurrenceKey,
    });
    return { ok: true, seriesEnded: true };
  }

  if (row.scheduleId && row.scheduleOccurrenceKey) {
    await recordScheduleException(db, {
      scheduleId: row.scheduleId,
      occurrenceKey: row.scheduleOccurrenceKey,
      reason: "deleted",
      lessonId: row.id,
    });
  }

  await reverseLessonDebits(db, ctx, id);

  const [att] = await db
    .select({ lessonId: attendances.lessonId })
    .from(attendances)
    .where(eq(attendances.lessonId, id))
    .limit(1);

  if (att || row.status === "done") {
    await db
      .update(lessons)
      .set({ status: "cancelled", updatedAt: new Date() })
      .where(eq(lessons.id, id));
    await emitLessonCancelled(db, row);
    await settleLessonPayroll(db, ctx, id);
    return { ok: true, cancelled: true };
  }

  await db.delete(lessons).where(eq(lessons.id, id));
  return { ok: true };
}

export async function updateLessonSeriesAction(
  db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  const { rescheduleRecurringFromOccurrence } = await import(
    "@/server/services/schedule-service"
  );
  return rescheduleRecurringFromOccurrence(db, ctx, {
    scheduleId: String(payload.scheduleId ?? ""),
    fromOccurrenceKey: String(payload.fromOccurrenceKey ?? ""),
    startTime: String(payload.startTime ?? ""),
    durationMin: Number(payload.durationMin ?? 60),
    weekdays: Array.isArray(payload.weekdays)
      ? (payload.weekdays as number[])
      : undefined,
    directionId:
      payload.directionId === undefined
        ? undefined
        : payload.directionId === null
          ? null
          : String(payload.directionId),
  });
}

export async function ensureSchedulesMaterializedAction(
  db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  // Пресса — только материализация для актуального просмотра, без прав на CRUD занятий.
  requireRoles(ctx, ["director", "teacher", "press"]);
  const { ensureOrgSchedulesMaterialized } = await import(
    "@/server/services/schedule-service"
  );
  const untilRaw = payload.until;
  const until =
    typeof untilRaw === "string" && untilRaw.trim()
      ? new Date(untilRaw)
      : undefined;
  const force = payload.force === true;
  const created = await ensureOrgSchedulesMaterialized(
    db,
    ctx.organizationId,
    new Date(),
    { force, until }
  );
  return { ok: true, created };
}

const MARKABLE_ATTENDANCE = new Set<AttendanceStatus>([
  "present",
  "absent_excused",
  "absent_unexcused",
]);

async function lessonHasSavedTopics(db: AppDb, lessonId: string) {
  const [row] = await db
    .select({ id: lessonTopics.id })
    .from(lessonTopics)
    .where(eq(lessonTopics.lessonId, lessonId))
    .limit(1);
  return Boolean(row);
}

async function assertOccurredLessonMarkContent(
  db: AppDb,
  lesson: { id: string; startsAt: Date },
  previous: AttendanceStatus | null,
  extras?: { hasTopics?: boolean }
) {
  if (isFinalAttendanceStatus(previous)) return;
  if (!lessonHasOccurred({ startsAt: lesson.startsAt.toISOString() })) return;
  const hasTopics =
    extras?.hasTopics || (await lessonHasSavedTopics(db, lesson.id));
  if (!hasTopics) {
    throw badRequest(LESSON_MARK_CONTENT_ERROR);
  }
}

async function writeAttendanceRow(
  db: AppDb,
  lessonId: string,
  studentId: string,
  status: AttendanceStatus
): Promise<{ previous: AttendanceStatus | null }> {
  const [existing] = await db
    .select()
    .from(attendances)
    .where(
      and(eq(attendances.lessonId, lessonId), eq(attendances.studentId, studentId))
    )
    .limit(1);
  await db
    .insert(attendances)
    .values({
      lessonId,
      studentId,
      status,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [attendances.lessonId, attendances.studentId],
      set: { status, updatedAt: new Date() },
    });
  return {
    previous: (existing?.status as AttendanceStatus | undefined) ?? null,
  };
}

async function maybeMarkLessonDone(db: AppDb, lessonId: string): Promise<boolean> {
  const [lesson] = await db
    .select()
    .from(lessons)
    .where(eq(lessons.id, lessonId))
    .limit(1);
  if (!lesson || lesson.status === "cancelled" || lesson.status === "done") {
    return false;
  }
  const participants = await db
    .select()
    .from(lessonStudents)
    .where(eq(lessonStudents.lessonId, lessonId));
  if (participants.length === 0) return false;
  const att = await db
    .select()
    .from(attendances)
    .where(eq(attendances.lessonId, lessonId));
  const finalByStudent = new Map(
    att
      .filter((a) => isFinalAttendanceStatus(a.status as AttendanceStatus))
      .map((a) => [a.studentId, a.status as AttendanceStatus])
  );
  if (!participants.every((p) => finalByStudent.has(p.studentId))) {
    return false;
  }
  await db
    .update(lessons)
    .set({ status: "done", updatedAt: new Date() })
    .where(eq(lessons.id, lessonId));
  return true;
}

async function emitLessonConducted(
  db: AppDb,
  lesson: { id: string; organizationId: string; teacherId: string }
) {
  const participants = await db
    .select({ studentId: lessonStudents.studentId })
    .from(lessonStudents)
    .where(eq(lessonStudents.lessonId, lesson.id));
  for (const p of participants) {
    await recordChatSystemEventSafe(db, {
      organizationId: lesson.organizationId,
      studentId: p.studentId,
      teacherId: lesson.teacherId,
      eventType: "lesson_conducted",
      eventKey: `lesson_conducted:${lesson.id}:${p.studentId}`,
      title: "Занятие проведено",
      lessonId: lesson.id,
    });
  }
}

async function emitLessonCancelled(
  db: AppDb,
  lesson: { id: string; organizationId: string; teacherId: string }
) {
  const participants = await db
    .select({ studentId: lessonStudents.studentId })
    .from(lessonStudents)
    .where(eq(lessonStudents.lessonId, lesson.id));
  for (const p of participants) {
    await recordChatSystemEventSafe(db, {
      organizationId: lesson.organizationId,
      studentId: p.studentId,
      teacherId: lesson.teacherId,
      eventType: "lesson_cancelled",
      eventKey: `lesson_cancelled:${lesson.id}:${p.studentId}`,
      title: "Занятие отменено преподавателем",
      lessonId: lesson.id,
    });
  }
}

async function emitAttendanceSaved(
  db: AppDb,
  lesson: { id: string; organizationId: string; teacherId: string },
  studentId: string,
  status: AttendanceStatus
) {
  await recordChatSystemEventSafe(db, {
    organizationId: lesson.organizationId,
    studentId,
    teacherId: lesson.teacherId,
    eventType: "attendance_saved",
    eventKey: `attendance:${lesson.id}:${studentId}:${status}`,
    title: attendanceEventTitle(status),
    lessonId: lesson.id,
    attendanceStatus: status,
  });
}

async function emitTopicSet(
  db: AppDb,
  lesson: { id: string; organizationId: string; teacherId: string },
  titles: string[]
) {
  if (titles.length === 0) return;
  const title = titles[0]!;
  const fingerprint = titles.join("|");
  const participants = await db
    .select({ studentId: lessonStudents.studentId })
    .from(lessonStudents)
    .where(eq(lessonStudents.lessonId, lesson.id));
  for (const p of participants) {
    await recordChatSystemEventSafe(db, {
      organizationId: lesson.organizationId,
      studentId: p.studentId,
      teacherId: lesson.teacherId,
      eventType: "topic_set",
      eventKey: `topic:${lesson.id}:${p.studentId}:${fingerprint}`,
      title: `Тема занятия: ${title}`,
      lessonId: lesson.id,
      topicTitle: title,
    });
  }
}

export async function completeLesson(
  db: AppDb,
  ctx: AuthContext,
  input: {
    lessonId: string;
    topicId?: string;
    topics?: { topicId?: string | null; title?: string | null }[];
    attendances?: { studentId: string; status: AttendanceStatus }[];
    homeworkAssign?: {
      homeworkId: string;
      studentIds: string[];
      dueAt?: string;
    };
    homeworkAssigns?: {
      homeworkId: string;
      studentIds: string[];
      dueAt?: string;
    }[];
  }
) {
  requireRoles(ctx, ["director", "teacher"]);
  const [lesson] = await db
    .select()
    .from(lessons)
    .where(eq(lessons.id, input.lessonId))
    .limit(1);
  if (!lesson || lesson.organizationId !== ctx.organizationId) throw notFound();
  if (ctx.role === "teacher" && lesson.teacherId !== ctx.teacherId) {
    throw forbidden();
  }
  if (lesson.status === "cancelled") {
    throw badRequest("Нельзя отметить посещаемость у отменённого занятия");
  }

  const topicId = input.topicId?.trim() || "";
  if (topicId) {
    const [topic] = await db
      .select()
      .from(topics)
      .where(eq(topics.id, topicId))
      .limit(1);
    if (!topicUsableForLesson(topic, ctx.organizationId, lesson.teacherId)) {
      throw badRequest("Тема не принадлежит этому преподавателю");
    }
  }

  const participants = await db
    .select()
    .from(lessonStudents)
    .where(eq(lessonStudents.lessonId, input.lessonId));
  const participantIds = participants.map((p) => p.studentId);
  if (participantIds.length === 0) throw badRequest("У занятия нет учеников");
  if (participantIds.length > 1) {
    throw badRequest(
      "Занятие связано с несколькими учениками. Обновите данные (разделение legacy-занятий) и повторите."
    );
  }
  const soleStudentId = participantIds[0]!;
  const participantSet = new Set(participantIds);
  const byStudent = new Map(
    (input.attendances ?? []).map((a) => [a.studentId, a.status])
  );
  for (const [sid, status] of byStudent) {
    if (!participantSet.has(sid)) {
      throw badRequest("Ученик не участвует в занятии");
    }
    if (!MARKABLE_ATTENDANCE.has(status)) {
      throw badRequest("Некорректный статус посещаемости");
    }
  }

  const homeworkAssigns =
    input.homeworkAssigns ??
    (input.homeworkAssign?.homeworkId ? [input.homeworkAssign] : []);
  const willWriteTopics = Boolean(
    input.topicId?.trim() ||
      (input.topics ?? []).some(
        (item) => Boolean(item.topicId?.trim()) || Boolean(item.title?.trim())
      )
  );

  for (const studentId of byStudent.keys()) {
    const [existing] = await db
      .select()
      .from(attendances)
      .where(
        and(
          eq(attendances.lessonId, input.lessonId),
          eq(attendances.studentId, studentId)
        )
      )
      .limit(1);
    await assertOccurredLessonMarkContent(
      db,
      lesson,
      (existing?.status as AttendanceStatus | undefined) ?? null,
      { hasTopics: willWriteTopics }
    );
  }

  if (input.topics) {
    const items = await resolveLessonTopicItems(
      db,
      ctx.organizationId,
      lesson.teacherId,
      input.topics
    );
    const written = await writeLessonTopics(
      db,
      ctx.organizationId,
      input.lessonId,
      items
    );
    if (written.changed) {
      await emitTopicSet(
        db,
        lesson,
        written.saved.map((item) => item.title)
      );
    }
  } else if (topicId) {
    const [topic] = await db
      .select()
      .from(topics)
      .where(eq(topics.id, topicId))
      .limit(1);
    const written = await writeLessonTopics(
      db,
      ctx.organizationId,
      input.lessonId,
      [{ topicId, title: topic?.title ?? "Тема" }]
    );
    if (written.changed) {
      await emitTopicSet(
        db,
        lesson,
        written.saved.map((item) => item.title)
      );
    }
  }

  // Сначала отметка: иначе ДЗ может сохраниться, а UI останется «Не отмечено».
  for (const [studentId, status] of byStudent) {
    if (attendanceDebitsLesson(status)) {
      await applyAttendanceBalance(db, ctx, {
        lessonId: input.lessonId,
        studentId,
        attendanceStatus: status,
        lessonCancelled: false,
      });
    }
    const { previous } = await writeAttendanceRow(
      db,
      input.lessonId,
      studentId,
      status
    );
    if (!attendanceDebitsLesson(status)) {
      await applyAttendanceBalance(db, ctx, {
        lessonId: input.lessonId,
        studentId,
        attendanceStatus: status,
        lessonCancelled: false,
      });
    }
    if (previous !== status) {
      await emitAttendanceSaved(db, lesson, studentId, status);
    }
  }
  const becameDone = await maybeMarkLessonDone(db, input.lessonId);
  if (becameDone) {
    await emitLessonConducted(db, lesson);
  }

  let assignedCount = 0;
  const { listMaterialFolders } = await import("@/server/services/folder-service");
  const {
    materialMatchesStudentClass,
    matchSystemSubjectFromDirection,
    asSystemGrade,
    resolveFolderClassPath,
  } = await import("@/lib/folders/system-kb-structure");
  let directionSlug: string | null = null;
  let directionName: string | null = null;
  if (lesson.directionId) {
    const [dir] = await db
      .select({
        slug: learningDirections.slug,
        name: learningDirections.name,
      })
      .from(learningDirections)
      .where(eq(learningDirections.id, lesson.directionId))
      .limit(1);
    directionSlug = dir?.slug ?? null;
    directionName = dir?.name ?? null;
  }
  const subjectKey = matchSystemSubjectFromDirection({
    directionSlug,
    directionName,
    lessonSubject: lesson.subject,
  });
  const schoolFolders = await listMaterialFolders(db, ctx, {
    ownerScope: "school",
    teacherId: null,
  }).catch(() => []);
  const teacherFolders = await listMaterialFolders(db, ctx, {
    ownerScope: "teacher",
    teacherId: lesson.teacherId,
  }).catch(() => []);
  const foldersForFilter = [...schoolFolders, ...teacherFolders];

  for (const assign of homeworkAssigns) {
    if (!assign.homeworkId) continue;
    const requested = assign.studentIds.filter((id) => id === soleStudentId);
    const studentIds = requested.length ? requested : [soleStudentId];
    const [hw] = await db
      .select({
        folderId: tests.folderId,
        title: tests.title,
      })
      .from(tests)
      .where(eq(tests.id, assign.homeworkId))
      .limit(1);
    if (!hw) {
      throw notFound("Тест для домашнего задания не найден");
    }
    // Классовый фильтр только для материалов в системном пути «предмет → класс».
    if (subjectKey) {
      const classPath = resolveFolderClassPath(foldersForFilter, hw.folderId);
      if (classPath) {
        const [st] = await db
          .select({ grade: students.grade })
          .from(students)
          .where(eq(students.id, soleStudentId))
          .limit(1);
        const grade = asSystemGrade(st?.grade);
        if (
          !grade ||
          !materialMatchesStudentClass(
            foldersForFilter,
            hw.folderId,
            subjectKey,
            grade
          )
        ) {
          throw badRequest(
            `Тест «${hw.title}» нельзя назначить: не подходит классу или предмету ученика`
          );
        }
      }
    }
    const result = await assignHomework(db, ctx, {
      homeworkId: assign.homeworkId,
      topicId: topicId || undefined,
      teacherId: lesson.teacherId,
      studentIds,
      lessonId: input.lessonId,
      dueAt: assign.dueAt,
      requireCreated: true,
    });
    if ((result.ensured ?? 0) < studentIds.length) {
      throw badRequest(
        `Домашнее задание не назначено полностью (${result.ensured ?? 0} из ${studentIds.length})`
      );
    }
    assignedCount += result.created;
  }

  await settleLessonPayroll(db, ctx, input.lessonId);
  return { ok: true, assignedCount };
}

export async function resetLessonConductAction(
  db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  const { resetLessonConduct } = await import(
    "@/server/services/lesson-conduct-reset"
  );
  return resetLessonConduct(db, ctx, String(payload.lessonId ?? ""));
}

export async function setAttendance(
  db: AppDb,
  ctx: AuthContext,
  lessonId: string,
  studentId: string,
  status: AttendanceStatus
) {
  requireRoles(ctx, ["director", "teacher"]);
  if (!MARKABLE_ATTENDANCE.has(status)) {
    throw badRequest("Некорректный статус посещаемости");
  }
  const [lesson] = await db.select().from(lessons).where(eq(lessons.id, lessonId)).limit(1);
  if (!lesson || lesson.organizationId !== ctx.organizationId) throw notFound();
  if (ctx.role === "teacher" && lesson.teacherId !== ctx.teacherId) throw forbidden();
  if (lesson.status === "cancelled") {
    throw badRequest("Нельзя отметить посещаемость у отменённого занятия");
  }

  const [participant] = await db
    .select()
    .from(lessonStudents)
    .where(
      and(
        eq(lessonStudents.lessonId, lessonId),
        eq(lessonStudents.studentId, studentId)
      )
    )
    .limit(1);
  if (!participant) throw badRequest("Ученик не участвует в занятии");

  const [existing] = await db
    .select()
    .from(attendances)
    .where(
      and(eq(attendances.lessonId, lessonId), eq(attendances.studentId, studentId))
    )
    .limit(1);
  await assertOccurredLessonMarkContent(
    db,
    lesson,
    (existing?.status as AttendanceStatus | undefined) ?? null
  );

  const debiting = attendanceDebitsLesson(status);
  // Сериализуем списание и запись статуса для пары урок+ученик,
  // чтобы параллельные разные статусы не расходились с журналом.
  const lockKey = `attendance:${lessonId}:${studentId}`;
  const { previous, balance } = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${lockKey}))`);
    const txDb = tx as unknown as AppDb;
    if (debiting) {
      const nextBalance = await applyAttendanceBalance(txDb, ctx, {
        lessonId,
        studentId,
        attendanceStatus: status,
        lessonCancelled: false,
      });
      const written = await writeAttendanceRow(
        txDb,
        lessonId,
        studentId,
        status
      );
      return { previous: written.previous, balance: nextBalance };
    }
    const written = await writeAttendanceRow(
      txDb,
      lessonId,
      studentId,
      status
    );
    const nextBalance = await applyAttendanceBalance(txDb, ctx, {
      lessonId,
      studentId,
      attendanceStatus: status,
      lessonCancelled: false,
    });
    return { previous: written.previous, balance: nextBalance };
  });
  const becameDone = await maybeMarkLessonDone(db, lessonId);
  if (previous !== status) {
    await emitAttendanceSaved(db, lesson, studentId, status);
  }
  if (becameDone) {
    await emitLessonConducted(db, lesson);
  }
  await settleLessonPayroll(db, ctx, lessonId);
  return {
    ok: true,
    remaining: balance?.remaining ?? null,
    directionId: lesson.directionId ?? null,
    lessonStatus: becameDone ? ("done" as const) : lesson.status,
    used: null,
  };
}

export async function setLessonTopic(
  db: AppDb,
  ctx: AuthContext,
  input: {
    lessonId: string;
    topicId?: string | null;
    title?: string | null;
  }
) {
  requireRoles(ctx, ["director", "teacher"]);
  const [lesson] = await db
    .select()
    .from(lessons)
    .where(eq(lessons.id, input.lessonId))
    .limit(1);
  if (!lesson || lesson.organizationId !== ctx.organizationId) throw notFound();
  if (ctx.role === "teacher" && lesson.teacherId !== ctx.teacherId) {
    throw forbidden();
  }

  let topicId: string | null = null;
  let subject: string | null = lesson.subject;

  const requestedId = input.topicId?.trim() || "";
  const title = (input.title ?? "").trim();

  if (requestedId) {
    const [topic] = await db
      .select()
      .from(topics)
      .where(eq(topics.id, requestedId))
      .limit(1);
    if (!topicUsableForLesson(topic, ctx.organizationId, lesson.teacherId)) {
      throw badRequest("Тема не принадлежит этому преподавателю");
    }
    topicId = topic!.id;
    subject = topic!.title;
  } else if (title) {
    const [match] = await db
      .select()
      .from(topics)
      .where(
        and(
          eq(topics.organizationId, ctx.organizationId),
          eq(topics.status, "active"),
          sql`lower(${topics.title}) = ${title.toLowerCase()}`,
          or(
            eq(topics.teacherId, lesson.teacherId),
            eq(topics.libraryScope, "school")
          )
        )
      )
      .limit(1);
    if (match) {
      topicId = match.id;
      subject = match.title;
    } else {
      topicId = null;
      subject = title;
    }
  } else {
    topicId = null;
  }

  const written = await writeLessonTopics(
    db,
    ctx.organizationId,
    lesson.id,
    topicId || subject
      ? [{ topicId, title: subject || "Тема" }]
      : []
  );
  if (written.changed) {
    await emitTopicSet(
      db,
      lesson,
      written.saved.map((item) => item.title)
    );
  }
  return { ok: true, topicId, subject };
}

export async function setLessonTopics(
  db: AppDb,
  ctx: AuthContext,
  input: {
    lessonId: string;
    topics: { topicId?: string | null; title?: string | null }[];
  }
) {
  requireRoles(ctx, ["director", "teacher"]);
  const [lesson] = await db
    .select()
    .from(lessons)
    .where(eq(lessons.id, input.lessonId))
    .limit(1);
  if (!lesson || lesson.organizationId !== ctx.organizationId) throw notFound();
  if (ctx.role === "teacher" && lesson.teacherId !== ctx.teacherId) {
    throw forbidden();
  }
  const items = await resolveLessonTopicItems(
    db,
    ctx.organizationId,
    lesson.teacherId,
    input.topics
  );
  const written = await writeLessonTopics(
    db,
    ctx.organizationId,
    lesson.id,
    items
  );
  if (written.changed) {
    await emitTopicSet(
      db,
      lesson,
      written.saved.map((item) => item.title)
    );
  }
  return { ok: true, topics: written.saved };
}

async function resolveLibraryOwner(
  db: AppDb,
  ctx: AuthContext,
  input: { teacherId?: string | null; libraryScope?: LibraryScope },
  existing?: {
    organizationId: string;
    teacherId: string | null;
    libraryScope: string;
  } | null
): Promise<{ teacherId: string | null; libraryScope: LibraryScope }> {
  if (existing && existing.organizationId !== ctx.organizationId) throw forbidden();
  if (
    existing?.libraryScope === "school" &&
    !canManageSchoolKnowledgeBase(ctx.role)
  ) {
    throw forbidden();
  }
  const requested: LibraryScope =
    input.libraryScope === "school" ? "school" : "teacher";
  const scope: LibraryScope = existing
    ? (existing.libraryScope as LibraryScope)
    : requested;
  if (existing && requested !== scope) {
    throw badRequest("Нельзя сменить владельца материала");
  }
  if (scope === "school") {
    if (!canManageSchoolKnowledgeBase(ctx.role)) throw forbidden();
    return { teacherId: null, libraryScope: "school" };
  }
  if (ctx.role === "teacher") {
    const teacherId = await requireTeacherProfile(ctx);
    if ((input.teacherId ?? "") !== teacherId) throw forbidden();
    if (existing && existing.teacherId !== teacherId) throw forbidden();
    return { teacherId, libraryScope: "teacher" };
  }
  requireRoles(ctx, ["director", "assistant"]);
  const teacherId = existing?.teacherId ?? input.teacherId ?? "";
  if (!teacherId) throw badRequest("Укажите преподавателя");
  await assertDirectorSeesTeacher(db, ctx, teacherId);
  if (existing && existing.teacherId !== teacherId) throw forbidden();
  return { teacherId, libraryScope: "teacher" };
}

export async function upsertTopicSection(
  db: AppDb,
  ctx: AuthContext,
  section: Omit<TopicSection, "id" | "sortOrder"> & {
    id?: string;
    sortOrder?: number;
  }
) {
  // Dual-write: корневая папка в новой модели + зеркало topic_sections.
  const { upsertMaterialFolder } = await import("@/server/services/folder-service");
  const folder = await upsertMaterialFolder(db, ctx, {
    id: section.id,
    title: section.title,
    parentId: null,
    ownerScope: "teacher",
    teacherId: section.teacherId,
    sortOrder: section.sortOrder,
  });
  return { id: folder.id };
}

export async function deleteTopicSection(
  db: AppDb,
  ctx: AuthContext,
  id: string,
  moveTopicsTo: string | null
) {
  const { deleteMaterialFolder, moveMaterialToFolder } = await import(
    "@/server/services/folder-service"
  );
  if (moveTopicsTo) {
    const topicRows = await db
      .select({ id: topics.id })
      .from(topics)
      .where(or(eq(topics.sectionId, id), eq(topics.folderId, id)));
    for (const row of topicRows) {
      await moveMaterialToFolder(db, ctx, { kind: "topic", id: row.id }, moveTopicsTo);
    }
    const testRows = await db
      .select({ id: tests.id })
      .from(tests)
      .where(or(eq(tests.sectionId, id), eq(tests.folderId, id)));
    for (const row of testRows) {
      await moveMaterialToFolder(db, ctx, { kind: "test", id: row.id }, moveTopicsTo);
    }
  }
  try {
    await deleteMaterialFolder(db, ctx, id, "move_to_parent");
  } catch (err) {
    // Legacy: раздел ещё не в material_folders. Не глотаем forbidden/validation.
    if (!(err instanceof ApiError) || err.code !== "not_found") {
      throw err;
    }
    requireRoles(ctx, ["teacher", "director", "assistant"]);
    const [section] = await db
      .select()
      .from(topicSections)
      .where(eq(topicSections.id, id))
      .limit(1);
    if (!section || section.organizationId !== ctx.organizationId) throw notFound();
    if (ctx.role === "teacher" && section.teacherId !== ctx.teacherId) {
      throw forbidden();
    }
    await db
      .update(topics)
      .set({
        sectionId: moveTopicsTo,
        folderId: moveTopicsTo,
        updatedAt: new Date(),
      })
      .where(or(eq(topics.sectionId, id), eq(topics.folderId, id)));
    await db
      .update(tests)
      .set({
        sectionId: moveTopicsTo,
        folderId: moveTopicsTo,
        updatedAt: new Date(),
      })
      .where(or(eq(tests.sectionId, id), eq(tests.folderId, id)));
    await db.delete(topicSections).where(eq(topicSections.id, id));
  }
  return { ok: true };
}

export async function reorderTopicSections(
  db: AppDb,
  ctx: AuthContext,
  teacherId: string,
  orderedIds: string[]
) {
  requireRoles(ctx, ["teacher", "director", "assistant"]);
  if (ctx.role === "teacher" && teacherId !== ctx.teacherId) throw forbidden();
  for (let i = 0; i < orderedIds.length; i++) {
    await db
      .update(topicSections)
      .set({ sortOrder: i, updatedAt: new Date() })
      .where(
        and(
          eq(topicSections.id, orderedIds[i]!),
          eq(topicSections.teacherId, teacherId),
          eq(topicSections.organizationId, ctx.organizationId)
        )
      );
  }
  return { ok: true };
}

export async function upsertTopic(
  db: AppDb,
  ctx: AuthContext,
  topic: Omit<Topic, "id" | "sortOrder" | "sectionId" | "folderId"> & {
    id?: string;
    sectionId?: string | null;
    folderId?: string | null;
    sortOrder?: number;
  }
) {
  requireRoles(ctx, ["teacher", "director", "assistant"]);
  const title = topic.title.trim();
  if (!title) throw badRequest("Укажите название темы");
  const description = (topic.description ?? "").trim();
  if (!description) throw badRequest("Укажите описание темы");
  const subject = (topic.subject ?? "").trim() || "Предмет";
  const id = topic.id ?? newId("tp");
  const [existing] = await db.select().from(topics).where(eq(topics.id, id)).limit(1);
  const owner = await resolveLibraryOwner(db, ctx, topic, existing);
  let folderId =
    topic.folderId !== undefined
      ? topic.folderId
      : topic.sectionId !== undefined
        ? topic.sectionId
        : (existing?.folderId ?? existing?.sectionId ?? null);
  folderId = await assertMaterialFolderPlacement(db, ctx, {
    folderId,
    libraryScope: owner.libraryScope,
    teacherId: owner.teacherId,
    materialKind: "topic",
  });
  const { legacySectionIdForFolder } = await import(
    "@/server/services/folder-service"
  );
  const sectionId =
    owner.libraryScope === "school"
      ? null
      : await legacySectionIdForFolder(db, folderId);
  const siblings = await db
    .select()
    .from(topics)
    .where(
      and(
        eq(topics.organizationId, ctx.organizationId),
        owner.teacherId == null
          ? isNull(topics.teacherId)
          : eq(topics.teacherId, owner.teacherId),
        folderId == null
          ? sql`${topics.folderId} is null`
          : eq(topics.folderId, folderId)
      )
    );
  const sortOrder =
    topic.sortOrder ??
    (siblings.filter((s) => s.id !== id).length
      ? Math.max(...siblings.filter((s) => s.id !== id).map((s) => s.sortOrder)) + 1
      : 0);

  const values = {
    id,
    organizationId: ctx.organizationId,
    teacherId: owner.teacherId,
    libraryScope: owner.libraryScope,
    sectionId,
    folderId,
    title,
    subject,
    description,
    programNote:
      topic.programNote !== undefined
        ? topic.programNote ?? null
        : existing?.programNote ?? null,
    status: topic.status,
    sortOrder,
    updatedAt: new Date(),
  };
  if (existing) {
    if (existing.organizationId !== ctx.organizationId) throw forbidden();
    await db.update(topics).set(values).where(eq(topics.id, id));
  } else {
    await db.insert(topics).values({ ...values, createdAt: new Date() });
  }
  return { id };
}

export async function deleteTopic(db: AppDb, ctx: AuthContext, id: string) {
  requireRoles(ctx, ["teacher", "director", "assistant"]);
  const [row] = await db.select().from(topics).where(eq(topics.id, id)).limit(1);
  if (!row || row.organizationId !== ctx.organizationId) throw notFound();
  if (row.libraryScope === "school") {
    if (!canManageSchoolKnowledgeBase(ctx.role)) throw forbidden();
  } else if (ctx.role === "teacher" && row.teacherId !== ctx.teacherId) {
    throw forbidden();
  } else if (isOrgKnowledgeStaff(ctx.role) && row.teacherId) {
    await assertDirectorSeesTeacher(db, ctx, row.teacherId);
  }

  const linkedTests = await db
    .select({ id: tests.id })
    .from(tests)
    .where(eq(tests.topicId, id));
  const [assignmentOnTopic] = await db
    .select({ id: testAssignments.id })
    .from(testAssignments)
    .where(eq(testAssignments.topicId, id))
    .limit(1);
  const [lessonTopicLink] = await db
    .select({ id: lessonTopics.id })
    .from(lessonTopics)
    .where(eq(lessonTopics.topicId, id))
    .limit(1);
  const [lessonRef] = await db
    .select({ id: lessons.id })
    .from(lessons)
    .where(eq(lessons.topicId, id))
    .limit(1);

  // Связанные тесты / уроки / назначения нельзя удалять «заодно» —
  // архивируем тему (и связанные тесты), чтобы не ломать историю и FK.
  if (
    linkedTests.length > 0 ||
    assignmentOnTopic ||
    lessonTopicLink ||
    lessonRef
  ) {
    await db
      .update(topics)
      .set({ status: "archived", updatedAt: new Date() })
      .where(eq(topics.id, id));
    if (linkedTests.length > 0) {
      await db
        .update(tests)
        .set({ status: "archived", updatedAt: new Date() })
        .where(eq(tests.topicId, id));
    }
    return {
      ok: true as const,
      archived: true as const,
      relatedTestsArchived: linkedTests.length,
    };
  }

  await db.delete(topics).where(eq(topics.id, id));
  return {
    ok: true as const,
    archived: false as const,
    relatedTestsArchived: 0,
  };
}

export async function moveTopic(
  db: AppDb,
  ctx: AuthContext,
  topicId: string,
  sectionId: string | null,
  sortOrder?: number
) {
  const { moveMaterialToFolder } = await import("@/server/services/folder-service");
  await moveMaterialToFolder(
    db,
    ctx,
    { kind: "topic", id: topicId },
    sectionId
  );
  if (sortOrder != null) {
    await db
      .update(topics)
      .set({ sortOrder, updatedAt: new Date() })
      .where(eq(topics.id, topicId));
  }
  return { ok: true };
}

export async function reorderTopics(
  db: AppDb,
  ctx: AuthContext,
  teacherId: string,
  sectionId: string | null,
  orderedIds: string[]
) {
  requireRoles(ctx, ["teacher", "director", "assistant"]);
  if (ctx.role === "teacher" && teacherId !== ctx.teacherId) throw forbidden();
  for (let i = 0; i < orderedIds.length; i++) {
    await db
      .update(topics)
      .set({ sortOrder: i, updatedAt: new Date() })
      .where(
        and(
          eq(topics.id, orderedIds[i]!),
          eq(topics.teacherId, teacherId),
          eq(topics.organizationId, ctx.organizationId)
        )
      );
  }
  return { ok: true };
}

/**
 * Папка теста — единственное место в каталоге.
 * sectionId остаётся legacy-колонкой и не выбирает папку:
 * пустой раздел не затирает уже сохранённый folderId.
 * Школьная и преподавательская библиотеки используют один и тот же folderId.
 */
function resolveHomeworkFolderId(
  hw: { folderId?: string | null; sectionId?: string | null },
  existing: { folderId: string | null } | undefined,
  purpose: string
): string | null {
  if (purpose !== "homework") return existing?.folderId ?? null;
  if (hw.folderId !== undefined) return hw.folderId ?? null;
  if (hw.sectionId) return hw.sectionId;
  return existing?.folderId ?? null;
}

async function assertMaterialFolderPlacement(
  db: AppDb,
  ctx: AuthContext,
  args: {
    folderId: string | null;
    libraryScope: LibraryScope;
    teacherId: string | null;
    materialKind: "topic" | "test";
  }
): Promise<string | null> {
  const { folderId, libraryScope, teacherId, materialKind } = args;
  if (!folderId) return null;
  const [folder] = await db
    .select()
    .from(materialFolders)
    .where(eq(materialFolders.id, folderId))
    .limit(1);
  if (!folder || folder.organizationId !== ctx.organizationId) {
    throw badRequest("Папка не найдена");
  }
  if (libraryScope === "school") {
    if (folder.ownerScope !== "school") {
      throw badRequest("Папка не найдена");
    }
  } else if (
    folder.ownerScope !== "teacher" ||
    folder.teacherId !== teacherId
  ) {
    throw badRequest("Папка не найдена");
  }
  const { folderAcceptsMaterialKind, normalizeFolderContentKind } =
    await import("@/lib/folders/material-folders");
  if (
    !folderAcceptsMaterialKind(
      normalizeFolderContentKind(folder.contentKind),
      materialKind
    )
  ) {
    throw badRequest("Папка принадлежит другому типу раздела");
  }
  return folderId;
}

export async function upsertHomework(
  db: AppDb,
  ctx: AuthContext,
  hw: Omit<Homework, "id"> & { id?: string }
) {
  requireRoles(ctx, ["teacher", "director", "assistant"]);
  const id = hw.id ?? newId("hw");
  const questions = (hw.questions ?? []) as TestQuestion[];
  const { publicQuestions, answerKeys } = splitQuestions(questions);
  const maxScore = computeMaxScore(questions) || hw.maxScore;

  const [existing] = await db.select().from(tests).where(eq(tests.id, id)).limit(1);
  const previousQuestions = existing
    ? ((existing.questionsPublic as TestQuestion[]) ?? [])
    : [];
  const owner = await resolveLibraryOwner(db, ctx, hw, existing);
  const purpose = hw.purpose ?? existing?.purpose ?? "homework";
  let folderId = resolveHomeworkFolderId(hw, existing, purpose);
  const description =
    hw.description === undefined
      ? (existing?.description ?? null)
      : normalizeOptionalDescription(hw.description);
  if (purpose === "homework") {
    folderId = await assertMaterialFolderPlacement(db, ctx, {
      folderId,
      libraryScope: owner.libraryScope,
      teacherId: owner.teacherId,
      materialKind: "test",
    });
  }
  const { legacySectionIdForFolder } = await import(
    "@/server/services/folder-service"
  );
  const sectionId =
    owner.libraryScope === "school"
      ? null
      : await legacySectionIdForFolder(db, folderId);
  const values = {
    id,
    organizationId: ctx.organizationId,
    topicId: owner.libraryScope === "school" ? null : hw.topicId || null,
    sectionId,
    folderId,
    teacherId: owner.teacherId,
    libraryScope: owner.libraryScope,
    title: hw.title,
    description,
    status: hw.status,
    purpose,
    maxScore: num(maxScore),
    questionsPublic: publicQuestions,
    updatedAt: new Date(),
  };
  if (existing) {
    if (existing.organizationId !== ctx.organizationId) throw forbidden();
    await db.update(tests).set(values).where(eq(tests.id, id));
    await db.delete(testAnswerKeys).where(eq(testAnswerKeys.testId, id));
  } else {
    await db.insert(tests).values({ ...values, createdAt: new Date() });
  }
  for (const [questionId, payload] of Object.entries(answerKeys)) {
    await db.insert(testAnswerKeys).values({
      id: newId("key"),
      testId: id,
      questionId,
      payload,
    });
  }
  const { collectOrphanQuestionImageKeys } = await import(
    "@/server/services/test-question-image-service"
  );
  const { deleteTestQuestionObject } = await import(
    "@/server/media/test-question-storage"
  );
  const orphanKeys = await collectOrphanQuestionImageKeys(
    db,
    ctx.organizationId,
    previousQuestions,
    questions
  );
  for (const key of orphanKeys) {
    await deleteTestQuestionObject(key).catch(() => undefined);
  }
  return { id };
}

export async function deleteHomework(db: AppDb, ctx: AuthContext, id: string) {
  requireRoles(ctx, ["teacher", "director", "assistant"]);
  const [row] = await db.select().from(tests).where(eq(tests.id, id)).limit(1);
  if (!row || row.organizationId !== ctx.organizationId) throw notFound();
  if (row.libraryScope === "school") {
    if (!canManageSchoolKnowledgeBase(ctx.role)) throw forbidden();
  } else if (ctx.role === "teacher" && row.teacherId !== ctx.teacherId) {
    throw forbidden();
  } else if (isOrgKnowledgeStaff(ctx.role) && row.teacherId) {
    await assertDirectorSeesTeacher(db, ctx, row.teacherId);
  }

  const [assigned] = await db
    .select({ id: testAssignments.id })
    .from(testAssignments)
    .where(eq(testAssignments.testId, id))
    .limit(1);
  if (assigned) {
    await db
      .update(tests)
      .set({ status: "archived", updatedAt: new Date() })
      .where(eq(tests.id, id));
    return { ok: true as const, archived: true as const, status: "archived" as const };
  }

  const questions = (row.questionsPublic as TestQuestion[]) ?? [];
  await db.delete(tests).where(eq(tests.id, id));
  const { collectOrphanQuestionImageKeys } = await import(
    "@/server/services/test-question-image-service"
  );
  const { deleteTestQuestionObject } = await import(
    "@/server/media/test-question-storage"
  );
  // После DELETE текущий тест уже не учитывается в «ещё используется».
  const imageKeys = await collectOrphanQuestionImageKeys(
    db,
    ctx.organizationId,
    questions,
    []
  );
  for (const key of imageKeys) {
    await deleteTestQuestionObject(key).catch(() => undefined);
  }
  return { ok: true as const, archived: false as const, status: "deleted" as const };
}

export async function restoreHomework(db: AppDb, ctx: AuthContext, id: string) {
  requireRoles(ctx, ["teacher", "director", "assistant"]);
  const [row] = await db.select().from(tests).where(eq(tests.id, id)).limit(1);
  if (!row || row.organizationId !== ctx.organizationId) throw notFound();
  if (row.libraryScope === "school") {
    if (!canManageSchoolKnowledgeBase(ctx.role)) throw forbidden();
  } else if (ctx.role === "teacher" && row.teacherId !== ctx.teacherId) {
    throw forbidden();
  } else if (isOrgKnowledgeStaff(ctx.role) && row.teacherId) {
    await assertDirectorSeesTeacher(db, ctx, row.teacherId);
  }
  if (row.status !== "archived") {
    return { ok: true as const, status: row.status };
  }
  const status = restoredTestStatus(
    (row.questionsPublic as { prompt?: string }[]) ?? []
  );
  let folderId = row.folderId ?? null;
  let sectionId = row.sectionId ?? null;
  if (folderId) {
    const [folder] = await db
      .select({ id: materialFolders.id })
      .from(materialFolders)
      .where(eq(materialFolders.id, folderId))
      .limit(1);
    if (!folder) {
      folderId = null;
      sectionId = null;
    }
  }
  await db
    .update(tests)
    .set({
      status,
      folderId,
      sectionId,
      updatedAt: new Date(),
    })
    .where(eq(tests.id, id));
  return { ok: true as const, status, folderId };
}

export async function publishHomework(db: AppDb, ctx: AuthContext, id: string) {
  requireRoles(ctx, ["teacher", "director", "assistant"]);
  const [hw] = await db.select().from(tests).where(eq(tests.id, id)).limit(1);
  if (!hw || hw.organizationId !== ctx.organizationId) throw notFound();
  if (ctx.role === "teacher" && hw.teacherId !== ctx.teacherId) throw forbidden();
  const questions = (hw.questionsPublic as TestQuestion[]) ?? [];
  if (!questions.length) throw badRequest("Добавьте хотя бы одно задание");
  if (questions.some((q) => !questionHasBody(q))) {
    throw badRequest("У каждого задания должен быть текст или изображение");
  }
  await db
    .update(tests)
    .set({ status: "published", updatedAt: new Date() })
    .where(eq(tests.id, id));
  return { ok: true };
}

export async function assignHomework(
  db: AppDb,
  ctx: AuthContext,
  input: {
    homeworkId: string;
    topicId?: string | null;
    teacherId: string;
    studentIds: string[];
    lessonId?: string;
    dueAt?: string;
    /**
     * Для lesson-scoped назначений: если ни одно новое назначение не создано
     * и нет уже существующего активного — ошибка (не {ok:true, created:0}).
     */
    requireCreated?: boolean;
  }
) {
  requireRoles(ctx, ["teacher", "director"]);
  if (ctx.role === "teacher") {
    const tid = await requireTeacherProfile(ctx);
    if (input.teacherId !== tid) throw forbidden();
  }
  const [hw] = await db
    .select()
    .from(tests)
    .where(eq(tests.id, input.homeworkId))
    .limit(1);
  if (!hw || hw.organizationId !== ctx.organizationId) throw notFound("Тест не найден");
  if (hw.status !== "published") throw badRequest("Назначить можно только опубликованный тест");
  if (hw.libraryScope === "teacher" && hw.teacherId !== input.teacherId) {
    throw forbidden();
  }

  const studentIds = [...new Set(input.studentIds.filter(Boolean))];
  if (!studentIds.length) throw badRequest("Выберите учеников");

  const { createTestAssignmentWithSnapshot } = await import(
    "@/server/services/test-assignment-create"
  );

  let created = 0;
  let ensured = 0;
  const assignmentIds: string[] = [];
  const skipped: { studentId: string; reason: string; assignmentId?: string }[] =
    [];

  for (const studentId of studentIds) {
    if (input.lessonId) {
      const dup = await db
        .select()
        .from(testAssignments)
        .where(
          and(
            eq(testAssignments.testId, input.homeworkId),
            eq(testAssignments.studentId, studentId),
            eq(testAssignments.lessonId, input.lessonId)
          )
        )
        .limit(1);
      if (dup[0] && dup[0].status !== "withdrawn") {
        ensured += 1;
        assignmentIds.push(dup[0].id);
        skipped.push({
          studentId,
          reason: "already_assigned",
          assignmentId: dup[0].id,
        });
        continue;
      }
    } else {
      const active = await db
        .select()
        .from(testAssignments)
        .where(
          and(
            eq(testAssignments.testId, input.homeworkId),
            eq(testAssignments.studentId, studentId),
            inArray(testAssignments.status, [
              "assigned",
              "in_progress",
              "remaining_questions",
              "attempt1_submitted",
              "attempt2_in_progress",
              "overdue",
            ])
          )
        )
        .limit(1);
      if (
        active[0] &&
        !active[0].lessonId &&
        active[0].sourceKind !== "theory" &&
        active[0].sourceKind !== "intensive"
      ) {
        ensured += 1;
        assignmentIds.push(active[0].id);
        skipped.push({
          studentId,
          reason: "already_assigned",
          assignmentId: active[0].id,
        });
        continue;
      }
    }

    const dueAt = input.dueAt ? parseAppInstant(input.dueAt) : null;
    let status: "assigned" | "overdue" = "assigned";
    if (dueAt && dueAt.getTime() < Date.now()) {
      status = "overdue";
    }
    const assignmentId = await createTestAssignmentWithSnapshot(db, ctx, {
      testId: input.homeworkId,
      teacherId: input.teacherId,
      studentId,
      sourceKind: "homework",
      topicId: input.topicId || hw.topicId || null,
      lessonId: input.lessonId ?? null,
      dueAt,
      status,
    });
    await recordChatSystemEventSafe(db, {
      organizationId: ctx.organizationId,
      studentId,
      teacherId: input.teacherId,
      eventType: "homework_assigned",
      eventKey: `homework_assigned:${assignmentId}`,
      title: `Назначено домашнее задание: ${hw.title}`,
      assignmentId,
      homeworkTitle: hw.title,
      lessonId: input.lessonId ?? null,
    });
    created += 1;
    ensured += 1;
    assignmentIds.push(assignmentId);
  }

  if (
    (input.requireCreated || Boolean(input.lessonId)) &&
    ensured < studentIds.length
  ) {
    throw badRequest(
      `Не удалось назначить тест «${hw.title}»: создано ${created} из ${studentIds.length}`
    );
  }

  return { ok: true as const, created, ensured, assignmentIds, skipped };
}

export async function deleteHomeworkAssignment(
  db: AppDb,
  ctx: AuthContext,
  id: string
) {
  requireRoles(ctx, ["teacher", "director"]);
  const [row] = await db
    .select()
    .from(testAssignments)
    .where(eq(testAssignments.id, id))
    .limit(1);
  if (!row || row.organizationId !== ctx.organizationId) throw notFound();
  if (ctx.role === "teacher" && row.teacherId !== ctx.teacherId) throw forbidden();
  if (row.status !== "assigned") {
    throw conflict(
      "Нельзя снять задание после начала выполнения — история назначения сохраняется"
    );
  }
  await db.delete(testAssignments).where(eq(testAssignments.id, id));
  return { ok: true };
}

async function assertHomeworkOrTheoryTestAccess(
  db: AppDb,
  ctx: AuthContext,
  assignmentId: string
) {
  const sid = await requireStudentProfile(ctx);
  const assignment = await db
    .select({
      sourceKind: testAssignments.sourceKind,
      studentId: testAssignments.studentId,
      status: testAssignments.status,
    })
    .from(testAssignments)
    .where(eq(testAssignments.id, assignmentId))
    .limit(1);
  const row = assignment[0];
  if (row && row.studentId !== sid) throw forbidden();
  if (row?.status === "withdrawn") {
    throw notFound("Домашнее задание снято со занятия");
  }
  const { assertStudentLearningAccess } = await import(
    "@/server/services/learning-access"
  );
  await assertStudentLearningAccess(db, ctx, sid, "homework");
}

export async function saveHomeworkDraftAction(
  db: AppDb,
  ctx: AuthContext,
  id: string,
  answers: StudentAnswer[],
  attemptNumber: 1 | 2 = 1
) {
  await assertHomeworkOrTheoryTestAccess(db, ctx, id);
  return saveDraft(db, ctx, id, answers, attemptNumber);
}

export async function submitHomeworkAction(
  db: AppDb,
  ctx: AuthContext,
  id: string,
  answers: StudentAnswer[],
  attemptNumber: 1 | 2 = 1
) {
  await assertHomeworkOrTheoryTestAccess(db, ctx, id);
  return submitAssignment(db, ctx, id, answers, attemptNumber);
}

export async function reviewHomeworkAction(
  db: AppDb,
  ctx: AuthContext,
  id: string,
  updates: {
    questionId: string;
    manualScore: number;
    teacherComment?: string;
  }[],
  overallFeedback?: string
) {
  await requireTeacherProfile(ctx);
  return reviewAssignment(db, ctx, id, updates, overallFeedback);
}

export async function upsertTariffAction(
  db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  const { upsertTariff } = await import("@/server/services/tariffs-service");
  const purchaseOptions = Array.isArray(payload.purchaseOptions)
    ? payload.purchaseOptions.map((raw) => {
        const item = raw as Record<string, unknown>;
        return {
          id: item.id as string | undefined,
          lessonsCount: Number(item.lessonsCount),
          totalPrice: Number(item.totalPrice),
          sortOrder: Number(item.sortOrder ?? 0),
          isActive: item.isActive == null ? true : Boolean(item.isActive),
        };
      })
    : undefined;
  return upsertTariff(db, ctx, {
    id: payload.id as string | undefined,
    directionId: String(payload.directionId ?? ""),
    name: String(payload.name ?? ""),
    includesText: (payload.includesText as string) ?? null,
    features: payload.features as string[] | undefined,
    status: payload.status as "active" | "archived" | undefined,
    adminNotes: (payload.adminNotes as string) ?? null,
    productIds: Array.isArray(payload.productIds)
      ? payload.productIds.map((id) => String(id))
      : undefined,
    purchaseOptions,
  });
}

export async function listLearningDirectionsAction(db: AppDb, ctx: AuthContext) {
  const { listDirections } = await import(
    "@/server/services/directions-service"
  );
  return { directions: await listDirections(db, ctx) };
}

export async function upsertLearningDirectionAction(
  db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  const { upsertDirection } = await import(
    "@/server/services/directions-service"
  );
  return upsertDirection(db, ctx, {
    id: payload.id as string | undefined,
    name: String(payload.name ?? ""),
    slug: payload.slug as string | undefined,
    status: payload.status as "active" | "archived" | undefined,
  });
}

export async function archiveLearningDirectionAction(
  db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  const { archiveDirection } = await import(
    "@/server/services/directions-service"
  );
  return archiveDirection(db, ctx, String(payload.id ?? ""));
}

export async function listProductsAction(db: AppDb, ctx: AuthContext) {
  const { listProducts } = await import("@/server/services/products-service");
  return { products: await listProducts(db, ctx) };
}

export async function listBaseLeadsAction(db: AppDb, ctx: AuthContext) {
  const { listBaseLeads } = await import("@/server/services/base-leads-service");
  return { leads: await listBaseLeads(db, ctx) };
}

export async function createBaseLeadAction(db: AppDb, ctx: AuthContext) {
  const { createBaseLead } = await import("@/server/services/base-leads-service");
  return { lead: await createBaseLead(db, ctx) };
}

export async function updateBaseLeadAction(
  db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  const { updateBaseLead } = await import("@/server/services/base-leads-service");
  return {
    lead: await updateBaseLead(db, ctx, {
      id: String(payload.id ?? ""),
      expectedUpdatedAt: String(payload.expectedUpdatedAt ?? ""),
      entryDate:
        payload.entryDate === undefined
          ? undefined
          : String(payload.entryDate),
      source:
        payload.source === undefined
          ? undefined
          : (payload.source as never),
      status:
        payload.status === undefined
          ? undefined
          : (payload.status as never),
      name: payload.name === undefined ? undefined : String(payload.name),
      student:
        payload.student === undefined ? undefined : String(payload.student),
      parent:
        payload.parent === undefined ? undefined : String(payload.parent),
      teacher:
        payload.teacher === undefined ? undefined : String(payload.teacher),
      avitoUrl:
        payload.avitoUrl === undefined ? undefined : String(payload.avitoUrl),
      contact:
        payload.contact === undefined ? undefined : String(payload.contact),
      path1: payload.path1 === undefined ? undefined : Boolean(payload.path1),
      path2: payload.path2 === undefined ? undefined : Boolean(payload.path2),
      path3: payload.path3 === undefined ? undefined : Boolean(payload.path3),
      comment:
        payload.comment === undefined ? undefined : String(payload.comment),
      reconciliation:
        payload.reconciliation === undefined
          ? undefined
          : Boolean(payload.reconciliation),
    }),
  };
}

export async function deleteBaseLeadAction(
  db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  const { deleteBaseLead } = await import("@/server/services/base-leads-service");
  return deleteBaseLead(db, ctx, String(payload.id ?? ""));
}

export async function listSiteLeadsAction(db: AppDb, ctx: AuthContext) {
  const { listSiteLeads } = await import("@/server/services/site-leads-service");
  return { leads: await listSiteLeads(db, ctx) };
}

export async function updateSiteLeadStatusAction(
  db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  const { updateSiteLeadStatus } = await import(
    "@/server/services/site-leads-service"
  );
  const { isSiteLeadStatus } = await import("@/lib/site-leads");
  const status = payload.status;
  if (!isSiteLeadStatus(status)) {
    throw validationError("Недопустимый статус заявки");
  }
  return {
    lead: await updateSiteLeadStatus(db, ctx, {
      id: String(payload.id ?? ""),
      status,
      updatedAt:
        payload.updatedAt === undefined
          ? undefined
          : String(payload.updatedAt),
    }),
  };
}

export async function deleteSiteLeadAction(
  db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  const { deleteSiteLead } = await import("@/server/services/site-leads-service");
  return deleteSiteLead(db, ctx, payload.id);
}

export async function listManualTrialLessonsAction(
  db: AppDb,
  ctx: AuthContext
) {
  const { listManualTrialLessons } = await import(
    "@/server/services/manual-trial-lessons-service"
  );
  return { lessons: await listManualTrialLessons(db, ctx) };
}

export async function createManualTrialLessonAction(
  db: AppDb,
  ctx: AuthContext
) {
  const { createManualTrialLesson } = await import(
    "@/server/services/manual-trial-lessons-service"
  );
  return { lesson: await createManualTrialLesson(db, ctx) };
}

export async function updateManualTrialLessonAction(
  db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  const { updateManualTrialLesson } = await import(
    "@/server/services/manual-trial-lessons-service"
  );
  return {
    lesson: await updateManualTrialLesson(db, ctx, {
      id: String(payload.id ?? ""),
      expectedUpdatedAt: String(payload.expectedUpdatedAt ?? ""),
      lessonDate:
        payload.lessonDate === undefined
          ? undefined
          : String(payload.lessonDate),
      lessonTime:
        payload.lessonTime === undefined
          ? undefined
          : String(payload.lessonTime),
      source:
        payload.source === undefined ? undefined : (payload.source as never),
      name: payload.name === undefined ? undefined : String(payload.name),
      contact:
        payload.contact === undefined ? undefined : String(payload.contact),
      teacher:
        payload.teacher === undefined ? undefined : String(payload.teacher),
      attended:
        payload.attended === undefined ? undefined : Boolean(payload.attended),
      purchased:
        payload.purchased === undefined
          ? undefined
          : Boolean(payload.purchased),
      hoursPerWeek:
        payload.hoursPerWeek === undefined
          ? undefined
          : (payload.hoursPerWeek as never),
      ratePerHourRub:
        payload.ratePerHourRub === undefined
          ? undefined
          : (payload.ratePerHourRub as never),
      comment:
        payload.comment === undefined ? undefined : String(payload.comment),
    }),
  };
}

export async function deleteManualTrialLessonAction(
  db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  const { deleteManualTrialLesson } = await import(
    "@/server/services/manual-trial-lessons-service"
  );
  return deleteManualTrialLesson(db, ctx, String(payload.id ?? ""));
}

export async function listGraphicsTabletsAction(db: AppDb, ctx: AuthContext) {
  const { listGraphicsTablets } = await import(
    "@/server/services/graphics-tablets-service"
  );
  return { rows: await listGraphicsTablets(db, ctx) };
}

export async function updateGraphicsTabletAction(
  db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  const { updateGraphicsTablet } = await import(
    "@/server/services/graphics-tablets-service"
  );
  return {
    row: await updateGraphicsTablet(db, ctx, {
      studentId: String(payload.studentId ?? ""),
      expectedUpdatedAt:
        payload.expectedUpdatedAt == null || payload.expectedUpdatedAt === ""
          ? null
          : String(payload.expectedUpdatedAt),
      trialCompleted:
        payload.trialCompleted === undefined
          ? undefined
          : Boolean(payload.trialCompleted),
      address:
        payload.address === undefined ? undefined : String(payload.address),
      tabletStatus:
        payload.tabletStatus === undefined
          ? undefined
          : String(payload.tabletStatus),
    }),
  };
}

export async function getRnpAvitoMonthAction(
  db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  const { getRnpAvitoMonth } = await import(
    "@/server/services/rnp-avito-service"
  );
  return getRnpAvitoMonth(db, ctx, {
    year: Number(payload.year),
    month: Number(payload.month),
  });
}

export async function upsertRnpAvitoManualDayAction(
  db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  const { upsertRnpAvitoManualDay } = await import(
    "@/server/services/rnp-avito-service"
  );
  return {
    day: await upsertRnpAvitoManualDay(db, ctx, {
      date: String(payload.date ?? ""),
      expectedManualUpdatedAt:
        payload.expectedManualUpdatedAt == null ||
        payload.expectedManualUpdatedAt === ""
          ? null
          : String(payload.expectedManualUpdatedAt),
      trialsScheduled:
        payload.trialsScheduled === undefined
          ? undefined
          : (payload.trialsScheduled as never),
      trialsCompleted:
        payload.trialsCompleted === undefined
          ? undefined
          : (payload.trialsCompleted as never),
    }),
  };
}

export async function clearRnpAvitoTrialOverrideAction(
  db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  const { clearRnpAvitoTrialOverride } = await import(
    "@/server/services/rnp-avito-service"
  );
  return {
    day: await clearRnpAvitoTrialOverride(db, ctx, {
      date: String(payload.date ?? ""),
      expectedManualUpdatedAt:
        payload.expectedManualUpdatedAt == null ||
        payload.expectedManualUpdatedAt === ""
          ? null
          : String(payload.expectedManualUpdatedAt),
      field: payload.field as "trialsScheduled" | "trialsCompleted",
    }),
  };
}

export async function syncRnpAvitoMonthAction(
  db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  const { syncRnpAvitoMonth } = await import(
    "@/server/services/rnp-avito-service"
  );
  const mode =
    payload.mode === "auto" || payload.mode === "force"
      ? payload.mode
      : "force";
  return syncRnpAvitoMonth(db, ctx, {
    year: Number(payload.year),
    month: Number(payload.month),
    mode,
  });
}

export async function listExpensesAction(
  db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  const { listExpenses } = await import("@/server/services/expenses-service");
  return listExpenses(db, ctx, {
    year: payload.year == null || payload.year === "" ? null : Number(payload.year),
    month:
      payload.month == null || payload.month === ""
        ? null
        : Number(payload.month),
    category: (payload.category as never) ?? null,
  });
}

export async function createManualExpenseAction(
  db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  const { createManualExpense } = await import(
    "@/server/services/expenses-service"
  );
  return {
    expense: await createManualExpense(db, ctx, {
      category: payload.category,
      comment: payload.comment,
      expenseDate: payload.expenseDate,
      amountRub: payload.amountRub,
    }),
  };
}

export async function updateManualExpenseAction(
  db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  const { updateManualExpense } = await import(
    "@/server/services/expenses-service"
  );
  return {
    expense: await updateManualExpense(db, ctx, {
      id: String(payload.id ?? ""),
      expectedUpdatedAt: String(payload.expectedUpdatedAt ?? ""),
      category: payload.category,
      comment: payload.comment,
      expenseDate: payload.expenseDate,
      amountRub: payload.amountRub,
    }),
  };
}

export async function deleteManualExpenseAction(
  db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  const { deleteManualExpense } = await import(
    "@/server/services/expenses-service"
  );
  await deleteManualExpense(db, ctx, { id: String(payload.id ?? "") });
  return { ok: true as const };
}

export async function listQuickAccessLinksAction(
  db: AppDb,
  ctx: AuthContext
) {
  const { listQuickAccessLinks } = await import(
    "@/server/services/quick-access-service"
  );
  return { links: await listQuickAccessLinks(db, ctx) };
}

export async function getAiSalesTelegramStatusAction(
  db: AppDb,
  ctx: AuthContext
) {
  const { getAiSalesTelegramStatus } = await import(
    "@/server/services/ai-sales-telegram-service"
  );
  return getAiSalesTelegramStatus(db, ctx);
}

export async function createAiSalesTelegramLinkTokenAction(
  db: AppDb,
  ctx: AuthContext
) {
  const { createAiSalesTelegramLinkToken } = await import(
    "@/server/services/ai-sales-telegram-service"
  );
  return createAiSalesTelegramLinkToken(db, ctx);
}

export async function unlinkAiSalesTelegramAction(
  db: AppDb,
  ctx: AuthContext
) {
  const { unlinkAiSalesTelegram } = await import(
    "@/server/services/ai-sales-telegram-service"
  );
  return unlinkAiSalesTelegram(db, ctx);
}

export async function setAiSalesTelegramNotificationsAction(
  db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  const { setAiSalesTelegramNotifications } = await import(
    "@/server/services/ai-sales-telegram-service"
  );
  return setAiSalesTelegramNotifications(
    db,
    ctx,
    Boolean(payload.enabled)
  );
}

export async function sendAiSalesTelegramTestAction(
  db: AppDb,
  ctx: AuthContext
) {
  const { sendAiSalesTelegramTest } = await import(
    "@/server/services/ai-sales-telegram-service"
  );
  return sendAiSalesTelegramTest(db, ctx);
}

export async function registerAiSalesTelegramWebhookAction(
  db: AppDb,
  ctx: AuthContext
) {
  const { registerAiSalesTelegramWebhook } = await import(
    "@/server/services/ai-sales-telegram-service"
  );
  return registerAiSalesTelegramWebhook(db, ctx);
}

export async function getAiSalesAvitoStatusAction(
  db: AppDb,
  ctx: AuthContext
) {
  const { getAiSalesAvitoStatus } = await import(
    "@/server/services/ai-sales-avito-service"
  );
  return getAiSalesAvitoStatus(db, ctx);
}

export async function testAiSalesAvitoConnectionAction(
  db: AppDb,
  ctx: AuthContext
) {
  const { testAiSalesAvitoConnection } = await import(
    "@/server/services/ai-sales-avito-service"
  );
  return testAiSalesAvitoConnection(db, ctx);
}

export async function syncAiSalesAvitoDialogsAction(
  db: AppDb,
  ctx: AuthContext
) {
  const { syncAiSalesAvitoDialogs } = await import(
    "@/server/services/ai-sales-avito-service"
  );
  return syncAiSalesAvitoDialogs(db, ctx);
}

export async function registerAiSalesAvitoWebhookAction(
  db: AppDb,
  ctx: AuthContext
) {
  const { registerAiSalesAvitoWebhook } = await import(
    "@/server/services/ai-sales-avito-service"
  );
  return registerAiSalesAvitoWebhook(db, ctx);
}

export async function listAiSalesAvitoDialogsAction(
  db: AppDb,
  ctx: AuthContext
) {
  const { listAiSalesAvitoDialogs } = await import(
    "@/server/services/ai-sales-avito-service"
  );
  return listAiSalesAvitoDialogs(db, ctx);
}

export async function getAiSalesAvitoDialogAction(
  db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  const { getAiSalesAvitoDialog } = await import(
    "@/server/services/ai-sales-avito-service"
  );
  return getAiSalesAvitoDialog(db, ctx, String(payload.conversationId ?? ""));
}

export async function updateAiSalesAvitoDialogControlAction(
  db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  const { updateAiSalesAvitoDialogControl } = await import(
    "@/server/services/ai-sales-avito-service"
  );
  const owner =
    payload.owner === "human" || payload.owner === "ai_assisted"
      ? payload.owner
      : undefined;
  return updateAiSalesAvitoDialogControl(db, ctx, {
    conversationId: String(payload.conversationId ?? ""),
    agentPaused:
      typeof payload.agentPaused === "boolean"
        ? payload.agentPaused
        : undefined,
    owner,
  });
}

export async function sendAiSalesAvitoMessageAction(
  db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  const { sendAiSalesAvitoMessage } = await import(
    "@/server/services/ai-sales-avito-service"
  );
  return sendAiSalesAvitoMessage(db, ctx, {
    conversationId: String(payload.conversationId ?? ""),
    text: String(payload.text ?? ""),
  });
}

export async function listAiSalesDialogCategoriesAction(
  db: AppDb,
  ctx: AuthContext
) {
  const { listAiSalesDialogCategories } = await import(
    "@/server/services/ai-sales-dialog-library-service"
  );
  return listAiSalesDialogCategories(db, ctx);
}

export async function upsertAiSalesDialogCategoryAction(
  db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  const { upsertAiSalesDialogCategory } = await import(
    "@/server/services/ai-sales-dialog-library-service"
  );
  return upsertAiSalesDialogCategory(db, ctx, {
    id: typeof payload.id === "string" ? payload.id : undefined,
    name: String(payload.name ?? ""),
    sortOrder:
      typeof payload.sortOrder === "number" ? payload.sortOrder : undefined,
  });
}

export async function deleteAiSalesDialogCategoryAction(
  db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  const { deleteAiSalesDialogCategory } = await import(
    "@/server/services/ai-sales-dialog-library-service"
  );
  return deleteAiSalesDialogCategory(db, ctx, {
    id: String(payload.id ?? ""),
  });
}

export async function listAiSalesDialogExamplesAction(
  db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  const { listAiSalesDialogExamples } = await import(
    "@/server/services/ai-sales-dialog-library-service"
  );
  return listAiSalesDialogExamples(db, ctx, {
    query: typeof payload.query === "string" ? payload.query : undefined,
    categoryId:
      typeof payload.categoryId === "string" ? payload.categoryId : null,
    status: typeof payload.status === "string" ? payload.status : null,
    featuredOnly: payload.featuredOnly === true,
    funnelStageKey:
      typeof payload.funnelStageKey === "string"
        ? payload.funnelStageKey
        : null,
  });
}

export async function getAiSalesDialogExampleAction(
  db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  const { getAiSalesDialogExample } = await import(
    "@/server/services/ai-sales-dialog-library-service"
  );
  return getAiSalesDialogExample(db, ctx, { id: String(payload.id ?? "") });
}

export async function saveAiSalesDialogExampleAction(
  db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  const { saveAiSalesDialogExample } = await import(
    "@/server/services/ai-sales-dialog-library-service"
  );
  const turnsRaw = Array.isArray(payload.turns) ? payload.turns : [];
  return saveAiSalesDialogExample(db, ctx, {
    id: typeof payload.id === "string" ? payload.id : undefined,
    title: String(payload.title ?? ""),
    categoryId:
      typeof payload.categoryId === "string" ? payload.categoryId : null,
    situation: typeof payload.situation === "string" ? payload.situation : "",
    goal: typeof payload.goal === "string" ? payload.goal : "",
    aiNotes: typeof payload.aiNotes === "string" ? payload.aiNotes : "",
    funnelStageKey:
      typeof payload.funnelStageKey === "string"
        ? payload.funnelStageKey
        : null,
    funnelStageTitle:
      typeof payload.funnelStageTitle === "string"
        ? payload.funnelStageTitle
        : null,
    status: typeof payload.status === "string" ? payload.status : "draft",
    isFeatured: payload.isFeatured === true,
    turns: turnsRaw.map((t) => {
      const row = (t ?? {}) as Record<string, unknown>;
      return {
        id: typeof row.id === "string" ? row.id : undefined,
        author: String(row.author ?? "parent") as "parent" | "manager",
        body: String(row.body ?? ""),
        isFeatured: row.isFeatured === true,
        note: typeof row.note === "string" ? row.note : "",
      };
    }),
  });
}

export async function deleteAiSalesDialogExampleAction(
  db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  const { deleteAiSalesDialogExample } = await import(
    "@/server/services/ai-sales-dialog-library-service"
  );
  return deleteAiSalesDialogExample(db, ctx, { id: String(payload.id ?? "") });
}

export async function createQuickAccessLinkAction(
  db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  const { createQuickAccessLink } = await import(
    "@/server/services/quick-access-service"
  );
  return {
    link: await createQuickAccessLink(db, ctx, String(payload.accessType ?? "")),
  };
}

export async function reissueQuickAccessLinkAction(
  db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  const { reissueQuickAccessLink } = await import(
    "@/server/services/quick-access-service"
  );
  return {
    link: await reissueQuickAccessLink(
      db,
      ctx,
      String(payload.accessType ?? "")
    ),
  };
}

export async function disableQuickAccessLinkAction(
  db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  const { disableQuickAccessLink } = await import(
    "@/server/services/quick-access-service"
  );
  return {
    link: await disableQuickAccessLink(
      db,
      ctx,
      String(payload.accessType ?? "")
    ),
  };
}

export async function upsertProductAction(
  db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  const { upsertProduct } = await import("@/server/services/products-service");
  return upsertProduct(db, ctx, {
    id: payload.id as string | undefined,
    name: String(payload.name ?? ""),
    description: (payload.description as string) ?? "",
    isActive:
      payload.isActive == null ? undefined : Boolean(payload.isActive),
  });
}

export async function archiveTariffAction(
  db: AppDb,
  ctx: AuthContext,
  id: string
) {
  const { archiveTariff } = await import("@/server/services/tariffs-service");
  return archiveTariff(db, ctx, id);
}

export async function assignTariffAction(
  _db: AppDb,
  _ctx: AuthContext,
  _payload: Record<string, unknown>
) {
  const { badRequest } = await import("@/server/errors");
  throw badRequest(
    "Назначение тарифа устарело. Ученик оформляет покупку через createLessonCheckout."
  );
}

export async function setStudentPurchaseTariffAction(
  _db: AppDb,
  _ctx: AuthContext,
  _payload: Record<string, unknown>
) {
  const { badRequest } = await import("@/server/errors");
  throw badRequest(
    "purchaseTariffId устарел. Выберите тариф и вариант покупки на стороне ученика."
  );
}

export async function adminMarkPaidAction(
  _db: AppDb,
  _ctx: AuthContext,
  _payload: Record<string, unknown>
) {
  const { badRequest } = await import("@/server/errors");
  throw badRequest(
    "Ручное подтверждение отключено: оплата фиксируется webhook/статусом Точка Банк."
  );
}

export async function createLessonCheckoutAction(
  db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  const { validationError } = await import("@/server/errors");
  const { isPublicOfferPublished } = await import("@/lib/legal/documents");

  if (payload.personalDataConsent !== true) {
    throw validationError(
      "Необходимо согласие на обработку персональных данных"
    );
  }
  const offerPublished = isPublicOfferPublished();
  if (offerPublished && payload.publicOfferConsent !== true) {
    throw validationError("Необходимо согласие с условиями оферты");
  }

  const { createCheckout } = await import(
    "@/server/services/lesson-orders-service"
  );
  const checkout = await createCheckout(db, ctx, {
    tariffId: String(payload.tariffId ?? ""),
    optionId: String(payload.optionId ?? ""),
  });

  const { safeRecordConsentBundle } = await import(
    "@/server/services/safe-legal-consents"
  );
  await safeRecordConsentBundle(db, ctx, {
    source: "checkout",
    privacyAck: true,
    personalData: true,
    publicOffer: offerPublished && payload.publicOfferConsent === true,
    marketing:
      payload.marketingConsent === true
        ? true
        : payload.marketingConsent === false
          ? false
          : null,
    contactRaw: ctx.email ?? null,
  });

  return checkout;
}

export async function studentPayAction(
  db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  return createLessonCheckoutAction(db, ctx, payload);
}

export async function studentStartCheckoutAction(
  db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  return createLessonCheckoutAction(db, ctx, payload);
}

export async function refreshLessonOrderPaymentAction(
  db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  const { refreshPaymentStatus } = await import(
    "@/server/services/lesson-orders-service"
  );
  return refreshPaymentStatus(db, ctx, {
    paymentId: String(payload.paymentId ?? ""),
  });
}

export async function adminRefundLessonPaymentAction(
  db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  const { adminRefundPayment } = await import(
    "@/server/services/lesson-orders-service"
  );
  return adminRefundPayment(db, ctx, {
    paymentId: String(payload.paymentId ?? ""),
    reason: payload.reason as string | undefined,
  });
}

export async function adminAdjustLessonBalanceAction(
  db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  const { adminAdjustBalance } = await import(
    "@/server/services/lesson-orders-service"
  );
  return adminAdjustBalance(db, ctx, {
    studentId: String(payload.studentId ?? ""),
    directionId: String(payload.directionId ?? ""),
    delta: Number(payload.delta),
    note: String(payload.note ?? ""),
    allowBelowDebtFloor: Boolean(payload.allowBelowDebtFloor),
  });
}

export async function listStudentBalanceLedgerAction(
  db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  const { listStudentBalanceLedger } = await import(
    "@/server/services/lesson-orders-service"
  );
  return listStudentBalanceLedger(db, ctx, {
    studentId: String(payload.studentId ?? ""),
    directionId:
      payload.directionId == null || payload.directionId === ""
        ? null
        : String(payload.directionId),
    limit:
      payload.limit == null || payload.limit === ""
        ? undefined
        : Number(payload.limit),
  });
}

export async function adminRejectPaymentAction(
  db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  const { adminRejectPayment } = await import(
    "@/server/services/lesson-orders-service"
  );
  return adminRejectPayment(db, ctx, {
    paymentId: String(payload.paymentId),
    reason: payload.reason as string | undefined,
  });
}

export async function getCommerceIncomeOverviewAction(
  db: AppDb,
  ctx: AuthContext
) {
  const { getCommerceIncomeOverview } = await import(
    "@/server/services/income-service"
  );
  return getCommerceIncomeOverview(db, ctx);
}

export async function getIncomeOverviewAction(db: AppDb, ctx: AuthContext) {
  const { getIncomeOverview } = await import(
    "@/server/services/income-service"
  );
  return getIncomeOverview(db, ctx);
}

export async function getTeacherPayRatesAction(
  db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  const { getTeacherPayRates } = await import(
    "@/server/services/teacher-payroll-service"
  );
  return getTeacherPayRates(db, ctx, String(payload.teacherId));
}

export async function setTeacherPayRatesAction(
  db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  const { setTeacherPayRates } = await import(
    "@/server/services/teacher-payroll-service"
  );
  const raw = (payload.rates ?? {}) as Record<string, unknown>;
  const rates: Partial<Record<1 | 2 | 3 | 4 | 5, number>> = {};
  for (const count of [1, 2, 3, 4, 5] as const) {
    const value = raw[String(count)];
    if (value == null || value === "") continue;
    const n = typeof value === "number" ? value : Number(value);
    if (!Number.isInteger(n)) {
      throw badRequest(`Ставка для ${count} должна быть целым числом копеек`);
    }
    rates[count] = n;
  }
  return setTeacherPayRates(db, ctx, {
    teacherId: String(payload.teacherId),
    rates,
    effectiveFrom: payload.effectiveFrom
      ? String(payload.effectiveFrom)
      : undefined,
  });
}

export async function getPayrollOverviewAction(
  db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  const { getPayrollOverview } = await import(
    "@/server/services/teacher-payroll-overview"
  );
  return getPayrollOverview(db, ctx, {
    from: payload.from ? String(payload.from) : undefined,
    to: payload.to ? String(payload.to) : undefined,
    query: payload.query ? String(payload.query) : undefined,
    sort:
      payload.sort === "debt_asc" || payload.sort === "name"
        ? payload.sort
        : "debt_desc",
  });
}

export async function getTeacherPayrollDetailAction(
  db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  const { getTeacherPayrollDetail } = await import(
    "@/server/services/teacher-payroll-overview"
  );
  return getTeacherPayrollDetail(db, ctx, {
    teacherId: String(payload.teacherId),
    from: payload.from ? String(payload.from) : undefined,
    to: payload.to ? String(payload.to) : undefined,
    offset: payload.offset != null ? Number(payload.offset) : undefined,
    limit: payload.limit != null ? Number(payload.limit) : undefined,
  });
}

export async function createTeacherPayoutAction(
  db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  const { createTeacherPayout } = await import(
    "@/server/services/teacher-payroll-service"
  );
  return createTeacherPayout(db, ctx, {
    teacherId: String(payload.teacherId),
    amountKopecks: Number(payload.amountKopecks),
    occurredAt: String(payload.occurredAt ?? ""),
    comment: payload.comment ? String(payload.comment) : undefined,
    idempotencyKey: String(payload.idempotencyKey ?? ""),
  });
}

export async function previewPayrollBackfillAction(
  db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  const { previewPayrollBackfill } = await import(
    "@/server/services/teacher-payroll-service"
  );
  return previewPayrollBackfill(
    db,
    ctx,
    payload.teacherId ? String(payload.teacherId) : undefined
  );
}

export async function previewUnpaidPayrollRateRecalcAction(
  db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  const { previewUnpaidPayrollRateRecalc } = await import(
    "@/server/services/teacher-payroll-service"
  );
  return previewUnpaidPayrollRateRecalc(db, ctx, String(payload.teacherId));
}

export async function applyUnpaidPayrollRateRecalcAction(
  db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  const { applyUnpaidPayrollRateRecalc } = await import(
    "@/server/services/teacher-payroll-service"
  );
  const slotIds = Array.isArray(payload.slotIds)
    ? payload.slotIds.map((id) => String(id))
    : undefined;
  return applyUnpaidPayrollRateRecalc(db, ctx, {
    teacherId: String(payload.teacherId),
    confirm: Boolean(payload.confirm),
    slotIds,
  });
}

export async function restoreHomeworkAction(
  db: AppDb,
  ctx: AuthContext,
  id: string
) {
  return restoreHomework(db, ctx, id);
}

export async function getTestGradesStatsAction(
  db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  const { getTestGradesStats } = await import(
    "@/server/services/test-grades-service"
  );
  return getTestGradesStats(
    db,
    ctx,
    payload.teacherId ? String(payload.teacherId) : undefined
  );
}

export async function upsertIntensiveAction(
  db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  const { upsertIntensive } = await import("@/server/services/intensives-service");
  const testIds = Array.isArray(payload.testIds)
    ? payload.testIds.map((id) => String(id))
    : [];
  return upsertIntensive(db, ctx, {
    id: payload.id ? String(payload.id) : undefined,
    teacherId: payload.teacherId ? String(payload.teacherId) : undefined,
    libraryScope: payload.libraryScope === "school" ? "school" : "teacher",
    title: String(payload.title ?? ""),
    description: (payload.description as string | null | undefined) ?? null,
    videoUrl: (payload.videoUrl as string | null | undefined) ?? null,
    testIds,
    publish: Boolean(payload.publish),
    folderId:
      payload.folderId === undefined
        ? undefined
        : payload.folderId
          ? String(payload.folderId)
          : null,
  });
}

export async function deleteIntensiveAction(
  db: AppDb,
  ctx: AuthContext,
  id: string
) {
  const { deleteIntensive } = await import("@/server/services/intensives-service");
  return deleteIntensive(db, ctx, id);
}

export async function assignIntensiveAction(
  db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  const { assignIntensive } = await import("@/server/services/intensives-service");
  const deadlines = Array.isArray(payload.deadlines) ? payload.deadlines : [];
  return assignIntensive(db, ctx, {
    intensiveId: String(payload.intensiveId ?? ""),
    studentId: String(payload.studentId ?? ""),
    deadlines: deadlines.map((item) => {
      const row = item as { testId?: unknown; dueAt?: unknown };
      return { testId: String(row.testId ?? ""), dueAt: String(row.dueAt ?? "") };
    }),
  });
}

export async function removeIntensiveFileAction(
  db: AppDb,
  ctx: AuthContext,
  intensiveId: string,
  fileId: string
) {
  const { removeIntensiveDraftFile } = await import(
    "@/server/services/intensives-service"
  );
  return removeIntensiveDraftFile(db, ctx, intensiveId, fileId);
}

export async function upsertTheoryAction(
  db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  const { upsertTheory } = await import("@/server/services/theory-service");
  return upsertTheory(db, ctx, {
    id: payload.id ? String(payload.id) : undefined,
    teacherId: String(payload.teacherId ?? ""),
    title: String(payload.title ?? ""),
    description: (payload.description as string | null | undefined) ?? null,
    videoUrl: (payload.videoUrl as string | null | undefined) ?? null,
    testId: (payload.testId as string | null | undefined) ?? null,
    status: payload.status as "draft" | "published" | "archived" | undefined,
    publish: Boolean(payload.publish),
    libraryScope: payload.libraryScope === "school" ? "school" : "teacher",
    folderId:
      payload.folderId === undefined
        ? undefined
        : payload.folderId
          ? String(payload.folderId)
          : null,
  });
}

export async function reorderTheoryCatalogForGradeAction(
  db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  const { reorderTheoryCatalogForGrade } = await import(
    "@/server/services/theory-service"
  );
  return reorderTheoryCatalogForGrade(db, ctx, {
    grade: String(payload.grade ?? ""),
    orderedMaterialIds: Array.isArray(payload.orderedMaterialIds)
      ? (payload.orderedMaterialIds as unknown[]).map((id) => String(id))
      : [],
  });
}

export async function saveToSchoolLibraryAction(
  db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  const { saveToSchoolLibrary } = await import(
    "@/server/services/knowledge-service"
  );
  return saveToSchoolLibrary(db, ctx, {
    kind: payload.kind as "theory" | "test" | "topic",
    id: String(payload.id ?? ""),
  });
}

export async function deleteTheoryAction(
  db: AppDb,
  ctx: AuthContext,
  id: string
) {
  const { deleteTheory } = await import("@/server/services/theory-service");
  return deleteTheory(db, ctx, id);
}

export async function assignTheoryAction(
  db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  const { assignTheory } = await import("@/server/services/theory-service");
  return assignTheory(db, ctx, {
    materialId: String(payload.materialId ?? ""),
    studentIds: Array.isArray(payload.studentIds)
      ? payload.studentIds.map((id) => String(id))
      : [],
  });
}

export async function markTheoryViewedAction(
  db: AppDb,
  ctx: AuthContext,
  id: string
) {
  const { markTheoryViewed } = await import("@/server/services/theory-service");
  return markTheoryViewed(db, ctx, id);
}

export async function removeTheoryFileAction(
  db: AppDb,
  ctx: AuthContext,
  materialId: string,
  fileId: string
) {
  const { removeTheoryDraftFile } = await import(
    "@/server/services/theory-service"
  );
  return removeTheoryDraftFile(db, ctx, materialId, fileId);
}

const CAMERA_BG_DIAG_KINDS = new Set(["crash_breadcrumb"]);
const CAMERA_BG_DIAG_MAX_EVENTS = 24;
const CAMERA_BG_DIAG_MAX_STAGES = 24;
const CAMERA_BG_DIAG_MAX_STRING = 80;

function sanitizeDiagString(value: unknown, max = CAMERA_BG_DIAG_MAX_STRING): string | undefined {
  if (typeof value !== "string") return undefined;
  return value.slice(0, max);
}

/**
 * Authenticated client diagnostics for virtual-background tab crashes.
 * Accepts only small structured breadcrumbs — no media, secrets, or PII.
 * Rate-limited in memory (no DB writes) to avoid spam / table growth.
 */
export async function reportCameraBackgroundDiagAction(
  _db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  requireRoles(ctx, ["teacher", "student", "director", "assistant"]);
  assertMemoryRateLimit(`camera-bg-diag:${ctx.userId}`, {
    max: 10,
    windowMs: 15 * 60 * 1000,
  });

  const kind = sanitizeDiagString(payload.kind, 40) ?? "";
  if (!CAMERA_BG_DIAG_KINDS.has(kind)) {
    throw badRequest("Недопустимый тип диагностического события");
  }

  // Reject oversized blobs before logging (no video/base64 expected).
  const rawSize = JSON.stringify(payload).length;
  if (rawSize > 8_000) {
    throw badRequest("Слишком большой диагностический payload");
  }

  const eventsIn = Array.isArray(payload.events) ? payload.events : [];
  if (eventsIn.length > CAMERA_BG_DIAG_MAX_EVENTS) {
    throw badRequest("Слишком много diagnostic events");
  }
  const events = eventsIn.slice(0, CAMERA_BG_DIAG_MAX_EVENTS).map((item) => {
    const row = (item ?? {}) as Record<string, unknown>;
    return {
      type: sanitizeDiagString(row.type, 40),
      detail: sanitizeDiagString(row.detail),
      delegate: sanitizeDiagString(row.delegate, 8),
      ms: typeof row.ms === "number" && Number.isFinite(row.ms) ? Math.round(row.ms) : undefined,
    };
  });

  const snapshot = (payload.snapshot ?? null) as Record<string, unknown> | null;
  const stagesIn = Array.isArray(snapshot?.stages) ? snapshot!.stages : [];
  if (stagesIn.length > CAMERA_BG_DIAG_MAX_STAGES) {
    throw badRequest("Слишком много diagnostic stages");
  }

  console.info("[camera-bg-diag]", {
    userId: ctx.userId,
    role: ctx.role,
    kind,
    runId: sanitizeDiagString(snapshot?.runId, 48),
    lastStage: sanitizeDiagString(snapshot?.lastStage, 40),
    crashedLikely: Boolean(snapshot?.crashedLikely),
    eventCount: events.length,
    events,
  });
  return { ok: true as const };
}

export async function saveLessonContentAction(
  db: AppDb,
  ctx: AuthContext,
  payload: Record<string, unknown>
) {
  const { saveLessonContent } = await import(
    "@/server/services/lesson-content-service"
  );
  return saveLessonContent(db, ctx, {
    lessonId: String(payload.lessonId ?? ""),
    studentId: String(payload.studentId ?? ""),
    topics:
      (payload.topics as
        | { topicId?: string | null; title?: string | null }[]
        | undefined) ?? [],
    homeworkIds: Array.isArray(payload.homeworkIds)
      ? (payload.homeworkIds as unknown[]).map((id) => String(id))
      : [],
    attendanceStatus: (payload.attendanceStatus as AttendanceStatus | null | undefined) ?? null,
  });
}

/** Dispatch table for /api/platform */
export const platformActions = {
  upsertTeacher,
  deleteTeacher,
  upsertStudent,
  archiveStudent,
  restoreStudent,
  deleteStudent,
  upsertLesson,
  createRecurringSchedule: createRecurringScheduleAction,
  deleteLesson,
  updateLessonSeries: updateLessonSeriesAction,
  ensureSchedulesMaterialized: ensureSchedulesMaterializedAction,
  completeLesson,
  setAttendance,
  resetLessonConduct: resetLessonConductAction,
  setLessonTopic,
  setLessonTopics,
  saveLessonContent: saveLessonContentAction,
  upsertTopicSection,
  deleteTopicSection,
  reorderTopicSections,
  upsertTopic,
  deleteTopic,
  moveTopic,
  reorderTopics,
  upsertHomework,
  deleteHomework,
  restoreHomework: restoreHomeworkAction,
  publishHomework,
  assignHomework,
  deleteHomeworkAssignment,
  saveHomeworkDraft: saveHomeworkDraftAction,
  submitHomeworkAssignment: submitHomeworkAction,
  reviewHomeworkAssignment: reviewHomeworkAction,
  upsertTariff: upsertTariffAction,
  listProducts: listProductsAction,
  upsertProduct: upsertProductAction,
  listBaseLeads: listBaseLeadsAction,
  createBaseLead: createBaseLeadAction,
  updateBaseLead: updateBaseLeadAction,
  deleteBaseLead: deleteBaseLeadAction,
  listSiteLeads: listSiteLeadsAction,
  updateSiteLeadStatus: updateSiteLeadStatusAction,
  deleteSiteLead: deleteSiteLeadAction,
  listManualTrialLessons: listManualTrialLessonsAction,
  createManualTrialLesson: createManualTrialLessonAction,
  updateManualTrialLesson: updateManualTrialLessonAction,
  deleteManualTrialLesson: deleteManualTrialLessonAction,
  listGraphicsTablets: listGraphicsTabletsAction,
  updateGraphicsTablet: updateGraphicsTabletAction,
  getRnpAvitoMonth: getRnpAvitoMonthAction,
  upsertRnpAvitoManualDay: upsertRnpAvitoManualDayAction,
  clearRnpAvitoTrialOverride: clearRnpAvitoTrialOverrideAction,
  syncRnpAvitoMonth: syncRnpAvitoMonthAction,
  listExpenses: listExpensesAction,
  createManualExpense: createManualExpenseAction,
  updateManualExpense: updateManualExpenseAction,
  deleteManualExpense: deleteManualExpenseAction,
  listQuickAccessLinks: listQuickAccessLinksAction,
  getAiSalesTelegramStatus: getAiSalesTelegramStatusAction,
  createAiSalesTelegramLinkToken: createAiSalesTelegramLinkTokenAction,
  unlinkAiSalesTelegram: unlinkAiSalesTelegramAction,
  setAiSalesTelegramNotifications: setAiSalesTelegramNotificationsAction,
  sendAiSalesTelegramTest: sendAiSalesTelegramTestAction,
  registerAiSalesTelegramWebhook: registerAiSalesTelegramWebhookAction,
  getAiSalesAvitoStatus: getAiSalesAvitoStatusAction,
  testAiSalesAvitoConnection: testAiSalesAvitoConnectionAction,
  syncAiSalesAvitoDialogs: syncAiSalesAvitoDialogsAction,
  registerAiSalesAvitoWebhook: registerAiSalesAvitoWebhookAction,
  listAiSalesAvitoDialogs: listAiSalesAvitoDialogsAction,
  getAiSalesAvitoDialog: getAiSalesAvitoDialogAction,
  updateAiSalesAvitoDialogControl: updateAiSalesAvitoDialogControlAction,
  sendAiSalesAvitoMessage: sendAiSalesAvitoMessageAction,
  listAiSalesDialogCategories: listAiSalesDialogCategoriesAction,
  upsertAiSalesDialogCategory: upsertAiSalesDialogCategoryAction,
  deleteAiSalesDialogCategory: deleteAiSalesDialogCategoryAction,
  listAiSalesDialogExamples: listAiSalesDialogExamplesAction,
  getAiSalesDialogExample: getAiSalesDialogExampleAction,
  saveAiSalesDialogExample: saveAiSalesDialogExampleAction,
  deleteAiSalesDialogExample: deleteAiSalesDialogExampleAction,
  createQuickAccessLink: createQuickAccessLinkAction,
  reissueQuickAccessLink: reissueQuickAccessLinkAction,
  disableQuickAccessLink: disableQuickAccessLinkAction,
  archiveTariff: archiveTariffAction,
  upsertLearningDirection: upsertLearningDirectionAction,
  archiveLearningDirection: archiveLearningDirectionAction,
  listLearningDirections: listLearningDirectionsAction,
  assignTariff: assignTariffAction,
  setStudentPurchaseTariff: setStudentPurchaseTariffAction,
  adminMarkPaymentPaid: adminMarkPaidAction,
  adminRejectPayment: adminRejectPaymentAction,
  studentRequestPayment: studentPayAction,
  studentStartCheckout: studentStartCheckoutAction,
  createLessonCheckout: createLessonCheckoutAction,
  refreshLessonOrderPayment: refreshLessonOrderPaymentAction,
  adminRefundLessonPayment: adminRefundLessonPaymentAction,
  adminAdjustLessonBalance: adminAdjustLessonBalanceAction,
  listStudentBalanceLedger: listStudentBalanceLedgerAction,
  getCommerceIncomeOverview: getCommerceIncomeOverviewAction,
  getIncomeOverview: getIncomeOverviewAction,
  getTeacherPayRates: getTeacherPayRatesAction,
  setTeacherPayRates: setTeacherPayRatesAction,
  getPayrollOverview: getPayrollOverviewAction,
  getTeacherPayrollDetail: getTeacherPayrollDetailAction,
  createTeacherPayout: createTeacherPayoutAction,
  previewPayrollBackfill: previewPayrollBackfillAction,
  previewUnpaidPayrollRateRecalc: previewUnpaidPayrollRateRecalcAction,
  applyUnpaidPayrollRateRecalc: applyUnpaidPayrollRateRecalcAction,
  upsertTheory: upsertTheoryAction,
  reorderTheoryCatalogForGrade: reorderTheoryCatalogForGradeAction,
  deleteTheory: deleteTheoryAction,
  assignTheory: assignTheoryAction,
  markTheoryViewed: markTheoryViewedAction,
  removeTheoryFile: removeTheoryFileAction,
  upsertIntensive: upsertIntensiveAction,
  deleteIntensive: deleteIntensiveAction,
  assignIntensive: assignIntensiveAction,
  removeIntensiveFile: removeIntensiveFileAction,
  saveToSchoolLibrary: saveToSchoolLibraryAction,
  getTestGradesStats: getTestGradesStatsAction,
  reportCameraBackgroundDiag: reportCameraBackgroundDiagAction,
} as const;

export type PlatformAction = keyof typeof platformActions;
