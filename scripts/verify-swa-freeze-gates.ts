/**
 * Gel SWA + gates d’envoi — sans LLM, sans envoi.
 *
 *   pnpm exec tsx scripts/verify-swa-freeze-gates.ts
 */
import { PrismaClient } from "@prisma/client";
import {
  SALES_WRITING_FROZEN,
  SALES_WRITING_PROMPT_VERSION,
  SALES_WRITING_TECHNICAL_FREEZE_ID,
  describeSalesWritingReference,
  runSalesWritingQc,
  assertSwaRecipientDraftSendable,
  resolveSwaRecipientDrafts,
} from "../src/lib/sales-writing-agent";
import type { SalesWritingContextBundle } from "../src/lib/sales-writing-agent/types";
import { findStatPlatformMismatches } from "../src/lib/sales-writing-agent/factual-guards";
import {
  coerceSalesWritingBodyHtml,
  deriveBodyTextFromFinalHtml,
} from "../src/lib/sales-writing-agent/body-html";
import {
  collectCustomKitTalents,
  ensureCustomKitLinksInHtml,
} from "../src/lib/custom-kit-media";
import { upgradeTalentLinksInHtml } from "../src/lib/talent-email-links";
import { rewriteLocalhostKitUrlsInHtml } from "../src/lib/indiv-sales-copy/mission-sender";

const MISSION_ID = "cmx3gaqwf0044l308wjvg22uv";

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`FAIL: ${msg}`);
  console.log(`OK  ${msg}`);
}

function baseCtx(
  overrides: Partial<SalesWritingContextBundle> = {}
): SalesWritingContextBundle {
  return {
    language: "fr",
    brandName: "BMW",
    talentName: "Arthur Garcia",
    senderVoice: "leyna",
    senderFirstName: "Leyna",
    historyTier: "warm",
    recipients: [
      {
        email: "clarisse@ykone.com",
        name: "Clarisse Verger",
        familiarity: "warm",
        useTutoiement: true,
        relationshipSummary: "test",
        multiSolicitGuard: [],
      },
    ],
    strategicFacts: [],
    economy: {
      preferPaid: false,
      avoidUnsolicitedGifting: true,
      budgetConstraintScopeNote: "",
      ambreDelegationNote: "",
    },
    brandContextBlock: "navigation embarquée, assistant vocal",
    talentBlock:
      "jusqu’à 765k vues en story; peak stories 30j et 7j à 765 000 vues",
    selectedAngleBrief: "",
    antiRepetitionBlock: "",
    commercialIntelSummary:
      "jusqu’à 765k vues en story; peak stories 30j et 7j à 765 000 vues",
    libraryExamples: [],
    joeyCold: false,
    gmailForbidden: false,
    mediaKitUrl: "https://app.glowupagence.fr/kit/arthur-garcia",
    talentInstagramHtml:
      '<a href="https://instagram.com/juste_arthur"><strong>Arthur Garcia</strong></a>',
    ...overrides,
  };
}

