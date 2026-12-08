/**
 * Variante éditoriale FREE_WRITING vs baseline Astra figée (Desktop).
 * Ne régénère PAS la baseline. Capture raw I/O y compris mono-destinataire.
 *
 *   SALES_WRITING_FREE_WRITING_EDITORIAL=1 pnpm exec tsx scripts/compare-astra-editorial-vs-baseline.ts
 */
import "dotenv/config";
import { readFileSync, writeFileSync, existsSync } from "fs";
import { join } from "path";
import { PrismaClient } from "@prisma/client";
import { resolveTalentCustomKitUrl } from "../src/lib/custom-kit-media";
import { normalizeInstagramHandle } from "../src/lib/social-links";
import {
  buildCompactSalesWritingContext,
  runSalesWritingMultiDraft,
  resolveRecipientTutoiement,
  isFreeWritingEditorialEnabled,
} from "../src/lib/sales-writing-agent";
import {
  estimateCostUsd,
  pricingForModel,
} from "../src/lib/commercial-intelligence-agent/metrics";

process.env.SALES_WRITING_MODEL = "gpt-6.2-astra";
process.env.SALES_WRITING_REWRITE_MODEL = "gpt-6.2-astra";
process.env.SALES_WRITING_FREE_WRITING_EDITORIAL = "1";

const MODEL = "gpt-6.2-astra";
const REASONING: "medium" = "medium";
const OUT_DIR = join(process.env.HOME || "/Users/sofian", "Desktop");
const BASELINE_PATH = join(OUT_DIR, "astra-free-writing-10-TECHNICAL.json");

type CaseDef = {
  id: string;
  label: string;
  joeyCold: boolean;
  forceRecipients?: Array<{ email: string; name: string }>;
  maxRecipients?: number;
};

