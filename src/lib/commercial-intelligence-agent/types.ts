/**
 * Commercial Intelligence Agent — types runtime.
 */

export type CommercialIntelDecision =
  | "PROCEED"
  | "ADAPT"
  | "MANUAL_REVIEW"
  | "BLOCK";

export type CommercialIntelScanStatus =
  | "ok"
  | "empty"
  | "partial"
  | "failed";

export type CommercialIntelProgressStep =
  | "cache_check"
  | "preflight"
  | "contacts"
  | "gmail_search"
  | "thread_read"
  | "analysis"
  | "synthesis_done"
  | "drafting";

export type CommercialIntelProgress = {
  step: CommercialIntelProgressStep;
  label: string;
  at: string;
  detail?: string | null;
};

export type CommercialIntelContact = {
  name: string;
  email: string | null;
  role: string | null;
  proximity: string | null;
  notes: string | null;
};

export type CommercialIntelCoverage = {
  searchesPerformed: number;
  messagesListed: number;
  messagesRead: number;
  threadsRead: number;
  periodStart: string | null;
  periodEnd: string | null;
  incomplete: boolean;
};

/** Cycle de vie d'une collaboration / proposition (V5). */
export type CommercialIntelCollaborationStatus =
  | "PROPOSED"
  | "DISCUSSING"
  | "CONFIRMED"
  | "DELIVERED"
  | "COMPLETED"
  | "REJECTED"
  | "UNKNOWN";

export type CommercialIntelCollaborationKind =
  | "PAID"
  | "GIFTING"
  | "IN_KIND"
  | "UNKNOWN";

export type CommercialIntelCollaborationOutcome = {
  summary: string;
  status: CommercialIntelCollaborationStatus;
  kind: CommercialIntelCollaborationKind;
  /** Date réelle sourcée — jamais inventée (pas de 1er janvier par défaut). */
  date: string | null;
  sourceThreadId: string | null;
  sourceMessageId: string | null;
};

export type CommercialIntelIntermediaryType =
  | "AGENCY"
  | "DISTRIBUTOR"
  | "SUBSIDIARY"
  | "PARTNER"
  | "UNKNOWN";

export type CommercialIntelIntermediary = {
  name: string;
  type: CommercialIntelIntermediaryType;
  market: string | null;
  role: string | null;
  emails: string[];
  notes: string | null;
};

export type CommercialIntelDemandKind =
  | "INBOUND_NEEDS_REPLY"
  | "OUTBOUND_AWAITING_REPLY"
  | "ACTIVE_NEGOTIATION"
  | "HISTORICAL_UNRESOLVED"
  | "COMPLETED_COLLAB"
  | "OUTBOUND_FOLLOWUP";

export type CommercialIntelDemandItem = {
  summary: string;
  kind: CommercialIntelDemandKind;
  date: string | null;
  sourceThreadId: string | null;
};

export type CommercialIntelEvidenceState =
  | "established"
  | "not_established"
  | "contradicted";

export type CommercialIntelEvidenceClaim = {
  claim: string;
  topic: "budget" | "gifting" | "paid" | "optout" | "other";
  state: CommercialIntelEvidenceState;
  sourceThreadIds: string[];
  note: string | null;
};

export type CommercialIntelAnalysis = {
  brandId: string;
  analyzedAt: string;
  scanStatus: CommercialIntelScanStatus;
  coverage: CommercialIntelCoverage;
  relationshipStatus: string;
  contacts: CommercialIntelContact[];
  preferredContact: CommercialIntelContact | null;
  confirmedPaidCollaborations: string[];
  confirmedGiftingCollaborations: string[];
  previousTalentPitches: string[];
  inboundOpportunities: string[];
  historicalBudgetConstraints: string[];
  activeNegotiations: string[];
  unansweredClientRequests: string[];
  optOutSignals: string[];
  commercialPressure: string;
  lastInboundAt: string | null;
  lastOutboundAt: string | null;
  talentPreviouslyPitched: boolean | null;
  recommendedAngle: string;
  writingInstructions: string[];
  decision: CommercialIntelDecision;
  decisionReason: string;
  sourceMessageIds: string[];
  sourceThreadIds: string[];
  limitations: string[];
  /** V5 — outcomes structurés (statuts stricts). */
  collaborationOutcomes?: CommercialIntelCollaborationOutcome[];
  /** V5 — agences / distributeurs / filiales découverts. */
  intermediaries?: CommercialIntelIntermediary[];
  /** V5 — demandes vs négos vs relances. */
  demandItems?: CommercialIntelDemandItem[];
  /** V5 — affirmations reliées à une preuve. */
  evidenceClaims?: CommercialIntelEvidenceClaim[];
};

