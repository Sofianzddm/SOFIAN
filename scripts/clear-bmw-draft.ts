/**
 * Supprime les brouillons SWA de la mission BMW (recette).
 * Conserve CI / send gates. Aucun envoi.
 *
 *   pnpm exec tsx scripts/clear-bmw-draft.ts
 */
import { PrismaClient } from "@prisma/client";

const MISSION_ID = "cmx3gaqwf0044l308wjvg22uv";

async function main() {
  const prisma = new PrismaClient();
  try {
    const row = await prisma.contactMission.findUnique({
      where: { id: MISSION_ID },
      select: {
        id: true,
        status: true,
        draftEmailSubject: true,
        draftEmailBody: true,
        castingResearchSnapshot: true,
        clientContacts: true,
      },
    });
    if (!row) throw new Error(`Mission introuvable: ${MISSION_ID}`);

    const snap =
      row.castingResearchSnapshot &&
      typeof row.castingResearchSnapshot === "object" &&
      !Array.isArray(row.castingResearchSnapshot)
        ? {
            ...(row.castingResearchSnapshot as Record<string, unknown>),
          }
        : {};

    // Retirer uniquement la couche rédaction — pas la CI
    delete snap.recipientDrafts;
    delete snap.writingDebug;
    delete snap.writingMetrics;
    delete snap.writingQc;
    delete snap.writingDecision;
    delete snap.writingAngleUsed;
    delete snap.writingProvider;
    delete snap.promptVersion;
    delete snap.needsManualReview;
    delete snap.activeRecipientEmail;
    delete snap.draftEmailSubject;
    delete snap.draftBodyPreview;

    const contacts = Array.isArray(row.clientContacts)
      ? (row.clientContacts as Array<Record<string, unknown>>).map((c) => {
          const next = { ...c };
          delete next.draftSubject;
          delete next.draftBodyHtml;
          delete next.draftBodyText;
          delete next.draftDecision;
          delete next.decision;
          delete next.qc;
          delete next.canSendCandidate;
          delete next.needsManualReview;
          delete next.qualityIssues;
          delete next.angleUsed;
          delete next.commercialOpportunityChosen;
          delete next.commercialOpportunityReason;
          delete next.commercialOpportunityFacts;
          return next;
        })
      : row.clientContacts;

    // Remettre pré-rédaction si on était en EMAIL_DRAFTED
    const wasDrafted = String(row.status) === "EMAIL_DRAFTED";

    await prisma.contactMission.update({
      where: { id: MISSION_ID },
      data: {
        draftEmailSubject: null,
        draftEmailBody: null,
        castingResearchSnapshot: snap as object,
        clientContacts: contacts as object,
        ...(wasDrafted
          ? {
              status: "READY_FOR_CASTING" as const,
              stage: "TO_DRAFT" as const,
            }
          : {}),
      },
    });

    const after = await prisma.contactMission.findUnique({
      where: { id: MISSION_ID },
      select: {
        status: true,
        draftEmailSubject: true,
        draftEmailBody: true,
        castingResearchSnapshot: true,
        clientContacts: true,
      },
    });
    const afterSnap = (after?.castingResearchSnapshot || {}) as Record<
      string,
      unknown
    >;
    console.log({
      missionId: MISSION_ID,
      statusBefore: row.status,
      statusAfter: after?.status,
      draftCleared: !after?.draftEmailSubject && !after?.draftEmailBody,
      recipientDraftsGone: !Array.isArray(afterSnap.recipientDrafts),
      ciPreserved: Boolean(
        afterSnap.commercialIntelligence ||
          (afterSnap as { commercialIntel?: unknown }).commercialIntel
      ),
      contacts: Array.isArray(after?.clientContacts)
        ? (after!.clientContacts as Array<Record<string, unknown>>).map((c) => ({
            email: c.email,
            hasDraft: Boolean(c.draftSubject || c.draftBodyHtml),
          }))
        : null,
    });
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
