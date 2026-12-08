/**
 * Audit contexte QC exact — génération BMW app (lecture seule).
 *   pnpm exec tsx scripts/audit-bmw-qc-context.ts
 */
import { PrismaClient } from "@prisma/client";
import {
  detectBrandTraitAsTalentSignal,
  extractStatClaims,
  findStatPlatformMismatches,
} from "../src/lib/sales-writing-agent/factual-guards";
import { runSalesWritingQc } from "../src/lib/sales-writing-agent/quality";
import type { SalesWritingContextBundle } from "../src/lib/sales-writing-agent/types";

const MISSION_ID = "cmx3gaqwf0044l308wjvg22uv";

async function main() {
  const prisma = new PrismaClient();
  try {
    const row = await prisma.contactMission.findUnique({
      where: { id: MISSION_ID },
      select: { castingResearchSnapshot: true },
    });
    const snap = (row?.castingResearchSnapshot || {}) as Record<string, unknown>;
    const debug = (snap.writingDebug || {}) as Record<string, unknown>;
    const ctx = (debug.writingContext || null) as SalesWritingContextBundle | null;
    const compact = (debug.compactCommercialBrief || {}) as Record<string, unknown>;
    const drafts = Array.isArray(snap.recipientDrafts)
      ? (snap.recipientDrafts as Array<Record<string, unknown>>)
      : [];

    console.log("\n=== writingContext présent?", Boolean(ctx));
    if (ctx) {
      console.log("keys", Object.keys(ctx));
      console.log("\n--- talentBlock ---\n", String(ctx.talentBlock || "").slice(0, 2000));
      console.log(
        "\n--- brandContextBlock ---\n",
        String(ctx.brandContextBlock || "").slice(0, 2000)
      );
      console.log(
        "\n--- commercialIntelSummary ---\n",
        String(ctx.commercialIntelSummary || "").slice(0, 2000)
      );
      console.log(
        "\n--- selectedAngleBrief ---\n",
        String(ctx.selectedAngleBrief || "").slice(0, 1000)
      );
    }

    console.log("\n=== compact.talentEditorial ===\n", compact.talentEditorial);
    console.log(
      "\n=== compact.brandRelevant ===\n",
      JSON.stringify(compact.brandRelevant, null, 2)?.slice(0, 2500)
    );

    const rb = String(compact.renderedBrief || "");
    console.log("\n=== renderedBrief lignes stats/tech ===");
    for (const line of rb.split("\n")) {
      if (/765|tiktok|stor|tech|navigation|vues|PORTÉE/i.test(line)) {
        console.log(line);
      }
    }

    for (const d of drafts) {
      const email = String(d.email || "");
      const html = String(d.bodyHtml || "");
      const text =
        String(d.bodyText || "").trim() ||
        html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
      if (!ctx) continue;

      const scoped: SalesWritingContextBundle = {
        ...ctx,
        recipients: (ctx.recipients || []).filter((r) => r.email === email),
      };
      const evidence = [
        scoped.talentBlock,
        scoped.commercialIntelSummary,
        scoped.selectedAngleBrief,
        scoped.brandContextBlock,
      ].join("\n");

      const qc = runSalesWritingQc({
        subject: String(d.subject || ""),
        bodyHtml: html,
        bodyText: text,
        language: "fr",
        context: scoped,
      });
      const mm = findStatPlatformMismatches({
        contextText: evidence,
        emailText: `${d.subject}\n${text}`,
      });
      const brandHits = detectBrandTraitAsTalentSignal({
        emailText: text,
        talentBlock: String(scoped.talentBlock || ""),
        brandBlock: String(scoped.brandContextBlock || ""),
      });

      console.log(`\n=== EXACT-CTX ${email} ===`);
      console.log({
        decision: d.decision,
        qcPersisted: d.qc,
        canSendCandidate: d.canSendCandidate,
        needsManualReview: d.needsManualReview,
        qualityIssues: d.qualityIssues,
        qcRerunExactCtx: qc,
        factMismatches: mm,
        brandTraitHits: brandHits,
        ctxClaims765: extractStatClaims(evidence).filter((c) => c.value === 765000),
        mailClaims765: extractStatClaims(`${d.subject}\n${text}`).filter(
          (c) => c.value === 765000
        ),
      });
    }

    // Contraste avec le fixture de test (proofPoints stories only)
    const testEvidence =
      "jusqu’à 765k vues en story; peak stories 30j et 7j à 765 000 vues";
    const louise = drafts.find((d) =>
      String(d.email).toLowerCase().includes("louise")
    );
    if (louise) {
      const text = String(louise.bodyText || louise.bodyHtml || "");
      const mmTest = findStatPlatformMismatches({
        contextText: testEvidence,
        emailText: text,
      });
      const mmApp = findStatPlatformMismatches({
        contextText: [
          ctx?.talentBlock,
          ctx?.commercialIntelSummary,
          compact.talentEditorial,
        ].join("\n"),
        emailText: text,
      });
      console.log("\n=== CONTRASTE TEST vs APP CONTEXT ===");
      console.log({
        withTestProofPointsOnly: mmTest,
        withAppTalentBlocks: mmApp,
        appTalentEditorial: compact.talentEditorial,
      });
    }

    // Chemin QC route
    console.log("\n=== CHEMIN QC (code) ===");
    console.log(
      "multi-draft finalizeRecipientDraft: polishSalesWritingLinks → runSalesWritingQc → d.qc"
    );
    console.log(
      "generate-email route post-polish: assessIndivSalesEmailQuality + assessIndivSalesSecurity ; NE RECALCULE PAS runSalesWritingQc ; réutilise d.qc"
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
