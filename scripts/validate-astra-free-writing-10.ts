/**
 * Référence validation — gpt-6.2-astra / reasoning=medium / FREE_WRITING / Compact Context.
 * 5 Leyna (historiques variés) + 5 Joey cold. Aucun Gmail, aucun envoi, hors prod.
 *
 *   pnpm exec tsx scripts/validate-astra-free-writing-10.ts
 */
import "dotenv/config";
import { writeFileSync } from "fs";
import { join } from "path";
import { PrismaClient } from "@prisma/client";
import { resolveTalentCustomKitUrl } from "../src/lib/custom-kit-media";
import { normalizeInstagramHandle } from "../src/lib/social-links";
import {
  buildCompactSalesWritingContext,
  runSalesWritingMultiDraft,
  resolveRecipientTutoiement,
} from "../src/lib/sales-writing-agent";
import { estimateCostUsd } from "../src/lib/commercial-intelligence-agent/metrics";

process.env.SALES_WRITING_MODEL = "gpt-6.2-astra";
process.env.SALES_WRITING_REWRITE_MODEL = "gpt-6.2-astra";

const MODEL = "gpt-6.2-astra";
const REASONING: "medium" = "medium";
const OUT_DIR = join(process.env.HOME || "/Users/sofian", "Desktop");

type CaseDef = {
  id: string;
  label: string;
  joeyCold: boolean;
  forceRecipients?: Array<{ email: string; name: string }>;
  /** Limite destinataires Leyna multi (évite 6× coût sans valeur). */
  maxRecipients?: number;
};

const CASES: CaseDef[] = [
  // —— Leyna (historiques / relations variés) ——
  {
    id: "cmx3gaqwf0044l308wjvg22uv",
    label: "Leyna · BMW × Arthur (CI, multi Clarisse/Louise, reco stratégique)",
    joeyCold: false,
  },
  {
    id: "cmx3gbufp003ljm08cif6hvsp",
    label: "Leyna · Red Bull × Arthur (CI, destinataire unique Emma)",
    joeyCold: false,
  },
  {
    id: "cmwt3pgxh000bjv07yxccdcl9",
    label: "Leyna · House of CB × Océane (CI, opportunité stratégique)",
    joeyCold: false,
    forceRecipients: [
      { email: "chantelle.stokes@houseofcb.com", name: "Chantelle Stokes" },
    ],
  },
  {
    id: "cmx3ehtq9000il607ehufvy6u",
    label: "Leyna · De’Longhi × Arthur (sans CI, multi nouveaux contacts)",
    joeyCold: false,
    maxRecipients: 3,
  },
  {
    id: "cmw51fkxb0005l207terh7u50",
    label: "Leyna · Kodak × Florence (sans CI, multi, autre talent/secteur)",
    joeyCold: false,
    maxRecipients: 2,
  },
  // —— Joey cold (zéro Gmail / zéro CI) ——
  {
    id: "cmww1qevx0009jk08e4deun3r",
    label: "Joey cold · HOKA × Arthur",
    joeyCold: true,
    forceRecipients: [
      { email: "influence@hoka.example", name: "Influence HOKA" },
    ],
  },
  {
    id: "cmx3hspk4000kjj08yfpe98nu",
    label: "Joey cold · Nike × Arthur",
    joeyCold: true,
    forceRecipients: [
      { email: "influence@nike.example", name: "Influence Nike" },
    ],
  },
  {
    id: "cmx3hsv2m000jjw070y3tnhdv",
    label: "Joey cold · Shokz × Arthur",
    joeyCold: true,
    forceRecipients: [
      { email: "influence@shokz.example", name: "Influence Shokz" },
    ],
  },
  {
    id: "cmwkrdp1i0004k308o76p3cnl",
    label: "Joey cold · Therabody × Marius",
    joeyCold: true,
    forceRecipients: [
      { email: "influence@therabody.example", name: "Influence Therabody" },
    ],
  },
  {
    id: "cmx6ff5lf0001i908wpvnmv11",
    label: "Joey cold · Foreo × Océane",
    joeyCold: true,
    forceRecipients: [
      { email: "influence@foreo.example", name: "Influence Foreo" },
    ],
  },
];

const prisma = new PrismaClient();

