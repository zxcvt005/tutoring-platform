"use client";

import { useMemo, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { PersistenceNotice } from "@/components/ai-sales/persistence-notice";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import {
  knowledgeCategories,
  knowledgeTypeHint,
  knowledgeTypeLabel,
  newId,
} from "@/lib/ai-sales/labels";
import type {
  KnowledgeMaterial,
  KnowledgeMaterialType,
} from "@/lib/ai-sales/types";
import { cn } from "@/lib/utils";

const TYPES: KnowledgeMaterialType[] = [
  "fact",
  "policy",
  "forbidden",
  "dialog_example",
  "objection_example",
  "review",
];

export function AiSalesKnowledgeWorkspace() {
  const [materials, setMaterials] = useState<KnowledgeMaterial[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [filterType, setFilterType] = useState<KnowledgeMaterialType | "all">(
    "all"
  );

  const filtered = useMemo(
    () =>
      filterType === "all"
        ? materials
        : materials.filter((m) => m.type === filterType),
    [materials, filterType]
  );

  const selected = materials.find((m) => m.id === selectedId) ?? null;

  function addMaterial() {
    const item: KnowledgeMaterial = {
      id: newId("kb"),
      title: "Новый материал",
      category: "Школа",
      type: "fact",
      body: "",
      active: true,
      updatedAt: new Date().toISOString(),
    };
    setMaterials((prev) => [item, ...prev]);
    setSelectedId(item.id);
  }

  function updateSelected(patch: Partial<KnowledgeMaterial>) {
    if (!selected) return;
    setMaterials((prev) =>
      prev.map((m) =>
        m.id === selected.id
          ? { ...m, ...patch, updatedAt: new Date().toISOString() }
          : m
      )
    );
  }

  function removeSelected() {
    if (!selected) return;
    setMaterials((prev) => prev.filter((m) => m.id !== selected.id));
    setSelectedId(null);
    toast.message("Материал удалён локально");
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title="База знаний агента"
        description="Отдельно от учебной базы знаний школы. Типы материалов влияют на то, как ИИ будет их использовать."
        actions={
          <Button onClick={addMaterial}>
            <Plus className="size-4" />
            Материал
          </Button>
        }
      />

      <PersistenceNotice />

      <div className="flex flex-wrap items-center gap-2">
        <Select
          value={filterType}
          onValueChange={(v) =>
            setFilterType((v as KnowledgeMaterialType | "all") ?? "all")
          }
        >
          <SelectTrigger className="min-w-[12rem]">
            <SelectValue>
              {(v) =>
                v === "all"
                  ? "Все типы"
                  : knowledgeTypeLabel[v as KnowledgeMaterialType] ?? "Тип"
              }
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Все типы</SelectItem>
            {TYPES.map((t) => (
              <SelectItem key={t} value={t}>
                {knowledgeTypeLabel[t]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-sm text-muted-foreground">
          {filtered.length} из {materials.length}
        </p>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(16rem,22rem)_minmax(0,1fr)]">
        <aside className="panel overflow-hidden rounded-xl border border-border/70">
          {filtered.length === 0 ? (
            <div className="px-3 py-6">
              <EmptyState
                title="Материалов нет"
                description="Добавьте факты, правила, запреты и примеры. Примеры диалогов не считаются фактами о школе."
              />
            </div>
          ) : (
            <ul className="divide-y divide-border/60">
              {filtered.map((m) => (
                <li key={m.id}>
                  <button
                    type="button"
                    onClick={() => setSelectedId(m.id)}
                    className={cn(
                      "flex w-full flex-col gap-1 px-4 py-3 text-left transition-colors",
                      m.id === selectedId ? "bg-muted/70" : "hover:bg-muted/40"
                    )}
                  >
                    <span className="font-medium">{m.title}</span>
                    <span className="flex flex-wrap gap-1.5">
                      <Badge variant="outline">
                        {knowledgeTypeLabel[m.type]}
                      </Badge>
                      <Badge variant="secondary">{m.category}</Badge>
                      {!m.active ? (
                        <Badge variant="outline">Выкл</Badge>
                      ) : null}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </aside>

        <section className="panel rounded-xl border border-border/70 px-4 py-4 sm:px-5">
          {!selected ? (
            <p className="py-10 text-center text-sm text-muted-foreground">
              Выберите материал или создайте новый.
            </p>
          ) : (
            <div className="space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h2 className="font-display text-lg font-semibold tracking-tight">
                    Редактор материала
                  </h2>
                  <p className="mt-1 max-w-xl text-sm text-muted-foreground">
                    {knowledgeTypeHint[selected.type]}
                  </p>
                </div>
                <Button
                  variant="destructive"
                  size="sm"
                  onClick={removeSelected}
                >
                  <Trash2 className="size-4" />
                  Удалить
                </Button>
              </div>

              <div className="grid gap-1.5">
                <Label htmlFor="kb-title">Название</Label>
                <Input
                  id="kb-title"
                  value={selected.title}
                  onChange={(e) => updateSelected({ title: e.target.value })}
                />
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div className="grid gap-1.5">
                  <Label>Тип</Label>
                  <Select
                    value={selected.type}
                    onValueChange={(v) => {
                      if (!v) return;
                      updateSelected({ type: v as KnowledgeMaterialType });
                    }}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue>
                        {(v) =>
                          knowledgeTypeLabel[v as KnowledgeMaterialType] ??
                          "Тип"
                        }
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {TYPES.map((t) => (
                        <SelectItem key={t} value={t}>
                          {knowledgeTypeLabel[t]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div className="grid gap-1.5">
                  <Label>Категория</Label>
                  <Select
                    value={selected.category}
                    onValueChange={(v) => {
                      if (!v) return;
                      updateSelected({ category: v });
                    }}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {knowledgeCategories.map((c) => (
                        <SelectItem key={c} value={c}>
                          {c}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="grid gap-1.5">
                <Label htmlFor="kb-body">Текст</Label>
                <Textarea
                  id="kb-body"
                  rows={10}
                  value={selected.body}
                  onChange={(e) => updateSelected({ body: e.target.value })}
                  placeholder="Содержание материала…"
                />
              </div>

              <label className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={selected.active}
                  onCheckedChange={(checked) =>
                    updateSelected({ active: checked === true })
                  }
                />
                Материал активен для агента
              </label>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
