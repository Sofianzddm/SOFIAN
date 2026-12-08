/**
 * Non-régression source stats Compact / QC factuel — données BMW enregistrées.
 * Aucun LLM.
 *
 *   pnpm exec tsx scripts/test-factual-reach-source.ts
 */
import { PrismaClient } from "@prisma/client";
import {
  buildCrmFactualReferenceBlock,
  buildReachFromResearchText,
  buildTalentPerfReachHighlight,
  mergeReachHighlights,
} from "../src/lib/talent-perf-reach";
import { findStatPlatformMismatches } from "../src/lib/sales-writing-agent/factual-guards";
import { runSalesWritingQc } from "../src/lib/sales-writing-agent/quality";
import type { SalesWritingContextBundle } from "../src/lib/sales-writing-agent/types";

const MISSION_ID = "cmx3gaqwf0044l308wjvg22uv";

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`FAIL: ${msg}`);
  console.log(`OK  ${msg}`);
}

function baseCtx(
  factualReferenceBlock: string,
  brief: string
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
        email: "louise@ykone.com",
        name: "Louise",
        familiarity: "warm",
        useTutoiement: false,
        relationshipSummary: "test",
        multiSolicitGuard: [],
      },
    ],
    strategicFacts: [],
    economy: {
      preferPaidOpportunities: false,
      banAutoFreeGifting: true,
      budgetConstraintScopeNote: "",
      ambreDelegationNote: "",
    },
    brandContextBlock: "",
    talentBlock: brief,
    selectedAngleBrief: "",
    antiRepetitionBlock: "",
    commercialIntelSummary: brief,
    libraryExamples: [],
    joeyCold: false,
    gmailForbidden: false,
    mediaKitUrl: "https://app.glowupagence.fr/kit/arthur-garcia",
    talentInstagramHtml:
      '<a href="https://instagram.com/juste_arthur"><strong>Arthur Garcia</strong></a>',
    factualReferenceBlock,
  };
}

