/**
 * Benchmark de généralisation — 10 marques INDIV (hors Kapten).
 * Mesure coût, durée, tier, décision, premier échange, probe talent.
 *
 * Usage:
 *   COMMERCIAL_INTEL_AGENT_ENABLED=1 pnpm tsx scripts/commercial-intel-generalization-bench.ts
 *
 * Aucun envoi de mail. Pas de faits attendus injectés.
 */

import { writeFileSync } from "fs";
import { PrismaClient } from "@prisma/client";
import {
  runCommercialIntelligenceAgent,
  snapshotCommercialIntelligence,
} from "../src/lib/commercial-intelligence-agent";

const prisma = new PrismaClient();
const LIMIT = Number(process.env.COMMERCIAL_INTEL_GEN_LIMIT || "") || 10;

type Row = {
  brand: string;
  brandId: string;
  talent: string;
  talentId: string;
  missionId: string;
  tier: string;
  model: string;
  decision: string;
  scanStatus: string;
  costUsd: number;
  durationMs: number;
  inputTokens: number;
  cachedTokens: number;
  threadsRead: number;
  messagesRead: number;
  firstExchangeAt: string | null;
  talentPreviouslyPitched: boolean | null;
  inboundFullyRead?: boolean;
  relationshipStatus: string;
  limitations?: string[];
  error?: string;
};

async function main() {
  process.env.COMMERCIAL_INTEL_AGENT_ENABLED = "1";
  const started = Date.now();

  const missions = await prisma.contactMission.findMany({
    where: {
      marqueId: { not: null },
      talentId: { not: null },
      OR: [
        { stage: { in: ["TO_DRAFT", "DRAFTED_FOR_VALIDATION", "TO_SEND", "SENT"] } },
        { status: { in: ["READY_FOR_CASTING", "EMAIL_DRAFTED", "APPROVED_BY_SALES", "SENT"] } },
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
    take: 120,
  });

  // Déduplique par marque (1 mission / marque) — exclut Kapten (bench dédié)
  const seenBrand = new Set<string>();
  const sample: typeof missions = [];
  for (const m of missions) {
    const bid = String(m.marqueId || "");
    const brandNom = String(m.marque?.nom || "");
    if (!bid || seenBrand.has(bid)) continue;
    if (!brandNom || !m.talent) continue;
    if (/kapten/i.test(brandNom)) continue;
    seenBrand.add(bid);
    sample.push(m);
    if (sample.length >= LIMIT) break;
  }

  if (sample.length === 0) {
    throw new Error("Aucune mission INDIV éligible pour le bench généralisation");
  }

  console.log(`=== Generalization bench · ${sample.length} marques ===`);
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
      const row: Row = {
        brand,
        brandId: m.marqueId!,
        talent: talentName,
        talentId: m.talentId!,
        missionId: m.id,
        tier: result.metrics.tier,
        model: result.metrics.model,
        decision: result.context.decision,
        scanStatus: result.context.scanStatus,
        costUsd: result.metrics.estimatedCostUsd,
        durationMs: result.metrics.durationMs || Date.now() - t0,
        inputTokens: result.metrics.inputTokens,
        cachedTokens: result.metrics.cachedTokens,
        threadsRead: result.metrics.threadsRead,
        messagesRead: result.metrics.messagesRead,
        firstExchangeAt: (() => {
          const snap = snapshotCommercialIntelligence(result) as {
            firstExchangeAt?: string | null;
          };
          return snap.firstExchangeAt ?? null;
        })(),
        talentPreviouslyPitched: result.context.talentPreviouslyPitched,
        relationshipStatus: result.global.relationshipStatus,
        limitations: (result.context.limitations || [])
          .filter((l) => /coverage_audit|periodStart|entité|entity/i.test(l))
          .slice(0, 4),
      };
      rows.push(row);
      console.log(
        `  → ${row.decision} / ${row.scanStatus} / tier=${row.tier} / ~$${row.costUsd.toFixed(4)} / ${Math.round(row.durationMs / 1000)}s / threads=${row.threadsRead} / pitch=${row.talentPreviouslyPitched}`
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
        tier: "error",
        model: "—",
        decision: "—",
        scanStatus: "failed",
        costUsd: 0,
        durationMs: Date.now() - t0,
        inputTokens: 0,
        cachedTokens: 0,
        threadsRead: 0,
        messagesRead: 0,
        firstExchangeAt: null,
        talentPreviouslyPitched: null,
        relationshipStatus: "",
        error: msg,
      });
    }
  }

  const ok = rows.filter((r) => !r.error);
  const avgCost =
    ok.length > 0
      ? ok.reduce((s, r) => s + r.costUsd, 0) / ok.length
      : 0;
  const maxCost = ok.reduce((m, r) => Math.max(m, r.costUsd), 0);
  const under20 = ok.filter((r) => r.costUsd < 0.2).length;

  const report = {
    version: "v4-generalization",
    wallClockMs: Date.now() - started,
    sampleSize: rows.length,
    avgCostUsd: avgCost,
    maxCostUsd: maxCost,
    under020Count: under20,
    under020Ratio: ok.length ? under20 / ok.length : 0,
    rows,
  };

  const outPath = "/tmp/commercial-intel-generalization-v4.json";
  writeFileSync(outPath, JSON.stringify(report, null, 2));
  console.log("\n=== SUMMARY ===");
  console.log(
    `avg ~$${avgCost.toFixed(4)} · max ~$${maxCost.toFixed(4)} · <0.20$: ${under20}/${ok.length}`
  );
  console.log("Wrote", outPath);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
