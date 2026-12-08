/**
 * Comparaison contrôlée : frozen (C) vs compact_context.
 * Même GPT-5.2, mêmes params API, mêmes sources, aucun envoi, aucun scan Gmail.
 * Admin / local uniquement — n’écrit PAS les brouillons sur les missions.
 *
 *   pnpm exec tsx scripts/compare-swa-frozen-vs-compact.ts
 */
import "dotenv/config";
import { writeFileSync, mkdirSync } from "fs";
import { join } from "path";
import { PrismaClient } from "@prisma/client";
import {
  buildSalesWritingContext,
  buildCompactSalesWritingContext,
  runSalesWritingMultiDraft,
  resolveRecipientTutoiement,
  type SalesWritingPromptProfile,
} from "../src/lib/sales-writing-agent";

const BMW = "cmx3gaqwf0044l308wjvg22uv";
const REDBULL = "cmx3gbufp003ljm08cif6hvsp";
const HOUSE_OF_CB = "cmwt3pgxh000bjv07yxccdcl9";
/** Mission avec Brand+Talent Research pour prospection Joey froide synthétique. */
const JOEY_BASE = "cmww1qevx0009jk08e4deun3r"; // Hoka × Arthur (research, pas de CI)

const prisma = new PrismaClient();

type CaseDef = {
  id: string;
  label: string;
  joeyCold: boolean;
  forceRecipients?: Array<{ email: string; name: string }>;
};

const CASES: CaseDef[] = [
  { id: BMW, label: "BMW × Arthur (relation historique Clarisse)", joeyCold: false },
  { id: REDBULL, label: "Red Bull × Arthur (relation Emma)", joeyCold: false },
  {
    id: HOUSE_OF_CB,
    label: "House of CB × Océane (relation historique gifting)",
    joeyCold: false,
    forceRecipients: [
      {
        email: "chantelle.stokes@houseofcb.com",
        name: "Chantelle Stokes",
      },
    ],
  },
  {
    id: JOEY_BASE,
    label: "Joey cold × Hoka / Arthur (zéro Gmail)",
    joeyCold: true,
    forceRecipients: [
      { email: "influence@hoka.example", name: "Influence Hoka" },
    ],
  },
];

