/**
 * Modèle rédaction — GPT-5.2 par défaut (configurable).
 */

export function getSalesWritingModel(): string {
  return (
    String(process.env.SALES_WRITING_MODEL || "").trim() || "gpt-5.2"
  );
}

export function getSalesWritingRewriteModel(): string {
  return (
    String(process.env.SALES_WRITING_REWRITE_MODEL || "").trim() ||
    getSalesWritingModel()
  );
}

/** Soft budget USD (alerte métriques, pas de soft-fail silencieux). */
export function salesWritingSoftBudgetUsd(): number {
  return Number(process.env.SALES_WRITING_BUDGET_USD || "") || 0.05;
}
