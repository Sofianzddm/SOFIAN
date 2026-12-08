/**
 * Retest ciblé C + arbitrage Head of Sales — BMW × Arthur & Red Bull × Arthur.
 * Simulation only. Aucun envoi. Aucun Gmail.
 */
import { writeFileSync } from "fs";
import { PrismaClient } from "@prisma/client";
import { buildSalesWritingContext } from "../src/lib/sales-writing-agent/context";
import { runSalesWritingAgent } from "../src/lib/sales-writing-agent/engine";
import { resolveTalentCustomKitUrl } from "../src/lib/custom-kit-media";
import { getInstagramProfileUrl } from "../src/lib/social-links";
import { SALES_WRITING_PROMPT_VERSION } from "../src/lib/sales-writing-agent/version";

const prisma = new PrismaClient();
const BMW = "cmx3gaqwf0044l308wjvg22uv";
const RB = "cmx3gbufp003ljm08cif6hvsp";

type Case = {
  id: string;
  label: string;
  missionId: string;
  brandName: string;
  recipient: {
    email: string;
    name: string;
    messageCount: number;
    useTutoiement: boolean;
  };
  historyTier: string;
};

const CASES: Case[] = [
  {
    id: "bmw_clarisse",
    label: "BMW × Arthur — Clarisse",
    missionId: BMW,
    brandName: "BMW",
    recipient: {
      email: "clarisse@ykone.com",
      name: "Clarisse Verger",
      messageCount: 5,
      useTutoiement: true,
    },
    historyTier: "warm",
  },
  {
    id: "bmw_louise",
    label: "BMW × Arthur — Louise",
    missionId: BMW,
    brandName: "BMW",
    recipient: {
      email: "louise@ykone.com",
      name: "Louise Lesur",
      messageCount: 2,
      useTutoiement: false,
    },
    historyTier: "warm",
  },
  {
    id: "rb_emma",
    label: "Red Bull × Arthur — Emma",
    missionId: RB,
    brandName: "Redbull",
    recipient: {
      email: "emma.kayser@redbull.com",
      name: "Emma Kayser",
      messageCount: 4,
      useTutoiement: false,
    },
    historyTier: "warm",
  },
];

