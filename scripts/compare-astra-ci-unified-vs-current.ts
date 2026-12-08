/**
 * Benchmark A vs B — Astra Unified CI & Writing (expérimental).
 *
 * A = V1 actuelle : CI snapshot enregistré + Compact + Astra EDITORIAL (library off)
 * B = Astra medium unified : même conversation analyse→gates→rédaction (replay Gmail, no Compact)
 *
 * Aucun envoi. Aucun nouveau Grok. Aucun live Gmail silencieux.
 * Si preuves Gmail enregistrées insuffisantes → skip B signalé.
 *
 *   SALES_WRITING_AGENT_ENABLED=1 SALES_WRITING_FREE_WRITING_EDITORIAL=1 \
 *     pnpm exec tsx scripts/compare-astra-ci-unified-vs-current.ts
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
  isFreeWritingEditorialEnabled,
} from "../src/lib/sales-writing-agent";
import {
  buildRecordedGmailEvidencePack,
  runAstraUnifiedCiWriting,
  ASTRA_UNIFIED_EXPERIMENT_ID,
} from "../src/lib/sales-writing-agent/astra-unified-ci-writing";

process.env.SALES_WRITING_MODEL = "gpt-6.2-astra";
process.env.SALES_WRITING_REWRITE_MODEL = "gpt-6.2-astra";
process.env.SALES_WRITING_FREE_WRITING_EDITORIAL = "1";
process.env.SALES_WRITING_AGENT_ENABLED =
  process.env.SALES_WRITING_AGENT_ENABLED || "1";

const MODEL = "gpt-6.2-astra";
const OUT_DIR = join(process.env.HOME || "/Users/sofian", "Desktop");
const TMP_DIR = join(process.cwd(), "tmp");

type CaseDef = {
  id: string;
  label: string;
  joeyCold: boolean;
  forceRecipients?: Array<{ email: string; name: string }>;
  maxRecipients?: number;
};

const CASES: CaseDef[] = [
  {
    id: "cmx3e9zh7000el6077dpx8v5s",
    label: "Leyna · Rowenta × Arthur (Obviously historique)",
    joeyCold: false,
    maxRecipients: 2,
  },
  {
    id: "cmx3gaqwf0044l308wjvg22uv",
    label: "Leyna · BMW × Arthur (opportunité 2027)",
    joeyCold: false,
    maxRecipients: 2,
  },
  {
    id: "cmx3hspk4000kjj08yfpe98nu",
    label: "Joey cold · Nike × Arthur (contrôle)",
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
    br.availabilityFrEu ? `Availability: ${br.availabilityFrEu}` : "",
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
    t0.whyRelevant,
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

function crmBlock(args: {
  clientContacts: unknown;
  ci: Record<string, unknown> | null;
}): string {
  const lines: string[] = [];
  if (Array.isArray(args.clientContacts)) {
    for (const c of args.clientContacts as Array<Record<string, unknown>>) {
      const email = String(c.email || "").trim();
      if (!email.includes("@")) continue;
      const name =
        [c.firstname, c.lastname]
          .map((x) => String(x || "").trim())
          .filter(Boolean)
          .join(" ") || null;
      lines.push(
        `- CRM mission: ${name || "?"} <${email}> · ${c.role || "?"}`
      );
    }
  }
  // Contacts CI (emails/rôles) = source partagée — pas les writingInstructions.
  if (args.ci && !lines.length) {
    const ctx = (args.ci.context || {}) as Record<string, unknown>;
    const g = (args.ci.global || {}) as Record<string, unknown>;
    const contacts = [
      ...(Array.isArray(ctx.contacts) ? ctx.contacts : []),
      ...(Array.isArray(g.contacts) ? g.contacts : []),
    ] as Array<Record<string, unknown>>;
    const seen = new Set<string>();
    for (const c of contacts) {
      const email = String(c.email || "")
        .trim()
        .toLowerCase();
      if (!email.includes("@") || seen.has(email)) continue;
      seen.add(email);
      lines.push(
        `- CI contact: ${c.name || "?"} <${email}> · ${c.role || "?"}`
      );
    }
  }
  return lines.join("\n");
}

function summarizeCi(ci: Record<string, unknown> | null) {
  if (!ci) return null;
  const ctx = (ci.context || {}) as Record<string, unknown>;
  const g = (ci.global || {}) as Record<string, unknown>;
  const vol = (ci.volumeMetrics || {}) as Record<string, unknown>;
  const metrics = (ci.metrics || {}) as Record<string, unknown>;
  const pref =
    (ctx.preferredContact as Record<string, unknown> | null) ||
    (g.preferredContact as Record<string, unknown> | null) ||
    null;
  return {
    decision: ctx.decision || g.decision || null,
    decisionReason: ctx.decisionReason || g.decisionReason || null,
    relationshipStatus: ctx.relationshipStatus || g.relationshipStatus || null,
    commercialPressure: ctx.commercialPressure || g.commercialPressure || null,
    recommendedAngle: ctx.recommendedAngle || null,
    preferredContact: pref
      ? { name: pref.name, email: pref.email, role: pref.role }
      : null,
    scanStatus: ctx.scanStatus || g.scanStatus || null,
    sendGates: ci.sendGates || {
      canDraft: ci.canDraft,
      canSend: ci.canSend,
      blockingReasons: ci.blockingReasons,
      cooldownUntil: ci.cooldownUntil,
    },
    volumeOutbound90d: vol.outbound90d ?? null,
    estimatedCostUsdPriorCi: metrics.estimatedCostUsd ?? null,
    durationMsPriorCi: metrics.durationMs ?? null,
    modelPriorCi: metrics.model ?? null,
    verifiedThreadIds: Array.isArray(metrics.verifiedThreadIds)
      ? metrics.verifiedThreadIds
      : [],
    sourceThreadIds: [
      ...new Set([
        ...((g.sourceThreadIds as string[]) || []),
        ...((ctx.sourceThreadIds as string[]) || []),
      ]),
    ],
    writingInstructions: Array.isArray(ctx.writingInstructions)
      ? ctx.writingInstructions
      : [],
    inboundOpportunities: [
      ...((ctx.inboundOpportunities as string[]) || []),
      ...((g.inboundOpportunities as string[]) || []),
    ].slice(0, 8),
  };
}

async function loadCase(c: CaseDef) {
  const m = await prisma.contactMission.findUnique({
    where: { id: c.id },
    select: {
      id: true,
      marqueId: true,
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
  const ci = c.joeyCold
    ? null
    : ((snap.commercialIntelligence as Record<string, unknown>) || null);
  const links = linksFor(talentName, snap);
  const recorded = c.joeyCold
    ? null
    : buildRecordedGmailEvidencePack(ci);

  let recipients: Array<{
    email: string;
    name: string | null;
    useTutoiement: boolean;
  }>;

  if (c.forceRecipients?.length) {
    recipients = c.forceRecipients.map((r) => ({
      email: r.email.toLowerCase(),
      name: r.name,
      useTutoiement: false,
    }));
  } else {
    const fromMission = Array.isArray(m.clientContacts)
      ? (m.clientContacts as Array<Record<string, unknown>>)
      : [];
    recipients = fromMission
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

    if (!recipients.length && ci) {
      const ctx = (ci.context || {}) as Record<string, unknown>;
      const g = (ci.global || {}) as Record<string, unknown>;
      const contacts = [
        ...(Array.isArray(ctx.contacts) ? ctx.contacts : []),
        ...(Array.isArray(g.contacts) ? g.contacts : []),
      ] as Array<Record<string, unknown>>;
      const seen = new Set<string>();
      for (const ct of contacts) {
        const email = String(ct.email || "")
          .trim()
          .toLowerCase();
        if (!email.includes("@") || seen.has(email)) continue;
        if (/@glowupagence\.fr$/i.test(email)) continue;
        seen.add(email);
        recipients.push({
          email,
          name: String(ct.name || "") || null,
          useTutoiement: resolveRecipientTutoiement({
            email,
            name: String(ct.name || "") || null,
            joeyCold: false,
            ciSnap: ci,
          }),
        });
      }
    }

    if (c.maxRecipients && recipients.length > c.maxRecipients) {
      recipients = recipients.slice(0, c.maxRecipients);
    }
  }

  if (!recipients.length) {
    throw new Error(`${c.label}: aucun destinataire`);
  }

  if (!brandBlock(snap).trim() || !talentObserved(snap).trim()) {
    throw new Error(
      `${c.label}: brand/talent research manquant — refuse nouvel appel Grok.`
    );
  }

  return {
    missionId: c.id,
    marqueId: String(m.marqueId || "unknown"),
    label: c.label,
    joeyCold: c.joeyCold,
    brandName,
    talentName,
    recipients,
    links,
    snap,
    ci,
    recorded,
    brandBlock: brandBlock(snap),
    talentBlock: talentObserved(snap),
    crmBlock: crmBlock({ clientContacts: m.clientContacts, ci }),
  };
}

async function runArmA(base: Awaited<ReturnType<typeof loadCase>>) {
  const t0 = Date.now();
  const built = buildCompactSalesWritingContext({
    language: "fr",
    brandName: base.brandName,
    talentName: base.talentName,
    talentInstagramHtml: base.links.igHtml,
    mediaKitUrl: base.links.kitUrl,
    senderVoice: base.joeyCold ? "joey" : "leyna",
    senderFirstName: base.joeyCold ? "Joey" : "Leyna",
    recipients: base.recipients,
    commercialIntelSnap: base.joeyCold ? null : base.ci,
    brandContextBlock: base.brandBlock,
    talentBlock: base.talentBlock,
    joeyCold: base.joeyCold,
    libraryExamples: [],
  });

  const result = await runSalesWritingMultiDraft({
    context: built.context,
    adminTest: true,
    promptProfile: "free_writing",
    captureRawLlmIo: true,
  });

  const priorCiCost = Number(
    (base.ci?.metrics as { estimatedCostUsd?: number } | undefined)
      ?.estimatedCostUsd || 0
  );
  const writeCost = Number(result.metrics?.estimatedCostUsd || 0);

  return {
    arm: "A" as const,
    architecture:
      "Grok cache + CI gpt-5.2 (snapshot) + Compact + Astra EDITORIAL",
    durationMsWrite: Date.now() - t0,
    durationMsPriorCi: Number(
      (base.ci?.metrics as { durationMs?: number } | undefined)?.durationMs || 0
    ),
    modelWrite: result.model || MODEL,
    modelCiPrior:
      (base.ci?.metrics as { model?: string } | undefined)?.model || null,
    costUsdWrite: writeCost,
    costUsdPriorCi: priorCiCost,
    costUsdTotalEstimated: writeCost + priorCiCost,
    tokensWrite: {
      input: result.metrics?.inputTokens ?? null,
      output: result.metrics?.outputTokens ?? null,
      cached: result.metrics?.cachedTokens ?? null,
    },
    commercialIntelligence: summarizeCi(base.ci),
    sourceParity: {
      brandResearch: true,
      talentResearch: true,
      commercialIntelSnap: Boolean(base.ci) || base.joeyCold,
      compactUsed: true,
      libraryExamples: 0,
      gmailLiveCalls: 0,
    },
    drafts: result.drafts.map((d) => ({
      email: d.email,
      name: d.name,
      subject: d.subject,
      bodyText: d.bodyText,
      bodyHtml: d.bodyHtml,
      decision: d.decision,
      angleUsed: d.angleUsed,
      commercialOpportunityChosen: d.commercialOpportunityChosen,
      commercialOpportunityReason: d.commercialOpportunityReason,
      commercialOpportunityFacts: d.commercialOpportunityFacts,
      qc: d.qc,
    })),
  };
}

async function runArmB(base: Awaited<ReturnType<typeof loadCase>>) {
  if (!base.joeyCold && base.recorded && !base.recorded.sufficient) {
    return {
      arm: "B" as const,
      architecture: "Astra unified CI&Writing (skipped — sources insuffisantes)",
      skipped: true,
      skipReason:
        "Preuves Gmail enregistrées insuffisantes — pas de nouvel appel Gmail silencieux.",
      sourceParity: {
        brandResearch: true,
        talentResearch: true,
        recordedGmailSufficient: false,
        compactUsed: false,
        libraryExamples: 0,
        gmailLiveCalls: 0,
        limitations: base.recorded.limitations,
      },
      commercialIntelligence: null,
      drafts: [],
      costUsdTotalEstimated: 0,
      durationMs: 0,
      metrics: null,
    };
  }

  const unified = await runAstraUnifiedCiWriting({
    marqueId: base.marqueId || "unknown",
    brandName: base.brandName,
    talentName: base.talentName,
    joeyCold: base.joeyCold,
    senderFirstName: base.joeyCold ? "Joey" : "Leyna",
    brandBlock: base.brandBlock,
    talentBlock: base.talentBlock,
    crmBlock: base.crmBlock,
    recipients: base.recipients,
    igHtml: base.links.igHtml,
    kitUrl: base.links.kitUrl,
    recordedCiSnap: base.ci,
    maxTurns: 8,
    budgetUsd: 0.5,
  });

  return {
    arm: "B" as const,
    architecture:
      "Grok cache + Astra medium unified (submit_analysis → gates → drafts, no Compact)",
    experimentId: unified.experimentId || ASTRA_UNIFIED_EXPERIMENT_ID,
    skipped: Boolean(unified.skipped),
    skipReason: unified.skipReason || null,
    durationMs: unified.metrics.durationMs,
    model: unified.model,
    reasoning: unified.reasoning,
    costUsdTotalEstimated: unified.metrics.estimatedCostUsd,
    tokens: {
      input: unified.metrics.inputTokens,
      output: unified.metrics.outputTokens,
      cached: unified.metrics.cachedTokens,
    },
    turns: unified.metrics.turns,
    toolCalls: unified.metrics.toolCalls,
    toolTrace: unified.metrics.toolTrace,
    costByStep: unified.metrics.costByStep,
    sourceParity: {
      brandResearch: true,
      talentResearch: true,
      recordedGmailSufficient: unified.sourceParity.recordedSufficient,
      compactUsed: false,
      libraryExamples: 0,
      gmailLiveCalls: unified.sourceParity.gmailLiveCalls,
      limitations: unified.sourceParity.limitations,
      mode: unified.sourceParity.mode,
    },
    commercialIntelligence: unified.analysis
      ? {
          decision: unified.analysis.decision,
          decisionReason: unified.analysis.decisionReason,
          relationshipStatus: unified.analysis.relationshipStatus,
          commercialPressure: unified.analysis.commercialPressure,
          recommendedAngle: unified.analysis.recommendedAngle,
          preferredContact: unified.analysis.preferredContact,
          scanStatus: unified.analysis.scanStatus,
          writingInstructions: unified.analysis.writingInstructions,
          inboundOpportunities: unified.analysis.inboundOpportunities,
          limitations: unified.analysis.limitations,
          sourceThreadIds: unified.analysis.sourceThreadIds,
          sendGates: unified.sendGates,
        }
      : null,
    drafts: unified.drafts,
  };
}

function printMission(label: string, armA: any, armB: any) {
  console.log(`\n${"=".repeat(72)}\n${label}\n${"=".repeat(72)}`);

  for (const [name, arm] of [
    ["A (actuel)", armA],
    ["B (unified)", armB],
  ] as const) {
    console.log(`\n--- ${name} ---`);
    if (arm.skipped) {
      console.log(`SKIP: ${arm.skipReason}`);
      console.log(`limitations: ${(arm.sourceParity?.limitations || []).join(" | ")}`);
      continue;
    }
    console.log(`arch: ${arm.architecture}`);
    console.log(
      `cost≈$${Number(arm.costUsdTotalEstimated || 0).toFixed(4)} · ` +
        `latence=${arm.durationMsWrite ?? arm.durationMs ?? "?"}ms` +
        (arm.costUsdPriorCi != null
          ? ` (write $${Number(arm.costUsdWrite || 0).toFixed(4)} + CI prior $${Number(arm.costUsdPriorCi || 0).toFixed(4)})`
          : "")
    );
    const ci = arm.commercialIntelligence;
    if (ci) {
      console.log(
        `CI: decision=${ci.decision} scan=${ci.scanStatus} pressure=${String(ci.commercialPressure || "").slice(0, 80)}`
      );
      console.log(`raison: ${String(ci.decisionReason || "").slice(0, 220)}`);
      console.log(`angle: ${String(ci.recommendedAngle || "").slice(0, 220)}`);
      if (ci.preferredContact) {
        console.log(
          `contact: ${ci.preferredContact.name} <${ci.preferredContact.email}>`
        );
      }
      const threads = ci.verifiedThreadIds || ci.sourceThreadIds || [];
      console.log(`sources threads (${threads.length}): ${threads.slice(0, 8).join(", ")}`);
    } else {
      console.log("CI: (Joey cold / none)");
    }
    for (const d of arm.drafts || []) {
      console.log(`\nMAIL → ${d.name || ""} <${d.email}>`);
      console.log(`Sujet: ${d.subject}`);
      console.log(`Décision: ${d.decision} · QC: ${d.qc?.passed ? "OK" : "FAIL"} ${(d.qc?.blocking || []).join("; ")}`);
      console.log(String(d.bodyText || "").slice(0, 1200));
    }
  }
}

async function main() {
  if (!isFreeWritingEditorialEnabled()) {
    throw new Error("SALES_WRITING_FREE_WRITING_EDITORIAL doit être =1");
  }
  mkdirSync(TMP_DIR, { recursive: true });

  const missionsOut: unknown[] = [];
  for (const c of CASES) {
    console.log(`\n>>> Loading ${c.label}`);
    const base = await loadCase(c);
    console.log(
      `  recipients=${base.recipients.map((r) => r.email).join(", ")} · recordedOk=${
        c.joeyCold ? "n/a" : base.recorded?.sufficient
      }`
    );

    console.log("  Running arm A…");
    const armA = await runArmA(base);
    console.log(
      `  A done · $${Number(armA.costUsdTotalEstimated).toFixed(4)} · drafts=${armA.drafts.length}`
    );

    console.log("  Running arm B…");
    const armB = await runArmB(base);
    console.log(
      `  B done · skipped=${Boolean((armB as { skipped?: boolean }).skipped)} · $${Number((armB as { costUsdTotalEstimated?: number }).costUsdTotalEstimated || 0).toFixed(4)}`
    );

    printMission(c.label, armA, armB);

    missionsOut.push({
      missionId: c.id,
      label: c.label,
      joeyCold: c.joeyCold,
      brandName: base.brandName,
      talentName: base.talentName,
      recipients: base.recipients,
      sourceParityCheck: {
        sameBrandResearch: true,
        sameTalentResearch: true,
        sameCrm: true,
        recordedGmailForB: c.joeyCold
          ? "joey_forbidden"
          : base.recorded?.sufficient
            ? "sufficient_replay"
            : "INSUFFICIENT_NO_LIVE_GMAIL",
        recordedLimitations: base.recorded?.limitations || [],
      },
      A: armA,
      B: armB,
    });
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outPath = join(OUT_DIR, `astra-ci-unified-vs-current-${stamp}.json`);
  const tmpPath = join(TMP_DIR, `astra-ci-unified-vs-current-${stamp}.json`);
  const payload = {
    experimentId: ASTRA_UNIFIED_EXPERIMENT_ID,
    createdAt: new Date().toISOString(),
    modelWrite: MODEL,
    notes: [
      "A: CI cost = prior recorded run (not re-executed).",
      "B: single Astra conversation; Gmail = recorded replay only; Compact off; library off.",
      "No real send. No new Grok. V1 untouched.",
    ],
    missions: missionsOut,
  };
  writeFileSync(outPath, JSON.stringify(payload, null, 2));
  writeFileSync(tmpPath, JSON.stringify(payload, null, 2));
  console.log(`\nWrote ${outPath}`);
  console.log(`Wrote ${tmpPath}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
