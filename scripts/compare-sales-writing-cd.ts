/**
 * Comparaison C (prod actuelle) vs D (free_writing expérimental).
 * Même modèle, mêmes inputs CI/Brand/Talent. Aucun envoi. Aucune écriture mission.
 *
 * Usage: pnpm exec tsx scripts/compare-sales-writing-cd.ts
 */
import { writeFileSync } from "fs";
import { PrismaClient } from "@prisma/client";
import { researchOneBrand } from "../src/app/api/casting/brand-research/route";
import { buildSalesWritingContext } from "../src/lib/sales-writing-agent/context";
import { runSalesWritingAgent } from "../src/lib/sales-writing-agent/engine";
import { selectLibraryExamples } from "../src/lib/sales-writing-agent/library";
import { polishSalesWritingLinks } from "../src/lib/sales-writing-agent/link-polish";
import type { SalesWritingPromptProfile } from "../src/lib/sales-writing-agent/prompt";
import { resolveTalentCustomKitUrl } from "../src/lib/custom-kit-media";
import { getInstagramProfileUrl } from "../src/lib/social-links";

const prisma = new PrismaClient();

const BMW = "cmx3gaqwf0044l308wjvg22uv";
const RB = "cmx3gbufp003ljm08cif6hvsp";
const ARTHUR_IG = "juste_arthur";

type Scenario = {
  id: string;
  label: string;
  missionId: string | null;
  brandName: string;
  talentName: string;
  senderVoice: "leyna" | "joey";
  senderFirstName: string;
  joeyCold: boolean;
  historyTier: string;
  recipient: {
    email: string;
    name: string;
    messageCount?: number;
    useTutoiement?: boolean;
  };
  useCi: boolean;
};

const SCENARIOS: Scenario[] = [
  {
    id: "bmw_clarisse",
    label: "BMW × Arthur — Clarisse",
    missionId: BMW,
    brandName: "BMW",
    talentName: "Arthur Garcia",
    senderVoice: "leyna",
    senderFirstName: "Leyna",
    joeyCold: false,
    historyTier: "warm",
    recipient: {
      email: "clarisse@ykone.com",
      name: "Clarisse Verger",
      messageCount: 5,
      useTutoiement: true,
    },
    useCi: true,
  },
  {
    id: "bmw_louise",
    label: "BMW × Arthur — Louise",
    missionId: BMW,
    brandName: "BMW",
    talentName: "Arthur Garcia",
    senderVoice: "leyna",
    senderFirstName: "Leyna",
    joeyCold: false,
    historyTier: "warm",
    recipient: {
      email: "louise@ykone.com",
      name: "Louise Lesur",
      messageCount: 2,
      useTutoiement: false,
    },
    useCi: true,
  },
  {
    id: "rb_emma",
    label: "Red Bull × Arthur — Emma",
    missionId: RB,
    brandName: "Redbull",
    talentName: "Arthur Garcia",
    senderVoice: "leyna",
    senderFirstName: "Leyna",
    joeyCold: false,
    historyTier: "warm",
    recipient: {
      email: "emma.kayser@redbull.com",
      name: "Emma Kayser",
      messageCount: 4,
      useTutoiement: false,
    },
    useCi: true,
  },
  {
    id: "joey_cold_kapten",
    label: "Joey cold — Kapten & Son × Arthur — Agathe",
    missionId: null,
    brandName: "Kapten & Son",
    talentName: "Arthur Garcia",
    senderVoice: "joey",
    senderFirstName: "Joey",
    joeyCold: true,
    historyTier: "cold",
    recipient: {
      email: "agathe.chaignaud@kapten-son.com",
      name: "Agathe Chaignaud",
      messageCount: 0,
      useTutoiement: false,
    },
    useCi: false,
  },
];

