"use client";

import { useState } from "react";

import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

type DialogControlState = {
  paused: boolean;
  owner: "ai_assisted" | "human";
};

/**
 * Список и карточка диалога без демо-переписок.
 * Данные появятся после Avito ingest.
 */
export function AiSalesDialogsWorkspace() {
  const [selected, setSelected] = useState(false);
  const [control, setControl] = useState<DialogControlState>({
    paused: false,
    owner: "ai_assisted",
  });

  return (
    <div className="space-y-5">
      <PageHeader
        title="Диалоги"
        description="Переписки Авито, этапы воронки, факты о клиенте и будущие черновики ИИ."
      />

      <div className="grid gap-4 lg:grid-cols-[minmax(16rem,22rem)_minmax(0,1fr)]">
        <aside className="panel overflow-hidden rounded-xl border border-border/70">
          <div className="border-b border-border/70 px-4 py-3">
            <p className="text-sm font-medium">Список диалогов</p>
            <p className="text-xs text-muted-foreground">0 активных</p>
          </div>
          <div className="px-3 py-8">
            <EmptyState
              title="Диалогов пока нет"
              description="После подключения Messenger API здесь появятся чаты с статусом, этапом воронки и последним сообщением."
            />
          </div>
          <div className="border-t border-border/70 px-3 py-3">
            <button
              type="button"
              onClick={() => setSelected(true)}
              className={cn(
                "w-full rounded-xl border border-dashed border-border/80 px-3 py-2.5 text-left text-sm transition-colors hover:bg-muted/50",
                selected && "border-solid bg-muted/40"
              )}
            >
              Показать макет карточки диалога
              <span className="mt-0.5 block text-xs text-muted-foreground">
                Без сообщений клиентов — только структура интерфейса
              </span>
            </button>
          </div>
        </aside>

        <section className="panel min-h-[28rem] overflow-hidden rounded-xl border border-border/70">
          {!selected ? (
            <div className="flex h-full min-h-[28rem] items-center justify-center px-6">
              <EmptyState
                title="Выберите диалог"
                description="Или откройте макет карточки слева, чтобы увидеть будущую раскладку."
              />
            </div>
          ) : (
            <div className="flex h-full min-h-[28rem] flex-col">
              <div className="flex flex-col gap-3 border-b border-border/70 px-4 py-3 sm:flex-row sm:items-start sm:justify-between">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="font-display text-lg font-semibold tracking-tight">
                      Карточка диалога
                    </h2>
                    <Badge variant="outline">Макет</Badge>
                    <Badge variant="secondary">
                      {control.owner === "human" ? "У человека" : "ИИ-ассистент"}
                    </Badge>
                    {control.paused ? (
                      <Badge variant="outline">На паузе</Badge>
                    ) : null}
                  </div>
                  <p className="text-sm text-muted-foreground">
                    Этап воронки, статус и клиент появятся из backend.
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() =>
                      setControl((c) => ({ ...c, paused: !c.paused }))
                    }
                  >
                    {control.paused ? "Снять паузу" : "Приостановить агента"}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() =>
                      setControl((c) => ({
                        ...c,
                        owner:
                          c.owner === "human" ? "ai_assisted" : "human",
                      }))
                    }
                  >
                    {control.owner === "human"
                      ? "Вернуть ИИ"
                      : "Забрать себе"}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setSelected(false)}
                  >
                    Скрыть макет
                  </Button>
                </div>
              </div>

              <div className="grid flex-1 gap-0 lg:grid-cols-[minmax(0,1.2fr)_minmax(14rem,0.8fr)]">
                <div className="flex min-h-[16rem] flex-col border-b border-border/70 lg:border-r lg:border-b-0">
                  <div className="border-b border-border/60 px-4 py-2 text-xs font-medium tracking-wide text-muted-foreground uppercase">
                    История переписки
                  </div>
                  <div className="flex flex-1 items-center justify-center px-4 py-8 text-center text-sm text-muted-foreground">
                    Сообщения клиента, ИИ и человека появятся здесь. Сейчас
                    история пуста — фиктивные переписки не создаём.
                  </div>
                  <div className="border-t border-border/60 px-4 py-3">
                    <p className="mb-2 text-xs font-medium tracking-wide text-muted-foreground uppercase">
                      Черновик ИИ
                    </p>
                    <div className="rounded-xl border border-dashed border-border/80 bg-muted/20 px-3 py-3 text-sm text-muted-foreground">
                      Предложенный ответ появится после генерации и будет ждать
                      подтверждения в Telegram.
                    </div>
                  </div>
                </div>

                <div className="space-y-4 px-4 py-4">
                  <div>
                    <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                      Клиент
                    </p>
                    <p className="mt-1 text-sm text-muted-foreground">
                      Имя, класс, цель и другие факты — из структурированной
                      памяти.
                    </p>
                  </div>
                  <div>
                    <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                      Этап воронки
                    </p>
                    <p className="mt-1 text-sm text-muted-foreground">
                      Текущий этап и условия перехода задаются в разделе
                      «Воронки».
                    </p>
                  </div>
                  <div>
                    <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                      Возражения и договорённости
                    </p>
                    <p className="mt-1 text-sm text-muted-foreground">
                      Пока пусто.
                    </p>
                  </div>
                </div>
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
