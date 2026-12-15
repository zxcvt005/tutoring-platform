export type ActiveCallKind = "teacher" | "student";

export function activeCallHref(kind: ActiveCallKind, callId: string) {
  return kind === "teacher"
    ? `/kafedra/calls/${encodeURIComponent(callId)}`
    : `/auditoria/calls/${encodeURIComponent(callId)}`;
}

export function isActiveCallPath(
  pathname: string,
  kind: ActiveCallKind,
  callId: string
) {
  const base = kind === "teacher" ? "/kafedra/calls/" : "/auditoria/calls/";
  return (
    pathname === `${base}${callId}` ||
    pathname === `${base}${encodeURIComponent(callId)}`
  );
}
