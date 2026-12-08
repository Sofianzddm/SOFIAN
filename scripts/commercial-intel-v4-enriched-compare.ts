/**
 * Compare Commercial Intelligence — artefacts V4 / V5 / V4.1-enriched.
 * Ne lance PAS l'agent : lit les JSON /tmp déjà produits.
 *
 * Usage:
 *   pnpm tsx scripts/commercial-intel-v4-enriched-compare.ts
 */
import { readFileSync, existsSync, writeFileSync } from "fs";

type AnyObj = Record<string, unknown>;

function load(path: string): AnyObj | null {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as AnyObj;
  } catch {
    return null;
  }
}

function pick(report: AnyObj | null) {
  if (!report) return null;
  const snap = (report.snapshot || report) as AnyObj;
  const g = (snap.global || report.global || {}) as AnyObj;
  const ctx = (snap.context || report.context || {}) as AnyObj;
  const m = (snap.metrics || report.metrics || {}) as AnyObj;
  const vol = (snap.volumeMetrics || report.volumeMetrics || {}) as AnyObj;
  return {
    version: snap.version || report.version || null,
    decision: ctx.decision || g.decision || report.decision || null,
    pressure:
      ctx.commercialPressure ||
      g.commercialPressure ||
      report.commercialPressure ||
      null,
    preferred:
      (ctx.preferredContact as AnyObj) ||
      (g.preferredContact as AnyObj) ||
      report.preferredContact ||
      null,
    cost:
      (m.estimatedCostUsd as number) ||
      (report.metrics as AnyObj)?.estimatedCostUsd ||
      null,
    durationMs: (m.durationMs as number) || null,
    threadsRead: (m.threadsRead as number) || null,
    messagesRead: (m.messagesRead as number) || null,
    toolCalls: (m.toolCalls as number) || null,
    gifting: ((g.confirmedGiftingCollaborations as string[]) || []).slice(0, 4),
    paid: ((g.confirmedPaidCollaborations as string[]) || []).slice(0, 4),
    budgets: ((g.historicalBudgetConstraints as string[]) || []).slice(0, 4),
    angle: (ctx.recommendedAngle as string) || null,
    out90: vol.outbound90d ?? null,
    in90: vol.inbound90d ?? null,
    recipients: Array.isArray(vol.recipients) ? vol.recipients.length : 0,
    passed: report.passed ?? null,
    total: report.total ?? null,
    path: null as string | null,
  };
}

function main() {
  const files = {
    redbull_v5: "/tmp/commercial-intel-redbull-arthur-v5.json",
    redbull_v41:
      "/tmp/commercial-intel-redbull-arthur-indiv-sales-v4.1-enriched.json",
    kapten_v4: "/tmp/commercial-intel-kapten-oceane-v4.json",
    kapten_v41:
      "/tmp/commercial-intel-kapten-oceane-indiv-sales-v4.1-enriched.json",
  };

  const rows: Record<string, ReturnType<typeof pick>> = {};
  for (const [k, p] of Object.entries(files)) {
    const r = load(p);
    const row = pick(r);
    if (row) row.path = p;
    rows[k] = row;
  }

  const out = {
    generatedAt: new Date().toISOString(),
    note: "Comparaison post-hoc sans faits injectés au modèle. V4.1 = raisonnement V4 + métriques/UI techniques.",
    rows,
  };
  const outPath = "/tmp/commercial-intel-v4-v5-v41-compare.json";
  writeFileSync(outPath, JSON.stringify(out, null, 2));

  console.log("=== Compare CI V4 / V5 / V4.1-enriched ===\n");
  for (const [k, row] of Object.entries(rows)) {
    if (!row) {
      console.log(`${k}: MISSING`);
      continue;
    }
    console.log(
      `${k}: version=${row.version} decision=${row.decision} pressure=${String(row.pressure || "").slice(0, 40)} cost=$${Number(row.cost || 0).toFixed(4)} threads=${row.threadsRead} msgs=${row.messagesRead} tools=${row.toolCalls} checks=${row.passed ?? "?"}/${row.total ?? "?"}`
    );
    console.log(
      `  preferred=${JSON.stringify(row.preferred)?.slice(0, 100)} gifting=${row.gifting.length} budgets=${row.budgets.join(" | ").slice(0, 80)}`
    );
  }
  console.log("\nReport:", outPath);
}

main();
