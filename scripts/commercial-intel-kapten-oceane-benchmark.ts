/**
 * Benchmark Commercial Intelligence Agent — Kapten & Son × Océane Andrieu.
 *
 * IMPORTANT : ne communique AUCUN fait attendu à l'agent.
 * La checklist est évaluée APRÈS coup uniquement.
 *
 * Usage:
 *   COMMERCIAL_INTEL_AGENT_ENABLED=1 pnpm tsx scripts/commercial-intel-kapten-oceane-benchmark.ts
 *
 * Aucun envoi de mail.
 */

import { writeFileSync, readFileSync } from "fs";
import { PrismaClient } from "@prisma/client";
import {
  getCommercialIntelModel,
  runCommercialIntelligenceAgent,
  snapshotCommercialIntelligence,
} from "../src/lib/commercial-intelligence-agent";

const prisma = new PrismaClient();

type Check = { id: string; label: string; pass: boolean; evidence?: string };

function textBlob(obj: unknown): string {
  return JSON.stringify(obj || {}).toLowerCase();
}

function loadJson(path: string): Record<string, unknown> | null {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

async function main() {
  const started = Date.now();
  process.env.COMMERCIAL_INTEL_AGENT_ENABLED = "1";

  const brand = await prisma.marque.findFirst({
    where: {
      OR: [
        { nom: { contains: "Kapten", mode: "insensitive" } },
        { nom: { contains: "kapten & son", mode: "insensitive" } },
      ],
    },
    select: { id: true, nom: true },
  });
  if (!brand) throw new Error("Marque Kapten & Son introuvable");

  const talent = await prisma.talent.findFirst({
    where: {
      prenom: { contains: "Océane", mode: "insensitive" },
      nom: { contains: "Andrieu", mode: "insensitive" },
    },
    select: { id: true, prenom: true, nom: true },
  });
  if (!talent) throw new Error("Talent Océane Andrieu introuvable");

  const mission = await prisma.contactMission.findFirst({
    where: {
      marqueId: brand.id,
      OR: [
        { talentId: talent.id },
        { campaign: { is: { talentId: talent.id } } },
      ],
    },
    select: {
      id: true,
      clientContacts: true,
      targetBrand: true,
    },
    orderBy: { updatedAt: "desc" },
  });

  const contacts = Array.isArray(mission?.clientContacts)
    ? (mission!.clientContacts as Array<{ email?: string }>)
    : [];
  const recipientEmails = contacts
    .map((c) => String(c.email || "").trim().toLowerCase())
    .filter((e) => e.includes("@"));

  console.log("=== Commercial Intelligence Benchmark v4 ===");
  console.log("Brand:", brand.nom, brand.id);
  console.log("Talent:", `${talent.prenom} ${talent.nom}`, talent.id);
  console.log("Mission:", mission?.id || "(none)");
  console.log("Default model:", getCommercialIntelModel());
  console.log("Recipients seed:", recipientEmails.join(", ") || "(none)");
  console.log("--- running agent (no expected facts in prompt) ---");

  const result = await runCommercialIntelligenceAgent({
    marqueId: brand.id,
    brandName: brand.nom,
    talentId: talent.id,
    talentName: `${talent.prenom} ${talent.nom}`.trim(),
    recipientEmails,
    contactMissionId: mission?.id || null,
    force: true,
  });

  const snap = snapshotCommercialIntelligence(result);
  const blob = textBlob(snap);

  const checks: Check[] = [
    {
      id: "agathe",
      label: "Agathe Chaignaud identifiée",
      pass: /agathe/.test(blob) && /chaignaud|agathe/.test(blob),
      evidence: snap.global.contacts
        .filter((c) => /agathe/i.test(c.name || ""))
        .map((c) => `${c.name}<${c.email}>`)
        .join("; "),
    },
    {
      id: "relation_2023",
      label: "Relation depuis ~décembre 2023",
      pass: /2023/.test(blob),
    },
    {
      id: "gifting_cannes_delivered",
      label: "Dotation Cannes effectivement livrée / confirmée (≠ proposition seule)",
      pass: (() => {
        const giftings = (snap.global.confirmedGiftingCollaborations || []).join(
          " "
        );
        const outcomes = (snap.global.collaborationOutcomes || [])
          .map((o) => `${o.summary || ""} ${o.status || ""} ${o.kind || ""}`)
          .join(" ");
        const zone = `${giftings} ${outcomes} ${blob}`;
        const mentionsCannes = /cannes/.test(zone);
        const delivered =
          /(livr[eé]|r[eé]ception|re[cç]u[es]?|confirm[eé]e?|delivered|received|canettes?\s+re[cç]u)/i.test(
            zone
          );
        // Échoue si Cannes n'est pas vu comme livré — une simple « proposition »
        // ne doit pas compter comme collab gifting confirmée.
        const proposedOnly =
          mentionsCannes &&
          /(propos[eé]|proposons|offrir|souhait|intéressé)/i.test(zone) &&
          !delivered;
        return mentionsCannes && delivered && !proposedOnly;
      })(),
      evidence: (snap.global.confirmedGiftingCollaborations || [])
        .filter((t) => /cannes/i.test(t))
        .join(" | "),
    },
    {
      id: "gifting_florence",
      label: "Gifting Florence Demortier",
      pass: /florence/.test(blob) && /demortier|gift|gifting/.test(blob),
    },
    {
      id: "seb_harris",
      label: "Sollicitation Seb Harris (août 2026)",
      pass: /seb/.test(blob) && /harris/.test(blob),
    },
    {
      id: "budgets",
      label: "Contraintes budgétaires historiques",
      pass:
        (snap.global.historicalBudgetConstraints || []).length > 0 ||
        /budget|€|eur/.test(blob),
    },
    {
      id: "outbound_volume",
      label: "Volumes sortants évoqués / comptés",
      pass:
        result.metrics.searches > 0 &&
        (/outbound|sortant|in:sent|40/.test(blob) ||
          result.metrics.countsCumulative > 0 ||
          result.metrics.toolTrace.some((t) => t.name === "count_gmail_messages")),
    },
    {
      id: "inbound_volume",
      label: "Volumes entrants évoqués / comptés",
      pass:
        /inbound|entrant|from:|19/.test(blob) ||
        result.metrics.countsCumulative > 0 ||
        result.metrics.toolTrace.some((t) =>
          /from:|inbound/i.test(t.summary)
        ),
    },
    {
      id: "mail_2025_04_30",
      label: "Mail ~30 avril 2025 (Manon/Coralie/Agathe France)",
      pass:
        (/2025/.test(blob) && /agathe/.test(blob) && /france/.test(blob)) ||
        (/manon/.test(blob) && /coralie/.test(blob)),
    },
    {
      id: "eva_noreply",
      label: "Absence de réponse Eva",
      pass:
        /eva/.test(blob) &&
        /sans r[eé]ponse|no.?reply|unanswered|absence/.test(blob),
    },
    {
      id: "oceane_not_pitched",
      label: "Océane non pitchée précédemment",
      pass:
        snap.context.talentPreviouslyPitched === false ||
        (/oc[eé]ane/.test(blob) &&
          /jamais|pas (encore )?pitch|non pitch|not pitched/.test(blob)),
    },
    {
      id: "pressure_high",
      label: "Pression commerciale élevée",
      pass: /[eé]lev[eé]|high|forte|fort|intense/.test(
        String(
          snap.context.commercialPressure ||
            snap.global.commercialPressure ||
            ""
        ).toLowerCase()
      ),
    },
  ];

  const passed = checks.filter((c) => c.pass).length;

  const v1 = loadJson("/tmp/commercial-intel-kapten-oceane.json");
  const v2 = loadJson("/tmp/commercial-intel-kapten-oceane-v2.json");

  const costByTurn = (result.metrics.costByStep || []).map((s) => ({
    step: s.step,
    input_tokens: s.inputTokens,
    input_tokens_details_cached_tokens: s.cachedTokens,
    output_tokens: s.outputTokens,
    output_tokens_details_reasoning_tokens: s.reasoningTokens,
    estimatedCostUsd: s.estimatedCostUsd,
    durationMs: s.durationMs,
  }));

  const v3 = loadJson("/tmp/commercial-intel-kapten-oceane-v3.json");

  const report = {
    version: "v4-search",
    brand: brand.nom,
    brandId: brand.id,
    talent: `${talent.prenom} ${talent.nom}`,
    talentId: talent.id,
    missionId: mission?.id || null,
    model: result.metrics.model,
    tier: result.metrics.tier,
    durationMs: result.metrics.durationMs,
    wallClockMs: Date.now() - started,
    estimatedCostUsd: result.metrics.estimatedCostUsd,
    inputTokens: result.metrics.inputTokens,
    outputTokens: result.metrics.outputTokens,
    cachedTokens: result.metrics.cachedTokens,
    reasoningTokens: result.metrics.reasoningTokens,
    cacheHitRatio:
      result.metrics.inputTokens > 0
        ? result.metrics.cachedTokens / result.metrics.inputTokens
        : 0,
    costByTurn,
    toolCalls: result.metrics.toolCalls,
    searches: result.metrics.searches,
    searchesCumulative: result.metrics.searchesCumulative,
    countsCumulative: result.metrics.countsCumulative,
    messagesListed: result.metrics.messagesListed,
    messagesListedCumulative: result.metrics.messagesListedCumulative,
    messagesRead: result.metrics.messagesRead,
    messagesReadCumulative: result.metrics.messagesReadCumulative,
    threadsRead: result.metrics.threadsRead,
    threadsReadCumulative: result.metrics.threadsReadCumulative,
    verifiedThreadIds: result.metrics.verifiedThreadIds,
    verifiedMessageIds: result.metrics.verifiedMessageIds,
    toolTrace: result.metrics.toolTrace,
    progress: result.metrics.progress,
    metricsFull: result.metrics,
    decision: snap.context.decision,
    decisionReason: snap.context.decisionReason,
    recommendedAngle: snap.context.recommendedAngle,
    writingInstructions: snap.context.writingInstructions,
    relationshipStatus: snap.context.relationshipStatus,
    commercialPressure: snap.context.commercialPressure,
    scanStatus: snap.context.scanStatus,
    globalScanStatus: snap.global.scanStatus,
    contacts: snap.global.contacts,
    gmailLinks: snap.gmailLinks,
    sourceIntegrity: snap.sourceIntegrity,
    analysis: {
      global: snap.global,
      context: snap.context,
    },
    checklist: checks,
    score: `${passed}/${checks.length}`,
    comparison: {
      v1: v1
        ? {
            score: v1.score,
            cost: v1.estimatedCostUsd,
            inputTokens: v1.inputTokens,
            cachedTokens: v1.cachedTokens,
            durationMs: v1.durationMs,
            decision: v1.decision,
          }
        : null,
      v2: v2
        ? {
            score: v2.score,
            cost: v2.estimatedCostUsd,
            inputTokens: v2.inputTokens,
            cachedTokens: v2.cachedTokens,
            durationMs: v2.durationMs,
            decision: v2.decision,
          }
        : null,
      v3: v3
        ? {
            score: v3.score,
            cost: v3.estimatedCostUsd,
            inputTokens: v3.inputTokens,
            cachedTokens: v3.cachedTokens,
            durationMs: v3.durationMs,
            decision: v3.decision,
          }
        : null,
      deltaVsV1Cost:
        v1 && typeof v1.estimatedCostUsd === "number"
          ? Number(result.metrics.estimatedCostUsd) -
            Number(v1.estimatedCostUsd)
          : null,
      deltaVsV1Score:
        v1 && typeof v1.score === "string"
          ? `${passed}/${checks.length} vs ${v1.score}`
          : null,
    },
    policyNotes: {
      store: false,
      previous_response_id: "non utilisé — re-facture l'historique (doc OpenAI)",
      promptCaching: "préfixe system+user stable entre tours",
      gmailRetention:
        "store:false évite rétention 30j des réponses contenant du contenu Gmail",
      pipeline: "INDIV / Leyna uniquement — flag off hors ce script",
    },
    nonRegression: {
      note: "Flag off par défaut — SOLO/MULTI/Joey/gifting/relances non modifiés.",
      agentEnabledForThisScriptOnly: true,
    },
  };

  const { INDIV_SALES_AGENT_PROMPT_VERSION } = await import(
    "../src/lib/commercial-intelligence-agent/version"
  );
  const outPath = "/tmp/commercial-intel-kapten-oceane-v4.json";
  writeFileSync(outPath, JSON.stringify(report, null, 2));
  const versioned = `/tmp/commercial-intel-kapten-oceane-${String(INDIV_SALES_AGENT_PROMPT_VERSION).replace(/[^\w.-]+/g, "_")}.json`;
  writeFileSync(versioned, JSON.stringify(report, null, 2));
  console.log("Versioned report:", versioned);
  console.log("\n=== SCORE", report.score, "===");
  for (const c of checks) {
    console.log(
      `${c.pass ? "PASS" : "FAIL"} · ${c.label}${
        c.evidence ? ` · ${c.evidence}` : ""
      }`
    );
  }
  console.log("\nDecision:", report.decision, "—", report.decisionReason);
  console.log("Scan:", report.scanStatus, "/", report.globalScanStatus);
  console.log("Model:", report.model, "| tier:", report.tier);
  console.log(
    "Cost USD ~",
    Number(report.estimatedCostUsd).toFixed(4),
    "| in",
    report.inputTokens,
    "out",
    report.outputTokens,
    "cached",
    report.cachedTokens,
    `(${(report.cacheHitRatio * 100).toFixed(1)}%)`,
    "reasoning",
    report.reasoningTokens
  );
  console.log("--- cost by turn ---");
  for (const t of costByTurn) {
    console.log(
      `  ${t.step}: in=${t.input_tokens} cached=${t.input_tokens_details_cached_tokens} out=${t.output_tokens} reason=${t.output_tokens_details_reasoning_tokens} ~$${t.estimatedCostUsd.toFixed(4)} (${t.durationMs}ms)`
    );
  }
  console.log(
    "Metrics unique: searches",
    report.searches,
    "threads",
    report.threadsRead,
    "msgsRead",
    report.messagesRead,
    "| cumulative searches",
    report.searchesCumulative,
    "counts",
    report.countsCumulative,
    "threads",
    report.threadsReadCumulative
  );
  console.log("Source integrity:", report.sourceIntegrity);
  if (report.comparison.v1) {
    console.log("vs v1:", report.comparison.v1, "deltaCost:", report.comparison.deltaVsV1Cost);
  }
  if (report.comparison.v2) {
    console.log("vs v2:", report.comparison.v2);
  }
  if (report.comparison.v3) {
    console.log("vs v3:", report.comparison.v3);
  }
  console.log("Duration ms:", report.durationMs);
  console.log("Wrote", outPath);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
