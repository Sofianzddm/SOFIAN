export { resolveSalesWritingAccess, isSalesWritingAgentEnabled } from "./access";
export { getSalesWritingModel, salesWritingSoftBudgetUsd } from "./models";
export {
  SALES_WRITING_PROMPT_VERSION,
  SALES_WRITING_BASELINE_PROMPT_VERSION,
  SALES_WRITING_FROZEN,
  SALES_WRITING_TECHNICAL_FREEZE_ID,
} from "./version";
export {
  SALES_WRITING_REFERENCE_ID,
  getSalesWritingReferenceMode,
  isSalesWritingReferenceActive,
  resolveWritingPromptProfile,
  shouldUseCompactSalesWritingContext,
  getSalesWritingReasoningEffort,
  shouldEnableFreeWritingEditorial,
  isFreeWritingLibraryEnabled,
  describeSalesWritingReference,
} from "./reference-config";
export type { SalesWritingReferenceMode } from "./reference-config";
export { buildSalesWritingContext, extractStrategicFactsFromCi } from "./context";
export {
  buildCompactCommercialBrief,
  buildCompactSalesWritingContext,
  assertCompactBriefIntegrity,
  classifyOpportunityForTalent,
} from "./compact-context";
export type {
  CompactCommercialBrief,
  CompactOpportunity,
  CompactOpportunityBucket,
} from "./compact-context";
export { tutoiementFromEvidenceClaims } from "./tutoiement-evidence";
export {
  buildCompactContextSystemPrompt,
  buildCompactMultiSystemPrompt,
} from "./prompt-compact";
export { assessWritingContextCompleteness } from "./context-completeness";
export type { WritingContextGap } from "./context-completeness";
export { runSalesWritingAgent } from "./engine";
export {
  runSalesWritingMultiDraft,
  regenerateOneRecipientDraft,
  buildMultiSystemPrompt,
} from "./multi-draft";
export type {
  RecipientDraftResult,
  MultiDraftResult,
} from "./multi-draft";
export {
  buildSalesWritingDebugPayload,
  previewSingleSystemPrompt,
} from "./debug";
export type { SalesWritingDebugPayload } from "./debug";
export {
  buildSalesWritingSystemPrompt,
  buildFreeWritingMultiSystemPrompt,
  isFreeWritingEditorialEnabled,
} from "./prompt";
export type { SalesWritingPromptProfile } from "./prompt";
export { runSalesWritingQc } from "./quality";
export {
  saveSalesWritingExample,
  selectLibraryExamples,
} from "./library";
export {
  isSalesWritingAgentMission,
  resolveSwaRecipientDrafts,
  syncClientContactsWithSwaDrafts,
  assertSwaRecipientDraftSendable,
  evaluateSwaMissionSendReadiness,
  resolveRecipientTutoiement,
  hasUnresolvedTemplateVars,
  resolveSwaTemplateVars,
  textHasUnauthorizedTutoiement,
} from "./recipient-drafts";
export type {
  SwaRecipientDraft,
  SwaMissionSendReadiness,
} from "./recipient-drafts";
export type {
  SalesWritingDraftResult,
  SalesWritingContextBundle,
  SalesWritingDecision,
  RunSalesWritingAgentArgs,
  WritingStrategicFact,
  WritingLibraryExample,
} from "./types";
