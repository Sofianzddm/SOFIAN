/**
 * Génère jusqu’à 30 exemples avant/après (prompt legacy snapshot vs indiv-sales-v2)
 * à partir de snapshots existants — SANS envoi.
 *
 * Usage:
 *   pnpm tsx scripts/indiv-sales-v2-sample-compare.ts [--limit 30] [--out /tmp/indiv-v2-samples.json]
 *
 * Nécessite XAI_API_KEY + DB. Sortie JSON pour validation rédactionnelle humaine.
 */
import { prisma } from "../src/lib/prisma";
import { INDIV_SALES_PROMPT_VERSION } from "../src/lib/indiv-sales-copy/version";
import {
  buildIndivSelectedContextBrief,
  selectBestIndivAngles,
} from "../src/lib/indiv-sales-copy/select-context";
import {
  buildIndivSenderVoiceBlock,
  indivSenderFirstName,
  resolveIndivSenderVoice,
} from "../src/lib/indiv-sales-copy/sender-voice";
import {
  buildIndivHistoryTierBlock,
  resolveIndivClosing,
  resolveIndivHistoryTier,
} from "../src/lib/indiv-sales-copy/history-tier";
import { buildIndivSalesWritingPrompt } from "../src/lib/indiv-sales-copy/prompt";
import { xaiResponse } from "../src/lib/xai";

function argVal(name: string, fallback: string): string {
  const i = process.argv.indexOf(name);
  if (i >= 0 && process.argv[i + 1]) return process.argv[i + 1]!;
  return fallback;
}

async function main() {
  const limit = Math.min(Number(argVal("--limit", "30")) || 30, 50);
  const outPath = argVal("--out", "indiv-sales-v2-samples.json");

  const rows = await prisma.contactMission.findMany({
    where: {
      talentId: { not: null },
      castingResearchSnapshot: { not: null },
      OR: [
        { draftEmailBody: { not: null } },
        { sentAt: { not: null } },
      ],
    },
    orderBy: { updatedAt: "desc" },
    take: limit * 2,
    select: {
      id: true,
      creatorName: true,
      targetBrand: true,
      draftEmailSubject: true,
      draftEmailBody: true,
      draftLanguage: true,
      castingResearchSnapshot: true,
      marqueId: true,
    },
  });

  const samples: unknown[] = [];
  for (const m of rows) {
    if (samples.length >= limit) break;
    const snap =
      m.castingResearchSnapshot && typeof m.castingResearchSnapshot === "object"
        ? (m.castingResearchSnapshot as Record<string, unknown>)
        : null;
    if (!snap?.talentResearch || !snap?.brandResearch) continue;
    if (snap.pipeline === "projet") continue;

    const trList = Array.isArray(snap.talentResearch)
      ? snap.talentResearch
      : [];
    const tr0 = (trList[0] || {}) as Record<string, unknown>;
    const br = (snap.brandResearch || {}) as Record<string, unknown>;
    const language =
      String(m.draftLanguage || "").toLowerCase() === "en" ? "en" : "fr";
    const voice = resolveIndivSenderVoice(
      String(snap.senderVoice || "") === "joey"
        ? "joey@glowupagence.fr"
        : "leyna@glowupagence.fr"
    );
    const selectInput = {
      brandName: m.targetBrand,
      talentName: m.creatorName,
      strategyReason: null as string | null,
      recommendedAngle: null as string | null,
      draftContext: null as string | null,
      talentResearch: {
        name: String(tr0.name || m.creatorName),
        whoTheyAre: String(tr0.whoTheyAre || ""),
        whatTheyDo: String(tr0.whatTheyDo || ""),
        whyRelevant: String(tr0.whyRelevant || ""),
        proofPoints: String(tr0.proofPoints || ""),
        contentThemes: String(tr0.contentThemes || ""),
        suggestedAngle: String(tr0.suggestedAngle || ""),
      },
      brandResearch: {
        newProducts: String(br.newProducts || ""),
        brandPositioning: String(br.brandPositioning || ""),
        influenceStrategy: String(br.influenceStrategy || ""),
        recentCampaigns: String(br.recentCampaigns || ""),
        availabilityFrEu: String(br.availabilityFrEu || ""),
      },
      recipientPersonalHistory: null as string | null,
      hasDirectRecipientExchange: false,
      language: language as "fr" | "en",
    };
    const angles = selectBestIndivAngles(selectInput);
    const selectedContextBrief = buildIndivSelectedContextBrief(selectInput);
    const historyTier = resolveIndivHistoryTier({
      hasDirectRecipientExchange: false,
    });
    const senderFirstName = indivSenderFirstName(voice);
    const prompt = buildIndivSalesWritingPrompt({
      language,
      brandName: m.targetBrand,
      brandNameToken: m.targetBrand,
      firstNameToken: "{{ contact.firstname }}",
      talentName: m.creatorName,
      useTutoiement: false,
      selectedContextBrief,
      senderVoiceBlock: buildIndivSenderVoiceBlock(voice, language),
      historyTierBlock: buildIndivHistoryTierBlock(
        historyTier,
        language,
        senderFirstName
      ),
      talentsBlock: `${m.creatorName} — ${String(tr0.whatTheyDo || tr0.whyRelevant || "—")}`,
      hopeLine:
        language === "en"
          ? "I hope you are doing well?"
          : "J'espère que vous allez bien ?",
      greeting:
        language === "en"
          ? "Hi {{ contact.firstname }},"
          : "Bonjour {{ contact.firstname }},",
      closing: resolveIndivClosing(historyTier, language),
      senderFirstName,
    });

    let afterSubject = "";
    let afterBody = "";
    let error: string | null = null;
    try {
      const text = await xaiResponse(prompt, {
        model: "grok-4.20-reasoning",
        timeoutMs: 120_000,
      });
      const mJson = text.match(/\{[\s\S]*\}/);
      if (mJson) {
        const parsed = JSON.parse(mJson[0]) as {
          subject?: string;
          body?: string;
        };
        afterSubject = String(parsed.subject || "");
        afterBody = String(parsed.body || "");
      } else {
        error = "parse";
      }
    } catch (e) {
      error = e instanceof Error ? e.message : "xai";
    }

    samples.push({
      missionId: m.id,
      brand: m.targetBrand,
      talent: m.creatorName,
      language,
      senderVoice: voice,
      selectedAngles: angles,
      before: {
        promptVersion: String(snap.promptVersion || "legacy"),
        subject: m.draftEmailSubject,
        body: m.draftEmailBody,
      },
      after: {
        promptVersion: INDIV_SALES_PROMPT_VERSION,
        subject: afterSubject,
        body: afterBody,
        error,
      },
    });
    console.log(
      `[${samples.length}/${limit}] ${m.creatorName} × ${m.targetBrand} ${error ? `ERR ${error}` : "ok"}`
    );
  }

  const fs = await import("fs");
  fs.writeFileSync(outPath, JSON.stringify({ generatedAt: new Date().toISOString(), samples }, null, 2));
  console.log(`Wrote ${samples.length} samples → ${outPath}`);
  await prisma.$disconnect();
}

main().catch(async (e) => {
  console.error(e);
  await prisma.$disconnect();
  process.exit(1);
});
