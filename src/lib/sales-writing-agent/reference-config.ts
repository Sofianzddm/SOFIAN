/**
 * Configuration rédactionnelle de référence — V1 DÉFINITIVE.
 *
 * GELÉE : gpt-6.2-astra + FREE_WRITING + EDITORIAL + Compact Context + reasoning medium.
 * Writing Library : code conservé, **désactivée** sur free_writing (pas d’injection d’exemples).
 * Décision CEO 2026-12-07 : préférer Astra sans library après benchmark A vs B.
 * Gel technique P0/P1 (2026-12-07) : regen merge · kit idempotent · FACT_STAT — voir
 * SALES_WRITING_TECHNICAL_FREEZE_ID (version.ts). Aucun changement prompt/modèle.
 * Activation app : adminTest uniquement tant que SALES_WRITING_AGENT_ENABLED ≠ on.
 * Rollback : SALES_WRITING_REFERENCE_CONFIG=legacy_c (variante C / examples).
 *
 * Baseline Desktop Astra FREE_WRITING sans editorial = archive de comparaison
 * (astra-free-writing-10-*) — ne pas écraser.
 */

export const SALES_WRITING_REFERENCE_ID =
  "astra_free_writing_editorial_v1" as const;

/** Aligné sur SalesWritingPromptProfile — évite import circulaire avec prompt.ts */
type WritingPromptProfile =
  | "baseline"
  | "no_contradiction"
  | "no_contradiction_with_examples"
  | "free_writing"
  | "compact_context";

export type SalesWritingReferenceMode =
  | "astra_free_writing_editorial"
  | "legacy_c"
  | "off";

function envFlag(name: string): boolean {
  const v = String(process.env[name] || "")
    .trim()
    .toLowerCase();
  return v === "1" || v === "true" || v === "yes" || v === "on";
}

/** Mode référence : défaut astra_free_writing_editorial pour phase validation admin. */
export function getSalesWritingReferenceMode(): SalesWritingReferenceMode {
  const raw = String(process.env.SALES_WRITING_REFERENCE_CONFIG || "")
    .trim()
    .toLowerCase();
  if (
    raw === "legacy" ||
    raw === "legacy_c" ||
    raw === "c" ||
    raw === "rollback"
  ) {
    return "legacy_c";
  }
  if (raw === "off" || raw === "0" || raw === "false") {
    return "off";
  }
  // Défaut phase validation : référence Astra editorial
  if (!raw || raw === "astra" || raw === "astra_free_writing_editorial" || raw === "1") {
    return "astra_free_writing_editorial";
  }
  return "astra_free_writing_editorial";
}

export function isSalesWritingReferenceActive(): boolean {
  return getSalesWritingReferenceMode() === "astra_free_writing_editorial";
}

/**
 * Profil prompt pour un run admin / SWA.
 * - Référence : free_writing (editorial via env / isFreeWritingEditorialEnabled)
 * - Rollback legacy_c : no_contradiction_with_examples
 * - Body explicite writingPromptProfile prime toujours
 */
export function resolveWritingPromptProfile(args: {
  requested?: string | null;
  adminTest?: boolean;
}): WritingPromptProfile {
  const p = String(args.requested || "").trim();
  if (p === "baseline") return "baseline";
  if (p === "no_contradiction") return "no_contradiction";
  if (p === "free_writing") return "free_writing";
  if (p === "compact_context" && args.adminTest) return "compact_context";
  if (p === "no_contradiction_with_examples") {
    return "no_contradiction_with_examples";
  }

  const mode = getSalesWritingReferenceMode();
  if (args.adminTest && mode === "astra_free_writing_editorial") {
    return "free_writing";
  }
  if (mode === "legacy_c") {
    return "no_contradiction_with_examples";
  }
  // Hors admin / flag off path : défaut historique C
  return "no_contradiction_with_examples";
}

/** Compact Context = partie intégrante de la référence free_writing. */
export function shouldUseCompactSalesWritingContext(
  profile: WritingPromptProfile
): boolean {
  if (profile === "compact_context") return true;
  if (profile === "free_writing" && isSalesWritingReferenceActive()) {
    return true;
  }
  return false;
}

/**
 * Reasoning Responses API — medium pour la référence Astra.
 * null = ne pas envoyer le champ (comportement OpenAI défaut).
 */
export function getSalesWritingReasoningEffort():
  | "none"
  | "low"
  | "medium"
  | "high"
  | null {
  const raw = String(process.env.SALES_WRITING_REASONING_EFFORT || "")
    .trim()
    .toLowerCase();
  if (raw === "none" || raw === "low" || raw === "medium" || raw === "high") {
    return raw;
  }
  if (isSalesWritingReferenceActive()) return "medium";
  return null;
}

/** Editorial addendum FREE_WRITING — on en mode référence (sauf forcé off). */
export function shouldEnableFreeWritingEditorial(): boolean {
  if (envFlag("SALES_WRITING_FREE_WRITING_EDITORIAL_OFF")) return false;
  if (envFlag("SALES_WRITING_FREE_WRITING_EDITORIAL")) return true;
  return isSalesWritingReferenceActive();
}

export function describeSalesWritingReference(): {
  id: string;
  mode: SalesWritingReferenceMode;
  modelHint: string;
  prompt: string;
  context: string;
  reasoning: string;
  editorial: boolean;
  /** V1 : toujours false sur free_writing (library code exists, injection off). */
  writingLibrary: boolean;
  globalAgentEnabledRequired: boolean;
} {
  const mode = getSalesWritingReferenceMode();
  return {
    id: SALES_WRITING_REFERENCE_ID,
    mode,
    modelHint: "gpt-6.2-astra (SALES_WRITING_MODEL)",
    prompt: "FREE_WRITING",
    context: "Compact Context",
    reasoning: "medium",
    editorial: shouldEnableFreeWritingEditorial(),
    writingLibrary: false,
    globalAgentEnabledRequired: false,
  };
}

/**
 * V1 définitive : aucune Writing Library sur free_writing / Compact.
 * Le code library + benchmarks admin restent disponibles ; production = [].
 */
export function isFreeWritingLibraryEnabled(): boolean {
  return false;
}
