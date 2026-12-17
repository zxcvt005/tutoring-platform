"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Plus,
  Star,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";

import { EmptyState } from "@/components/empty-state";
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
import { newId } from "@/lib/ai-sales/labels";
import { apiPlatform, newIdempotencyKey } from "@/lib/api/platform-client";
import { cn } from "@/lib/utils";

type Category = { id: string; name: string; sortOrder: number };
type ExampleListItem = {
  id: string;
  title: string;
  categoryId: string | null;
  status: string;
  isFeatured: boolean;
  funnelStageKey: string | null;
  funnelStageTitle: string | null;
  updatedAt: string;
};
type Turn = {
  id: string;
  author: "parent" | "manager";
  body: string;
  isFeatured: boolean;
  note: string;
};
type ExampleDetail = {
  id: string;
  title: string;
  categoryId: string | null;
  situation: string;
  goal: string;
  aiNotes: string;
  funnelStageKey: string | null;
  funnelStageTitle: string | null;
  status: string;
  isFeatured: boolean;
  turns: Turn[];
};

const STATUS_LABEL: Record<string, string> = {
  draft: "Черновик",
  active: "Активный",
  archived: "Архив",
};

function emptyTurn(author: "parent" | "manager"): Turn {
  return {
    id: newId("dturn"),
    author,
    body: "",
    isFeatured: false,
    note: "",
  };
}

