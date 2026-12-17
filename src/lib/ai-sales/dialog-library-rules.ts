/**
 * Правила использования библиотеки диалогов будущим LLM-агентом.
 * Структура данных уже готова под retrieval; генерация ответов — отдельный этап.
 */

export const DIALOG_LIBRARY_SOURCE = "dialog_library" as const;
export const SCHOOL_FACTS_SOURCE = "school_facts" as const;

/** Обязательные ограничения при подключении генерации ответов. */
export const DIALOG_LIBRARY_LLM_RULES = [
  "Примеры диалогов не являются источником фактов о школе.",
  "При противоречии факты школы всегда важнее примеров.",
  "Не копировать переписки механически — адаптировать подходы к ситуации.",
  "Учитывать текущий этап воронки (funnelStageKey / funnelStageTitle).",
  "Удачные примеры (isFeatured) имеют более высокий приоритет.",
  "Черновики и архив (status ≠ active) не передавать в контекст модели.",
  "Не передавать всю библиотеку целиком — подбирать несколько релевантных примеров.",
] as const;

export type DialogExampleForRetrieval = {
  id: string;
  title: string;
  categoryId: string | null;
  categoryName?: string | null;
  funnelStageKey: string | null;
  funnelStageTitle: string | null;
  situation: string;
  goal: string;
  aiNotes: string;
  isFeatured: boolean;
  status: "draft" | "active" | "archived";
  turns: Array<{
    author: "parent" | "manager";
    body: string;
    isFeatured: boolean;
    note: string;
  }>;
};

/**
 * Фильтр кандидатов для будущего retrieval (без LLM).
 * Возвращает только активные примеры, с приоритетом featured.
 */
export function filterDialogExamplesForAgent(
  examples: DialogExampleForRetrieval[],
  opts: {
    funnelStageKey?: string | null;
    categoryId?: string | null;
    limit?: number;
  } = {}
): DialogExampleForRetrieval[] {
  const limit = Math.max(1, Math.min(opts.limit ?? 5, 20));
  let rows = examples.filter((e) => e.status === "active");
  if (opts.categoryId) {
    rows = rows.filter((e) => e.categoryId === opts.categoryId);
  }
  const stageKey = opts.funnelStageKey ?? null;
  rows = [...rows].sort((a, b) => {
    if (stageKey) {
      const aMatch = Number(a.funnelStageKey === stageKey);
      const bMatch = Number(b.funnelStageKey === stageKey);
      if (bMatch !== aMatch) return bMatch - aMatch;
    }
    return Number(b.isFeatured) - Number(a.isFeatured);
  });
  return rows.slice(0, limit);
}
