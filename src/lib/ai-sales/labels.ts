import type {
  AgentBehaviorSettings,
  IntegrationStatus,
  KnowledgeMaterialType,
} from "@/lib/ai-sales/types";

export const integrationStatusLabel: Record<IntegrationStatus, string> = {
  not_connected: "Не подключено",
  connected: "Подключено",
  error: "Ошибка",
};

export const knowledgeTypeLabel: Record<KnowledgeMaterialType, string> = {
  fact: "Факт",
  policy: "Правило",
  forbidden: "Запрет",
  dialog_example: "Пример диалога",
  objection_example: "Пример возражения",
  review: "Отзыв",
};

export const knowledgeTypeHint: Record<KnowledgeMaterialType, string> = {
  fact: "Достоверные сведения о школе. Модель может опираться на них как на истину.",
  policy: "Обязательные правила общения и продаж.",
  forbidden: "Формулировки и обещания, которые нельзя использовать.",
  dialog_example:
    "Устаревший плоский тип. Новые примеры создавайте во вкладке «Библиотека диалогов».",
  objection_example:
    "Устаревший плоский тип. Новые примеры создавайте во вкладке «Библиотека диалогов».",
  review: "Отзыв или результат — только с проверенными формулировками.",
};

export const knowledgeCategories = [
  "Школа",
  "Цены",
  "Методика",
  "Преподаватели",
  "Возражения",
  "Примеры",
  "Правила",
  "Запреты",
] as const;

export const toneLabel: Record<AgentBehaviorSettings["tone"], string> = {
  calm: "Спокойный",
  warm: "Тёплый",
  business: "Деловой",
};

export const messageLengthLabel: Record<
  AgentBehaviorSettings["messageLength"],
  string
> = {
  short: "Короткие",
  medium: "Средние",
};

export const initiativeLabel: Record<
  AgentBehaviorSettings["initiative"],
  string
> = {
  low: "Низкая",
  medium: "Средняя",
  high: "Высокая",
};

export const DEFAULT_BEHAVIOR: AgentBehaviorSettings = {
  tone: "warm",
  messageLength: "short",
  questionsPerMessage: 1,
  initiative: "medium",
  generalInstructions:
    "Представляйтесь менеджером онлайн-школы Неодин. Говорите просто и по делу. Не обещайте гарантированный балл ЕГЭ.",
  handoffRules:
    "Передавайте диалог человеку, если клиент просит живого менеджера, готов оплатить, спорит о гарантиях результата или диалог стал конфликтным.",
};

export function newId(prefix: string): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return `${prefix}_${crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}_${Date.now().toString(36)}`;
}

export function emptyStage(partial?: Partial<{ title: string }>) {
  return {
    id: newId("stage"),
    title: partial?.title ?? "Новый этап",
    description: "",
    purpose: "",
    goal: "",
    behavior: "",
    discoverItems: [] as string[],
    allowedQuestions: [] as string[],
    exampleReplies: [] as string[],
    completionConditions: "",
    transitionConditions: "",
    exceptions: "",
  };
}