export function AiSalesDialogLibraryWorkspace() {
  const [categories, setCategories] = useState<Category[]>([]);
  const [examples, setExamples] = useState<ExampleListItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<ExampleDetail | null>(null);
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState("");
  const [filterCategory, setFilterCategory] = useState<string>("all");
  const [filterStatus, setFilterStatus] = useState<string>("all");
  const [filterFunnel, setFilterFunnel] = useState("");
  const [filterFeatured, setFilterFeatured] = useState(false);
  const [newCategoryName, setNewCategoryName] = useState("");

  const loadCategories = useCallback(async () => {
    const res = await apiPlatform<{ categories: Category[] }>(
      "listAiSalesDialogCategories"
    );
    setCategories(res.categories);
  }, []);

  const loadList = useCallback(async () => {
    const res = await apiPlatform<{ examples: ExampleListItem[] }>(
      "listAiSalesDialogExamples",
      {
        query: query.trim() || undefined,
        categoryId: filterCategory === "all" ? null : filterCategory,
        status: filterStatus === "all" ? null : filterStatus,
        featuredOnly: filterFeatured,
        funnelStageKey: filterFunnel.trim() || null,
      }
    );
    setExamples(res.examples);
  }, [query, filterCategory, filterStatus, filterFeatured, filterFunnel]);

  const loadDetail = useCallback(async (id: string) => {
    const res = await apiPlatform<{ example: ExampleDetail }>(
      "getAiSalesDialogExample",
      { id }
    );
    setDetail(res.example);
    setSelectedId(res.example.id);
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        await loadCategories();
        await loadList();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Ошибка загрузки");
      }
    })();
  }, [loadCategories, loadList]);

  const categoryName = useMemo(() => {
    const map = new Map(categories.map((c) => [c.id, c.name]));
    return (id: string | null) => (id ? map.get(id) ?? "—" : "Без категории");
  }, [categories]);

  async function createExample() {
    setBusy(true);
    try {
      const res = await apiPlatform<{ ok: true; id: string }>(
        "saveAiSalesDialogExample",
        {
          title: "Новый диалог",
          status: "draft",
          turns: [
            emptyTurn("parent"),
            emptyTurn("manager"),
          ],
        },
        newIdempotencyKey()
      );
      await loadList();
      await loadDetail(res.id);
      toast.success("Диалог создан");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Не удалось создать");
    } finally {
      setBusy(false);
    }
  }

  async function saveDetail() {
    if (!detail) return;
    setBusy(true);
    try {
      await apiPlatform(
        "saveAiSalesDialogExample",
        {
          id: detail.id,
          title: detail.title,
          categoryId: detail.categoryId,
          situation: detail.situation,
          goal: detail.goal,
          aiNotes: detail.aiNotes,
          funnelStageKey: detail.funnelStageKey,
          funnelStageTitle: detail.funnelStageTitle,
          status: detail.status,
          isFeatured: detail.isFeatured,
          turns: detail.turns,
        },
        newIdempotencyKey()
      );
      await loadList();
      toast.success("Сохранено");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Ошибка сохранения");
    } finally {
      setBusy(false);
    }
  }

  async function removeDetail() {
    if (!detail) return;
    if (!window.confirm("Удалить этот пример диалога?")) return;
    setBusy(true);
    try {
      await apiPlatform(
        "deleteAiSalesDialogExample",
        { id: detail.id },
        newIdempotencyKey()
      );
      setDetail(null);
      setSelectedId(null);
      await loadList();
      toast.message("Диалог удалён");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Ошибка удаления");
    } finally {
      setBusy(false);
    }
  }

  async function addCategory() {
    const name = newCategoryName.trim();
    if (!name) return;
    setBusy(true);
    try {
      await apiPlatform(
        "upsertAiSalesDialogCategory",
        { name },
        newIdempotencyKey()
      );
      setNewCategoryName("");
      await loadCategories();
      toast.success("Категория добавлена");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Ошибка категории");
    } finally {
      setBusy(false);
    }
  }

  async function removeCategory(id: string, name: string) {
    if (!window.confirm(`Удалить категорию «${name}»?`)) return;
    setBusy(true);
    try {
      await apiPlatform(
        "deleteAiSalesDialogCategory",
        { id },
        newIdempotencyKey()
      );
      await loadCategories();
      await loadList();
      toast.message("Категория удалена");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Ошибка удаления");
    } finally {
      setBusy(false);
    }
  }

  function patchDetail(patch: Partial<ExampleDetail>) {
    setDetail((prev) => (prev ? { ...prev, ...patch } : prev));
  }

  function patchTurn(id: string, patch: Partial<Turn>) {
    setDetail((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        turns: prev.turns.map((t) => (t.id === id ? { ...t, ...patch } : t)),
      };
    });
  }

  function moveTurn(id: string, dir: -1 | 1) {
    setDetail((prev) => {
      if (!prev) return prev;
      const idx = prev.turns.findIndex((t) => t.id === id);
      const nextIdx = idx + dir;
      if (idx < 0 || nextIdx < 0 || nextIdx >= prev.turns.length) return prev;
      const turns = [...prev.turns];
      const [item] = turns.splice(idx, 1);
      turns.splice(nextIdx, 0, item);
      return { ...prev, turns };
    });
  }

  function insertTurn(afterIndex: number, author: "parent" | "manager") {
    setDetail((prev) => {
      if (!prev) return prev;
      const turns = [...prev.turns];
      turns.splice(afterIndex + 1, 0, emptyTurn(author));
      return { ...prev, turns };
    });
  }

  function removeTurn(id: string) {
    setDetail((prev) => {
      if (!prev) return prev;
      return { ...prev, turns: prev.turns.filter((t) => t.id !== id) };
    });
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-2">
        <div className="grid min-w-[12rem] flex-1 gap-1.5">
          <Label htmlFor="dlg-search">Поиск</Label>
          <Input
            id="dlg-search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Название или текст реплики…"
          />
        </div>
        <div className="grid gap-1.5">
          <Label>Категория</Label>
          <Select value={filterCategory} onValueChange={(v) => setFilterCategory(v ?? "all")}>
            <SelectTrigger className="min-w-[11rem]">
              <SelectValue>
                {(v) =>
                  v === "all" ? "Все" : categoryName(v === "all" ? null : v)
                }
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Все</SelectItem>
              {categories.map((c) => (
                <SelectItem key={c.id} value={c.id}>
                  {c.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="grid gap-1.5">
          <Label>Статус</Label>
          <Select value={filterStatus} onValueChange={(v) => setFilterStatus(v ?? "all")}>
            <SelectTrigger className="min-w-[9rem]">
              <SelectValue>
                {(v) => (v === "all" ? "Все" : STATUS_LABEL[v] ?? v)}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Все</SelectItem>
              {Object.entries(STATUS_LABEL).map(([k, label]) => (
                <SelectItem key={k} value={k}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="grid min-w-[10rem] gap-1.5">
          <Label htmlFor="dlg-funnel-filter">Этап воронки</Label>
          <Input
            id="dlg-funnel-filter"
            value={filterFunnel}
            onChange={(e) => setFilterFunnel(e.target.value)}
            placeholder="ключ этапа…"
          />
        </div>
        <label className="mb-2 flex items-center gap-2 text-sm">
          <Checkbox
            checked={filterFeatured}
            onCheckedChange={(c) => setFilterFeatured(c === true)}
          />
          Только удачные
        </label>
        <Button
          variant="outline"
          disabled={busy}
          onClick={() => void loadList().catch((e) => toast.error(String(e)))}
        >
          Обновить
        </Button>
        <Button disabled={busy} onClick={() => void createExample()}>
          <Plus className="size-4" />
          Диалог
        </Button>
      </div>

      <div className="rounded-xl border border-border/70 px-3 py-3">
        <p className="mb-2 text-sm font-medium">Категории библиотеки</p>
        <div className="mb-2 flex flex-wrap gap-1.5">
          {categories.map((c) => (
            <Badge key={c.id} variant="secondary" className="gap-1 pr-1">
              {c.name}
              <button
                type="button"
                className="rounded px-1 text-muted-foreground hover:bg-background/80 hover:text-foreground"
                title="Удалить категорию"
                disabled={busy}
                onClick={() => void removeCategory(c.id, c.name)}
              >
                ×
              </button>
            </Badge>
          ))}
        </div>
        <div className="flex flex-wrap gap-2">
          <Input
            value={newCategoryName}
            onChange={(e) => setNewCategoryName(e.target.value)}
            placeholder="Новая категория…"
            className="max-w-xs"
          />
          <Button
            variant="outline"
            size="sm"
            disabled={busy || !newCategoryName.trim()}
            onClick={() => void addCategory()}
          >
            Добавить категорию
          </Button>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(16rem,22rem)_minmax(0,1fr)]">
        <aside className="panel overflow-hidden rounded-xl border border-border/70">
          {examples.length === 0 ? (
            <div className="px-3 py-6">
              <EmptyState
                title="Примеров нет"
                description="Создайте диалог из реплик родителя и менеджера. Это образцы стиля, не факты о школе."
              />
            </div>
          ) : (
            <ul className="divide-y divide-border/60">
              {examples.map((ex) => (
                <li key={ex.id}>
                  <button
                    type="button"
                    onClick={() => void loadDetail(ex.id)}
                    className={cn(
                      "flex w-full flex-col gap-1 px-4 py-3 text-left transition-colors",
                      ex.id === selectedId ? "bg-muted/70" : "hover:bg-muted/40"
                    )}
                  >
                    <span className="flex items-center gap-1.5 font-medium">
                      {ex.isFeatured ? (
                        <Star className="size-3.5 fill-current text-amber-600" />
                      ) : null}
                      {ex.title}
                    </span>
                    <span className="flex flex-wrap gap-1.5">
                      <Badge variant="outline">
                        {STATUS_LABEL[ex.status] ?? ex.status}
                      </Badge>
                      <Badge variant="secondary">
                        {categoryName(ex.categoryId)}
                      </Badge>
                      {ex.funnelStageTitle ? (
                        <Badge variant="outline">{ex.funnelStageTitle}</Badge>
                      ) : null}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </aside>

        <section className="panel space-y-4 rounded-xl border border-border/70 px-4 py-4 sm:px-5">
          {!detail ? (
            <p className="py-10 text-center text-sm text-muted-foreground">
              Выберите диалог или создайте новый.
            </p>
          ) : (
            <>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h2 className="font-display text-lg font-semibold tracking-tight">
                    Редактор диалога
                  </h2>
                  <p className="mt-1 text-sm text-muted-foreground">
                    Примеры для стиля и логики. Не являются фактами о школе.
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() => void saveDetail()}
                  >
                    Сохранить
                  </Button>
                  <Button
                    variant="destructive"
                    size="sm"
                    disabled={busy}
                    onClick={() => void removeDetail()}
                  >
                    <Trash2 className="size-4" />
                    Удалить
                  </Button>
                </div>
              </div>

              <div className="grid gap-1.5">
                <Label>Название</Label>
                <Input
                  value={detail.title}
                  onChange={(e) => patchDetail({ title: e.target.value })}
                />
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div className="grid gap-1.5">
                  <Label>Категория</Label>
                  <Select
                    value={detail.categoryId ?? "none"}
                    onValueChange={(v) =>
                      patchDetail({
                        categoryId: !v || v === "none" ? null : v,
                      })
                    }
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue>
                        {() => categoryName(detail.categoryId)}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">Без категории</SelectItem>
                      {categories.map((c) => (
                        <SelectItem key={c.id} value={c.id}>
                          {c.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="grid gap-1.5">
                  <Label>Статус</Label>
                  <Select
                    value={detail.status}
                    onValueChange={(v) => {
                      if (!v) return;
                      patchDetail({ status: v });
                    }}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue>
                        {(v) => STATUS_LABEL[v] ?? v}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {Object.entries(STATUS_LABEL).map(([k, label]) => (
                        <SelectItem key={k} value={k}>
                          {label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div className="grid gap-1.5">
                  <Label>Этап воронки (ключ)</Label>
                  <Input
                    value={detail.funnelStageKey ?? ""}
                    onChange={(e) =>
                      patchDetail({
                        funnelStageKey: e.target.value || null,
                      })
                    }
                    placeholder="например stage_price"
                  />
                </div>
                <div className="grid gap-1.5">
                  <Label>Этап воронки (название)</Label>
                  <Input
                    value={detail.funnelStageTitle ?? ""}
                    onChange={(e) =>
                      patchDetail({
                        funnelStageTitle: e.target.value || null,
                      })
                    }
                    placeholder="Стоимость"
                  />
                </div>
              </div>

              <div className="grid gap-1.5">
                <Label>Ситуация</Label>
                <Textarea
                  rows={2}
                  value={detail.situation}
                  onChange={(e) => patchDetail({ situation: e.target.value })}
                />
              </div>
              <div className="grid gap-1.5">
                <Label>Цель диалога</Label>
                <Textarea
                  rows={2}
                  value={detail.goal}
                  onChange={(e) => patchDetail({ goal: e.target.value })}
                />
              </div>
              <div className="grid gap-1.5">
                <Label>Инструкции для ИИ</Label>
                <Textarea
                  rows={2}
                  value={detail.aiNotes}
                  onChange={(e) => patchDetail({ aiNotes: e.target.value })}
                  placeholder="Как использовать этот пример: тон, что подчеркнуть…"
                />
              </div>

              <label className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={detail.isFeatured}
                  onCheckedChange={(c) =>
                    patchDetail({ isFeatured: c === true })
                  }
                />
                Удачный пример (выше приоритет для будущего агента)
              </label>

              <div className="space-y-3 border-t border-border/60 pt-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-medium">Переписка</h3>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        patchDetail({
                          turns: [...detail.turns, emptyTurn("parent")],
                        })
                      }
                    >
                      + Родитель
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        patchDetail({
                          turns: [...detail.turns, emptyTurn("manager")],
                        })
                      }
                    >
                      + Менеджер
                    </Button>
                  </div>
                </div>

                {detail.turns.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    Добавьте хотя бы одну реплику — можно сохранить и неполный
                    пример.
                  </p>
                ) : (
                  <ul className="space-y-3">
                    {detail.turns.map((t, idx) => (
                      <li
                        key={t.id}
                        className={cn(
                          "rounded-xl border px-3 py-3",
                          t.author === "manager"
                            ? "border-primary/25 bg-primary/5"
                            : "border-border/70 bg-muted/30"
                        )}
                      >
                        <div className="mb-2 flex flex-wrap items-center gap-2">
                          <Select
                            value={t.author}
                            onValueChange={(v) => {
                              if (v !== "parent" && v !== "manager") return;
                              patchTurn(t.id, { author: v });
                            }}
                          >
                            <SelectTrigger className="w-[9.5rem]">
                              <SelectValue>
                                {(v) =>
                                  v === "manager" ? "Менеджер" : "Родитель"
                                }
                              </SelectValue>
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="parent">Родитель</SelectItem>
                              <SelectItem value="manager">Менеджер</SelectItem>
                            </SelectContent>
                          </Select>
                          <Button
                            type="button"
                            size="icon-sm"
                            variant="ghost"
                            onClick={() => moveTurn(t.id, -1)}
                            disabled={idx === 0}
                          >
                            <ArrowUp className="size-4" />
                          </Button>
                          <Button
                            type="button"
                            size="icon-sm"
                            variant="ghost"
                            onClick={() => moveTurn(t.id, 1)}
                            disabled={idx === detail.turns.length - 1}
                          >
                            <ArrowDown className="size-4" />
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => insertTurn(idx, "parent")}
                          >
                            Вставить ниже
                          </Button>
                          <Button
                            type="button"
                            size="icon-sm"
                            variant="ghost"
                            onClick={() => removeTurn(t.id)}
                          >
                            <Trash2 className="size-4" />
                          </Button>
                        </div>
                        <Textarea
                          rows={3}
                          value={t.body}
                          onChange={(e) =>
                            patchTurn(t.id, { body: e.target.value })
                          }
                          placeholder="Текст реплики…"
                        />
                        <div className="mt-2 space-y-2">
                          <label className="flex items-center gap-2 text-sm">
                            <Checkbox
                              checked={t.isFeatured}
                              onCheckedChange={(c) =>
                                patchTurn(t.id, { isFeatured: c === true })
                              }
                            />
                            Удачная реплика
                          </label>
                          {t.isFeatured || t.note ? (
                            <Input
                              value={t.note}
                              onChange={(e) =>
                                patchTurn(t.id, { note: e.target.value })
                              }
                              placeholder="Почему этот ответ хороший…"
                            />
                          ) : null}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