const CASES: CaseDef[] = [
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

function normalizeMetrics(args: {
  model: string;
  inputTokens: number;
  outputTokens: number;
  cachedTokens?: number;
  softBudgetUsd: number;
  durationMs: number;
  llmCalls: number;
  rewriteCount: number;
}) {
  const estimatedCostUsd = estimateCostUsd({
    model: args.model,
    inputTokens: args.inputTokens,
    outputTokens: args.outputTokens,
    cachedTokens: args.cachedTokens || 0,
  });
  return {
    model: args.model,
    inputTokens: args.inputTokens,
    outputTokens: args.outputTokens,
    estimatedCostUsd,
    softBudgetUsd: args.softBudgetUsd,
    overBudget: estimatedCostUsd > args.softBudgetUsd,
    durationMs: args.durationMs,
    llmCalls: args.llmCalls,
    rewriteCount: args.rewriteCount,
    pricing: pricingForModel(args.model),
  };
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

  if (!recipients.length) throw new Error(`${c.label}: aucun destinataire`);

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
    talentResearchFacts: talentBlock(snap).slice(0, 1200),
    ciMeta: {
      hasCI: Boolean(ci) && !c.joeyCold,
      canDraft:
        c.joeyCold ? true : gates.canDraft !== false && ci?.canDraft !== false,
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
  if (!existsSync(BASELINE_PATH)) {
    throw new Error(`Baseline absente : ${BASELINE_PATH}`);
  }
  if (!isFreeWritingEditorialEnabled()) {
    throw new Error("SALES_WRITING_FREE_WRITING_EDITORIAL doit être =1");
  }

  const baselineDoc = JSON.parse(readFileSync(BASELINE_PATH, "utf8")) as {
    missions: Array<Record<string, unknown>>;
  };
  const baselineById = new Map(
    baselineDoc.missions.map((m) => [String(m.missionId), m])
  );

  const report: string[] = [];
  const technical: unknown[] = [];
  const examples: string[] = [];
  let totalCost = 0;
  let totalMs = 0;

  report.push(
    "COMPARAISON Astra FREE_WRITING — baseline figée vs variante éditoriale",
    `Modèle ${MODEL} · reasoning=${REASONING} · editorial=${isFreeWritingEditorialEnabled()}`,
    `Baseline réutilisée : ${BASELINE_PATH} (non régénérée)`,
    `Généré ${new Date().toISOString()}`,
    "Aucun envoi · aucun Gmail · Joey isolé · pas d’exemples CEO",
    ""
  );

  for (const c of CASES) {
    console.log(`\n▶ EDITORIAL ${c.label}`);
    const built = await buildCase(c);
    const baseline = baselineById.get(c.id);
    if (!baseline) {
      throw new Error(`Baseline manquante pour ${c.id}`);
    }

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
    const metrics = normalizeMetrics({
      model: result.metrics.model || MODEL,
      inputTokens: result.metrics.inputTokens,
      outputTokens: result.metrics.outputTokens,
      softBudgetUsd: result.metrics.softBudgetUsd,
      durationMs,
      llmCalls: result.metrics.llmCalls,
      rewriteCount: result.metrics.rewriteCount,
    });
    totalCost += metrics.estimatedCostUsd;
    totalMs += durationMs;

    const rawPasses = result.rawLlmIo?.passes?.length || 0;
    console.log(
      `   $${metrics.estimatedCostUsd.toFixed(4)} · ${durationMs}ms · overBudget=${metrics.overBudget} · rawPasses=${rawPasses}`
    );

    const baseMetrics = (baseline.metrics || {}) as Record<string, number | string | boolean>;
    const baseDrafts = (baseline.drafts || []) as Array<Record<string, unknown>>;

    report.push("=".repeat(88));
    report.push(`## ${built.label}`);
    report.push(
      `BASELINE  cost≈$${Number(baseMetrics.estimatedCostUsd || 0).toFixed(4)} · ${baseMetrics.durationMsWall || baseMetrics.durationMs}ms · overBudget=${baseMetrics.overBudget}`
    );
    report.push(
      `EDITORIAL cost≈$${metrics.estimatedCostUsd.toFixed(4)} · ${durationMs}ms · overBudget=${metrics.overBudget} (soft=$${metrics.softBudgetUsd}) · rawPasses=${rawPasses}`
    );
    report.push(
      `CI canDraft=${built.ciMeta.canDraft} · canSend=${built.ciMeta.canSend} · joeyCold=${built.joeyCold}`
    );
    report.push("");

    for (const d of result.drafts) {
      const base = baseDrafts.find(
        (x) => String(x.email || "").toLowerCase() === d.email.toLowerCase()
      );
      const gifting = (d.qc.warnings || []).includes("POSSIBLE_AUTO_GIFTING_PITCH");
      report.push(
        `--- ${d.name || "?"} <${d.email}> · décision=${d.decision} · QC=${d.qc.passed} · giftingPitch=${gifting} · envoiAuto=NON ---`
      );
      if (d.qc.blocking?.length) report.push(`blocking: ${d.qc.blocking.join(", ")}`);
      if (d.qc.warnings?.length) report.push(`warnings: ${d.qc.warnings.join(", ")}`);
      report.push(`Objet (éditorial): ${d.subject}`);
      report.push(
        `Opportunité: ${d.commercialOpportunityChosen || d.angleUsed || "—"}`
      );
      report.push("");
      report.push("BASELINE:");
      report.push(
        stripHtml(String(base?.bodyHtml || base?.bodyText || "(absent)"))
      );
      report.push("");
      report.push("ÉDITORIAL:");
      report.push(stripHtml(d.bodyHtml));
      report.push("");
    }

    technical.push({
      missionId: built.missionId,
      label: built.label,
      joeyCold: built.joeyCold,
      brandName: built.brandName,
      talentName: built.talentName,
      links: built.links,
      ciMeta: built.ciMeta,
      talentResearchFacts: built.talentResearchFacts,
      editorial: {
        model: metrics.model,
        reasoningEffort: REASONING,
        metrics,
        drafts: result.drafts,
        rawLlmIo: result.rawLlmIo,
        promptProfileTag: "free_writing+editorial",
      },
      baselineReused: {
        metrics: baseline.metrics,
        drafts: baseline.drafts,
        rawLlmIoPresent: Boolean(
          (baseline as { rawLlmIo?: unknown }).rawLlmIo
        ),
      },
    });
  }

  // 3 mails exemples mis en avant (BMW Clarisse, Nike Joey, House of CB)
  const pickIds = [
    "cmx3gaqwf0044l308wjvg22uv",
    "cmx3hspk4000kjj08yfpe98nu",
    "cmwt3pgxh000bjv07yxccdcl9",
  ];
  examples.push(
    "3 MAILS EXEMPLES — baseline vs éditorial (même mission, même destinataire)",
    ""
  );
  for (const id of pickIds) {
    const row = technical.find(
      (t) => (t as { missionId: string }).missionId === id
    ) as
      | {
          label: string;
          editorial: { drafts: Array<Record<string, unknown>> };
          baselineReused: { drafts: Array<Record<string, unknown>> };
        }
      | undefined;
    if (!row) continue;
    const ed = row.editorial.drafts[0];
    const base = row.baselineReused.drafts[0];
    examples.push("=".repeat(72));
    examples.push(row.label);
    examples.push(`Destinataire: ${ed?.name || "?"} <${ed?.email}>`);
    examples.push("");
    examples.push("BASELINE:");
    examples.push(`Objet: ${base?.subject || ""}`);
    examples.push(stripHtml(String(base?.bodyHtml || "")));
    examples.push("");
    examples.push("ÉDITORIAL:");
    examples.push(`Objet: ${ed?.subject || ""}`);
    examples.push(stripHtml(String(ed?.bodyHtml || "")));
    examples.push("");
  }

  report.push("=".repeat(88));
  report.push(
    `TOTAL éditorial ≈$${totalCost.toFixed(4)} · ${totalMs}ms · missions=${CASES.length}`
  );
  report.push("");
  report.push(
    "VIGILANCE House of CB : pitch gifting → revue humaine obligatoire, canSendCandidate=false, aucun envoi auto."
  );
  report.push(
    "Sources perf Arthur (Nike/Shokz) : talentResearch Brand×Talent uniquement (semi ~1h40, HYROX 1h30, Marathon des Maures / Paris, ITRA) — aucun Gmail."
  );
  report.push(
    "overBudget : recalculé après estimateCostUsd(model réel) ; softBudget défaut $0.05 souvent dépassé par Astra."
  );

  const cmpPath = join(OUT_DIR, "astra-editorial-vs-baseline.txt");
  const exPath = join(OUT_DIR, "astra-editorial-3-EXAMPLES.txt");
  const jsonPath = join(OUT_DIR, "astra-editorial-vs-baseline-TECHNICAL.json");
  writeFileSync(cmpPath, report.join("\n"), "utf8");
  writeFileSync(exPath, examples.join("\n"), "utf8");
  writeFileSync(
    jsonPath,
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        model: MODEL,
        reasoningEffort: REASONING,
        editorialEnabled: true,
        baselinePath: BASELINE_PATH,
        baselineRegenerated: false,
        totalEditorialCostUsd: totalCost,
        totalEditorialDurationMs: totalMs,
        missions: technical,
      },
      null,
      2
    ),
    "utf8"
  );

  console.log(`\n✅ Comparaison: ${cmpPath}`);
  console.log(`   3 exemples: ${exPath}`);
  console.log(`   Technique: ${jsonPath}`);
  await prisma.$disconnect();
}

main().catch(async (e) => {
  console.error(e);
  await prisma.$disconnect();
  process.exit(1);
});
