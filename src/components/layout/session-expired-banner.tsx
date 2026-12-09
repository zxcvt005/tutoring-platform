"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import { useDemoStore } from "@/lib/store/demo-store";

/**
 * Показывается при 401 посреди работы в кабинете.
 * «Выйти» всегда очищает локальное состояние и cookie (даже при мёртвом токене).
 */
export function SessionExpiredBanner() {
  const { sessionExpired, logout } = useDemoStore();
  const [loading, setLoading] = useState(false);

  if (!sessionExpired) return null;

  async function onLogout() {
    setLoading(true);
    try {
      await logout();
    } finally {
      setLoading(false);
    }
  }

  return (
    <div
      role="alert"
      className="border-b border-destructive/30 bg-destructive/10 px-4 py-2.5 text-sm text-destructive"
    >
      <div className="mx-auto flex max-w-[92rem] flex-wrap items-center justify-between gap-3">
        <p>
          Сессия истекла или стала недействительной. Чтобы продолжить, выйдите и
          войдите снова.
        </p>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="rounded-lg border-destructive/40 bg-background/80"
          disabled={loading}
          onClick={() => void onLogout()}
        >
          {loading ? "Выход…" : "Выйти"}
        </Button>
      </div>
    </div>
  );
}
