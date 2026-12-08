import type { IndivSenderVoice } from "@/lib/indiv-sales-copy/sender-voice";

export type SalesWritingLanguage = "fr" | "en";

export type SalesWritingDecision =
  | "DRAFT_READY"
  | "NEEDS_REWRITE"
  | "NO_RELEVANT_ANGLE"
  | "BLOCKED";

export type SalesWritingCertainty =
  | "confirmed"
  | "probable"
  | "hypothesis"
  | "unknown";

export type StrategicFactKind =
  | "upcoming_brief"
  | "annual_recommendation"
  | "accepted_meeting"
  | "inbound_request"
  | "commercial_opening"
  | "paid_opportunity"
  | "other";

export type WritingStrategicFact = {
  kind: StrategicFactKind;
  summary: string;
  date?: string | null;
  scope?: string | null;
  certainty: SalesWritingCertainty;
  sourceRefs: string[];
};

export type RecipientWritingScope = {
  email: string;
  name?: string | null;
  /** Relation avec CE destinataire uniquement — jamais un autre salarié. */
  relationshipSummary: string;
  familiarity: "cold" | "warm" | "ongoing" | "client" | "former";
  useTutoiement: boolean;
  /** Protections multi-sollicitation (même personne / même thread). */
  multiSolicitGuard: string[];
};

export type WritingEconomyGuard = {
  preferPaidOpportunities: boolean;
  /** Ne jamais proposer gifting auto suite à un historique gifting. */
  banAutoFreeGifting: boolean;
  /** Contraintes budgétaires anciennes ≠ restriction générale. */
  budgetConstraintScopeNote: string;
  /** Délégation Ambre prêts / giftings. */
  ambreDelegationNote: string;
};

export type WritingLibraryExample = {
  id: string;
  language: SalesWritingLanguage;
  voice: IndivSenderVoice;
  initialDraft: string;
  correctedDraft: string;
  note?: string | null;
  correctionComment?: string | null;
  /** Faits anonymisés / style only — jamais faits d’une autre mission. */
  styleLessons: string[];
};

export type SalesWritingContextBundle = {
  language: SalesWritingLanguage;
  brandName: string;
  talentName: string;
  talentInstagramHtml?: string | null;
  mediaKitUrl?: string | null;
  senderVoice: IndivSenderVoice;
  senderFirstName: string;
  historyTier: string;
  recipients: RecipientWritingScope[];
  /** Faits stratégiques CI — conservés avec refs / date / scope / certitude. */
  strategicFacts: WritingStrategicFact[];
  economy: WritingEconomyGuard;
  /** Snapshot CI compressé (Leyna) — jamais Gmail raw pour Joey. */
  commercialIntelSummary: string;
  brandContextBlock: string;
  talentBlock: string;
  selectedAngleBrief: string;
  antiRepetitionBlock: string;
  libraryExamples: WritingLibraryExample[];
  joeyCold: boolean;
  /** Zéro contenu Gmail si Joey. */
  gmailForbidden: boolean;
  /**
   * Stats CRM structurées (plateforme / métrique / période) — source de vérité
   * pour le QC factuel. Ne pas y mettre le brief rédactionnel (peut être contaminé).
   */
  factualReferenceBlock?: string | null;
};

export type SalesWritingDraftResult = {
  decision: SalesWritingDecision;
  subject: string;
  bodyHtml: string;
  bodyText: string;
  language: SalesWritingLanguage;
  angleUsed: string;
  /** Arbitrage commercial (même appel LLM) — exposé côté technique. */
  commercialOpportunityChosen: string;
  commercialOpportunityReason: string;
  commercialOpportunityFacts: string[];
  rewriteCount: number;
  qc: {
    passed: boolean;
    blocking: string[];
    warnings: string[];
  };
  blockedReason?: string | null;
  noAngleReason?: string | null;
  metrics: SalesWritingRunMetrics;
  promptVersion: string;
  model: string;
  /** Comparaison : ne pas écrire comme brouillon actif. */
  isComparisonOnly?: boolean;
  /** Admin only — entrées/sorties brutes LLM. */
  rawLlmIo?: SalesWritingRawLlmIoCapture | null;
};

export type SalesWritingRunMetrics = {
  model: string;
  durationMs: number;
  llmCalls: number;
  rewriteCount: number;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
  softBudgetUsd: number;
  overBudget: boolean;
};

export type RunSalesWritingAgentArgs = {
  context: SalesWritingContextBundle;
  adminTest?: boolean;
  comparisonOnly?: boolean;
  /** Feedback QC pour réécriture forcée. */
  correctionFeedback?: string | null;
  /** Profil prompt : baseline (A) | no_contradiction (B) | C | free_writing (D) | compact_context (expérimental). */
  promptProfile?:
    | "baseline"
    | "no_contradiction"
    | "no_contradiction_with_examples"
    | "free_writing"
    | "compact_context";
  /** Admin only : capturer entrées/sorties brutes LLM (1er appel + rewrite). */
  captureRawLlmIo?: boolean;
  /**
   * Reasoning effort Responses API (expérimental — comparaison uniquement).
   * null/undefined = non fourni (comportement prod inchangé).
   */
  reasoningEffort?: "none" | "low" | "medium" | "high" | null;
};

/** Trace admin restreinte — 1er appel + rewrite éventuel. */
export type SalesWritingRawLlmIoCapture = {
  passes: Array<{
    pass: number;
    model: string;
    systemPrompt: string;
    userPrompt: string;
    rawResponseText: string;
    parsedJson: unknown;
  }>;
};
