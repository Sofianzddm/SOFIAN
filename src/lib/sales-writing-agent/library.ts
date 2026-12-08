/**
 * Writing Library — exemples approuvés (brouillon + corrigé + note + commentaire).
 * Les mails envoyés ne sont PAS automatiquement des références validées.
 * Ne jamais copier les faits d’une autre mission.
 *
 * Production : approved:true uniquement.
 * includePendingSeed : réservé aux benchmarks admin explicites.
 */

import { prisma } from "@/lib/prisma";
import type { IndivSenderVoice } from "@/lib/indiv-sales-copy/sender-voice";
import type {
  SalesWritingLanguage,
  WritingLibraryExample,
} from "./types";

export type SaveSalesWritingExampleInput = {
  userId: string;
  language: SalesWritingLanguage;
  voice: IndivSenderVoice;
  brandName?: string | null;
  talentName?: string | null;
  missionId?: string | null;
  initialDraft: string;
  correctedDraft: string;
  note?: string | null;
  correctionComment?: string | null;
  styleLessons?: string[];
  approved?: boolean;
};

/** Persiste un exemple — uniquement si explicitement enregistré (pas auto depuis sent). */
export async function saveSalesWritingExample(
  input: SaveSalesWritingExampleInput
): Promise<{ id: string }> {
  const row = await prisma.salesWritingExample.create({
    data: {
      userId: input.userId,
      language: input.language,
      voice: input.voice,
      brandName: input.brandName || null,
      talentName: input.talentName || null,
      missionId: input.missionId || null,
      initialDraft: input.initialDraft,
      correctedDraft: input.correctedDraft,
      note: input.note || null,
      correctionComment: input.correctionComment || null,
      styleLessons: input.styleLessons || [],
      approved: input.approved !== false,
      source: "manual_feedback",
    },
    select: { id: true },
  });
  return row;
}

const FOLLOW_UP_LESSONS = new Set([
  "high-pressure",
  "one-touch",
  "inbound-followup",
  "post-meeting",
]);

const RELANCE_RE =
  /\b(relance|suivre|follow[- ]?up|pression_haute|apres_visio|après visio)\b/i;

function isFollowUpExample(args: {
  styleLessons: string[];
  note?: string | null;
}): boolean {
  if (args.styleLessons.some((l) => FOLLOW_UP_LESSONS.has(l))) return true;
  return RELANCE_RE.test(String(args.note || ""));
}

function scoreExample(args: {
  styleLessons: string[];
  note?: string | null;
  voice: string;
  wantedVoice: IndivSenderVoice;
  historyTier: string;
  excludeFollowUp: boolean;
}): number {
  let score = 0;
  const lessons = args.styleLessons;
  const note = String(args.note || "");
  if (args.voice === args.wantedVoice) score += 20;
  if (args.excludeFollowUp && isFollowUpExample({ styleLessons: lessons, note })) {
    return -1000;
  }

  const tier = args.historyTier.toLowerCase();
  if (tier === "cold" || tier === "unknown") {
    if (lessons.includes("cold-intro")) score += 12;
    if (lessons.includes("unknown-contact")) score += 10;
    if (lessons.includes("routing-question")) score += 6;
    if (lessons.includes("new-talent")) score += 4;
    if (lessons.includes("warm-relation") || lessons.includes("client-tier")) {
      score -= 8;
    }
  } else if (tier === "warm" || tier === "ongoing") {
    if (lessons.includes("warm-relation")) score += 12;
    if (lessons.includes("interpret-ci")) score += 6;
    if (lessons.includes("cold-intro")) score -= 4;
  } else if (tier === "client" || tier === "former") {
    if (lessons.includes("client-tier")) score += 12;
    if (lessons.includes("warm-relation")) score += 8;
    if (lessons.includes("cold-intro")) score -= 6;
  }

  if (lessons.includes("talent-first")) score += 3;
  if (lessons.includes("talent-before-product")) score += 4;
  if (lessons.includes("no-pricing-vocab")) score += 2;
  if (lessons.includes("no-jargon")) score += 2;
  if (lessons.includes("personal-news")) score += 5;
  if (lessons.includes("content-specific")) score += 5;
  if (lessons.includes("natural-opportunity")) score += 5;
  if (lessons.includes("continuity-relation")) score += 5;
  if (lessons.includes("simple-bridge")) score += 3;
  if (lessons.includes("no-ad-scenario")) score += 4;
  // Fraîcheur légère en tie-break via updatedAt géré après score
  return score;
}

