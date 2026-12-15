"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { usePathname, useRouter } from "next/navigation";

import { StudentCallSession } from "@/components/video-calls/student-call-session";
import { TeacherCallSession } from "@/components/video-calls/teacher-call-session";
import { Button } from "@/components/ui/button";
import {
  activeCallHref,
  isActiveCallPath,
  type ActiveCallKind,
} from "@/lib/video/active-call-path";

export type { ActiveCallKind };

type ActiveCall = {
  callId: string;
  kind: ActiveCallKind;
};

type ActiveCallContextValue = {
  active: ActiveCall | null;
  presentation: "full" | "background";
  enterCall: (callId: string, kind: ActiveCallKind) => void;
  clearCall: () => void;
  returnToCall: () => void;
};

const ActiveCallContext = createContext<ActiveCallContextValue | null>(null);

export function ActiveCallProvider({
  children,
  enabled,
}: {
  children: ReactNode;
  enabled: boolean;
}) {
  const pathname = usePathname() || "";
  const router = useRouter();
  const [active, setActive] = useState<ActiveCall | null>(null);

  const enterCall = useCallback((callId: string, kind: ActiveCallKind) => {
    const id = callId.trim();
    if (!id) return;
    setActive((prev) => {
      if (prev && prev.callId === id && prev.kind === kind) return prev;
      return { callId: id, kind };
    });
  }, []);

  const clearCall = useCallback(() => {
    setActive(null);
  }, []);

  const returnToCall = useCallback(() => {
    if (!active) return;
    router.push(activeCallHref(active.kind, active.callId));
  }, [active, router]);

  const presentation: "full" | "background" =
    active && isActiveCallPath(pathname, active.kind, active.callId)
      ? "full"
      : active
        ? "background"
        : "full";

  const value = useMemo(
    () => ({
      active,
      presentation: active ? presentation : ("full" as const),
      enterCall,
      clearCall,
      returnToCall,
    }),
    [active, presentation, enterCall, clearCall, returnToCall]
  );

  if (!enabled) {
    return <>{children}</>;
  }

  return (
    <ActiveCallContext.Provider value={value}>
      {children}
      {active ? (
        <>
          {active.kind === "teacher" ? (
            <TeacherCallSession
              key={`teacher-${active.callId}`}
              callId={active.callId}
              presentation={presentation}
              onEnded={() => {
                clearCall();
                router.push("/kafedra/calls");
              }}
            />
          ) : (
            <StudentCallSession
              key={`student-${active.callId}`}
              callId={active.callId}
              presentation={presentation}
              onLeave={async () => {
                clearCall();
                router.push("/auditoria/calls");
              }}
            />
          )}
          {presentation === "background" ? (
            <div className="pointer-events-none fixed inset-x-0 bottom-4 z-[45] flex justify-center px-3 max-md:bottom-[max(1rem,env(safe-area-inset-bottom))]">
              <Button
                type="button"
                className="pointer-events-auto shadow-lg"
                onClick={returnToCall}
              >
                Вернуться к звонку
              </Button>
            </div>
          ) : null}
        </>
      ) : null}
    </ActiveCallContext.Provider>
  );
}

export function useActiveCall() {
  const ctx = useContext(ActiveCallContext);
  if (!ctx) {
    return {
      active: null,
      presentation: "full" as const,
      enterCall: (_callId: string, _kind: ActiveCallKind) => {},
      clearCall: () => {},
      returnToCall: () => {},
    };
  }
  return ctx;
}

/** Страница /calls/[id]: регистрирует звонок в хосте layout; UI рисует хост. */
export function ActiveCallPageBridge({
  callId,
  kind,
}: {
  callId: string;
  kind: ActiveCallKind;
}) {
  const { enterCall, active } = useActiveCall();

  useEffect(() => {
    if (callId) enterCall(callId, kind);
  }, [callId, kind, enterCall]);

  if (!active || active.callId !== callId) {
    return (
      <p className="px-4 py-6 text-sm text-muted-foreground">
        Подключение к звонку…
      </p>
    );
  }
  return null;
}
