/**
 * Génération COMPACT_CONTEXT seule — 4 missions de comparaison.
 * Aucun frozen, aucun scan Gmail, aucun envoi, comparisonOnly.
 *
 *   pnpm exec tsx scripts/run-compact-four-missions.ts
 */
import "dotenv/config";
import { writeFileSync, mkdirSync } from "fs";
import { join } from "path";
import { PrismaClient } from "@prisma/client";
import { resolveTalentCustomKitUrl } from "../src/lib/custom-kit-media";
import { normalizeInstagramHandle } from "../src/lib/social-links";
import {
  buildCompactSalesWritingContext,
  assertCompactBriefIntegrity,
  runSalesWritingMultiDraft,
  resolveRecipientTutoiement,
} from "../src/lib/sales-writing-agent";

const CASES = [
  {
    id: "cmx3gaqwf0044l308wjvg22uv",
    label: "BMW × Arthur",
    joeyCold: false,
  },
  {
    id: "cmx3gbufp003ljm08cif6hvsp",
    label: "Red Bull × Arthur",
    joeyCold: false,
  },
  {
    id: "cmwt3pgxh000bjv07yxccdcl9",
    label: "House of CB × Océane",
    joeyCold: false,
    forceRecipients: [
      { email: "chantelle.stokes@houseofcb.com", name: "Chantelle Stokes" },
    ],
  },
  {
    id: "cmww1qevx0009jk08e4deun3r",
    label: "Joey cold × Hoka / Arthur",
    joeyCold: true,
    forceRecipients: [
      { email: "influence@hoka.example", name: "Influence Hoka" },
    ],
  },
] as const;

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

async function resolveVerifiedLinks(args: {
  talentId?: string | null;
  talentName: string;
}): Promise<{ igHtml: string | null; kitUrl: string | null }> {
  let prenom = "";
  let nom = "";
  let instagram: string | null = null;

  if (args.talentId) {
    const t = await prisma.talent.findUnique({
      where: { id: args.talentId },
      select: { prenom: true, nom: true, instagram: true },
    });
    if (t) {
      prenom = t.prenom || "";
      nom = t.nom || "";
      instagram = t.instagram;
    }
  }
  if (!prenom && !nom) {
    const parts = args.talentName.trim().split(/\s+/);
    prenom = parts[0] || "";
    nom = parts.slice(1).join(" ") || "";
    const t = await prisma.talent.findFirst({
      where: {
        prenom: { equals: prenom, mode: "insensitive" },
        nom: { equals: nom, mode: "insensitive" },
      },
      select: { prenom: true, nom: true, instagram: true },
    });
    if (t) {
      prenom = t.prenom || prenom;
      nom = t.nom || nom;
      instagram = t.instagram;
    }
  }

  const kitUrl = resolveTalentCustomKitUrl({
    prenom,
    nom,
    fullName: `${prenom} ${nom}`.trim() || args.talentName,
  });
  const handle = normalizeInstagramHandle(instagram);
  const displayName = `${prenom} ${nom}`.trim() || args.talentName;
  const igHtml = handle
    ? `<a href="https://instagram.com/${handle}"><strong>${displayName}</strong></a>`
    : null;
  return { igHtml, kitUrl };
}

