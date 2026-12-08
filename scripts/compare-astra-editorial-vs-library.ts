/**
 * Benchmark A vs B — Astra FREE_WRITING+EDITORIAL ± Writing Library CEO (pending).
 *
 * A = config actuelle (libraryExamples: [])
 * B = même config + exemples ceo_pending_validation sélectionnés (pas les 5 systématiquement)
 *
 * Aucun envoi. Aucun re-scan Gmail/CI/research. Pas d’APPROVED automatique.
 *
 *   SALES_WRITING_AGENT_ENABLED=1 SALES_WRITING_FREE_WRITING_EDITORIAL=1 \
 *     pnpm exec tsx scripts/compare-astra-editorial-vs-library.ts
 */
import "dotenv/config";
import { mkdirSync, writeFileSync } from "fs";
import { join } from "path";
import { PrismaClient } from "@prisma/client";
import { resolveTalentCustomKitUrl } from "../src/lib/custom-kit-media";
import { normalizeInstagramHandle } from "../src/lib/social-links";
import {
  buildCompactSalesWritingContext,
  runSalesWritingMultiDraft,
  resolveRecipientTutoiement,
  selectLibraryExamples,
  isFreeWritingEditorialEnabled,
} from "../src/lib/sales-writing-agent";

process.env.SALES_WRITING_MODEL = "gpt-6.2-astra";
process.env.SALES_WRITING_REWRITE_MODEL = "gpt-6.2-astra";
process.env.SALES_WRITING_FREE_WRITING_EDITORIAL = "1";
process.env.SALES_WRITING_AGENT_ENABLED =
  process.env.SALES_WRITING_AGENT_ENABLED || "1";

const MODEL = "gpt-6.2-astra";
const REASONING: "medium" = "medium";
const OUT_DIR = join(process.env.HOME || "/Users/sofian", "Desktop");
const TMP_DIR = join(process.cwd(), "tmp");

type CaseDef = {
  id: string;
  label: string;
  joeyCold: boolean;
  forceRecipients?: Array<{ email: string; name: string }>;
  maxRecipients?: number;
};