function brandBlock(snap: Record<string, unknown>): string {
  const br = snap.brandResearch as Record<string, string> | undefined;
  if (!br) return "";
  return [
    br.newProducts ? `New products: ${br.newProducts}` : "",
    br.brandPositioning ? `Positioning: ${br.brandPositioning}` : "",
    br.influenceStrategy ? `Influence: ${br.influenceStrategy}` : "",
    br.recentCampaigns ? `Campaigns: ${br.recentCampaigns}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

function talentBlock(snap: Record<string, unknown>): string {
  const list = Array.isArray(snap.talentResearch)
    ? (snap.talentResearch as Array<Record<string, string>>)
    : [];
  const t0 = list[0];
  if (!t0) return "";
  return [t0.whoTheyAre, t0.whatTheyDo, t0.contentThemes, t0.whyRelevant, t0.proofPoints]
    .filter(Boolean)
    .join("\n");
}

async function resolveLinks(talentId: string | null | undefined, talentName: string) {
  let prenom = "";
  let nom = "";
  let instagram: string | null = null;
  if (talentId) {
    const t = await prisma.talent.findUnique({
      where: { id: talentId },
      select: { prenom: true, nom: true, instagram: true },
    });
    if (t) {
      prenom = t.prenom || "";
      nom = t.nom || "";
      instagram = t.instagram;
    }
  }
  if (!prenom) {
    const parts = talentName.trim().split(/\s+/);
    prenom = parts[0] || "";
    nom = parts.slice(1).join(" ") || "";
  }
  const kitUrl = resolveTalentCustomKitUrl({ prenom, nom, fullName: talentName });
  const handle = normalizeInstagramHandle(instagram);
  const igHtml = handle
    ? `<a href="https://instagram.com/${handle}"><strong>${prenom} ${nom}</strong></a>`
    : null;
  return { igHtml, kitUrl, handle };
}

function stripHtml(html: string): string {
  return String(html || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

async function buildCase(c: CaseDef) {
  const m = await prisma.contactMission.findUnique({
    where: { id: c.id },
    select: {
      id: true,
      targetBrand: true,
      creatorName: true,
      talentId: true,
      clientContacts: true,
      castingResearchSnapshot: true,
    },
  });
  if (!m) throw new Error(`mission ${c.id} introuvable`);
  const snap = (m.castingResearchSnapshot || {}) as Record<string, unknown>;
  const talentName = String(m.creatorName || "");
  const brandName = String(m.targetBrand || "");
  const links = await resolveLinks(m.talentId, talentName);
  const ci = snap.commercialIntelligence as Record<string, unknown> | null;
  const gates = (ci?.sendGates || ci?.gates || {}) as Record<string, unknown>;

  let recipients: Array<{ email: string; name: string | null; useTutoiement: boolean }>;

  if (c.forceRecipients?.length) {
    recipients = c.forceRecipients.map((r) => ({
      email: r.email.toLowerCase(),
      name: r.name,
      useTutoiement: c.joeyCold
        ? false
        : resolveRecipientTutoiement({
            email: r.email,
            name: r.name,
            joeyCold: false,
            ciSnap: c.joeyCold ? null : ci,
          }),
    }));
  } else if (c.joeyCold) {
    throw new Error(`${c.label}: Joey cold exige forceRecipients synthétiques`);
  } else {
    const contacts = Array.isArray(m.clientContacts)
      ? (m.clientContacts as Array<Record<string, unknown>>)
      : [];
    recipients = contacts
      .map((ct) => {
        const email = String(ct.email || "")
          .trim()
          .toLowerCase();
        if (!email.includes("@")) return null;
        const name =
          [ct.firstname, ct.lastname]
            .map((x) => String(x || "").trim())
            .filter(Boolean)
            .join(" ") || null;
        return {
          email,
          name,
          useTutoiement: resolveRecipientTutoiement({
            email,
            name,
            joeyCold: false,
            ciSnap: ci,
          }),
        };
      })
      .filter(Boolean) as typeof recipients;
    if (c.maxRecipients && recipients.length > c.maxRecipients) {
      recipients = recipients.slice(0, c.maxRecipients);
    }
  }

  if (!recipients.length) {
    throw new Error(`${c.label}: aucun destinataire`);
  }

  const built = buildCompactSalesWritingContext({
    language: "fr",
    brandName,
    talentName,
    talentInstagramHtml: links.igHtml,
    mediaKitUrl: links.kitUrl,
    senderVoice: c.joeyCold ? "joey" : "leyna",
    senderFirstName: c.joeyCold ? "Joey" : "Leyna",
    recipients,
    commercialIntelSnap: c.joeyCold ? null : ci || null,
    brandContextBlock: brandBlock(snap),
    talentBlock: talentBlock(snap),
    joeyCold: c.joeyCold,
  });

  return {
    missionId: c.id,
    label: c.label,
    joeyCold: c.joeyCold,
    brandName,
    talentName,
    links,
    recipients: built.compactBrief.recipients,
    context: built.context,
    ciMeta: {
      hasCI: Boolean(ci) && !c.joeyCold,
      canDraft: c.joeyCold ? true : gates.canDraft !== false && ci?.canDraft !== false,
      canSend: c.joeyCold
        ? false
        : Boolean(gates.canSend === true || ci?.canSend === true),
      historyTier: c.joeyCold
        ? "cold"
        : String(ci?.historyTier || snap.historyTier || "unknown"),
    },
  };
}

async function main() {
  const reportLines: string[] = [];
  const technical: unknown[] = [];
  let totalCost = 0;
  let totalMs = 0;

  reportLines.push(
    "RÉFÉRENCE Astra FREE_WRITING — sans modification éditoriale",
    `Modèle forcé (env script) : ${MODEL} · reasoning=${REASONING}`,
    `Généré ${new Date().toISOString()}`,
    "Aucun envoi · aucun Gmail · Joey isolé · comparisonOnly",
    ""
  );

  for (const c of CASES) {
    console.log(`\n▶ ${c.label}`);
    const built = await buildCase(c);
    const t0 = Date.now();
    const result = await runSalesWritingMultiDraft({
      context: built.context,
      adminTest: true,
      comparisonOnly: true,
      promptProfile: "free_writing",
      captureRawLlmIo: true,
      reasoningEffort: REASONING,
    });
    const durationMs = Date.now() - t0;
    const metrics = result.metrics;
    // Recalcul coût avec modèle effectif (filet si metrics sous-estime)
    const recalc = estimateCostUsd({
      model: metrics.model || MODEL,
      inputTokens: metrics.inputTokens,
      outputTokens: metrics.outputTokens,
      cachedTokens: 0,
    });
    const cost = Math.max(metrics.estimatedCostUsd || 0, recalc);
    totalCost += cost;
    totalMs += durationMs;

    console.log(
      `   model=${metrics.model} · $${cost.toFixed(4)} · ${durationMs}ms · drafts=${result.drafts.length} · rewrite=${metrics.rewriteCount}`
    );

    reportLines.push("=".repeat(88));
    reportLines.push(`## ${built.label}`);
    reportLines.push(
      `mission=${built.missionId} · brand=${built.brandName} · talent=${built.talentName}`
    );
    reportLines.push(
      `model=${metrics.model} · reasoning=${REASONING} · cost≈$${cost.toFixed(4)} · duration=${durationMs}ms · llmCalls=${metrics.llmCalls} · rewrite=${metrics.rewriteCount}`
    );
    reportLines.push(
      `tokens in/out=${metrics.inputTokens}/${metrics.outputTokens} · CI canDraft=${built.ciMeta.canDraft} · CI canSend=${built.ciMeta.canSend} · history=${built.ciMeta.historyTier} · joeyCold=${built.joeyCold}`
    );
    reportLines.push(
      `liens vérifiés: IG=${built.links.handle || "—"} · kit=${built.links.kitUrl || "—"}`
    );
    reportLines.push("");

    for (const d of result.drafts) {
      const recip = built.recipients.find((r) => r.email === d.email);
      reportLines.push(
        `--- ${d.name || "?"} <${d.email}> · tutoiement=${recip?.useTutoiement} · décision=${d.decision} · QC=${d.qc.passed} ---`
      );
      if (d.qc.blocking?.length) {
        reportLines.push(`blocking: ${d.qc.blocking.join(", ")}`);
      }
      if (d.qc.warnings?.length) {
        reportLines.push(`warnings: ${d.qc.warnings.join(", ")}`);
      }
      reportLines.push(`Objet: ${d.subject}`);
      reportLines.push(
        `Opportunité: ${d.commercialOpportunityChosen || d.angleUsed || "—"}`
      );
      if (d.commercialOpportunityReason) {
        reportLines.push(`Raison: ${d.commercialOpportunityReason}`);
      }
      reportLines.push("");
      reportLines.push(stripHtml(d.bodyHtml));
      reportLines.push("");
      const hasIg = /instagram\.com/i.test(d.bodyHtml);
      const hasKit = Boolean(
        built.links.kitUrl && d.bodyHtml.includes(built.links.kitUrl)
      );
      reportLines.push(
        `[liens finals] IG=${hasIg ? "oui" : "NON"} · kit=${hasKit ? "oui" : built.links.kitUrl ? "NON" : "n/a"}`
      );
      reportLines.push("");
    }

    technical.push({
      ...built,
      context: undefined,
      model: metrics.model,
      reasoningEffort: REASONING,
      metrics: { ...metrics, estimatedCostUsd: cost, durationMsWall: durationMs },
      drafts: result.drafts,
      rawLlmIo: result.rawLlmIo,
    });
  }

  reportLines.push("=".repeat(88));
  reportLines.push(
    `TOTAL cost≈$${totalCost.toFixed(4)} · duration=${totalMs}ms · missions=${CASES.length}`
  );

  const txtPath = join(OUT_DIR, "astra-free-writing-10-REFERENCE.txt");
  const jsonPath = join(OUT_DIR, "astra-free-writing-10-TECHNICAL.json");
  writeFileSync(txtPath, reportLines.join("\n"), "utf8");
  writeFileSync(
    jsonPath,
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        model: MODEL,
        reasoningEffort: REASONING,
        promptProfile: "free_writing",
        editorialVariant: "none — référence avant exemples CEO",
        totalEstimatedCostUsd: totalCost,
        totalDurationMs: totalMs,
        missions: technical,
      },
      null,
      2
    ),
    "utf8"
  );

  console.log(`\n✅ Rapport: ${txtPath}`);
  console.log(`   Technique: ${jsonPath}`);
  console.log(`   Total ≈ $${totalCost.toFixed(4)} · ${(totalMs / 1000).toFixed(1)}s`);

  await prisma.$disconnect();
}

main().catch(async (e) => {
  console.error(e);
  await prisma.$disconnect();
  process.exit(1);
});
