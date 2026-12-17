import { describe, expect, it } from "vitest";

import {
  DIALOG_LIBRARY_LLM_RULES,
  filterDialogExamplesForAgent,
  type DialogExampleForRetrieval,
} from "@/lib/ai-sales/dialog-library-rules";

function ex(
  partial: Partial<DialogExampleForRetrieval> & { id: string }
): DialogExampleForRetrieval {
  return {
    title: partial.title ?? partial.id,
    categoryId: partial.categoryId ?? null,
    funnelStageKey: partial.funnelStageKey ?? null,
    funnelStageTitle: partial.funnelStageTitle ?? null,
    situation: "",
    goal: "",
    aiNotes: "",
    isFeatured: partial.isFeatured ?? false,
    status: partial.status ?? "active",
    turns: partial.turns ?? [],
    ...partial,
  };
}

describe("filterDialogExamplesForAgent", () => {
  it("excludes draft and archived", () => {
    const rows = filterDialogExamplesForAgent([
      ex({ id: "a", status: "active" }),
      ex({ id: "b", status: "draft" }),
      ex({ id: "c", status: "archived" }),
    ]);
    expect(rows.map((r) => r.id)).toEqual(["a"]);
  });

  it("prefers featured and matching funnel stage", () => {
    const rows = filterDialogExamplesForAgent(
      [
        ex({ id: "plain", funnelStageKey: "price" }),
        ex({ id: "feat", funnelStageKey: "other", isFeatured: true }),
        ex({ id: "price-feat", funnelStageKey: "price", isFeatured: true }),
        ex({ id: "price2", funnelStageKey: "price" }),
      ],
      { funnelStageKey: "price", limit: 3 }
    );
    expect(rows.map((r) => r.id)).toEqual([
      "price-feat",
      "plain",
      "price2",
    ]);
    expect(rows.every((r) => r.funnelStageKey === "price")).toBe(true);
  });

  it("documents required LLM rules", () => {
    expect(DIALOG_LIBRARY_LLM_RULES.length).toBeGreaterThanOrEqual(7);
    expect(DIALOG_LIBRARY_LLM_RULES.some((r) => /факты/i.test(r))).toBe(true);
  });
});
