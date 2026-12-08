/**
 * Version prompt / writing — indépendante de CI V4.1 et de indiv-sales-v2.
 * FIGÉE pour validation opérationnelle admin (ne pas faire évoluer sans validation humaine).
 *
 * Référence rédactionnelle V1 définitive (adminTest / déploiement progressif) :
 *   gpt-6.2-astra + FREE_WRITING + EDITORIAL + Compact Context + reasoning medium
 *   Writing Library désactivée (pas d’injection d’exemples)
 *   → voir reference-config.ts (SALES_WRITING_REFERENCE_ID)
 *
 * Gel technique P0/P1 (2026-12-07) — sans changement prompt/modèle/archi :
 *   regenerate-one merge safe · kit post-process idempotent · FACT_STAT_PLATFORM_MISMATCH
 *   séparation Compact (Brand / Talent / CRM / CI / hypothèses fit)
 *   → SALES_WRITING_TECHNICAL_FREEZE_ID
 *
 * Archive rollback / comparaison :
 *   Desktop astra-free-writing-10-* (baseline sans editorial)
 *   Desktop astra-editorial-vs-library-* (A retenu vs B library)
 *   SALES_WRITING_REFERENCE_CONFIG=legacy_c → variante C + examples
 */
export const SALES_WRITING_PROMPT_VERSION = "sales-writing-v1.1.2-frozen";

/** Marqueur explicite : version gelée pour campagne de tests manuels. */
export const SALES_WRITING_FROZEN = true as const;

/**
 * Gel technique post-audit BMW + décision V1 sans Writing Library.
 * Prompt / modèle / Compact / editorial inchangés ; library code conservé, off.
 */
export const SALES_WRITING_TECHNICAL_FREEZE_ID =
  "v1-astra-editorial-compact-no-library-2026-12-07" as const;

/** Baseline figée pour comparaison A. */
export const SALES_WRITING_BASELINE_PROMPT_VERSION = "sales-writing-v1.0.0";
