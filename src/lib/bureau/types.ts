import type {
  BureauActionStatus,
  BureauPriority,
  BureauStrategyStatus,
} from "@prisma/client";

export type { BureauActionStatus, BureauPriority, BureauStrategyStatus };

export const BUREAU_PRIORITIES = [
  "LOW",
  "NORMAL",
  "HIGH",
  "URGENT",
] as const satisfies readonly BureauPriority[];

export const BUREAU_STRATEGY_STATUSES = [
  "IDEA",
  "ACTIVE",
  "PAUSED",
  "DONE",
  "ARCHIVED",
] as const satisfies readonly BureauStrategyStatus[];

export const BUREAU_ACTION_STATUSES = [
  "TODO",
  "DOING",
  "DONE",
  "SKIPPED",
  "ARCHIVED",
] as const satisfies readonly BureauActionStatus[];

export const BUREAU_PLAN_MODES = [
  "DO",
  "DELEGATE",
  "DECIDE",
  "STRATEGY",
] as const;

export type BureauPlanMode = (typeof BUREAU_PLAN_MODES)[number];

export function isBureauPriority(v: unknown): v is BureauPriority {
  return (
    typeof v === "string" &&
    (BUREAU_PRIORITIES as readonly string[]).includes(v)
  );
}

export function isBureauStrategyStatus(v: unknown): v is BureauStrategyStatus {
  return (
    typeof v === "string" &&
    (BUREAU_STRATEGY_STATUSES as readonly string[]).includes(v)
  );
}

export function isBureauActionStatus(v: unknown): v is BureauActionStatus {
  return (
    typeof v === "string" &&
    (BUREAU_ACTION_STATUSES as readonly string[]).includes(v)
  );
}

export function isBureauPlanMode(v: unknown): v is BureauPlanMode {
  return (
    typeof v === "string" &&
    (BUREAU_PLAN_MODES as readonly string[]).includes(v)
  );
}

export type DailyPlanItemDraft = {
  actionId?: string | null;
  /** Lien vers une BureauStrategy existante */
  strategyId?: string | null;
  title: string;
  why?: string | null;
  mode?: BureauPlanMode;
  assigneeHint?: string | null;
  ventureHint?: string | null;
};

/** Sous-tâches créées en découpant une stratégie (persistées en BureauAction). */
export type StrategyBreakdownTask = {
  strategyId: string;
  title: string;
  dueAt?: string | null;
  assigneeHint?: string | null;
  priority?: "LOW" | "NORMAL" | "HIGH" | "URGENT";
  why?: string | null;
};

export type DailyPlanResult = {
  summary: string;
  items: DailyPlanItemDraft[];
  model: string;
  /** Analyse stratégie / délégation (optionnel) */
  strategyOutlook?: string | null;
  delegations?: {
    task: string;
    to: string;
    why: string;
  }[];
  /** Découpage stratégies → petites tâches à créer */
  strategyBreakdown?: StrategyBreakdownTask[];
};
