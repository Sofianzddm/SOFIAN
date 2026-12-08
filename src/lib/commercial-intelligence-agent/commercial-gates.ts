/**
 * Compat — alias vers send-gates (source de vérité unique).
 */
export {
  computeCommercialSendGates as computeCommercialIntelGates,
  applyCommercialApprovalToGates,
  readCommercialApprovalFromSnap as readLatestSendApproval,
  resolveCommercialSendGatesFromSnapshot as gatesFromMissionSnapshot,
  assertCanDraftCommercial as assertCanDraft,
  assertCanSendCommercial as assertCanSend,
  buildCommercialApprovalRecord,
  appendCommercialApprovalToSnap,
  isIndivCommercialMissionSnap,
  type CommercialSendGates as CommercialIntelGates,
  type CommercialApprovalRecord as CommercialSendApproval,
} from "./send-gates";
