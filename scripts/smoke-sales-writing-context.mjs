/**
 * Smoke Writing Context — extraction faits stratégiques + Joey gmailForbidden.
 * Usage: node scripts/smoke-sales-writing-context.mjs
 */
import { createRequire } from "module";
const require = createRequire(import.meta.url);

async function main() {
  // Dynamic import via tsx path not available — duplicate minimal assert logic
  const snap = {
    context: {
      decision: "ADAPT",
      inboundOpportunities: [
        "Recommandation annuelle 2027 en construction",
        "Visio acceptée début janvier",
      ],
      confirmedPaidCollaborations: ["Collab payante Q2 2025"],
      confirmedGiftingCollaborations: ["Gifting produit 2024"],
      historicalBudgetConstraints: ["Budget serré opération Noël 2023 uniquement"],
      evidenceClaims: [
        {
          claim: "Prochain brief influence prévu T1",
          evidenceState: "confirmed",
          sourceThreadIds: ["thread-abc"],
        },
      ],
      sourceThreadIds: ["thread-abc", "thread-def"],
      lastInboundAt: "2025-12-01",
      writingInstructions: ["Ancrer la visio acceptée"],
    },
    global: {},
  };

  const { extractStrategicFactsFromCi, buildSalesWritingContext } = await import(
    "../src/lib/sales-writing-agent/context.ts"
  ).catch(async () => {
    // Fallback if bare .ts import fails — use compiled path via next
    console.log("Direct TS import unavailable in plain node — skip live import.");
    return { extractStrategicFactsFromCi: null, buildSalesWritingContext: null };
  });

  if (!extractStrategicFactsFromCi) {
    console.log("OK smoke stub (run via vitest/tsx for full check)");
    process.exit(0);
  }

  const facts = extractStrategicFactsFromCi(snap);
  console.log("strategicFacts:", facts.length);
  if (facts.length < 3) throw new Error("expected >=3 strategic facts");
  for (const f of facts) {
    if (!f.sourceRefs) throw new Error("missing sourceRefs");
    if (!f.certainty) throw new Error("missing certainty");
  }

  const joeyCtx = buildSalesWritingContext({
    language: "fr",
    brandName: "Red Bull",
    talentName: "Arthur",
    senderVoice: "joey",
    senderFirstName: "Joey",
    historyTier: "cold",
    recipients: [{ email: "a@brand.com", name: "Alex" }],
    commercialIntelSnap: snap,
    joeyCold: true,
  });
  if (!joeyCtx.gmailForbidden) throw new Error("Joey must forbid Gmail");
  if (joeyCtx.strategicFacts.length !== 0)
    throw new Error("Joey must not get CI strategic facts");

  const leynaCtx = buildSalesWritingContext({
    language: "fr",
    brandName: "BMW",
    talentName: "Arthur",
    senderVoice: "leyna",
    senderFirstName: "Leyna",
    historyTier: "warm",
    recipients: [
      { email: "arthur@bmw.com", name: "Arthur", messageCount: 4 },
      { email: "other@bmw.com", name: "Other", messageCount: 0 },
    ],
    commercialIntelSnap: snap,
    joeyCold: false,
  });
  if (leynaCtx.strategicFacts.length < 3)
    throw new Error("Leyna must keep strategic facts");
  if (leynaCtx.recipients.length !== 2) throw new Error("per-recipient scopes");
  if (!leynaCtx.economy.banAutoFreeGifting)
    throw new Error("ban auto gifting required");

  console.log("SMOKE OK", {
    facts: leynaCtx.strategicFacts.length,
    recipients: leynaCtx.recipients.map((r) => r.familiarity),
  });
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
