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

export type DailyPlanItemDraft = {
  actionId?: string | null;
  title: string;
  why?: string | null;
};

export type DailyPlanResult = {
  summary: string;
  items: DailyPlanItemDraft[];
  model: string;
};