/**
 * Sélectionne jusqu’à `limit` exemples.
 * - Production / app : approved:true uniquement (includePendingSeed=false).
 * - Benchmark admin : includePendingSeed=true peut inclure seed_pending_validation.
 * - Si aucun exemple éligible → [] (rédaction sans Writing Library).
 */
export async function selectLibraryExamples(args: {
  language: SalesWritingLanguage;
  voice: IndivSenderVoice;
  joeyCold: boolean;
  limit?: number;
  /** Tier relation (cold/warm/ongoing/client/former) pour scorer la pertinence. */
  historyTier?: string;
  /** Première prospection INDIV / cold : exclure relances & follow-ups. */
  excludeFollowUpForCold?: boolean;
  /** Admin compare uniquement — jamais le parcours production. */
  includePendingSeed?: boolean;
  /**
   * Benchmark style CEO uniquement — source ceo_pending_validation.
   * Ne marque PAS approved ; hors parcours production.
   */
  includeCeoPending?: boolean;
}): Promise<WritingLibraryExample[]> {
  const limit = Math.min(Math.max(args.limit || 4, 1), 5);
  const historyTier = String(args.historyTier || (args.joeyCold ? "cold" : "cold"));
  const excludeFollowUp =
    Boolean(args.excludeFollowUpForCold) ||
    args.joeyCold ||
    historyTier === "cold";

  const orFilters: Array<Record<string, unknown>> = [{ approved: true }];
  if (args.includePendingSeed) {
    orFilters.push({ source: "seed_pending_validation" });
  }
  if (args.includeCeoPending) {
    orFilters.push({ source: "ceo_pending_validation" });
  }
  const approvalFilter =
    args.includePendingSeed || args.includeCeoPending
      ? { OR: orFilters }
      : { approved: true };

  const rows = await prisma.salesWritingExample.findMany({
    where: {
      AND: [
        approvalFilter,
        { language: args.language },
        { voice: args.voice },
        ...(args.joeyCold
          ? [
              {
                OR: [
                  { voice: "joey" as const },
                  { styleLessons: { has: "joey-safe" } },
                ],
              },
              {
                NOT: {
                  OR: [
                    {
                      initialDraft: {
                        contains: "gmail",
                        mode: "insensitive" as const,
                      },
                    },
                    {
                      correctedDraft: {
                        contains: "comme on en a parlé",
                        mode: "insensitive" as const,
                      },
                    },
                    { styleLessons: { has: "contains-gmail" } },
                  ],
                },
              },
            ]
          : []),
      ],
    },
    orderBy: { updatedAt: "desc" },
    take: 40,
  });

  const ranked = rows
    .map((r, idx) => {
      const styleLessons = (r.styleLessons || []).filter(
        (l) => !/gmail|thread|message-id/i.test(l)
      );
      const score =
        scoreExample({
          styleLessons,
          note: r.note,
          voice: r.voice,
          wantedVoice: args.voice,
          historyTier,
          excludeFollowUp,
        }) +
        // tie-break léger : plus récent un peu mieux
        Math.max(0, 5 - idx) * 0.01;
      return { r, styleLessons, score };
    })
    .filter((x) => x.score > -500)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);

  return ranked.map(({ r, styleLessons }) => ({
    id: r.id,
    language: (r.language === "en" ? "en" : "fr") as SalesWritingLanguage,
    voice: (r.voice === "joey" ? "joey" : "leyna") as IndivSenderVoice,
    initialDraft: r.initialDraft,
    correctedDraft: r.correctedDraft,
    note: r.note,
    correctionComment: r.correctionComment,
    styleLessons,
  }));
}
