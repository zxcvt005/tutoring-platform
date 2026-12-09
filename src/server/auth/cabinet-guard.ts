import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import {
  cabinetHomeForRole,
  type MembershipRole,
} from "@/lib/auth/roles";
import {
  IMPERSONATOR_COOKIE,
  SESSION_COOKIE,
} from "@/server/auth/constants";
import { resolveAuthContext } from "@/server/authz/context";
import { getDb } from "@/server/db/runtime";

const CABINET_ROLE = {
  direkciya: "director",
  kafedra: "teacher",
  auditoria: "student",
  pressa: "press",
  assistent: "assistant",
} as const;

export type CabinetKey = keyof typeof CABINET_ROLE;

function clearAuthCookies(
  jar: Awaited<ReturnType<typeof cookies>>
) {
  try {
    jar.delete(SESSION_COOKIE);
    jar.delete(IMPERSONATOR_COOKIE);
  } catch {
    /* cookie store может быть read-only в части окружений */
  }
}

/** Сессия без нужной роли уходит в свой кабинет, без сессии — на вход. */
export async function requireCabinetMembership(cabinet: CabinetKey) {
  const expected: MembershipRole = CABINET_ROLE[cabinet];
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (!token) redirect("/login");

  const ctx = await resolveAuthContext(getDb(), token).catch(() => null);
  if (!ctx) {
    // Стираем протухшую cookie, иначе middleware считает пользователя «вошедшим».
    clearAuthCookies(jar);
    redirect("/login");
  }
  if (ctx.role !== expected) redirect(cabinetHomeForRole(ctx.role));
}
