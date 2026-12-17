"use client";

import { useMemo, useState } from "react";
import { ChevronDown, ChevronUp, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { PersistenceNotice } from "@/components/ai-sales/persistence-notice";
import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { emptyStage, newId } from "@/lib/ai-sales/labels";
import type { FunnelPublished, FunnelStage } from "@/lib/ai-sales/types";
import { cn } from "@/lib/utils";

function linesToList(value: string): string[] {
  return value
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
}

function listToLines(items: string[]): string {
  return items.join("\n");
}

export function AiSalesFunnelsWorkspace() {
  const [funnelName, setFunnelName] = useState("Продажи Авито");
  const [stages, setStages] = useState<FunnelStage[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [published, setPublished] = useState<FunnelPublished>(null);
  const [dirty, setDirty] = useState(false);

  const selected = useMemo(
    () => stages.find((s) => s.id === selectedId) ?? null,
    [stages, selectedId]
  );

  function touch(next: FunnelStage[]) {
    setStages(next);
    setDirty(true);
  }

  function addStage() {
    const stage = emptyStage({
      title: `Этап ${stages.length + 1}`,
    });
    touch([...stages, stage]);
    setSelectedId(stage.id);
  }

  function updateSelected(patch: Partial<FunnelStage>) {
    if (!selected) return;
    touch(
      stages.map((s) => (s.id === selected.id ? { ...s, ...patch } : s))
    );
  }

  function moveStage(id: string, dir: -1 | 1) {
    const idx = stages.findIndex((s) => s.id === id);
    const nextIdx = idx + dir;
    if (idx < 0 || nextIdx < 0 || nextIdx >= stages.length) return;
    const next = [...stages];
    const [item] = next.splice(idx, 1);
    next.splice(nextIdx, 0, item);
    touch(next);
  }

  function removeStage(id: string) {
    const next = stages.filter((s) => s.id !== id);
    touch(next);
    if (selectedId === id) setSelectedId(next[0]?.id ?? null);
  }

  function publish() {
    if (stages.length === 0) {
      toast.error("Добавьте хотя бы один этап перед публикацией");
      return;
    }
    const version = (published?.version ?? 0) + 1;
    setPublished({
      version,
      name: funnelName.trim() || "Воронка",
      stages: stages.map((s) => ({ ...s })),
      publishedAt: new Date().toISOString(),
    });
    setDirty(false);
    toast.message("Версия отмечена как опубликованная в браузере", {
      description: "На сервер пока ничего не отправляется.",
    });
  }

  function resetDraftFromPublished() {
    if (!published) return;
    setFunnelName(published.name);
    const cloned = published.stages.map((s) => ({
      ...s,
      id: newId("stage"),
      discoverItems: [...s.discoverItems],
      allowedQuestions: [...s.allowedQuestions],
      exampleReplies: [...s.exampleReplies],
    }));
    setStages(cloned);
    setSelectedId(cloned[0]?.id ?? null);
    setDirty(false);
    toast.message("Черновик восстановлен из опубликованной версии (локально)");
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title="Воронки"
        description="Редактируемые этапы общения. Черновик и опубликованная версия разделены."
        actions={
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={addStage}>
              <Plus className="size-4" />
              Этап
            </Button>
            <Button onClick={publish} disabled={stages.length === 0}>
              Опубликовать версию
            </Button>
          </div>
        }
      />

      <PersistenceNotice />

      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={dirty ? "secondary" : "outline"}>
          {dirty ? "Черновик изменён" : "Черновик без несохранённых отличий"}
        </Badge>
        {published ? (
          <Badge variant="outline">
            Опубликовано: v{published.version} ·{" "}
            {new Date(published.publishedAt).toLocaleString("ru-RU")}
          </Badge>
        ) : (
          <Badge variant="outline">Опубликованной версии ещё нет</Badge>
        )}
        {published ? (
          <Button variant="ghost" size="sm" onClick={resetDraftFromPublished}>
            Вернуть черновик к опубликованному
          </Button>
        ) : null}
      </div>

      <div className="grid gap-2 sm:max-w-md">
        <Label htmlFor="funnel-name">Название воронки</Label>
        <Input
          id="funnel-name"
          value={funnelName}
          onChange={(e) => {
            setFunnelName(e.target.value);
            setDirty(true);
          }}
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(14rem,18rem)_minmax(0,1fr)]">
        <aside className="panel overflow-hidden rounded-xl border border-border/70">
          <div className="border-b border-border/70 px-4 py-3">
            <p className="text-sm font-medium">Этапы ({stages.length})</p>
            <p className="text-xs text-muted-foreground">
              Порядок = последовательность воронки
            </p>
          </div>
          {stages.length === 0 ? (
            <div className="px-4 py-8 text-center text-sm text-muted-foreground">
              Этапов нет. Добавьте первый — например «Выявление потребности».
            </div>
          ) : (
            <ul className="divide-y divide-border/60">
              {stages.map((stage, index) => {
                const active = stage.id === selectedId;
                return (
                  <li key={stage.id}>
                    <button
                      type="button"
                      onClick={() => setSelectedId(stage.id)}
                      className={cn(
                        "flex w-full items-start gap-2 px-3 py-2.5 text-left text-sm transition-colors",
                        active ? "bg-muted/70" : "hover:bg-muted/40"
                      )}
                    >
                      <span className="mt-0.5 w-5 shrink-0 tabular-nums text-muted-foreground">
                        {index + 1}.
                      </span>
                      <span className="min-w-0 flex-1 font-medium">
                        {stage.title || "Без названия"}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </aside>

        <section className="panel rounded-xl border border-border/70 px-4 py-4 sm:px-5">
          {!selected ? (
            <p className="py-10 text-center text-sm text-muted-foreground">
              Выберите этап слева или создайте новый.
            </p>
          ) : (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-display text-lg font-semibold tracking-tight">
                  Редактор этапа
                </h2>
                <div className="flex flex-wrap gap-1.5">
                  <Button
                    variant="outline"
                    size="icon-sm"
                    aria-label="Выше"
                    onClick={() => moveStage(selected.id, -1)}
                  >
                    <ChevronUp className="size-4" />
                  </Button>
                  <Button
                    variant="outline"
                    size="icon-sm"
                    aria-label="Ниже"
                    onClick={() => moveStage(selected.id, 1)}
                  >
                    <ChevronDown className="size-4" />
                  </Button>
                  <Button
                    variant="destructive"
                    size="icon-sm"
                    aria-label="Удалить этап"
                    onClick={() => removeStage(selected.id)}
                  >
                    <Trash2 className="size-4" />
                  </Button>
                </div>
              </div>

              <Field
                label="Название"
                value={selected.title}
                onChange={(v) => updateSelected({ title: v })}
              />
              <Area
                label="Описание"
                value={selected.description}
                onChange={(v) => updateSelected({ description: v })}
              />
              <Area
                label="Зачем существует этап"
                value={selected.purpose}
                onChange={(v) => updateSelected({ purpose: v })}
              />
              <Area
                label="Основная цель"
                value={selected.goal}
                onChange={(v) => updateSelected({ goal: v })}
              />
              <Area
                label="Как агент должен себя вести"
                value={selected.behavior}
                onChange={(v) => updateSelected({ behavior: v })}
              />
              <Area
                label="Что выяснить (по одному пункту на строку)"
                value={listToLines(selected.discoverItems)}
                onChange={(v) =>
                  updateSelected({ discoverItems: linesToList(v) })
                }
              />
              <Area
                label="Какие вопросы можно задавать (по одному на строку)"
                value={listToLines(selected.allowedQuestions)}
                onChange={(v) =>
                  updateSelected({ allowedQuestions: linesToList(v) })
                }
              />
              <Area
                label="Примеры хороших ответов (по одному на строку)"
                value={listToLines(selected.exampleReplies)}
                onChange={(v) =>
                  updateSelected({ exampleReplies: linesToList(v) })
                }
              />
              <Area
                label="Условия завершения этапа"
                value={selected.completionConditions}
                onChange={(v) => updateSelected({ completionConditions: v })}
              />
              <Area
                label="Условия перехода к следующему этапу"
                value={selected.transitionConditions}
                onChange={(v) => updateSelected({ transitionConditions: v })}
              />
              <Area
                label="Возможные исключения"
                value={selected.exceptions}
                onChange={(v) => updateSelected({ exceptions: v })}
              />
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

function fieldId(label: string): string {
  return `funnel-field-${label.length}-${label.slice(0, 24).replace(/\s+/g, "-")}`;
}

function Field({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  const id = fieldId(label);
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} value={value} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}

function Area({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  const id = fieldId(`area-${label}`);
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Textarea
        id={id}
        value={value}
        rows={3}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}
