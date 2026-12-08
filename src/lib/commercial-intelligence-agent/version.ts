/**
 * Version prompt / pipeline Commercial Intelligence Agent.
 *
 * RÉFÉRENCE FIGÉE — ne pas modifier le prompt ni l'architecture sans décision produit.
 * v4.1-enriched = raisonnement V4 + métriques destinataire / traçabilité / UI techniques.
 */
export const INDIV_SALES_AGENT_PROMPT_VERSION =
  "indiv-sales-v4.1-enriched" as const;

/** Alias explicite : version de référence gelée (bench + prod allowlist). */
export const INDIV_SALES_AGENT_REFERENCE_VERSION =
  INDIV_SALES_AGENT_PROMPT_VERSION;

export const INDIV_SALES_AGENT_VERSION_FROZEN = true as const;
