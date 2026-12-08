/** Version du prompt rédaction pipeline indiv — pour regen ciblée. */
export const INDIV_SALES_PROMPT_VERSION = "indiv-sales-v2.1.3" as const;

export type IndivSalesPromptVersion = typeof INDIV_SALES_PROMPT_VERSION;

export function isCurrentIndivSalesPromptVersion(
  version: string | null | undefined
): boolean {
  return String(version || "").trim() === INDIV_SALES_PROMPT_VERSION;
}
