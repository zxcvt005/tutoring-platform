/** Типы UI/домена ИИ-отдела продаж (без backend). */

export type IntegrationStatus = "not_connected" | "connected" | "error";

export type AgentRunMode = "approval_required" | "paused";

export type ConversationOwner = "ai_assisted" | "human";

export type ConversationStatus =
  | "new"
  | "active"
  | "awaiting_approval"
  | "paused"
  | "human"
  | "closed";

export type KnowledgeMaterialType =
  | "fact"
  | "policy"
  | "forbidden"
  | "dialog_example"
  | "objection_example"
  | "review";

export type FunnelStage = {
  id: string;
  title: string;
  description: string;
  purpose: string;
  goal: string;
  behavior: string;
  /** Что выяснить — по одному пункту на строку в UI */
  discoverItems: string[];
  allowedQuestions: string[];
  exampleReplies: string[];
  completionConditions: string;
  transitionConditions: string;
  exceptions: string;
};

export type FunnelDraft = {
  id: string;
  name: string;
  stages: FunnelStage[];
  updatedAt: string | null;
};

export type FunnelPublished = {
  version: number;
  name: string;
  stages: FunnelStage[];
  publishedAt: string;
} | null;

export type KnowledgeMaterial = {
  id: string;
  title: string;
  category: string;
  type: KnowledgeMaterialType;
  body: string;
  active: boolean;
  updatedAt: string;
};

export type AgentBehaviorSettings = {
  tone: "calm" | "warm" | "business";
  messageLength: "short" | "medium";
  questionsPerMessage: 1 | 2;
  initiative: "low" | "medium" | "high";
  generalInstructions: string;
  handoffRules: string;
};

export type AiSalesAvitoNavItem = {
  href: string;
  label: string;
};