async function main() {
  const prisma = new PrismaClient();
  try {
    // CRM Arthur depuis la mission / talent
    const row = await prisma.contactMission.findUnique({
      where: { id: MISSION_ID },
      select: { castingResearchSnapshot: true, talentId: true },
    });
    const snap = (row?.castingResearchSnapshot || {}) as Record<string, unknown>;
    const debug = (snap.writingDebug || {}) as Record<string, unknown>;
    const oldEditorial = String(
      (debug.compactCommercialBrief as { talentEditorial?: string } | undefined)
        ?.talentEditorial || ""
    );
    assert(
      /hits TikTok jusqu'à 765k/i.test(oldEditorial),
      "fixture: ancien brief contaminé présent dans writingDebug"
    );

    const talentId = String(row?.talentId || "").trim();
    assert(Boolean(talentId), "talentId mission");

    const talent = await prisma.talent.findUnique({
      where: { id: talentId },
      select: {
        prenom: true,
        nom: true,
        stats: {
          select: {
            storyViews30d: true,
            storyViews7d: true,
            igFollowers: true,
            ttFollowers: true,
          },
        },
        performancesMensuelles: {
          orderBy: [{ annee: "desc" }, { mois: "desc" }],
          take: 1,
          select: {
            igMoyenneVuesReels: true,
            igMeilleurReelVues: true,
            ttMoyenneVues: true,
            ttMeilleurTiktokVues: true,
          },
        },
      },
    });
    assert(Boolean(talent), "talent CRM chargé");

    const perf = talent!.performancesMensuelles[0];
    const storyMax = Math.max(
      talent!.stats?.storyViews30d ?? 0,
      talent!.stats?.storyViews7d ?? 0
    );
    const crmInput = {
      igFollowers: talent!.stats?.igFollowers ?? 57710,
      ttFollowers: talent!.stats?.ttFollowers ?? 29000,
      igMoyenneVuesReels: perf?.igMoyenneVuesReels ?? null,
      igMeilleurReelVues: perf?.igMeilleurReelVues ?? null,
      ttMoyenneVues: perf?.ttMoyenneVues ?? null,
      ttMeilleurTiktokVues: perf?.ttMeilleurTiktokVues ?? null,
      storyViewsMax: storyMax > 0 ? storyMax : 765000,
      storyViews30d: talent!.stats?.storyViews30d ?? 765000,
      storyViews7d: talent!.stats?.storyViews7d ?? 765000,
    };
    console.log("   CRM input:", crmInput);

    // 1) Preuve : research text stories + hint tiktok ne doit PLUS produire hits TikTok
    const proofPoints =
      "IG 57 710 abonnés · eng. 9.63%; TT 29 000 abonnés · eng. 22.5%; jusqu’à 765k vues en story (fort vs abonnés); peak stories 30j et 7j à 765 000 vues";
    const badOld = buildReachFromResearchText(proofPoints, {
      ttFollowers: crmInput.ttFollowers ?? 29000,
      platformHint: "tiktok", // ancien appel route
    });
    // Même avec hint tiktok, plateforme locale story doit primer
    assert(
      badOld != null && /story/i.test(badOld.fr) && !/TikTok/i.test(badOld.fr),
      `research stories → label story (got: ${badOld?.fr})`
    );

    const autoResearch = buildReachFromResearchText(proofPoints, {
      ttFollowers: crmInput.ttFollowers ?? 29000,
      igFollowers: crmInput.igFollowers ?? 57710,
      platformHint: "auto",
    });
    assert(
      autoResearch != null && /story/i.test(autoResearch.fr),
      `auto research → story (${autoResearch?.fr})`
    );

    // 2) CRM highlight stories
    const crmReach = buildTalentPerfReachHighlight(crmInput);
    assert(Boolean(crmReach), "CRM reach présent");
    assert(
      /story/i.test(crmReach!.fr) && !/TikTok jusqu/i.test(crmReach!.fr),
      `CRM reach stories sans TikTok inventé (${crmReach!.fr})`
    );

    // 3) Merge CRM + research contaminée simulée
    const fakeTikTokResearch = {
      priority: "must" as const,
      fr: "hits TikTok jusqu'à 765k vues (analyse)",
      en: "TikTok hits up to 765k views (research)",
    };
    const merged = mergeReachHighlights(crmReach, fakeTikTokResearch);
    assert(Boolean(merged), "merge produit un highlight");
    assert(
      !/hits TikTok jusqu'à 765k/i.test(merged!.fr),
      `merge refuse ré-étiquette TikTok (got: ${merged!.fr})`
    );
    assert(
      /story/i.test(merged!.fr),
      `merge conserve story (${merged!.fr})`
    );

    // 4) TikTok réellement documenté reste utilisable
    const realTtResearch = buildReachFromResearchText(
      "ses TikToks ont atteint jusqu’à 2,1M vues la semaine dernière",
      { ttFollowers: 50000, platformHint: "auto" }
    );
    assert(
      realTtResearch != null && /TikTok/i.test(realTtResearch.fr),
      `TikTok documenté utilisable (${realTtResearch?.fr})`
    );
    const crmWithTt = buildTalentPerfReachHighlight({
      ...crmInput,
      ttMeilleurTiktokVues: 2_100_000,
      ttFollowers: 50_000,
    });
    const mergedTt = mergeReachHighlights(crmWithTt, realTtResearch);
    assert(
      /TikTok/i.test(mergedTt!.fr),
      `merge conserve TikTok CRM/doc (${mergedTt!.fr})`
    );

    // 5) factualReferenceBlock + QC
    const factualRef = buildCrmFactualReferenceBlock(crmInput, "fr");
    assert(/peak stories|vues en story/i.test(factualRef), `ref CRM: ${factualRef}`);
    assert(
      !/hits TikTok jusqu'à 765k/i.test(factualRef),
      "ref CRM sans contamination TikTok 765k"
    );

    const contaminatedBrief = oldEditorial;
    const mailTikTok =
      "Arthur a atteint 765 000 vues sur TikTok. Voici son kit média.";
    const mailStory =
      "Arthur a atteint jusqu’à 765 000 vues en story. Voici son kit média.";

    const mmTikTok = findStatPlatformMismatches({
      contextText: factualRef,
      emailText: mailTikTok,
    });
    assert(
      mmTikTok.some(
        (m) =>
          m.value === 765000 &&
          m.emailPlatform === "tiktok" &&
          m.contextPlatforms.includes("story")
      ),
      "765k TikTok sans preuve CRM → mismatch"
    );

    const mmStory = findStatPlatformMismatches({
      contextText: factualRef,
      emailText: mailStory,
    });
    assert(mmStory.length === 0, "765k stories correctement qualifié → OK");

    const qcBad = runSalesWritingQc({
      subject: "Profil",
      bodyHtml: `<p>${mailTikTok}</p><p><a href="https://app.glowupagence.fr/kit/arthur-garcia">kit</a></p>`,
      bodyText: mailTikTok,
      language: "fr",
      context: baseCtx(factualRef, contaminatedBrief),
    });
    assert(qcBad.passed === false, "QC refuse mail TikTok 765k vs ref stories");
    assert(
      qcBad.blocking.some((b) => b.startsWith("FACT_STAT_PLATFORM_MISMATCH")),
      `blocking FACT_STAT (${qcBad.blocking.join(",")})`
    );
    assert(
      qcBad.warnings.some((w) =>
        w.startsWith("FACT_BRIEF_PLATFORM_CONTAMINATION")
      ),
      `warning contamination brief (${qcBad.warnings.join(",")})`
    );

    const qcGood = runSalesWritingQc({
      subject: "Profil",
      bodyHtml: `<p>${mailStory}</p><p><a href="https://app.glowupagence.fr/kit/arthur-garcia">kit</a></p>`,
      bodyText: mailStory,
      language: "fr",
      context: baseCtx(factualRef, contaminatedBrief),
    });
    assert(
      !qcGood.blocking.some((b) => b.startsWith("FACT_STAT_PLATFORM_MISMATCH")),
      "QC accepte mail stories 765k"
    );

    // 6) Nouvelle ligne PORTÉE construite comme la route (CRM first)
    const newReach = mergeReachHighlights(
      buildTalentPerfReachHighlight(crmInput),
      buildReachFromResearchText(proofPoints, {
        ttFollowers: crmInput.ttFollowers,
        igFollowers: crmInput.igFollowers,
        platformHint: "auto",
      })
    );
    const newLabel = newReach
      ? `PORTÉE (disponible${newReach.priority === "must" ? ", signal fort" : ""}): ${newReach.fr}`
      : "";
    assert(
      !/hits TikTok jusqu'à 765k/i.test(newLabel),
      `nouvelle PORTÉE sans fake TikTok (${newLabel})`
    );
    assert(
      /story/i.test(newLabel),
      `nouvelle PORTÉE stories (${newLabel})`
    );
    assert(
      !/OBLIGATOIRE/i.test(newLabel),
      `nouvelle PORTÉE non impérative (${newLabel})`
    );

    console.log("\nAll factual reach source tests passed.");
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