function brandBlockFrom(br: Record<string, string> | null | undefined): string {
  if (!br) return "";
  return [
    br.brandPositioning ? `Positioning: ${br.brandPositioning}` : "",
    br.influenceStrategy ? `Influence: ${br.influenceStrategy}` : "",
    br.newProducts ? `New products: ${br.newProducts}` : "",
    br.recentCampaigns ? `Campaigns: ${br.recentCampaigns}` : "",
    br.availabilityFrEu ? `Availability: ${br.availabilityFrEu}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

function talentBlockFrom(tr: Record<string, string> | null | undefined): string {
  if (!tr) return "";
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

function exploitedFacts(
  bodyText: string,
  facts: Array<{ kind: string; summary: string }>
): Array<{ kind: string; summary: string }> {
  const hay = bodyText.toLowerCase();
  const out: Array<{ kind: string; summary: string }> = [];
  for (const f of facts) {
    const tokens = f.summary
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 5)
      .slice(0, 12);
    const hits = tokens.filter((t) => hay.includes(t)).length;
    const keyHints = [
      /2027/.test(f.summary) && /2027/.test(hay),
      /janvier/i.test(f.summary) && /janvier/i.test(hay),
      /recommand/i.test(f.summary) && /recommand/i.test(hay),
      /visio|échange|rdv/i.test(f.summary) &&
        /visio|échange|janvier|rdv/i.test(hay),
      /cannes|villa|canette|frigo/i.test(f.summary) &&
        /cannes|villa|canette|frigo/i.test(hay),
      /fitness|sport/i.test(f.summary) && /fitness|sport/i.test(hay),
    ].some(Boolean);
    if (hits >= 3 || keyHints) {
      out.push({ kind: f.kind, summary: f.summary.slice(0, 220) });
    }
  }
  // dédup
  const seen = new Set<string>();
  return out.filter((f) => {
    const k = f.summary.slice(0, 80);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

async function loadMissionInputs(scenario: Scenario) {
  const igUrl = getInstagramProfileUrl(ARTHUR_IG);
  const talentInstagramHtml = igUrl
    ? `<a href="${igUrl}"><strong>Arthur Garcia</strong></a>`
    : null;
  const mediaKitUrl = resolveTalentCustomKitUrl({ fullName: "Arthur Garcia" });

  if (scenario.missionId) {
    const m = await prisma.contactMission.findUnique({
      where: { id: scenario.missionId },
      select: { castingResearchSnapshot: true },
    });
    if (!m) throw new Error(`Mission ${scenario.missionId} introuvable`);
    const snap = (m.castingResearchSnapshot || {}) as Record<string, unknown>;
    const br = (snap.brandResearch || {}) as Record<string, string>;
    const trList = Array.isArray(snap.talentResearch)
      ? (snap.talentResearch as Record<string, string>[])
      : [];
    const tr = trList[0] || null;
    const ci = scenario.useCi
      ? ((snap.commercialIntelligence || null) as Record<string, unknown> | null)
      : null;
    const brandBlock = brandBlockFrom(br);
    const talentBlock = talentBlockFrom(tr);
    if (brandBlock.length < 40 || talentBlock.length < 60) {
      throw new Error(
        `${scenario.id}: Brand/Talent Research insuffisant (brand=${brandBlock.length} talent=${talentBlock.length})`
      );
    }
    return {
      brandBlock,
      talentBlock,
      ci,
      angle: String(tr?.whyRelevant || ""),
      talentInstagramHtml,
      mediaKitUrl,
    };
  }

  // Joey cold Kapten — Brand Research live, Talent Research repris BMW (Arthur), CI=null
  console.log("Kapten brand research (Joey cold)…");
  const brand = await researchOneBrand(
    "Kapten & Son",
    "FR",
    undefined,
    undefined,
    { talentProspecting: true, forceRefresh: false }
  );
  const bmw = await prisma.contactMission.findUnique({
    where: { id: BMW },
    select: { castingResearchSnapshot: true },
  });
  const tr = (
    ((bmw?.castingResearchSnapshot || {}) as Record<string, unknown>)
      .talentResearch as Record<string, string>[] | undefined
  )?.[0];
  if (!tr) throw new Error("Talent Research Arthur manquant (BMW snap)");
  // Adapter whyRelevant générique lifestyle/accessoire sans CI
  const talentBlock = talentBlockFrom({
    ...tr,
    whyRelevant:
      "Arthur porte bien le lifestyle travel/quotidien premium — esthétique claire, contenus incarnés, pertinent pour une marque accessoire mode qui cherche de la désirabilité produit sans surjouer.",
  });
  return {
    brandBlock: brandBlockFrom(brand as unknown as Record<string, string>),
    talentBlock,
    ci: null,
    angle:
      "Présentation froide lifestyle/accessoire — curiosité produit, sans jargon.",
    talentInstagramHtml,
    mediaKitUrl,
  };
}

async function runOne(
  scenario: Scenario,
  profile: SalesWritingPromptProfile,
  inputs: Awaited<ReturnType<typeof loadMissionInputs>>
) {
  const libraryExamples =
    profile === "free_writing"
      ? []
      : await selectLibraryExamples({
          language: "fr",
          voice: scenario.senderVoice,
          joeyCold: scenario.joeyCold,
          historyTier: scenario.historyTier,
          excludeFollowUpForCold:
            scenario.historyTier === "cold" || scenario.joeyCold,
          limit: 5,
          // Production C : jamais pending
          includePendingSeed: false,
        });

  const ctx = buildSalesWritingContext({
    language: "fr",
    brandName: scenario.brandName,
    talentName: scenario.talentName,
    talentInstagramHtml: inputs.talentInstagramHtml,
    mediaKitUrl: inputs.mediaKitUrl,
    senderVoice: scenario.senderVoice,
    senderFirstName: scenario.senderFirstName,
    historyTier: scenario.historyTier,
    recipients: [scenario.recipient],
    commercialIntelSnap: scenario.joeyCold
      ? null
      : (inputs.ci as Parameters<typeof buildSalesWritingContext>[0]["commercialIntelSnap"]),
    brandContextBlock: inputs.brandBlock,
    talentBlock: inputs.talentBlock,
    selectedAngleBrief: inputs.angle,
    libraryExamples,
    joeyCold: scenario.joeyCold,
  });

  const t0 = Date.now();
  const result = await runSalesWritingAgent({
    context: ctx,
    adminTest: true,
    promptProfile: profile,
    comparisonOnly: true,
  });
  const durationMs = Date.now() - t0;
  const bodyHtml = polishSalesWritingLinks(result.bodyHtml, ctx);
  const facts = exploitedFacts(result.bodyText || bodyHtml, ctx.strategicFacts);

  return {
    profile,
    durationMs,
    libraryCount: libraryExamples.length,
    decision: result.decision,
    blockedReason: result.blockedReason || null,
    noAngleReason: result.noAngleReason || null,
    subject: result.subject,
    bodyHtml,
    bodyText: result.bodyText,
    angleUsed: result.angleUsed,
    qc: result.qc,
    rewriteCount: result.rewriteCount,
    metrics: result.metrics,
    strategicFactsAvailable: ctx.strategicFacts.map((f) => ({
      kind: f.kind,
      summary: f.summary.slice(0, 220),
      certainty: f.certainty,
    })),
    commercialFactsExploited: facts,
    ciSummaryChars: ctx.commercialIntelSummary.length,
    gmailForbidden: ctx.gmailForbidden,
  };
}

async function main() {
  const out: Record<string, unknown> = {
    simulationOnly: true,
    noMissionWrite: true,
    noGmailCalls: true,
    productionUnchanged: true,
    note: "C = prod actuelle (approved library only, ici 0). D = free_writing expérimental.",
    scenarios: {} as Record<string, unknown>,
  };

  for (const scenario of SCENARIOS) {
    console.log(`\n######## ${scenario.label} ########`);
    const inputs = await loadMissionInputs(scenario);
    const C = await runOne(scenario, "no_contradiction_with_examples", inputs);
    const D = await runOne(scenario, "free_writing", inputs);
    (out.scenarios as Record<string, unknown>)[scenario.id] = {
      label: scenario.label,
      recipient: scenario.recipient,
      joeyCold: scenario.joeyCold,
      C,
      D,
    };
    for (const [label, v] of [
      ["C", C],
      ["D", D],
    ] as const) {
      console.log(
        `\n=== ${label} · $${v.metrics.estimatedCostUsd.toFixed(4)} · ${v.durationMs}ms · lib=${v.libraryCount} · ${v.decision} ===`
      );
      console.log("SUBJECT:", v.subject);
      console.log(v.bodyHtml);
      console.log(
        "FAITS EXPLOITÉS:",
        v.commercialFactsExploited.map((f) => `[${f.kind}] ${f.summary}`).join(" | ") ||
          "(aucun fait CI détecté dans le corps)"
      );
      console.log("QC:", JSON.stringify(v.qc));
    }
  }

  writeFileSync("/tmp/swa-compare-cd.json", JSON.stringify(out, null, 2));
  console.log("\nWrote /tmp/swa-compare-cd.json");
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
