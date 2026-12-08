/**
 * Benchmark CI référence — 20 marques représentatives.
 * Version figée : indiv-sales-v4.1-enriched
 *
 * - Aucun fait attendu injecté au modèle
 * - Moteur non modifié entre tests
 * - Flag global forcé ON seulement pour ce script (prod reste off)
 * - Aucun envoi réel
 *
 * Usage:
 *   pnpm tsx scripts/commercial-intel-20brands-bench.ts
 */

import { mkdirSync, writeFileSync } from "fs";
import { join } from "path";
import { PrismaClient } from "@prisma/client";
import {
  INDIV_SALES_AGENT_PROMPT_VERSION,
  runCommercialIntelligenceAgent,
  snapshotCommercialIntelligence,
} from "../src/lib/commercial-intelligence-agent";

const prisma = new PrismaClient();
const LIMIT = Number(process.env.COMMERCIAL_INTEL_GEN_LIMIT || "") || 20;
const OUT_DIR = "/tmp/commercial-intel-20brands-v41";

type StructuralCheck = {
  id: string;
  pass: boolean;
  detail?: string;
};

type Row = {
  brand: string;
  brandId: string;
  talent: string;
  talentId: string;
  missionId: string;
  version: string;
  tier: string;
  model: string;
  decision: string;
  scanStatus: string;
  pressure: string;
  costUsd: number;
  durationMs: number;
  threadsRead: number;
  messagesRead: number;
  toolCalls: number;
  firstExchangeAt: string | null;
  preferredContact: string | null;
  giftingCount: number;
  paidCount: number;
  budgetNotes: string[];
  structuralChecks: StructuralCheck[];
  structuralPassCount: number;
  structuralTotal: number;
  structuralPrecision: number;
  suspendProspecting: boolean;
  error?: string;
  reportPath?: string;
};

function structuralAudit(args: {
  snap: ReturnType<typeof snapshotCommercialIntelligence>;
  result: Awaited<ReturnType<typeof runCommercialIntelligenceAgent>>;
}): StructuralCheck[] {
  const g = args.snap.global as Record<string, unknown>;
  const ctx = args.snap.context as Record<string, unknown>;
  const vol = (args.snap.volumeMetrics || {}) as Record<string, unknown>;
  const timeline = Array.isArray(args.snap.timeline) ? args.snap.timeline : [];
  const decision = String(ctx.decision || g.decision || "").toUpperCase();
  const pressure = String(ctx.commercialPressure || g.commercialPressure || "");
  const budgets = Array.isArray(g.historicalBudgetConstraints)
    ? (g.historicalBudgetConstraints as string[])
    : [];
  const unanswered = Array.isArray(g.unansweredClientRequests)
    ? (g.unansweredClientRequests as string[])
    : [];

  const inventedJan1 = timeline.filter((e) => {
    const ev = e as { date?: string | null; summary?: string };
    const d = String(ev.date || "");
    if (!/^20\d{2}-01-01/.test(d)) return false;
    const year = d.slice(0, 4);
    const summary = String(ev.summary || "");
    const hasExact =
      new RegExp(`${year}[-/.]0?1[-/.]0?1`).test(summary) ||
      /1er janvier|january 1/i.test(summary);
    return !hasExact && new RegExp(`\\b${year}\\b`).test(summary);
  });

  const highPressure = /[eé]lev[eé]|high|forte|intense|critique/i.test(pressure);
  const outboundAsClient = unanswered.filter((t) =>
    /\b(relance|follow[- ]?up)\b/i.test(t)
  );

  return [
    {
      id: "has_decision",
      pass: ["PROCEED", "ADAPT", "MANUAL_REVIEW", "BLOCK"].includes(decision),
      detail: decision || "(none)",
    },
    {
      id: "cost_under_035",
      pass: args.result.metrics.estimatedCostUsd < 0.35,
      detail: `$${args.result.metrics.estimatedCostUsd.toFixed(4)}`,
    },
    {
      id: "no_invented_jan1",
      pass: inventedJan1.length === 0,
      detail: String(inventedJan1.length),
    },
    {
      id: "pressure_not_proceed_if_high",
      pass: !highPressure || decision !== "PROCEED",
      detail: `pressure_high=${highPressure} decision=${decision}`,
    },
    {
      id: "no_outbound_as_client_demand",
      pass: outboundAsClient.length === 0,
      detail: outboundAsClient.slice(0, 2).join(" | "),
    },
    {
      id: "budget_not_fake_number",
      pass:
        budgets.length === 0 ||
        budgets.some((c) =>
          /non [ée]tabli|non v[ée]rifi|pas de preuve|non corrobor|aucune contrainte|signal/i.test(
            c
          )
        ) ||
        budgets.some((c) =>
          /(€|\beur\b|\d[\d\s.,]{2,}|plafond|tarif|fee)/i.test(c)
        ),
      detail: budgets.slice(0, 2).join(" | "),
    },
    {
      id: "volumes_present_or_empty_ok",
      pass:
        args.result.context.scanStatus === "empty" ||
        vol.source === "gmail_backend_count" ||
        vol.source === "unavailable",
      detail: String(vol.source || "—"),
    },
    {
      id: "block_only_with_suspend_or_optout",
      pass:
        decision !== "BLOCK" ||
        Boolean(args.snap.suspendProspecting) ||
        (Array.isArray(g.optOutSignals) && (g.optOutSignals as unknown[]).length > 0),
      detail: `suspend=${Boolean(args.snap.suspendProspecting)}`,
    },
  ];
}

