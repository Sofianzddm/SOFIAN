/**
 * Comparaison A/B/C — mêmes inputs, 3 profils prompt.
 * A = baseline (contradictions)
 * B = no_contradiction
 * C = no_contradiction + exemples seed pending
 *
 * Usage: pnpm exec tsx scripts/compare-sales-writing-abc.ts
 * Simulation only — n’écrit pas en base mission.
 */
import { writeFileSync } from "fs";
import { PrismaClient } from "@prisma/client";
import { buildSalesWritingContext } from "../src/lib/sales-writing-agent/context";
import { runSalesWritingMultiDraft } from "../src/lib/sales-writing-agent/multi-draft";
import { selectLibraryExamples } from "../src/lib/sales-writing-agent/library";
import type { SalesWritingPromptProfile } from "../src/lib/sales-writing-agent/prompt";

const prisma = new PrismaClient();

const FOREO_MISSION = "cmx6ff5lf0001i908wpvnmv11";

async function buildSharedContext() {
  const m = await prisma.contactMission.findUnique({
    where: { id: FOREO_MISSION },
    select: {
      clientContacts: true,
      castingResearchSnapshot: true,
      marque: { select: { nom: true } },
      talent: { select: { prenom: true, nom: true, instagram: true } },
    },
  });
  if (!m) throw new Error("FOREO mission introuvable");
  const snap = (m.castingResearchSnapshot || {}) as Record<string, unknown>;
  const br = (snap.brandResearch || {}) as Record<string, string>;
  const tr = Array.isArray(snap.talentResearch)
    ? (snap.talentResearch[0] as Record<string, string>)
    : null;
  const contacts = Array.isArray(m.clientContacts)
    ? (m.clientContacts as Array<Record<string, string>>)
    : [];
  const recipients = contacts
    .filter((c) => String(c.email || "").includes("@"))
    .map((c) => ({
      email: String(c.email).toLowerCase(),
      name: [c.firstname, c.lastname].filter(Boolean).join(" ") || null,
      messageCount: 0,
    }));
  if (recipients.length === 0) {
    throw new Error("Pas de destinataires CRM — refus (pas de contacts CI auto)");
  }

  const brandBlock = [
    br.brandPositioning ? `Positioning: ${br.brandPositioning}` : "",
    br.influenceStrategy ? `Influence: ${br.influenceStrategy}` : "",
    br.newProducts ? `New products: ${br.newProducts}` : "",
    br.recentCampaigns ? `Campaigns: ${br.recentCampaigns}` : "",
  ]
    .filter(Boolean)
    .join("\n");
  const talentBlock = tr
    ? [tr.whoTheyAre, tr.whatTheyDo, tr.contentThemes, tr.whyRelevant, tr.proofPoints]
        .filter(Boolean)
        .join("\n")
    : "";
  if (brandBlock.length < 40 || talentBlock.length < 60) {
    throw new Error("Brand/Talent Research insuffisants pour le comparatif");
  }

  return {
    brandName: m.marque?.nom || "Foreo",
    talentName: `${m.talent?.prenom || ""} ${m.talent?.nom || ""}`.trim(),
    brandBlock,
    talentBlock,
    recipients,
    angle: String(tr?.whyRelevant || ""),
  };
}

async function runProfile(
  profile: SalesWritingPromptProfile,
  shared: Awaited<ReturnType<typeof buildSharedContext>>
) {
  const libraryExamples =
    profile === "no_contradiction_with_examples"
      ? await selectLibraryExamples({
          language: "fr",
          voice: "leyna",
          joeyCold: false,
          limit: 5,
          includePendingSeed: true,
        })
      : profile === "baseline"
        ? []
        : await selectLibraryExamples({
            language: "fr",
            voice: "leyna",
            joeyCold: false,
            limit: 5,
            includePendingSeed: false,
          });

  const ctx = buildSalesWritingContext({
    language: "fr",
    brandName: shared.brandName,
    talentName: shared.talentName,
    senderVoice: "leyna",
    senderFirstName: "Leyna",
    historyTier: "cold",
    recipients: shared.recipients,
    commercialIntelSnap: null, // FOREO: pas de CI — OK
    brandContextBlock: shared.brandBlock,
    talentBlock: shared.talentBlock,
    selectedAngleBrief: shared.angle,
    libraryExamples,
    joeyCold: false,
  });

  const t0 = Date.now();
  const result = await runSalesWritingMultiDraft({
    context: ctx,
    adminTest: true,
    promptProfile: profile,
    comparisonOnly: true,
  });
  return {
    profile,
    durationMs: Date.now() - t0,
    metrics: result.metrics,
    libraryCount: libraryExamples.length,
    drafts: result.drafts.map((d) => ({
      email: d.email,
      name: d.name,
      decision: d.decision,
      subject: d.subject,
      bodyHtml: d.bodyHtml,
      bodyText: d.bodyText,
      qc: d.qc,
      angleUsed: d.angleUsed,
    })),
  };
}

async function main() {
  const shared = await buildSharedContext();
  console.log(
    "SHARED_INPUTS",
    JSON.stringify(
      {
        brand: shared.brandName,
        talent: shared.talentName,
        recipients: shared.recipients.map((r) => r.email),
        brandChars: shared.brandBlock.length,
        talentChars: shared.talentBlock.length,
        simulationOnly: true,
        missionNotModified: FOREO_MISSION,
      },
      null,
      2
    )
  );

  const A = await runProfile("baseline", shared);
  const B = await runProfile("no_contradiction", shared);
  const C = await runProfile("no_contradiction_with_examples", shared);

  const out = {
    simulationOnly: true,
    missionId: FOREO_MISSION,
    note: "Comparatif FOREO × Océane — mission SENT non modifiée",
    shared: {
      brand: shared.brandName,
      talent: shared.talentName,
      recipients: shared.recipients,
    },
    variants: { A, B, C },
    totals: {
      A: A.metrics.totalEstimatedCostUsd,
      B: B.metrics.totalEstimatedCostUsd,
      C: C.metrics.totalEstimatedCostUsd,
      sum:
        A.metrics.totalEstimatedCostUsd +
        B.metrics.totalEstimatedCostUsd +
        C.metrics.totalEstimatedCostUsd,
    },
  };
  writeFileSync("/tmp/swa-compare-abc.json", JSON.stringify(out, null, 2));

  for (const [label, v] of [
    ["A_baseline", A],
    ["B_no_contradiction", B],
    ["C_with_examples", C],
  ] as const) {
    console.log(`\n======== ${label} · $${v.metrics.totalEstimatedCostUsd.toFixed(4)} · ${v.durationMs}ms · lib=${v.libraryCount} ========`);
    for (const d of v.drafts) {
      console.log(`\n--- ${d.email} ---`);
      console.log("SUBJECT:", d.subject);
      console.log(d.bodyHtml);
      console.log("QC:", JSON.stringify(d.qc));
    }
  }
  console.log("\nTOTALS", out.totals);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