function brandBlockFromSnap(snap: Record<string, unknown>): string {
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

function talentBlockFromSnap(snap: Record<string, unknown>): string {
  const list = Array.isArray(snap.talentResearch)
    ? (snap.talentResearch as Array<Record<string, string>>)
    : [];
  const t0 = list[0];
  if (!t0) return "";
  return [t0.whoTheyAre, t0.whatTheyDo, t0.contentThemes, t0.whyRelevant, t0.proofPoints]
    .filter(Boolean)
    .join("\n");
}

function recipientsFromMission(
  m: {
    clientContacts: unknown;
  },
  snap: Record<string, unknown>,
  c: CaseDef
): Array<{ email: string; name: string | null; useTutoiement: boolean }> {
  if (c.forceRecipients?.length) {
    return c.forceRecipients.map((r) => ({
      email: r.email,
      name: r.name,
      useTutoiement: c.joeyCold
        ? false
        : resolveRecipientTutoiement({
            email: r.email,
            name: r.name,
            joeyCold: false,
            ciSnap: snap.commercialIntelligence,
          }),
    }));
  }
  const contacts = Array.isArray(m.clientContacts)
    ? (m.clientContacts as Array<Record<string, unknown>>)
    : [];
  return contacts
    .map((ct) => {
      const email = String(ct.email || "")
        .trim()
        .toLowerCase();
      if (!email.includes("@")) return null;
      const name =
        [ct.firstname, ct.lastname].map((x) => String(x || "").trim()).filter(Boolean).join(" ") ||
        null;
      return {
        email,
        name,
        useTutoiement: resolveRecipientTutoiement({
          email,
          name,
          joeyCold: c.joeyCold,
          ciSnap: c.joeyCold ? null : snap.commercialIntelligence,
        }),
      };
    })
    .filter(Boolean) as Array<{
    email: string;
    name: string | null;
    useTutoiement: boolean;
  }>;
}

async function runVariant(args: {
  profile: SalesWritingPromptProfile;
  label: string;
  brandName: string;
  talentName: string;
  recipients: Array<{ email: string; name: string | null; useTutoiement: boolean }>;
  snap: Record<string, unknown>;
  joeyCold: boolean;
  brandBlock: string;
  talentBlock: string;
}) {
  const igHtml =
    '<a href="https://instagram.com/juste_arthur"><strong>Arthur Garcia</strong></a>';
  const mediaKit =
    args.talentName.toLowerCase().includes("arthur")
      ? "https://app.glowupagence.fr/kit/arthur-garcia"
      : null;

  const common = {
    language: "fr" as const,
    brandName: args.brandName,
    talentName: args.talentName,
    talentInstagramHtml: args.talentName.toLowerCase().includes("arthur")
      ? igHtml
      : null,
    mediaKitUrl: mediaKit,
    senderVoice: (args.joeyCold ? "joey" : "leyna") as "joey" | "leyna",
    senderFirstName: args.joeyCold ? "Joey" : "Leyna",
    recipients: args.recipients,
    commercialIntelSnap: args.joeyCold
      ? null
      : ((args.snap.commercialIntelligence as object) || null),
    brandContextBlock: args.brandBlock,
    talentBlock: args.talentBlock,
    selectedAngleBrief: "",
    joeyCold: args.joeyCold,
  };

  let context;
  let compactBrief = null;
  if (args.profile === "compact_context") {
    const built = buildCompactSalesWritingContext(common);
    context = built.context;
    compactBrief = built.compactBrief;
  } else {
    context = buildSalesWritingContext({
      ...common,
      historyTier: args.joeyCold ? "cold" : String(args.snap.historyTier || "cold"),
      antiRepetitionBlock: "",
      libraryExamples: [],
    });
  }

  const result = await runSalesWritingMultiDraft({
    context,
    adminTest: true,
    comparisonOnly: true,
    promptProfile: args.profile,
    captureRawLlmIo: true,
  });

  return {
    variant: args.label,
    profile: args.profile,
    promptVersion: result.promptVersion,
    model: result.model,
    metrics: result.metrics,
    briefTransmitted:
      args.profile === "compact_context"
        ? compactBrief?.renderedBrief || null
        : context.commercialIntelSummary,
    compactBriefStructured:
      args.profile === "compact_context" ? compactBrief : null,
    writingContextRecipients: context.recipients,
    historyTier: context.historyTier,
    antiRepetitionInjected: Boolean(context.antiRepetitionBlock?.trim()),
    drafts: result.drafts.map((d) => ({
      email: d.email,
      name: d.name,
      decision: d.decision,
      subject: d.subject,
      bodyText: d.bodyText,
      bodyHtml: d.bodyHtml,
      angleUsed: d.angleUsed,
      commercialOpportunityChosen: d.commercialOpportunityChosen,
      commercialOpportunityReason: d.commercialOpportunityReason,
      commercialOpportunityFacts: d.commercialOpportunityFacts,
      qc: d.qc,
      blockedReason: d.blockedReason,
      noAngleReason: d.noAngleReason,
    })),
    rawLlmIo: result.rawLlmIo,
  };
}

async function main() {
  const report: unknown[] = [];
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");

  for (const c of CASES) {
    const m = await prisma.contactMission.findUnique({
      where: { id: c.id },
      select: {
        id: true,
        targetBrand: true,
        creatorName: true,
        clientContacts: true,
        castingResearchSnapshot: true,
      },
    });
    if (!m) {
      report.push({ case: c.label, error: "mission introuvable" });
      continue;
    }
    const snap = (m.castingResearchSnapshot || {}) as Record<string, unknown>;
    const brandBlock = brandBlockFromSnap(snap);
    const talentBlock = talentBlockFromSnap(snap);
    const recipients = recipientsFromMission(m, snap, c);
    if (!recipients.length) {
      report.push({ case: c.label, error: "aucun destinataire" });
      continue;
    }
    if (!c.joeyCold && !snap.commercialIntelligence) {
      report.push({ case: c.label, error: "CI absente" });
      continue;
    }

    console.log(`\n▶ ${c.label}`);
    console.log(
      `  destinataires: ${recipients.map((r) => `${r.name}<${r.email}> tu=${r.useTutoiement}`).join(" · ")}`
    );

    const frozen = await runVariant({
      profile: "no_contradiction_with_examples",
      label: "frozen",
      brandName: String(m.targetBrand || ""),
      talentName: String(m.creatorName || ""),
      recipients,
      snap,
      joeyCold: c.joeyCold,
      brandBlock,
      talentBlock,
    });
    console.log(
      `  frozen: $${frozen.metrics.estimatedCostUsd.toFixed(4)} · ${frozen.metrics.durationMs}ms · llm=${frozen.metrics.llmCalls} · rewrite=${frozen.metrics.rewriteCount}`
    );

    const compact = await runVariant({
      profile: "compact_context",
      label: "compact_context",
      brandName: String(m.targetBrand || ""),
      talentName: String(m.creatorName || ""),
      recipients,
      snap,
      joeyCold: c.joeyCold,
      brandBlock,
      talentBlock,
    });
    console.log(
      `  compact: $${compact.metrics.estimatedCostUsd.toFixed(4)} · ${compact.metrics.durationMs}ms · llm=${compact.metrics.llmCalls} · rewrite=${compact.metrics.rewriteCount}`
    );

    report.push({
      case: c.label,
      missionId: c.id,
      joeyCold: c.joeyCold,
      recipients,
      frozen,
      compact,
    });
  }

  const outDir = join(process.cwd(), "tmp");
  mkdirSync(outDir, { recursive: true });
  const jsonPath = join(outDir, `swa-frozen-vs-compact-${stamp}.json`);
  const txtPath = join(outDir, `swa-frozen-vs-compact-${stamp}.txt`);
  writeFileSync(jsonPath, JSON.stringify(report, null, 2), "utf8");

  const txtParts: string[] = [
    `Comparaison SWA frozen vs compact_context — ${new Date().toISOString()}`,
    `Modèle: gpt-5.2 · mêmes params API · aucun envoi · aucun scan Gmail`,
    "",
  ];
  for (const row of report as Array<Record<string, any>>) {
    if (row.error) {
      txtParts.push(`## ${row.case}\nERROR: ${row.error}\n`);
      continue;
    }
    txtParts.push(`\n${"=".repeat(80)}\n## ${row.case}\n${"=".repeat(80)}`);
    for (const key of ["frozen", "compact"] as const) {
      const v = row[key];
      txtParts.push(`\n### ${key.toUpperCase()} · ${v.promptVersion}`);
      txtParts.push(
        `coût=$${v.metrics.estimatedCostUsd} · durée=${v.metrics.durationMs}ms · llm=${v.metrics.llmCalls} · rewrite=${v.metrics.rewriteCount}`
      );
      txtParts.push(
        `historyTier=${v.historyTier} · antiRepetition=${v.antiRepetitionInjected}`
      );
      txtParts.push(
        `destinataires contexte: ${JSON.stringify(v.writingContextRecipients, null, 2)}`
      );
      txtParts.push(`\n--- Brief transmis ---\n${v.briefTransmitted || "(vide)"}`);
      for (const d of v.drafts) {
        txtParts.push(
          `\n--- Mail ${d.email} · décision=${d.decision} · QC=${d.qc.passed ? "OK" : "KO"} ---`
        );
        txtParts.push(`Objet: ${d.subject}`);
        txtParts.push(`Opportunité: ${d.commercialOpportunityChosen}`);
        txtParts.push(`Raison: ${d.commercialOpportunityReason}`);
        txtParts.push(`Faits: ${(d.commercialOpportunityFacts || []).join(" | ")}`);
        txtParts.push(`QC blocking: ${(d.qc.blocking || []).join(", ") || "—"}`);
        txtParts.push(`\n${d.bodyText}\n`);
      }
    }
  }
  writeFileSync(txtPath, txtParts.join("\n"), "utf8");

  const deskJson = join(
    process.env.HOME || "/Users/sofian",
    "Desktop",
    "swa-frozen-vs-compact.json"
  );
  const deskTxt = join(
    process.env.HOME || "/Users/sofian",
    "Desktop",
    "swa-frozen-vs-compact.txt"
  );
  writeFileSync(deskJson, JSON.stringify(report, null, 2), "utf8");
  writeFileSync(deskTxt, txtParts.join("\n"), "utf8");

  console.log(`\n✅ Export:\n  ${jsonPath}\n  ${txtPath}\n  ${deskJson}\n  ${deskTxt}`);
  await prisma.$disconnect();
}

main().catch(async (e) => {
  console.error(e);
  await prisma.$disconnect();
  process.exit(1);
});