export type CommercialIntelStepCost = {
  step: string;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  reasoningTokens: number;
  estimatedCostUsd: number;
  durationMs: number;
};

export type CommercialIntelRunMetrics = {
  model: string;
  /** empty | simple | complex */
  tier: string;
  durationMs: number;
  toolCalls: number;
  /** Uniques */
  searches: number;
  messagesListed: number;
  messagesRead: number;
  threadsRead: number;
  /** Cumulés (pages / relectures) */
  searchesCumulative: number;
  countsCumulative: number;
  messagesListedCumulative: number;
  messagesReadCumulative: number;
  threadsReadCumulative: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  reasoningTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
  costByStep: CommercialIntelStepCost[];
  fromCacheGlobal: boolean;
  fromCacheContext: boolean;
  progress: CommercialIntelProgress[];
  toolTrace: Array<{
    name: string;
    ok: boolean;
    ms: number;
    summary: string;
  }>;
  /** Threads réellement lus (backend) — pour valider les sources citées. */
  verifiedThreadIds: string[];
  verifiedMessageIds: string[];
};

/** Pression commerciale par destinataire (counts Gmail backend). */
export type CommercialIntelRecipientPressure = {
  email: string;
  outbound7d: number | null;
  outbound30d: number | null;
  outbound90d: number | null;
  outbound365d: number | null;
  inbound7d: number | null;
  inbound30d: number | null;
  inbound90d: number | null;
  inbound365d: number | null;
  lastOutboundAt: string | null;
  lastInboundAt: string | null;
  consecutiveUnansweredOutbound: number | null;
  daysSinceLastOutbound: number | null;
  distinctProposals: number | null;
  followUpCount: number | null;
  /** Messages où le destinataire est en To (direct). */
  directMessages: number | null;
  /** Messages où Glow Up / Leyna n'est qu'en copie. */
  ccOnlyMessages: number | null;
};

/** Volumes Gmail mesurés côté backend (pas estimés par le modèle). */
export type CommercialIntelVolumeMetrics = {
  outbound7d: number | null;
  outbound30d: number | null;
  outbound90d: number | null;
  outbound365d: number | null;
  inbound7d: number | null;
  inbound30d: number | null;
  inbound90d: number | null;
  inbound365d: number | null;
  /** Périmètre réellement compté (domaine / requête). */
  scopeQuery: string | null;
  /** Ex. distinction BMW ≠ MINI ≠ Motorrad. */
  scopeNote?: string | null;
  recipients: CommercialIntelRecipientPressure[];
  lastRecipientInboundAt?: string | null;
  source: "gmail_backend_count" | "unavailable";
};

export type CommercialIntelResult = {
  global: CommercialIntelAnalysis;
  context: CommercialIntelAnalysis;
  metrics: CommercialIntelRunMetrics;
  suspendProspecting: boolean;
  suspendReason: string | null;
  volumeMetrics?: CommercialIntelVolumeMetrics;
};

export type CommercialIntelMission = {
  marqueId: string;
  brandName: string;
  talentId: string | null;
  talentName: string;
  recipientEmails: string[];
  contactMissionId?: string | null;
  force?: boolean;
  onProgress?: (p: CommercialIntelProgress) => void | Promise<void>;
};
