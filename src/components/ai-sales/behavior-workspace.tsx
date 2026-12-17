"use client";

import { useState } from "react";
import { toast } from "sonner";

import { PersistenceNotice } from "@/components/ai-sales/persistence-notice";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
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
  DEFAULT_BEHAVIOR,
  initiativeLabel,
  messageLengthLabel,
  toneLabel,
} from "@/lib/ai-sales/labels";
import type { AgentBehaviorSettings } from "@/lib/ai-sales/types";

export function AiSalesBehaviorWorkspace() {
  const [settings, setSettings] =
    useState<AgentBehaviorSettings>(DEFAULT_BEHAVIOR);

  function patch<K extends keyof AgentBehaviorSettings>(
    key: K,
    value: AgentBehaviorSettings[K]
  ) {
    setSettings((prev) => ({ ...prev, [key]: value }));
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title="Поведение"
        description="Общие правила ИИ-менеджера для канала Авито. Режим отправки в v1 — только с подтверждением."
        actions={
          <Button
            onClick={() =>
              toast.message("Настройки отмечены локально", {
                description: "Сохранение на сервер появится с backend.",
              })
            }
          >
            Сохранить локально
          </Button>
        }
      />

      <PersistenceNotice />

      <div className="panel max-w-3xl space-y-5 rounded-xl border border-border/70 px-4 py-5 sm:px-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="grid gap-1.5">
            <Label>Тон общения</Label>
            <Select
              value={settings.tone}
              onValueChange={(v) => {
                if (!v) return;
                patch("tone", v as AgentBehaviorSettings["tone"]);
              }}
            >
              <SelectTrigger className="w-full">
                <SelectValue>
                  {(v) =>
                    toneLabel[v as AgentBehaviorSettings["tone"]] ?? "Тон"
                  }
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {(Object.keys(toneLabel) as AgentBehaviorSettings["tone"][]).map(
                  (k) => (
                    <SelectItem key={k} value={k}>
                      {toneLabel[k]}
                    </SelectItem>
                  )
                )}
              </SelectContent>
            </Select>
          </div>

          <div className="grid gap-1.5">
            <Label>Длина сообщений</Label>
            <Select
              value={settings.messageLength}
              onValueChange={(v) => {
                if (!v) return;
                patch(
                  "messageLength",
                  v as AgentBehaviorSettings["messageLength"]
                );
              }}
            >
              <SelectTrigger className="w-full">
                <SelectValue>
                  {(v) =>
                    messageLengthLabel[
                      v as AgentBehaviorSettings["messageLength"]
                    ] ?? "Длина"
                  }
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {(
                  Object.keys(
                    messageLengthLabel
                  ) as AgentBehaviorSettings["messageLength"][]
                ).map((k) => (
                  <SelectItem key={k} value={k}>
                    {messageLengthLabel[k]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="grid gap-1.5">
            <Label>Вопросов в одном сообщении</Label>
            <Select
              value={String(settings.questionsPerMessage)}
              onValueChange={(v) => {
                if (v !== "1" && v !== "2") return;
                patch("questionsPerMessage", Number(v) as 1 | 2);
              }}
            >
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="1">1</SelectItem>
                <SelectItem value="2">2</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="grid gap-1.5">
            <Label>Инициативность</Label>
            <Select
              value={settings.initiative}
              onValueChange={(v) => {
                if (!v) return;
                patch("initiative", v as AgentBehaviorSettings["initiative"]);
              }}
            >
              <SelectTrigger className="w-full">
                <SelectValue>
                  {(v) =>
                    initiativeLabel[
                      v as AgentBehaviorSettings["initiative"]
                    ] ?? "Инициативность"
                  }
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {(
                  Object.keys(
                    initiativeLabel
                  ) as AgentBehaviorSettings["initiative"][]
                ).map((k) => (
                  <SelectItem key={k} value={k}>
                    {initiativeLabel[k]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        <div className="grid gap-1.5">
          <Label htmlFor="general-instructions">Общие инструкции</Label>
          <Textarea
            id="general-instructions"
            rows={5}
            value={settings.generalInstructions}
            onChange={(e) => patch("generalInstructions", e.target.value)}
          />
        </div>

        <div className="grid gap-1.5">
          <Label htmlFor="handoff-rules">Правила передачи человеку</Label>
          <Textarea
            id="handoff-rules"
            rows={5}
            value={settings.handoffRules}
            onChange={(e) => patch("handoffRules", e.target.value)}
          />
        </div>

        <div className="rounded-xl border border-border/70 bg-muted/25 px-3.5 py-3 text-sm text-muted-foreground">
          Автономная отправка сообщений в первой версии не включается. Даже после
          подключения LLM ответы будут уходить клиенту только после вашего
          подтверждения в Telegram.
        </div>
      </div>
    </div>
  );
}
