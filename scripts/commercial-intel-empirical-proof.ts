/**
 * Preuves empiriques fiabilité CI V4 :
 * - résumé du bench 10 marques
 * - re-run forcé HOLY + contrôle cohérence firstExchangeAt ↔ récit
 *
 * Usage:
 *   COMMERCIAL_INTEL_AGENT_ENABLED=1 pnpm tsx scripts/commercial-intel-empirical-proof.ts
 */

import { existsSync, readFileSync, writeFileSync } from "fs";
import { PrismaClient } from "@prisma/client";
import {
  runCommercialIntelligenceAgent,
  snapshotCommercialIntelligence,
} from "../src/lib/commercial-intelligence-agent";
import {
  reconcileStructuredWithNarrative,
  textInvalidatesFirstExchange,
} from "../src/lib/commercial-intelligence-agent/entity-resolve";

const prisma = new PrismaClient();

type BenchRow = {
  brand: string;
  decision: string;
  scanStatus: string;
  firstExchangeAt: string | null;
  talentPreviouslyPitched: boolean | null;
  costUsd: number;
  relationshipStatus?: string;
  limitations?: string[];
  error?: string;
};

async function auditBenchFile() {
  const path = "/tmp/commercial-intel-generalization-v4.json";
  if (!existsSync(path)) {
    console.log("Bench file missing:", path);
    return null;
  }
  const d = JSON.parse(readFileSync(path, "utf8"));
  const rows: BenchRow[] = d.rows || [];
  const ok = rows.filter((r) => !r.error);
  const summary = {
    sampleSize: rows.length,
    okCount: ok.length,
    errorBrands: rows.filter((r) => r.error).map((r) => r.brand),
    avgCostUsd: d.avgCostUsd,
    maxCostUsd: d.maxCostUsd,
    under020Ratio: d.under020Ratio,
    decisions: Object.fromEntries(
      ["PROCEED", "ADAPT", "MANUAL_REVIEW", "BLOCK", "—"].map((k) => [
        k,
        rows.filter((r) => r.decision === k).length,
      ])
    ),
    scanStatuses: Object.fromEntries(
      ["ok", "partial", "empty", "failed"].map((k) => [
        k,
        rows.filter((r) => r.scanStatus === k).length,
      ])
    ),
    partialButAdapt: ok.filter(
      (r) => r.scanStatus === "partial" && r.decision === "ADAPT"
    ).length,
    partialButManual: ok.filter(
      (r) => r.scanStatus === "partial" && r.decision === "MANUAL_REVIEW"
    ).length,
    partialButBlock: ok.filter(
      (r) => r.scanStatus === "partial" && r.decision === "BLOCK"
    ).length,
    firstExchangeNullCount: ok.filter((r) => !r.firstExchangeAt).length,
    rows: rows.map((r) => ({
      brand: r.brand,
      decision: r.decision,
      scanStatus: r.scanStatus,
      firstExchangeAt: r.firstExchangeAt,
      pitch: r.talentPreviouslyPitched,
      costUsd: r.costUsd,
      error: r.error || null,
    })),
  };
  writeFileSync(
    "/tmp/commercial-intel-reliability-proof.json",
    JSON.stringify(summary, null, 2)
  );
  console.log("\n=== Bench 10 marques ===");
  console.log(
    `ok ${summary.okCount}/${summary.sampleSize} · avg ~$${Number(summary.avgCostUsd).toFixed(4)} · max ~$${Number(summary.maxCostUsd).toFixed(4)}`
  );
  console.log(
    `partial→ADAPT ${summary.partialButAdapt} · partial→MANUAL ${summary.partialButManual} · partial→BLOCK ${summary.partialButBlock}`
  );
  console.log("errors:", summary.errorBrands.join(", ") || "—");
  for (const r of summary.rows) {
    console.log(
      `  ${r.brand.padEnd(18)} ${String(r.decision).padEnd(14)} ${String(r.scanStatus).padEnd(8)} first=${r.firstExchangeAt || "null"} pitch=${r.pitch} ~$${Number(r.costUsd).toFixed(3)}${r.error ? " ERR" : ""}`
    );
  }
  return summary;
}

