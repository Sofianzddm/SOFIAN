export { INDIV_SALES_PROMPT_VERSION, isCurrentIndivSalesPromptVersion } from "@/lib/indiv-sales-copy/version";
export {
  buildIndivSelectedContextBrief,
  selectBestIndivAngles,
  type IndivSelectContextInput,
  type IndivSelectedAngle,
} from "@/lib/indiv-sales-copy/select-context";
export {
  buildIndivSalesWritingPrompt,
  buildIndivRelancePrompt,
} from "@/lib/indiv-sales-copy/prompt";
export {
  assessIndivSalesEmailQuality,
  formatIndivQualityFeedback,
  type IndivQualityIssue,
} from "@/lib/indiv-sales-copy/quality";
export {
  assessIndivSalesSecurity,
  hasBlockingIndivSecurityIssue,
  type IndivSecurityIssue,
} from "@/lib/indiv-sales-copy/security";
export { findBannedPhrase } from "@/lib/indiv-sales-copy/banned";
export {
  resolveIndivSenderVoice,
  buildIndivSenderVoiceBlock,
  indivSenderFirstName,
  type IndivSenderVoice,
} from "@/lib/indiv-sales-copy/sender-voice";
export {
  resolveIndivHistoryTier,
  buildIndivHistoryTierBlock,
  resolveIndivClosing,
  type IndivHistoryTier,
} from "@/lib/indiv-sales-copy/history-tier";
export {
  loadRecentIndivSenderFingerprints,
  extractMailFingerprints,
} from "@/lib/indiv-sales-copy/anti-repetition";
export {
  hashDraftBody,
  readSnapshotFlags,
  isIndivQcBlockingSend,
  isIndivDraftManuallyEdited,
} from "@/lib/indiv-sales-copy/draft-flags";
export { upsertIndivProspectingMetric } from "@/lib/indiv-sales-copy/metrics";
export {
  enforceIndivSenderIdentityInHtml,
  assessIndivSenderConsistency,
  rewriteLocalhostKitUrlsInHtml,
  buildIndivAssignedSenderFromParts,
  leynaIndivAssignedSender,
  indivVoiceFromEmail,
  type IndivAssignedSender,
  type IndivSenderConsistencyIssue,
} from "@/lib/indiv-sales-copy/mission-sender";
export {
  INDIV_COMMERCIAL_HISTORY_TTL_MS,
  formatIndivCommercialHistoryForPrompt,
  emptyIndivCommercialSynthesis,
  type IndivCommercialHistoryResult,
  type IndivCommercialHistorySynthesis,
} from "@/lib/indiv-sales-copy/commercial-history";
