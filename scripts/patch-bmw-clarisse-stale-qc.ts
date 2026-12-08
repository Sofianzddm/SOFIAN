/**
 * Re-évalue le QC Clarisse BMW sans LLM (corrige TU/PLACEHOLDER stale).
 *   pnpm exec tsx scripts/patch-bmw-clarisse-stale-qc.ts
 */
import { PrismaClient } from "@prisma/client";
import {
  textHasUnauthorizedTutoiement,
  hasUnresolvedTemplateVars,
} from "../src/lib/sales-writing-agent/recipient-drafts";

const MISSION_ID = "cmx3gaqwf0044l308wjvg22uv";

async function main() {
  const prisma = new PrismaClient();
  const m = await prisma.contactMission.findUnique({
    where: { id: MISSION_ID },
    select: { castingResearchSnapshot: true, clientContacts: true },
  });
  if (!m?.castingResearchSnapshot) throw new Error("mission/snap missing");
  const snap = m.castingResearchSnapshot as Record<string, unknown>;
  const drafts = Array.isArray(snap.recipientDrafts)
    ? [...(snap.recipientDrafts as Array<Record<string, unknown>>)]
    : [];

  const nextDrafts = drafts.map((d) => {
    const email = String(d.email || "");
    if (!email.includes("clarisse")) return d;
    const bodyHtml = String(d.bodyHtml || "");
    const bodyText = bodyHtml
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    const subject = String(d.subject || "");
    const prevBlocking = Array.isArray((d.qc as { blocking?: string[] })?.blocking)
      ? ([...(d.qc as { blocking: string[] }).blocking] as string[])
      : [];
    const onlyStale =
      prevBlocking.length > 0 &&
      prevBlocking.every(
        (c) => c === "TU_WITHOUT_JUSTIFICATION" || c === "PLACEHOLDER_LEAK"
      );
    const stillTu = textHasUnauthorizedTutoiement(bodyText);
    const stillPh = hasUnresolvedTemplateVars(subject + "\n" + bodyHtml);
    if (!onlyStale) {
      console.log("Clarisse: blockers non-stale, skip", prevBlocking);
      return d;
    }
    if (stillTu || stillPh) {
      console.log("Clarisse: encore TU/PH avec détecteur courant", {
        stillTu,
        stillPh,
      });
      return d;
    }
    console.log("Clarisse: clear stale QC", prevBlocking, "→ []");
    return {
      ...d,
      decision: "DRAFT_READY",
      qc: { passed: true, blocking: [], warnings: [] },
      // garde revue manuelle globale / canSendCandidate inchangés si déjà false
      needsManualReview: Boolean(d.needsManualReview),
    };
  });

  snap.recipientDrafts = nextDrafts;
  const active = String(snap.activeRecipientEmail || "");
  const primary =
    nextDrafts.find((d) => String(d.email) === active) || nextDrafts[0];
  if (primary) {
    snap.writingQc = primary.qc;
    snap.writingDecision = primary.decision;
  }

  const contacts = Array.isArray(m.clientContacts)
    ? (m.clientContacts as Array<Record<string, unknown>>).map((c) => {
        const d = nextDrafts.find(
          (x) =>
            String(x.email || "").toLowerCase() ===
            String(c.email || "").toLowerCase()
        );
        if (!d) return c;
        return {
          ...c,
          draftSubject: d.subject,
          draftBodyHtml: d.bodyHtml,
          draftDecision: d.decision,
          needsManualReview: d.needsManualReview,
          canSendCandidate: d.canSendCandidate,
        };
      })
    : m.clientContacts;

  await prisma.contactMission.update({
    where: { id: MISSION_ID },
    data: {
      castingResearchSnapshot: snap as object,
      clientContacts: contacts as object,
    },
  });
  console.log("patched OK");
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
