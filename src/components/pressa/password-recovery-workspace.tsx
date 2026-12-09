"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";

import { EmptyState } from "@/components/empty-state";
import { FilterBar } from "@/components/layout/filter-bar";
import { PageHeader } from "@/components/layout/page-header";
import { PersonStatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatDateTime } from "@/lib/format";
import { apiPress, apiPressGet } from "@/lib/store/api-client";
import { cn } from "@/lib/utils";

type StudentRow = {
  id: string;
  fullName: string;
  status: "active" | "paused" | "archived" | string;
  teacherName: string | null;
  phone: string | null;
  telegram: string | null;
  hasAccount: boolean;
  accountEmail: string | null;
};

type CreatedLink = {
  studentId: string;
  fullName: string;
  accountEmail: string;
  resetUrl: string;
  expiresAt: string;
  ttlMinutes: number;
};

function absoluteResetUrl(url: string): string {
  if (/^https?:\/\//i.test(url)) return url;
  if (typeof window === "undefined") return url;
  return new URL(url, window.location.origin).toString();
}

export function PasswordRecoveryWorkspace() {
  const [query, setQuery] = useState("");
  const [rows, setRows] = useState<StudentRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<CreatedLink | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiPressGet<{ students: StudentRow[] }>("students", {
        q: query || undefined,
        bucket: "all",
        sort: "name",
      });
      setRows(data.students);
    } catch (e) {
      toast.error(
        e instanceof Error ? e.message : "Не удалось загрузить учеников"
      );
    } finally {
      setLoading(false);
    }
  }, [query]);

  useEffect(() => {
    const t = window.setTimeout(() => void load(), 200);
    return () => window.clearTimeout(t);
  }, [load]);

  const selected = useMemo(
    () => rows.find((r) => r.id === selectedId) ?? null,
    [rows, selectedId]
  );

  async function createLink() {
    if (!selected) {
      toast.error("Выберите ученика");
      return;
    }
    if (!selected.hasAccount) {
      toast.error("У ученика нет учётной записи для входа");
      return;
    }
    setCreating(true);
    try {
      const result = await apiPress<CreatedLink>(
        "createStudentPasswordResetLink",
        { studentId: selected.id }
      );
      setCreated({
        ...result,
        resetUrl: absoluteResetUrl(result.resetUrl),
      });
      toast.success("Ссылка создана");
    } catch (e) {
      toast.error(
        e instanceof Error ? e.message : "Не удалось создать ссылку"
      );
    } finally {
      setCreating(false);
    }
  }

  async function copyLink() {
    if (!created?.resetUrl) return;
    try {
      await navigator.clipboard.writeText(created.resetUrl);
      toast.success("Ссылка скопирована");
    } catch {
      toast.error("Не удалось скопировать. Выделите ссылку вручную.");
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Восстановление"
        description="Создайте одноразовую ссылку, чтобы ученик сам задал новый пароль. Письмо не отправляется — передайте ссылку лично."
      />

      <FilterBar>
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Имя, телефон, Telegram, email входа…"
          className="max-w-md"
          aria-label="Поиск ученика"
        />
      </FilterBar>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
        <section className="panel overflow-hidden">
          <div className="border-b border-border/70 px-4 py-3">
            <p className="text-sm font-medium">Ученики</p>
            <p className="text-xs text-muted-foreground">
              Выберите ученика с учётной записью.
            </p>
          </div>
          {loading ? (
            <p className="p-4 text-sm text-muted-foreground">Загрузка…</p>
          ) : rows.length === 0 ? (
            <div className="p-4">
              <EmptyState
                title="Никого не найдено"
                description="Измените запрос или проверьте, что ученик есть в школе."
              />
            </div>
          ) : (
            <ul className="max-h-[28rem] divide-y divide-border/60 overflow-y-auto">
              {rows.map((row) => {
                const active = row.id === selectedId;
                return (
                  <li key={row.id}>
                    <button
                      type="button"
                      className={cn(
                        "flex w-full flex-col gap-1 px-4 py-3 text-left transition-colors",
                        active
                          ? "bg-muted/70"
                          : "hover:bg-muted/40"
                      )}
                      onClick={() => {
                        setSelectedId(row.id);
                        setCreated(null);
                      }}
                    >
                      <span className="flex flex-wrap items-center gap-2">
                        <span className="font-medium">{row.fullName}</span>
                        <PersonStatusBadge status={row.status as never} />
                        {!row.hasAccount ? (
                          <span className="text-xs text-muted-foreground">
                            нет входа
                          </span>
                        ) : null}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {[
                          row.accountEmail,
                          row.phone,
                          row.telegram,
                          row.teacherName
                            ? `преп. ${row.teacherName}`
                            : null,
                        ]
                          .filter(Boolean)
                          .join(" · ") || "Контакты не указаны"}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section className="panel space-y-4 p-4">
          <div>
            <p className="text-sm font-medium">Выбранный ученик</p>
            <p className="text-xs text-muted-foreground">
              Проверьте ФИО и email входа перед созданием ссылки.
            </p>
          </div>

          {!selected ? (
            <p className="text-sm text-muted-foreground">
              Выберите ученика слева.
            </p>
          ) : (
            <dl className="grid gap-2 text-sm">
              <div className="flex justify-between gap-3">
                <dt className="text-muted-foreground">ФИО</dt>
                <dd className="text-right font-medium">{selected.fullName}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-muted-foreground">Email входа</dt>
                <dd className="text-right">
                  {selected.accountEmail ?? "нет учётной записи"}
                </dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-muted-foreground">Телефон</dt>
                <dd className="text-right">{selected.phone || "—"}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-muted-foreground">Telegram</dt>
                <dd className="text-right">{selected.telegram || "—"}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-muted-foreground">Преподаватель</dt>
                <dd className="text-right">{selected.teacherName || "—"}</dd>
              </div>
            </dl>
          )}

          <Button
            type="button"
            className="w-full rounded-xl"
            disabled={!selected?.hasAccount || creating}
            onClick={() => void createLink()}
          >
            {creating ? "Создание…" : "Создать ссылку для восстановления"}
          </Button>

          {selected && !selected.hasAccount ? (
            <p className="text-sm text-destructive">
              У этого ученика нет аккаунта для входа. Сначала оформите
              приглашение или регистрацию.
            </p>
          ) : null}

          {created ? (
            <div className="space-y-3 rounded-xl border border-border/80 bg-muted/30 p-3">
              <p className="text-sm font-medium">
                Ссылка для {created.fullName}
              </p>
              <p className="text-xs text-muted-foreground">
                Действует до {formatDateTime(created.expiresAt)} (
                {created.ttlMinutes} мин). Одноразовая. Предыдущие активные
                ссылки этого ученика отозваны.
              </p>
              <Input
                readOnly
                value={created.resetUrl}
                className="font-mono text-xs"
                aria-label="Ссылка восстановления"
                onFocus={(e) => e.currentTarget.select()}
              />
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="outline"
                  className="rounded-xl"
                  onClick={() => void copyLink()}
                >
                  Скопировать ссылку
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  className="rounded-xl"
                  disabled={creating}
                  onClick={() => void createLink()}
                >
                  Создать новую
                </Button>
              </div>
            </div>
          ) : null}
        </section>
      </div>
    </div>
  );
}