async function main() {
  const report: unknown[] = [];
  const txt: string[] = [
    `COMPACT_CONTEXT only — ${new Date().toISOString()}`,
    `gpt-5.2 · comparisonOnly · no Gmail · no send`,
    "",
  ];

  for (const c of CASES) {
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
    if (!m) {
      report.push({ case: c.label, error: "mission introuvable" });
      continue;
    }
    const snap = (m.castingResearchSnapshot || {}) as Record<string, unknown>;
    const talentName = String(m.creatorName || "");
    const brandName = String(m.targetBrand || "");
    const links = await resolveVerifiedLinks({
      talentId: m.talentId,
      talentName,
    });

    let recipients: Array<{
      email: string;
      name: string | null;
      useTutoiement: boolean;
    }>;
    if ("forceRecipients" in c && c.forceRecipients) {
      recipients = c.forceRecipients.map((r) => ({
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
              joeyCold: c.joeyCold,
              ciSnap: c.joeyCold ? null : snap.commercialIntelligence,
            }),
          };
        })
        .filter(Boolean) as typeof recipients;
    }

    const { context, compactBrief } = buildCompactSalesWritingContext({
      language: "fr",
      brandName,
      talentName,
      talentInstagramHtml: links.igHtml,
      mediaKitUrl: links.kitUrl,
      senderVoice: c.joeyCold ? "joey" : "leyna",
      senderFirstName: c.joeyCold ? "Joey" : "Leyna",
      recipients,
      commercialIntelSnap: c.joeyCold
        ? null
        : ((snap.commercialIntelligence as object) || null),
      brandContextBlock: brandBlock(snap),
      talentBlock: talentBlock(snap),
      joeyCold: c.joeyCold,
    });

    const integrity = assertCompactBriefIntegrity(compactBrief);
    if (!integrity.ok) {
      console.warn(`⚠ intégrité brief ${c.label}:`, integrity.errors);
    }

    const buckets = compactBrief.opportunities.reduce(
      (acc, o) => {
        acc[o.bucket] = (acc[o.bucket] || 0) + 1;
        return acc;
      },
      {} as Record<string, number>
    );
    console.log(
      `\n▶ ${c.label} · ig=${Boolean(links.igHtml)} kit=${Boolean(links.kitUrl)} · buckets=${JSON.stringify(buckets)}`
    );
    console.log(
      `  accessibles:`,
      compactBrief.opportunities
        .filter((o) => o.bucket === "accessible")
        .map((o) => o.summary.slice(0, 90))
    );

    const result = await runSalesWritingMultiDraft({
      context,
      adminTest: true,
      comparisonOnly: true,
      promptProfile: "compact_context",
      captureRawLlmIo: true,
    });

    console.log(
      `  $${result.metrics.estimatedCostUsd.toFixed(4)} · ${result.metrics.durationMs}ms · llm=${result.metrics.llmCalls} · rw=${result.metrics.rewriteCount}`
    );

    const casePayload = {
      case: c.label,
      missionId: c.id,
      joeyCold: c.joeyCold,
      verifiedLinks: links,
      briefIntegrity: integrity,
      buckets,
      recipients: compactBrief.recipients,
      opportunitiesByBucket: {
        accessible: compactBrief.opportunities.filter((o) => o.bucket === "accessible"),
        conditional: compactBrief.opportunities.filter((o) => o.bucket === "conditional"),
        historical_relation: compactBrief.opportunities.filter(
          (o) => o.bucket === "historical_relation"
        ),
        other_talent: compactBrief.opportunities.filter((o) => o.bucket === "other_talent"),
        uncertain: compactBrief.opportunities.filter((o) => o.bucket === "uncertain"),
      },
      briefTransmitted: compactBrief.renderedBrief,
      promptVersion: result.promptVersion,
      model: result.model,
      metrics: result.metrics,
      drafts: result.drafts,
      rawLlmIo: result.rawLlmIo,
    };
    report.push(casePayload);

    txt.push(`\n${"=".repeat(88)}\n## ${c.label}\n${"=".repeat(88)}`);
    txt.push(
      `coût=$${result.metrics.estimatedCostUsd} · durée=${result.metrics.durationMs}ms · llm=${result.metrics.llmCalls} · rewrite=${result.metrics.rewriteCount}`
    );
    txt.push(`liens: ig=${links.igHtml || "(aucun)"} · kit=${links.kitUrl || "(aucun)"}`);
    txt.push(`buckets=${JSON.stringify(buckets)}`);
    txt.push(`intégrité brief=${integrity.ok ? "OK" : integrity.errors.join("; ")}`);
    for (const d of result.drafts) {
      txt.push(
        `\n--- MAIL ${d.email} · décision=${d.decision} · QC=${d.qc.passed ? "OK" : "KO"} ---`
      );
      txt.push(`Objet: ${d.subject}`);
      txt.push(`Opportunité retenue: ${d.commercialOpportunityChosen}`);
      txt.push(`Raison: ${d.commercialOpportunityReason}`);
      txt.push(`Faits: ${(d.commercialOpportunityFacts || []).join(" | ")}`);
      txt.push(`QC blocking: ${(d.qc.blocking || []).join(", ") || "—"}`);
      txt.push(`QC warnings: ${(d.qc.warnings || []).join(", ") || "—"}`);
      txt.push(`\n${d.bodyText}\n`);
      txt.push(`--- HTML ---\n${d.bodyHtml}\n`);
    }
    if (result.rawLlmIo?.passes?.length) {
      txt.push(`\n--- RAW LLM IO (${result.rawLlmIo.passes.length} pass(es)) ---`);
      for (const p of result.rawLlmIo.passes) {
        txt.push(`\npass=${p.pass} model=${p.model}`);
        txt.push(`userPrompt: ${p.userPrompt}`);
        txt.push(`rawResponseText:\n${p.rawResponseText}`);
      }
    }
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outDir = join(process.cwd(), "tmp");
  mkdirSync(outDir, { recursive: true });
  const jsonPath = join(outDir, `compact-four-${stamp}.json`);
  const txtPath = join(outDir, `compact-four-${stamp}.txt`);
  const deskJson = join(
    process.env.HOME || "/Users/sofian",
    "Desktop",
    "compact-four-missions.json"
  );
  const deskTxt = join(
    process.env.HOME || "/Users/sofian",
    "Desktop",
    "compact-four-missions.txt"
  );
  writeFileSync(jsonPath, JSON.stringify(report, null, 2), "utf8");
  writeFileSync(txtPath, txt.join("\n"), "utf8");
  writeFileSync(deskJson, JSON.stringify(report, null, 2), "utf8");
  writeFileSync(deskTxt, txt.join("\n"), "utf8");
  console.log(`\n✅ ${deskTxt}\n   ${deskJson}`);
  await prisma.$disconnect();
}

main().catch(async (e) => {
  console.error(e);
  await prisma.$disconnect();
  process.exit(1);
});