/** 5 marques ≠ paires des exemples CEO (BMW/Arthur, De’Longhi/Arthur, Kodak/Florence, Therabody/Marius, FOREO/Océane). */
const CASES: CaseDef[] = [
  {
    id: "cmx3gbufp003ljm08cif6hvsp",
    label: "Leyna · Red Bull × Arthur (CI)",
    joeyCold: false,
  },
  {
    id: "cmwt3pgxh000bjv07yxccdcl9",
    label: "Leyna · House of CB × Océane (CI)",
    joeyCold: false,
    forceRecipients: [
      { email: "chantelle.stokes@houseofcb.com", name: "Chantelle Stokes" },
    ],
  },
  {
    id: "cmwt3p4gj0004jq08m17fz6oj",
    label: "Leyna · Meshki × Océane",
    joeyCold: false,
    maxRecipients: 1,
  },
  {
    id: "cmwlxzbo40009js08sktfnhvd",
    label: "Leyna · HOLY × Agathe",
    joeyCold: false,
    maxRecipients: 1,
  },
  {
    id: "cmx3hspk4000kjj08yfpe98nu",
    label: "Joey cold · Nike × Arthur",
    joeyCold: true,
    forceRecipients: [
      { email: "influence@nike.example", name: "Influence Nike" },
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

function talentObserved(snap: Record<string, unknown>): string {
  const list = Array.isArray(snap.talentResearch)
    ? (snap.talentResearch as Array<Record<string, string>>)
    : [];
  const t0 = list[0];
  if (!t0) return "";
  return [
    t0.whoTheyAre,
    t0.whatTheyDo,
    t0.profileAnalysis,
    t0.contentThemes,
    t0.proofPoints,
  ]
    .filter(Boolean)
    .join("\n");
}

function linksFor(talentName: string, snap: Record<string, unknown>) {
  const list = Array.isArray(snap.talentResearch)
    ? (snap.talentResearch as Array<Record<string, string>>)
    : [];
  const blob = JSON.stringify(list[0] || {});
  const m =
    blob.match(/instagram\.com\/([A-Za-z0-9._]+)/i) ||
    blob.match(/@([A-Za-z0-9._]+)/);
  const handle = m?.[1] ? normalizeInstagramHandle(m[1]) : null;
  const igHtml = handle
    ? `<a href="https://instagram.com/${handle}"><strong>${talentName}</strong></a>`
    : null;
  const kitUrl = resolveTalentCustomKitUrl({ fullName: talentName });
  return { igHtml, kitUrl };
}

async function buildContext(c: CaseDef) {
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
  if (!m) throw new Error(`Mission introuvable: ${c.id}`);
  const snap = (m.castingResearchSnapshot || {}) as Record<string, unknown>;
  const brandName = String(m.targetBrand || "");
  const talentName = String(m.creatorName || "");
  const ci = c.joeyCold ? null : snap.commercialIntelligence || null;
  const links = linksFor(talentName, snap);

  let recipients: Array<{
    email: string;
    name: string | null;
    useTutoiement: boolean;
  }>;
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
            ciSnap: ci,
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

  const historyTier = c.joeyCold
    ? "cold"
    : String(
        (ci as { historyTier?: string } | null)?.historyTier ||
          snap.historyTier ||
          "warm"
      );

  return {
    missionId: c.id,
    label: c.label,
    joeyCold: c.joeyCold,
    brandName,
    talentName,
    historyTier,
    recipients,
    links,
    snap,
    ci,
  };
}

async function runArm(args: {
  label: string;
  arm: "A" | "B";
  ctxBundle: ReturnType<typeof buildCompactSalesWritingContext>;
}) {
  const t0 = Date.now();
  const result = await runSalesWritingMultiDraft({
    context: args.ctxBundle.context,
    adminTest: true,
    promptProfile: "free_writing",
    captureRawLlmIo: true,
  });
  return {
    arm: args.arm,
    label: args.label,
    durationMs: Date.now() - t0,
    model: result.model || MODEL,
    promptVersion: result.promptVersion,
    drafts: result.drafts.map((d) => ({
      email: d.email,
      name: d.name,
      subject: d.subject,
      bodyText: d.bodyText,
      bodyHtml: d.bodyHtml,
      angleUsed: d.angleUsed,
      commercialOpportunityChosen: d.commercialOpportunityChosen,
      commercialOpportunityReason: d.commercialOpportunityReason,
      commercialOpportunityFacts: d.commercialOpportunityFacts,
      decision: d.decision,
      qc: d.qc,
    })),
    metrics: result.metrics,
    libraryExampleIds: args.ctxBundle.context.libraryExamples.map((e) => e.id),
    libraryCount: args.ctxBundle.context.libraryExamples.length,
    systemPromptChars:
      result.rawLlmIo?.passes?.[0]?.systemPromptLen ?? null,
  };
}

async function main() {
  if (!isFreeWritingEditorialEnabled()) {
    throw new Error("SALES_WRITING_FREE_WRITING_EDITORIAL doit être =1");
  }

  const ceoCount = await prisma.salesWritingExample.count({
    where: { source: "ceo_pending_validation", approved: false },
  });
  if (ceoCount < 5) {
    throw new Error(
      `Attendu ≥5 exemples ceo_pending_validation (found ${ceoCount}). Lancer scripts/ingest-ceo-writing-examples.ts`
    );
  }

  const missionsOut: unknown[] = [];
  for (const c of CASES) {
    console.log(`\n=== ${c.label} ===`);
    const base = await buildContext(c);
    const common = {
      language: "fr" as const,
      brandName: base.brandName,
      talentName: base.talentName,
      talentInstagramHtml: base.links.igHtml,
      mediaKitUrl: base.links.kitUrl,
      senderVoice: (c.joeyCold ? "joey" : "leyna") as "joey" | "leyna",
      senderFirstName: c.joeyCold ? "Joey" : "Leyna",
      recipients: base.recipients,
      commercialIntelSnap: c.joeyCold ? null : (base.ci as object) || null,
      brandContextBlock: brandBlock(base.snap),
      talentBlock: talentObserved(base.snap),
      joeyCold: c.joeyCold,
    };

    const builtA = buildCompactSalesWritingContext({
      ...common,
      libraryExamples: [],
    });

    const libraryExamples = await selectLibraryExamples({
      language: "fr",
      voice: c.joeyCold ? "joey" : "leyna",
      joeyCold: c.joeyCold,
      historyTier: base.historyTier,
      excludeFollowUpForCold: c.joeyCold || base.historyTier === "cold",
      includeCeoPending: true,
      includePendingSeed: false,
      limit: 2,
    });
    // Garde Joey : aucun exemple Leyna / Gmail
    const safeLibrary = c.joeyCold
      ? libraryExamples.filter(
          (e) =>
            e.voice === "joey" &&
            e.styleLessons.includes("joey-safe") &&
            !/gmail|thread|message-id/i.test(
              `${e.correctedDraft} ${e.note || ""} ${e.styleLessons.join(" ")}`
            )
        )
      : libraryExamples.filter((e) => e.voice === "leyna");

    const builtB = buildCompactSalesWritingContext({
      ...common,
      libraryExamples: safeLibrary,
    });

    console.log(
      `  library B: ${safeLibrary.length} → ${safeLibrary
        .map((e) => e.id.slice(-6))
        .join(", ")}`
    );

    const armA = await runArm({
      label: c.label,
      arm: "A",
      ctxBundle: builtA,
    });
    console.log(`  A done · ${armA.durationMs}ms · drafts=${armA.drafts.length}`);

    const armB = await runArm({
      label: c.label,
      arm: "B",
      ctxBundle: builtB,
    });
    console.log(`  B done · ${armB.durationMs}ms · drafts=${armB.drafts.length}`);

    missionsOut.push({
      missionId: c.id,
      label: c.label,
      joeyCold: c.joeyCold,
      brandName: base.brandName,
      talentName: base.talentName,
      recipients: base.recipients,
      A: armA,
      B: armB,
    });
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const payload = {
    experiment: "astra_editorial_vs_writing_library_ceo_pending",
    model: MODEL,
    reasoning: REASONING,
    promptProfile: "free_writing+editorial",
    compactContext: true,
    librarySource: "ceo_pending_validation",
    libraryApproved: false,
    note: "B utilise une sélection scorée (max 2), pas les 5 exemples systématiquement. Aucun envoi. APPROVED réservé à validation CEO explicite.",
    generatedAt: new Date().toISOString(),
    missions: missionsOut,
  };

  mkdirSync(TMP_DIR, { recursive: true });
  const tmpPath = join(TMP_DIR, `astra-editorial-vs-library-${stamp}.json`);
  const deskPath = join(OUT_DIR, "astra-editorial-vs-library-TECHNICAL.json");
  writeFileSync(tmpPath, JSON.stringify(payload, null, 2));
  writeFileSync(deskPath, JSON.stringify(payload, null, 2));

  // Restitution lisible mails complets
  const md: string[] = [
    `# Astra EDITORIAL vs Writing Library (CEO pending)`,
    ``,
    `- Model: ${MODEL} · reasoning medium`,
    `- A: FREE_WRITING+EDITORIAL+Compact (sans library)`,
    `- B: identique + références ceo_pending_validation (sélection ≤2)`,
    `- approved: false (attente validation CEO)`,
    ``,
  ];
  for (const m of missionsOut as Array<Record<string, any>>) {
    md.push(`## ${m.label}`);
    md.push(``);
    for (const arm of ["A", "B"] as const) {
      md.push(`### Bras ${arm}`);
      const block = m[arm];
      md.push(
        `_library=${block.libraryCount} · ${block.durationMs}ms · ${block.promptVersion}_`
      );
      for (const d of block.drafts || []) {
        md.push(``);
        md.push(`**${d.name || "?"} <${d.email}>** — ${d.subject}`);
        md.push(``);
        md.push(d.bodyText || "(vide)");
        md.push(``);
        md.push(`> angle: ${d.angleUsed || "—"}`);
        md.push(`> opp: ${d.commercialOpportunityChosen || "—"}`);
      }
      md.push(``);
    }
    md.push(`---`);
    md.push(``);
  }
  const mdPath = join(OUT_DIR, "astra-editorial-vs-library-MAILS.md");
  writeFileSync(mdPath, md.join("\n"));

  console.log(
    JSON.stringify(
      {
        ok: true,
        missions: missionsOut.length,
        tmpPath,
        deskPath,
        mdPath,
      },
      null,
      2
    )
  );
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