async function main() {
  console.log("\n=== GEL RÉFÉRENCE ===");
  assert(SALES_WRITING_FROZEN === true, "SALES_WRITING_FROZEN=true");
  assert(
    SALES_WRITING_PROMPT_VERSION === "sales-writing-v1.1.2-frozen",
    `prompt version figée (${SALES_WRITING_PROMPT_VERSION})`
  );
  assert(
    SALES_WRITING_TECHNICAL_FREEZE_ID ===
      "v1-astra-editorial-compact-no-library-2026-12-07",
    `technical freeze id (${SALES_WRITING_TECHNICAL_FREEZE_ID})`
  );
  const ref = describeSalesWritingReference();
  assert(
    ref.mode === "astra_free_writing_editorial",
    `mode référence = ${ref.mode}`
  );
  assert(ref.prompt === "FREE_WRITING", "prompt FREE_WRITING");
  assert(ref.context === "Compact Context", "Compact Context");
  assert(ref.reasoning === "medium", "reasoning medium");
  assert(ref.editorial === true, "editorial on");
  assert(ref.writingLibrary === false, "Writing Library off (V1)");
  assert(
    /astra/i.test(ref.modelHint),
    `modelHint astra (${ref.modelHint})`
  );
  console.log("   reference:", JSON.stringify(ref));

  console.log("\n=== FACT_STAT → BLOQUE VALIDATION / ENVOI ===");
  const badBody = `Bonjour Clarisse,<br /><br />Je te présente <a href="https://instagram.com/juste_arthur"><strong>Arthur Garcia</strong></a>. Ses vidéos TikTok ont atteint jusqu’à 765 000 vues.<br /><br />Je te laisse son <a href="https://app.glowupagence.fr/kit/arthur-garcia">kit média</a>.<br /><br />À bientôt,<br />Leyna`;
  const ctx = baseCtx();
  const mm = findStatPlatformMismatches({
    contextText: `${ctx.talentBlock}\n${ctx.commercialIntelSummary}`,
    emailText: badBody.replace(/<[^>]+>/g, " "),
  });
  assert(
    mm.some((m) => m.value === 765000 && m.emailPlatform === "tiktok"),
    `mismatch détecté: ${JSON.stringify(mm)}`
  );

  const qc = runSalesWritingQc({
    subject: "Arthur pour ta reco",
    bodyHtml: badBody,
    bodyText: deriveBodyTextFromFinalHtml(badBody),
    language: "fr",
    context: ctx,
  });
  assert(qc.passed === false, "QC passed=false");
  assert(
    qc.blocking.some((b) => b.startsWith("FACT_STAT_PLATFORM_MISMATCH")),
    `blocking contient FACT_STAT (${qc.blocking.join(" | ")})`
  );

  // Mimique multi-draft finalize : DRAFT_READY + QC fail → NEEDS_REWRITE
  let decision: "DRAFT_READY" | "NEEDS_REWRITE" = "DRAFT_READY";
  if (decision === "DRAFT_READY" && !qc.passed) decision = "NEEDS_REWRITE";
  assert(decision === "NEEDS_REWRITE", "decision forcée NEEDS_REWRITE");

  const canSendCandidate =
    decision === "DRAFT_READY" &&
    qc.passed &&
    !qc.blocking.length;
  assert(
    canSendCandidate === false,
    "canSendCandidate=false (pas de validation auto)"
  );

  const sendCheck = assertSwaRecipientDraftSendable(
    {
      email: "clarisse@ykone.com",
      decision: "NEEDS_REWRITE",
      subject: "Arthur pour ta reco",
      bodyHtml: badBody,
      qc: { passed: false, blocking: qc.blocking, warnings: qc.warnings },
      canSendCandidate: false,
    },
    "clarisse@ykone.com"
  );
  assert(sendCheck.ok === false, `assertSwaRecipientDraftSendable refuse (${sendCheck.code})`);
  assert(
    sendCheck.code === "SWA_NEEDS_REWRITE" ||
      sendCheck.code === "SWA_QC_FAILED" ||
      sendCheck.code === "SWA_NOT_CANDIDATE",
    `code gate rédaction (${sendCheck.code})`
  );

  console.log("\n=== RESTAURATION CLARISSE — PAS DE CONTOURNEMENT ===");
  const prisma = new PrismaClient();
  try {
    const row = await prisma.contactMission.findUnique({
      where: { id: MISSION_ID },
      select: {
        castingResearchSnapshot: true,
        clientContacts: true,
        status: true,
      },
    });
    assert(Boolean(row), "mission BMW chargée");
    const snap = (row!.castingResearchSnapshot || {}) as Record<string, unknown>;
    const drafts = resolveSwaRecipientDrafts({
      snap,
      clientContacts: row!.clientContacts,
    });
    const clarisse = drafts.find((d) =>
      d.email.toLowerCase().includes("clarisse")
    );
    assert(Boolean(clarisse), "Clarisse dans recipientDrafts");
    assert(
      Boolean(clarisse!.bodyHtml.trim()),
      `Clarisse bodyHtml non vide (len=${clarisse!.bodyHtml.length})`
    );
    assert(
      (clarisse!.bodyHtml.match(/kit\s*m[eé]dia/gi) || []).length === 1,
      "Clarisse : 1 mention kit"
    );
    assert(
      /\/kit\/arthur-garcia/i.test(clarisse!.bodyHtml),
      "Clarisse : href kit présent"
    );

    // Restauration a forcé canSendCandidate=false
    assert(
      clarisse!.canSendCandidate !== true,
      `Clarisse canSendCandidate≠true (got ${String(clarisse!.canSendCandidate)})`
    );

    const clarisseSend = assertSwaRecipientDraftSendable(
      {
        email: clarisse!.email,
        decision: clarisse!.decision || "DRAFT_READY",
        subject: clarisse!.subject,
        bodyHtml: clarisse!.bodyHtml,
        qc: clarisse!.qc,
        canSendCandidate: clarisse!.canSendCandidate === true,
      },
      clarisse!.email
    );
    assert(
      clarisseSend.ok === false,
      `envoi Clarisse refusé par gate SWA (${clarisseSend.code}: ${clarisseSend.error})`
    );

    // Polish idempotent sur brouillon restauré
    const talents = collectCustomKitTalents([{ name: "Arthur Garcia" }]);
    let polished = coerceSalesWritingBodyHtml(
      clarisse!.bodyHtml,
      clarisse!.bodyText || ""
    );
    polished = upgradeTalentLinksInHtml(polished, [
      { prenom: "Arthur", nom: "Garcia", instagram: "juste_arthur" },
    ]);
    polished = rewriteLocalhostKitUrlsInHtml(polished);
    polished = ensureCustomKitLinksInHtml(polished, talents, "fr");
    assert(
      (polished.match(/kit\s*m[eé]dia/gi) || []).length === 1,
      "re-polish Clarisse reste à 1 kit"
    );

    const louise = drafts.find((d) => d.email.toLowerCase().includes("louise"));
    assert(Boolean(louise?.bodyHtml.trim()), "Louise intacte (non vide)");
  } finally {
    await prisma.$disconnect();
  }

  console.log("\nALL PASS — gel + gates FACT_STAT + restauration Clarisse");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