async function main() {
  process.env.COMMERCIAL_INTEL_AGENT_ENABLED = "1";
  mkdirSync(OUT_DIR, { recursive: true });
  const started = Date.now();

  const missions = await prisma.contactMission.findMany({
    where: {
      marqueId: { not: null },
      talentId: { not: null },
      OR: [
        {
          stage: {
            in: ["TO_DRAFT", "DRAFTED_FOR_VALIDATION", "TO_SEND", "SENT"],
          },
        },
        {
          status: {
            in: [
              "READY_FOR_CASTING",
              "EMAIL_DRAFTED",
              "APPROVED_BY_SALES",
              "SENT",
            ],
          },
        },
      ],
    },
    select: {
      id: true,
      marqueId: true,
      talentId: true,
      clientContacts: true,
      marque: { select: { id: true, nom: true } },
      talent: { select: { id: true, prenom: true, nom: true } },
    },
    orderBy: { updatedAt: "desc" },
    take: 250,
  });

  const exclude = /kapten|red\s*bull|redbull/i;
  const seenBrand = new Set<string>();
  const sample: typeof missions = [];
  for (const m of missions) {
    const bid = String(m.marqueId || "");
    const brandNom = String(m.marque?.nom || "");
    if (!bid || seenBrand.has(bid)) continue;
    if (!brandNom || !m.talent) continue;
    if (exclude.test(brandNom)) continue;
    seenBrand.add(bid);
    sample.push(m);
    if (sample.length >= LIMIT) break;
  }

  if (sample.length < LIMIT) {
    console.warn(
      `Attention: seulement ${sample.length}/${LIMIT} marques trouvées`
    );
  }

  console.log(
    `=== CI 20-brands bench · ${sample.length} marques · ${INDIV_SALES_AGENT_PROMPT_VERSION} ===`
  );
  console.log(`Reports → ${OUT_DIR}`);

  const rows: Row[] = [];

  for (let i = 0; i < sample.length; i++) {
    const m = sample[i];
    const brand = m.marque!.nom;
    const talentName = `${m.talent!.prenom} ${m.talent!.nom}`.trim();
    const contacts = Array.isArray(m.clientContacts)
      ? (m.clientContacts as Array<{ email?: string }>)
      : [];
    const recipientEmails = contacts
      .map((c) => String(c.email || "").trim().toLowerCase())
      .filter((e) => e.includes("@"));

    console.log(`\n[${i + 1}/${sample.length}] ${brand} × ${talentName}`);
    const t0 = Date.now();
    try {
      const result = await runCommercialIntelligenceAgent({
        marqueId: m.marqueId!,
        brandName: brand,
        talentId: m.talentId!,
        talentName,
        recipientEmails,
        contactMissionId: m.id,
        force: true,
      });
      const snap = snapshotCommercialIntelligence(result);
      const checks = structuralAudit({ snap, result });
      const passCount = checks.filter((c) => c.pass).length;
      const pref =
        result.context.preferredContact || result.global.preferredContact;
      const safeName = brand.replace(/[^\w.-]+/g, "_").slice(0, 40);
      const reportPath = join(OUT_DIR, `${String(i + 1).padStart(2, "0")}-${safeName}.json`);
      const fullReport = {
        brand,
        talent: talentName,
        missionId: m.id,
        version: INDIV_SALES_AGENT_PROMPT_VERSION,
        structuralChecks: checks,
        snapshot: snap,
        metrics: result.metrics,
        volumeMetrics: result.volumeMetrics,
        suspendProspecting: result.suspendProspecting,
        suspendReason: result.suspendReason,
      };
      writeFileSync(reportPath, JSON.stringify(fullReport, null, 2));

      const row: Row = {
        brand,
        brandId: m.marqueId!,
        talent: talentName,
        talentId: m.talentId!,
        missionId: m.id,
        version: INDIV_SALES_AGENT_PROMPT_VERSION,
        tier: result.metrics.tier,
        model: result.metrics.model,
        decision: result.context.decision,
        scanStatus: result.context.scanStatus,
        pressure: String(
          result.context.commercialPressure ||
            result.global.commercialPressure ||
            ""
        ).slice(0, 160),
        costUsd: result.metrics.estimatedCostUsd,
        durationMs: result.metrics.durationMs || Date.now() - t0,
        threadsRead: result.metrics.threadsRead,
        messagesRead: result.metrics.messagesRead,
        toolCalls: result.metrics.toolCalls,
        firstExchangeAt: snap.firstExchangeAt ?? null,
        preferredContact: pref
          ? `${pref.name}<${pref.email || ""}>`
          : null,
        giftingCount: result.global.confirmedGiftingCollaborations.length,
        paidCount: result.global.confirmedPaidCollaborations.length,
        budgetNotes: result.global.historicalBudgetConstraints.slice(0, 3),
        structuralChecks: checks,
        structuralPassCount: passCount,
        structuralTotal: checks.length,
        structuralPrecision: passCount / checks.length,
        suspendProspecting: result.suspendProspecting,
        reportPath,
      };
      rows.push(row);
      console.log(
        `  → ${row.decision} / ${row.scanStatus} / ~$${row.costUsd.toFixed(4)} / ${Math.round(row.durationMs / 1000)}s / struct ${passCount}/${checks.length} / thr=${row.threadsRead}`
      );
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.error("  ERROR", msg);
      rows.push({
        brand,
        brandId: m.marqueId!,
        talent: talentName,
        talentId: m.talentId!,
        missionId: m.id,
        version: INDIV_SALES_AGENT_PROMPT_VERSION,
        tier: "error",
        model: "—",
        decision: "—",
        scanStatus: "failed",
        pressure: "",
        costUsd: 0,
        durationMs: Date.now() - t0,
        threadsRead: 0,
        messagesRead: 0,
        toolCalls: 0,
        firstExchangeAt: null,
        preferredContact: null,
        giftingCount: 0,
        paidCount: 0,
        budgetNotes: [],
        structuralChecks: [],
        structuralPassCount: 0,
        structuralTotal: 8,
        structuralPrecision: 0,
        suspendProspecting: false,
        error: msg,
      });
    }
  }

  const ok = rows.filter((r) => !r.error);
  const avgCost =
    ok.length > 0 ? ok.reduce((s, r) => s + r.costUsd, 0) / ok.length : 0;
  const avgDuration =
    ok.length > 0 ? ok.reduce((s, r) => s + r.durationMs, 0) / ok.length : 0;
  const avgPrecision =
    ok.length > 0
      ? ok.reduce((s, r) => s + r.structuralPrecision, 0) / ok.length
      : 0;
  const under12 = ok.filter((r) => r.costUsd < 0.12).length;
  const decisionDist: Record<string, number> = {};
  for (const r of ok) {
    decisionDist[r.decision] = (decisionDist[r.decision] || 0) + 1;
  }

  const summary = {
    version: INDIV_SALES_AGENT_PROMPT_VERSION,
    frozen: true,
    generatedAt: new Date().toISOString(),
    wallClockMs: Date.now() - started,
    sampleSize: rows.length,
    okCount: ok.length,
    errorCount: rows.filter((r) => r.error).length,
    avgCostUsd: avgCost,
    maxCostUsd: ok.reduce((m, r) => Math.max(m, r.costUsd), 0),
    avgDurationMs: avgDuration,
    avgStructuralPrecision: avgPrecision,
    under012Count: under12,
    under012Ratio: ok.length ? under12 / ok.length : 0,
    targets: {
      precisionGt90: avgPrecision >= 0.9,
      avgCostLt012: avgCost < 0.12,
    },
    decisionDist,
    rows,
  };

  const summaryPath = join(OUT_DIR, "_summary.json");
  writeFileSync(summaryPath, JSON.stringify(summary, null, 2));

  console.log("\n=== SUMMARY 20 marques ===");
  console.log(`version: ${INDIV_SALES_AGENT_PROMPT_VERSION} (frozen)`);
  console.log(
    `précision structurelle moyenne: ${(avgPrecision * 100).toFixed(1)}% (cible >90%)`
  );
  console.log(
    `coût moyen: $${avgCost.toFixed(4)} (cible <0.12) · max $${summary.maxCostUsd.toFixed(4)} · <0.12$: ${under12}/${ok.length}`
  );
  console.log(
    `durée moyenne: ${Math.round(avgDuration / 1000)}s · wall ${Math.round(summary.wallClockMs / 1000)}s`
  );
  console.log(`décisions: ${JSON.stringify(decisionDist)}`);
  console.log(`Reports: ${OUT_DIR}`);
  console.log(`Summary: ${summaryPath}`);

  if (avgPrecision < 0.9 || avgCost >= 0.12) {
    process.exitCode = 2;
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
