/**
 * Sélection de modèles par tier — configurable via env.
 */

import type { ComplexityTier } from "./preflight";

export function getCommercialIntelModel(): string {
  return (
    String(process.env.COMMERCIAL_INTEL_MODEL || "").trim() || "gpt-5.2"
  );
}

export function getCommercialIntelSimpleModel(): string {
  return (
    String(process.env.COMMERCIAL_INTEL_MODEL_SIMPLE || "").trim() ||
    "gpt-4.1-mini"
  );
}

export function getCommercialIntelComplexModel(): string {
  return (
    String(process.env.COMMERCIAL_INTEL_MODEL_COMPLEX || "").trim() ||
    getCommercialIntelModel()
  );
}

export function modelForTier(tier: ComplexityTier): string | null {
  if (tier === "empty") return null;
  if (tier === "simple") return getCommercialIntelSimpleModel();
  return getCommercialIntelComplexModel();
}

/** Budget USD max par tier (soft → partial + MANUAL_REVIEW). */
export function budgetUsdForTier(tier: ComplexityTier): number {
  if (tier === "empty") return 0;
  if (tier === "simple") {
    return Number(process.env.COMMERCIAL_INTEL_BUDGET_SIMPLE_USD || "") || 0.08;
  }
  // Complexe : cible 0,15–0,30 $ — priorité exactitude / exhaustivité.
  return Number(process.env.COMMERCIAL_INTEL_BUDGET_COMPLEX_USD || "") || 0.3;
}

export function maxToolCallsForTier(tier: ComplexityTier): number {
  if (tier === "simple") {
    return Number(process.env.COMMERCIAL_INTEL_MAX_TOOLS_SIMPLE || "") || 12;
  }
  // Plus de marge pour approfondir hors preflight.
  return Number(process.env.COMMERCIAL_INTEL_MAX_TOOLS_COMPLEX || "") || 28;
}
