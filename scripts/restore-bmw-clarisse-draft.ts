/**
 * Restaure le brouillon Clarisse BMW depuis le raw Astra enregistré
 * (persistance vidée par regenerate-one). Aucun appel LLM, aucun envoi.
 *
 *   pnpm exec tsx scripts/restore-bmw-clarisse-draft.ts
 */
import { readFileSync } from "fs";
import { PrismaClient } from "@prisma/client";
import {
  collectCustomKitTalents,
  ensureCustomKitLinksInHtml,
} from "../src/lib/custom-kit-media";
import {
  coerceSalesWritingBodyHtml,
  deriveBodyTextFromFinalHtml,
} from "../src/lib/sales-writing-agent/body-html";
import { plainTextFromHtml } from "../src/lib/sales-writing-agent/schema";
import { upgradeTalentLinksInHtml } from "../src/lib/talent-email-links";
import { rewriteLocalhostKitUrlsInHtml } from "../src/lib/indiv-sales-copy/mission-sender";

const MISSION_ID = "cmx3gaqwf0044l308wjvg22uv";
const AUDIT_PATH = "/Users/sofian/Desktop/bmw-app-generation-AUDIT.json";

function polish(rawHtml: string): string {
  const talents = collectCustomKitTalents([{ name: "Arthur Garcia" }]);
  let asHtml = coerceSalesWritingBodyHtml(rawHtml, plainTextFromHtml(rawHtml));
  asHtml = upgradeTalentLinksInHtml(asHtml, [
    { prenom: "Arthur", nom: "Garcia", instagram: "juste_arthur" },
  ]);
  asHtml = rewriteLocalhostKitUrlsInHtml(asHtml);
  asHtml = ensureCustomKitLinksInHtml(asHtml, talents, "fr");
  return asHtml;
}

async function main() {
  const audit = JSON.parse(readFileSync(AUDIT_PATH, "utf8")) as {
    writingDebug?: {
      rawLlmIo?: { passes?: Array<{ rawResponseText?: string }> };
    };
  };
  const rawText =
    audit.writingDebug?.rawLlmIo?.passes?.[0]?.rawResponseText || "";
  const parsed = JSON.parse(rawText) as {
    drafts: Array<Record<string, unknown>>;
  };
  const clarisseRaw = parsed.drafts.find((d) =>
    String(d.email || "")
      .toLowerCase()
      .includes("clarisse")
  );
  if (!clarisseRaw?.body) throw new Error("Raw Clarisse introuvable dans l’audit");

  const bodyHtml = polish(String(clarisseRaw.body));
  const bodyText = deriveBodyTextFromFinalHtml(bodyHtml);
  const subject = String(clarisseRaw.subject || "").trim();

  const prisma = new PrismaClient();
  try {
    const row = await prisma.contactMission.findUnique({
      where: { id: MISSION_ID },
      select: { castingResearchSnapshot: true, clientContacts: true },
    });
    const snap =
      row?.castingResearchSnapshot &&
      typeof row.castingResearchSnapshot === "object" &&
      !Array.isArray(row.castingResearchSnapshot)
        ? {
            ...(row.castingResearchSnapshot as Record<string, unknown>),
          }
        : {};

    const drafts = Array.isArray(snap.recipientDrafts)
      ? [...(snap.recipientDrafts as Array<Record<string, unknown>>)]
      : [];

    const restored: Record<string, unknown> = {
      email: "clarisse@ykone.com",
      name: "Clarisse Verger",
      decision: "DRAFT_READY",
      subject,
      bodyHtml,
      bodyText,
      angleUsed: String(clarisseRaw.angleUsed || ""),
      commercialOpportunityChosen: String(
        clarisseRaw.commercialOpportunityChosen || ""
      ),
      commercialOpportunityReason: String(
        clarisseRaw.commercialOpportunityReason || ""
      ),
      commercialOpportunityFacts: Array.isArray(
        clarisseRaw.commercialOpportunityFacts
      )
        ? clarisseRaw.commercialOpportunityFacts
        : [],
      language: "fr",
      qc: { passed: true, blocking: [], warnings: [] },
      blockedReason: null,
      noAngleReason: null,
      needsManualReview: false,
      // Ne pas forcer l’envoi — gates CI / revue humaine inchangés
      canSendCandidate: false,
    };

    const idx = drafts.findIndex((d) =>
      String(d.email || "")
        .toLowerCase()
        .includes("clarisse")
    );
    if (idx >= 0) drafts[idx] = { ...drafts[idx], ...restored };
    else drafts.unshift(restored);
    snap.recipientDrafts = drafts;

    const contacts = Array.isArray(row?.clientContacts)
      ? [...(row!.clientContacts as Array<Record<string, unknown>>)]
      : Array.isArray(snap.clientContacts)
        ? [...(snap.clientContacts as Array<Record<string, unknown>>)]
        : [];
    for (const c of contacts) {
      if (
        !String(c.email || "")
          .toLowerCase()
          .includes("clarisse")
      ) {
        continue;
      }
      c.draftSubject = subject;
      c.draftBodyHtml = bodyHtml;
      c.decision = "DRAFT_READY";
    }
    if (contacts.length) snap.clientContacts = contacts;

    await prisma.contactMission.update({
      where: { id: MISSION_ID },
      data: {
        castingResearchSnapshot: snap as object,
        ...(contacts.length ? { clientContacts: contacts as object } : {}),
      },
    });

    console.log("Clarisse restaurée depuis raw Astra", {
      subject,
      htmlLen: bodyHtml.length,
      kitMentions: (bodyHtml.match(/kit\s*m[eé]dia/gi) || []).length,
      drafts: drafts.map((d) => ({
        email: d.email,
        htmlLen: String(d.bodyHtml || "").length,
      })),
    });
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
