"use client";

import { PageHeader } from "@/components/layout/page-header";

const METRICS = [
  {
    label: "Диалоги",
    value: "—",
    hint: "Всего и за период — после ingest Авито",
  },
  {
    label: "Подтверждённые черновики",
    value: "—",
    hint: "Одобрено в Telegram / на сайте",
  },
  {
    label: "Отклонённые черновики",
    value: "—",
    hint: "Отклонено без отправки",
  },
  {
    label: "Отредактированные ответы",
    value: "—",
    hint: "Человек изменил текст перед отправкой",
  },
  {
    label: "Запросы на пробное",
    value: "—",
    hint: "По событиям воронки",
  },
  {
    label: "Передачи человеку",
    value: "—",
    hint: "Handoff и ручной перехват",
  },
] as const;

export function AiSalesAnalyticsWorkspace() {
  return (
    <div className="space-y-5">
      <PageHeader
        title="Аналитика"
        description="Простые показатели эффективности ИИ-менеджера. Архитектура событий рассчитана на расширение."
      />

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {METRICS.map((m) => (
          <div
            key={m.label}
            className="panel rounded-xl border border-border/70 px-4 py-3"
          >
            <p className="text-[0.7rem] font-semibold tracking-[0.08em] text-muted-foreground uppercase">
              {m.label}
            </p>
            <p className="font-display mt-2 text-3xl font-semibold tabular-nums tracking-tight">
              {m.value}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">{m.hint}</p>
          </div>
        ))}
      </div>

      <section className="panel rounded-xl border border-border/70 px-5 py-8 text-center">
        <h2 className="font-display text-lg font-semibold tracking-tight">
          Переходы по этапам воронки
        </h2>
        <p className="mx-auto mt-2 max-w-lg text-sm text-muted-foreground">
          Воронка и события stage_entered / stage_left появятся после
          публикации воронки и обработки диалогов. Сейчас график не строится —
          нет данных и нет фиктивной статистики.
        </p>
      </section>
    </div>
  );
}