async function auditHoly() {
  const m = await prisma.contactMission.findFirst({
    where: {
      marque: { nom: { contains: "HOLY", mode: "insensitive" } },
      talentId: { not: null },
    },
    select: {
      id: true,
      marqueId: true,
      talentId: true,
      clientContacts: true,
      marque: { select: { nom: true } },
      talent: { select: { prenom: true, nom: true } },
    },
    orderBy: { updatedAt: "desc" },
  });
  if (!m?.marqueId || !m.talentId || !m.talent) {
    throw new Error("HOLY mission introuvable");
  }

  const brand = m.marque!.nom;
  const talentName = `${m.talent.prenom} ${m.talent.nom}`.trim();
  const contacts = Array.isArray(m.clientContacts)
    ? (m.clientContacts as Array<{ email?: string }>)
    : [];
  const recipientEmails = contacts
    .map((c) => String(c.email || "").trim().toLowerCase())
    .filter((e) => e.includes("@"));

  console.log(`\n=== HOLY force re-run · ${brand} × ${talentName} ===`);
  const result = await runCommercialIntelligenceAgent({
    marqueId: m.marqueId,
    brandName: brand,
    talentId: m.talentId,
    talentName,
    recipientEmails,
    contactMissionId: m.id,
    force: true,
  });

  const snap = snapshotCommercialIntelligence(result) as {
    firstExchangeAt?: string | null;
    lastExchangeAt?: string | null;
  };

  const g = result.global;
  const c = result.context;
  const narrative = [
    g.relationshipStatus,
    g.decisionReason,
    c.decisionReason,
    c.recommendedAngle,
    ...(g.limitations || []),
    ...(c.limitations || []),
  ]
    .filter(Boolean)
    .join("\n");

  const invalidates = textInvalidatesFirstExchange(narrative, brand);
  const recon = reconcileStructuredWithNarrative(
    {
      relationshipStatus: g.relationshipStatus,
      decisionReason: c.decisionReason || g.decisionReason,
      recommendedAngle: c.recommendedAngle,
      limitations: [...(g.limitations || []), ...(c.limitations || [])],
      coverage: g.coverage,
      lastInboundAt: g.lastInboundAt,
      lastOutboundAt: g.lastOutboundAt,
      optOutSignals: g.optOutSignals,
    },
    brand
  );

  const first = snap.firstExchangeAt ?? g.coverage?.periodStart ?? null;
  const mentionsHugo = /hugo\s*boss/i.test(narrative);
  const mentionsOct2024 =
    /1\s*(er|er\.|°)?\s*oct|2024-10-01|01\/10\/2024|octobre\s*2024/i.test(
      narrative
    );
  const firstIsOct2024 =
    typeof first === "string" && first.startsWith("2024-10-01");

  const pass = !firstIsOct2024 && !(invalidates && Boolean(first));

  const report = {
    brand,
    talent: talentName,
    decision: c.decision,
    scanStatus: c.scanStatus,
    costUsd: result.metrics.estimatedCostUsd,
    firstExchangeAt: first,
    lastExchangeAt: snap.lastExchangeAt ?? null,
    talentPreviouslyPitched: c.talentPreviouslyPitched,
    relationshipStatus: g.relationshipStatus,
    decisionReason: String(c.decisionReason || g.decisionReason || "").slice(
      0,
      600
    ),
    narrativeMentionsHugoBoss: mentionsHugo,
    narrativeMentionsOct2024: mentionsOct2024,
    firstExchangeIsOct2024HugoBossBug: firstIsOct2024,
    textInvalidatesFirstExchange: invalidates,
    reconcileWouldClearPeriodStart: recon.clearedFields.includes(
      "coverage.periodStart"
    ),
    periodStartAfterGuards: g.coverage?.periodStart ?? null,
    limitationsSample: [...(g.limitations || []), ...(c.limitations || [])]
      .filter((l) =>
        /periodStart|entity|entité|hugo|autre marque|coverage_audit|invalid/i.test(
          l
        )
      )
      .slice(0, 8),
    PASS_HOLY_COHERENCE: pass,
  };

  writeFileSync(
    "/tmp/commercial-intel-holy-coherence.json",
    JSON.stringify(report, null, 2)
  );
  console.log(JSON.stringify(report, null, 2));
  console.log(
    report.PASS_HOLY_COHERENCE
      ? "\n✅ HOLY cohérence PASS"
      : "\n❌ HOLY cohérence FAIL"
  );
  return report;
}

async function main() {
  process.env.COMMERCIAL_INTEL_AGENT_ENABLED = "1";
  const bench = await auditBenchFile();
  const holy = await auditHoly();
  const out = {
    generatedAt: new Date().toISOString(),
    featureFlagNote:
      "Flag forcé à 1 pour ce script uniquement — prod / app reste désactivée",
    bench,
    holy,
    verdict: {
      holyCoherence: holy.PASS_HOLY_COHERENCE,
      benchUnder020: (bench?.under020Ratio || 0) >= 0.8,
      partialNotAutoManual:
        (bench?.partialButManual || 0) === 0 ||
        (bench?.partialButAdapt || 0) > (bench?.partialButManual || 0),
    },
  };
  writeFileSync(
    "/tmp/commercial-intel-empirical-proof.json",
    JSON.stringify(out, null, 2)
  );
  console.log("\nWrote /tmp/commercial-intel-empirical-proof.json");
  if (!holy.PASS_HOLY_COHERENCE) process.exitCode = 1;
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
