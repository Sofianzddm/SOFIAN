/**
 * Audit lecture seule — dernière génération BMW app.
 *   pnpm exec tsx scripts/audit-bmw-latest-generation.ts
 */
import { PrismaClient } from "@prisma/client";
import {
  SALES_WRITING_PROMPT_VERSION,
  SALES_WRITING_TECHNICAL_FREEZE_ID,
  SALES_WRITING_FROZEN,
  describeSalesWritingReference,
  runSalesWritingQc,
} from "../src/lib/sales-writing-agent";
import { findStatPlatformMismatches, detectBrandTraitAsTalentSignal } from "../src/lib/sales-writing-agent/factual-guards";
import type { SalesWritingContextBundle } from "../src/lib/sales-writing-agent/types";

const MISSION_ID = "cmx3gaqwf0044l308wjvg22uv";

async function main() {
  const prisma = new PrismaClient();
  try {
    const row = await prisma.contactMission.findUnique({
      where: { id: MISSION_ID },
      select: {
        status: true,
        stage: true,
        draftEmailSubject: true,
        draftEmailBody: true,
        castingResearchSnapshot: true,
        updatedAt: true,
      },
    });
    if (!row) throw new Error("mission missing");
    const snap = (row.castingResearchSnapshot || {}) as Record<string, unknown>;
    const drafts = Array.isArray(snap.recipientDrafts)
      ? (snap.recipientDrafts as Array<Record<string, unknown>>)
      : [];
    const debug = (snap.writingDebug || null) as Record<string, unknown> | null;
    const metrics = snap.writingMetrics || null;

    console.log("\n=== MISSION ===");
    console.log({
      id: MISSION_ID,
      status: row.status,
      stage: row.stage,
      updatedAt: row.updatedAt,
      promptVersionSnap: snap.promptVersion,
      writingProvider: snap.writingProvider,
      writingDecision: snap.writingDecision,
    });

    console.log("\n=== CODE GEL (process courant) ===");
    console.log({
      SALES_WRITING_PROMPT_VERSION,
      SALES_WRITING_TECHNICAL_FREEZE_ID,
      SALES_WRITING_FROZEN,
      reference: describeSalesWritingReference(),
    });

    console.log("\n=== WRITING DEBUG KEYS ===");
    console.log(debug ? Object.keys(debug) : null);
    if (debug) {
      console.log({
        promptProfile: debug.promptProfile,
        useCompactContext: debug.useCompactContext,
        reasoningEffort: debug.reasoningEffort,
        referenceConfig: debug.referenceConfig,
        note: debug.note,
      });
    }

    console.log("\n=== METRICS ===");
    console.log(metrics);

    console.log("\n=== DRAFTS PERSISTÉS ===");
    for (const d of drafts) {
      const html = String(d.bodyHtml || "");
      const text = String(d.bodyText || "").slice(0, 400);
      console.log("\n---", d.email, "---");
      console.log({
        decision: d.decision,
        subject: d.subject,
        qc: d.qc,
        canSendCandidate: d.canSendCandidate,
        needsManualReview: d.needsManualReview,
        qualityIssues: d.qualityIssues,
        htmlLen: html.length,
        has765: /765/.test(html),
        hasTikTok: /tiktok/i.test(html),
        hasTech: /tech|navigation|assistant vocal/i.test(html),
        kitMentions: (html.match(/kit\s*m[eé]dia/gi) || []).length,
      });
      console.log("BODY_HTML:\n", html);
      console.log("BODY_TEXT_HEAD:", text);
    }

    // Reconstruct QC context from compact brief / talent research if present
    const compact = (debug?.compactBrief ||
      debug?.compactCommercialBrief ||
      null) as Record<string, unknown> | null;
    const talentResearch = snap.talentResearchPreview as
      | Record<string, unknown>
      | string
      | null
      | undefined;

    console.log("\n=== TALENT RESEARCH PREVIEW ===");
    console.log(
      typeof talentResearch === "object"
        ? JSON.stringify(talentResearch, null, 2)?.slice(0, 2000)
        : String(talentResearch || "").slice(0, 2000)
    );

    console.log("\n=== COMPACT BRIEF (si présent) ===");
    if (compact) {
      console.log("keys", Object.keys(compact));
      const te = compact.talentEditorial || compact.renderedBrief;
      console.log(
        "talentEditorial/renderedBrief head:",
        String(
          typeof te === "object" ? JSON.stringify(te) : te || ""
        ).slice(0, 1500)
      );
    }

    // Re-run FACT_STAT / QC as tests do, approximating app context
    const proofPoints =
      typeof talentResearch === "object" && talentResearch
        ? String(
            (talentResearch as { proofPoints?: string }).proofPoints || ""
          )
        : "";
    const brandBlock = String(
      (compact as { brandRelevant?: unknown } | null)?.brandRelevant
        ? JSON.stringify((compact as { brandRelevant: unknown }).brandRelevant)
        : ""
    );

    for (const d of drafts) {
      const email = String(d.email || "");
      const html = String(d.bodyHtml || "");
      const text =
        String(d.bodyText || "").trim() ||
        html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
      const ctxEvidence = [
        proofPoints,
        typeof compact?.talentEditorial === "string"
          ? compact.talentEditorial
          : JSON.stringify(compact?.talentEditorial || ""),
        brandBlock,
      ].join("\n");

      const mm = findStatPlatformMismatches({
        contextText: ctxEvidence,
        emailText: `${d.subject}\n${text}`,
      });
      const brandHits = detectBrandTraitAsTalentSignal({
        emailText: text,
        talentBlock: proofPoints,
        brandBlock,
      });

      const useTu = /clarisse/i.test(email);
      const ctx: SalesWritingContextBundle = {
        language: "fr",
        brandName: "BMW",
        talentName: "Arthur Garcia",
        senderVoice: "leyna",
        senderFirstName: "Leyna",
        historyTier: "warm",
        recipients: [
          {
            email,
            name: String(d.name || ""),
            familiarity: "warm",
            useTutoiement: useTu,
            relationshipSummary: "",
            multiSolicitGuard: [],
          },
        ],
        strategicFacts: [],
        economy: {
          preferPaid: false,
          avoidUnsolicitedGifting: true,
          budgetConstraintScopeNote: "",
          ambreDelegationNote: "",
        },
        brandContextBlock: brandBlock,
        talentBlock: proofPoints,
        selectedAngleBrief: "",
        antiRepetitionBlock: "",
        commercialIntelSummary: proofPoints,
        libraryExamples: [],
        joeyCold: false,
        gmailForbidden: false,
        mediaKitUrl: "https://app.glowupagence.fr/kit/arthur-garcia",
        talentInstagramHtml:
          '<a href="https://instagram.com/juste_arthur"><strong>Arthur Garcia</strong></a>',
      };

      const qc = runSalesWritingQc({
        subject: String(d.subject || ""),
        bodyHtml: html,
        bodyText: text,
        language: "fr",
        context: ctx,
      });

      console.log(`\n=== RE-QC AUDIT ${email} ===`);
      console.log({
        persistedQc: d.qc,
        persistedDecision: d.decision,
        persistedCanSend: d.canSendCandidate,
        reQc: qc,
        factMismatches: mm,
        brandTraitHits: brandHits,
        contextEvidenceHead: ctxEvidence.slice(0, 400),
      });
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