function brandBlock(br: Record<string, string>) {
  return [
    br.brandPositioning ? `Positioning: ${br.brandPositioning}` : "",
    br.influenceStrategy ? `Influence: ${br.influenceStrategy}` : "",
    br.newProducts ? `New products: ${br.newProducts}` : "",
    br.recentCampaigns ? `Campaigns: ${br.recentCampaigns}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

function talentBlock(tr: Record<string, string>) {
  return [
    tr.whoTheyAre,
    tr.whatTheyDo,
    tr.profileAnalysis,
    tr.contentThemes,
    tr.whyRelevant,
    tr.proofPoints,
  ]
    .filter(Boolean)
    .join("\n");
}

async function main() {
  const igUrl = getInstagramProfileUrl("juste_arthur");
  const talentInstagramHtml = igUrl
    ? `<a href="${igUrl}"><strong>Arthur Garcia</strong></a>`
    : null;
  const mediaKitUrl = resolveTalentCustomKitUrl({ fullName: "Arthur Garcia" });
  const out: Record<string, unknown> = {
    simulationOnly: true,
    promptVersion: SALES_WRITING_PROMPT_VERSION,
    profile: "no_contradiction_with_examples",
    cases: {} as Record<string, unknown>,
  };

  for (const c of CASES) {
    const m = await prisma.contactMission.findUnique({
      where: { id: c.missionId },
      select: { castingResearchSnapshot: true },
    });
    if (!m) throw new Error(`Mission ${c.missionId} manquante`);
    const snap = (m.castingResearchSnapshot || {}) as Record<string, unknown>;
    const br = (snap.brandResearch || {}) as Record<string, string>;
    const tr = (
      Array.isArray(snap.talentResearch)
        ? (snap.talentResearch as Record<string, string>[])[0]
        : null
    ) as Record<string, string> | null;
    const ci = snap.commercialIntelligence as Record<string, unknown> | null;
    if (!tr || brandBlock(br).length < 40) {
      throw new Error(`${c.id}: research insuffisante`);
    }

    // Même brief qu’en prod (pistes non impératives)
    const { buildIndivSelectedContextBrief } = await import(
      "../src/lib/indiv-sales-copy/select-context"
    );
    const selectedAngleBrief = buildIndivSelectedContextBrief({
      brandName: c.brandName,
      talentName: "Arthur Garcia",
      recommendedAngle: String(
        (ci as { context?: { recommendedAngle?: string } })?.context
          ?.recommendedAngle || ""
      ),
      talentResearch: {
        name: tr.name,
        whoTheyAre: tr.whoTheyAre,
        whatTheyDo: tr.whatTheyDo,
        whyRelevant: tr.whyRelevant,
        proofPoints: tr.proofPoints,
        contentThemes: tr.contentThemes,
      },
      brandResearch: {
        brandPositioning: br.brandPositioning,
        influenceStrategy: br.influenceStrategy,
        newProducts: br.newProducts,
        recentCampaigns: br.recentCampaigns,
      },
      language: "fr",
      hasDirectRecipientExchange: c.recipient.messageCount > 0,
    });

    const ctx = buildSalesWritingContext({
      language: "fr",
      brandName: c.brandName,
      talentName: "Arthur Garcia",
      talentInstagramHtml,
      mediaKitUrl,
      senderVoice: "leyna",
      senderFirstName: "Leyna",
      historyTier: c.historyTier,
      recipients: [c.recipient],
      commercialIntelSnap: ci as Parameters<
        typeof buildSalesWritingContext
      >[0]["commercialIntelSnap"],
      brandContextBlock: brandBlock(br),
      talentBlock: talentBlock(tr),
      selectedAngleBrief,
      libraryExamples: [],
      joeyCold: false,
    });

    console.log(`\n######## ${c.label} ########`);
    const t0 = Date.now();
    const result = await runSalesWritingAgent({
      context: ctx,
      adminTest: true,
      promptProfile: "no_contradiction_with_examples",
      comparisonOnly: true,
    });
    const durationMs = Date.now() - t0;
    const row = {
      label: c.label,
      recipient: c.recipient,
      durationMs,
      decision: result.decision,
      subject: result.subject,
      bodyHtml: result.bodyHtml,
      bodyText: result.bodyText,
      commercialOpportunityChosen: result.commercialOpportunityChosen,
      commercialOpportunityReason: result.commercialOpportunityReason,
      commercialOpportunityFacts: result.commercialOpportunityFacts,
      angleUsed: result.angleUsed,
      qc: result.qc,
      metrics: result.metrics,
      promptVersion: result.promptVersion,
      strategicFactsSample: ctx.strategicFacts.slice(0, 8).map((f) => ({
        kind: f.kind,
        summary: f.summary.slice(0, 180),
      })),
    };
    (out.cases as Record<string, unknown>)[c.id] = row;

    console.log("OPPORTUNITÉ:", result.commercialOpportunityChosen);
    console.log("POURQUOI:", result.commercialOpportunityReason);
    console.log(
      "FAITS:",
      (result.commercialOpportunityFacts || []).join(" | ")
    );
    console.log(
      `MAIL · $${result.metrics.estimatedCostUsd.toFixed(4)} · ${durationMs}ms · ${result.decision}`
    );
    console.log("OBJET:", result.subject);
    console.log(result.bodyHtml);
    console.log("QC:", JSON.stringify(result.qc));
  }

  writeFileSync("/tmp/swa-hos-arbitrage-bmw-rb.json", JSON.stringify(out, null, 2));
  console.log("\nWrote /tmp/swa-hos-arbitrage-bmw-rb.json");
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
