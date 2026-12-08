import { createHash } from "crypto";

export function hashDraftBody(body: string): string {
  return createHash("sha256")
    .update(String(body || "").trim())
    .digest("hex")
    .slice(0, 32);
}

export function readSnapshotFlags(
  snap: unknown
): {
  needsManualReview: boolean;
  manualReviewAcknowledged: boolean;
  draftManuallyEdited: boolean;
  generatedBodyHash: string | null;
  promptVersion: string | null;
  senderVoice: string | null;
} {
  const s =
    snap && typeof snap === "object" ? (snap as Record<string, unknown>) : {};
  return {
    needsManualReview: s.needsManualReview === true,
    manualReviewAcknowledged: s.manualReviewAcknowledged === true,
    draftManuallyEdited:
      s.draftManuallyEdited === true || Boolean(s.draftManuallyEditedAt),
    generatedBodyHash: s.generatedBodyHash
      ? String(s.generatedBodyHash)
      : null,
    promptVersion: s.promptVersion ? String(s.promptVersion) : null,
    senderVoice: s.senderVoice ? String(s.senderVoice) : null,
  };
}

/** QC bloquant : revue manuelle requise et non acquittée. */
export function isIndivQcBlockingSend(snap: unknown): boolean {
  const f = readSnapshotFlags(snap);
  return f.needsManualReview && !f.manualReviewAcknowledged;
}

/** Brouillon modifié à la main → ne pas écraser en regen masse. */
export function isIndivDraftManuallyEdited(
  snap: unknown,
  currentBody?: string | null
): boolean {
  const f = readSnapshotFlags(snap);
  if (f.draftManuallyEdited) return true;
  if (f.generatedBodyHash && currentBody) {
    return hashDraftBody(currentBody) !== f.generatedBodyHash;
  }
  return false;
}
