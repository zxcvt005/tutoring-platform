/** Внутренний placeholder карточки до анкеты — не показывать как ФИО. */
export const ENROLLMENT_PLACEHOLDER_NAME = "Новый ученик";

export function isEnrollmentPlaceholderName(
  name: string | null | undefined
): boolean {
  const trimmed = (name ?? "").trim();
  return !trimmed || trimmed === ENROLLMENT_PLACEHOLDER_NAME;
}

/**
 * Имя для users.full_name при принятии enrollment-приглашения,
 * пока ученик ещё не заполнил анкету.
 */
export function provisionalEnrollmentUserName(input: {
  inviteLabel?: string | null;
  email: string;
}): string {
  const label = (input.inviteLabel ?? "").trim();
  if (label && !isEnrollmentPlaceholderName(label)) return label;
  const local = input.email.split("@")[0]?.trim() ?? "";
  if (local) return local.slice(0, 80);
  return "Ученик";
}
