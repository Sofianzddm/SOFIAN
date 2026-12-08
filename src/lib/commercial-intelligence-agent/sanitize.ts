import type {
  CommercialIntelAnalysis,
  CommercialIntelDecision,
  CommercialIntelIntermediary,
  CommercialIntelVolumeMetrics,
} from "./types";
import type { ToolCounters } from "./tools";
import {
  reconcileStructuredWithNarrative,
  scoreTalentEntityMatch,
} from "./entity-resolve";
import {
  dedupeTexts,
  filterFakeGifting,
  filterUnprovenConfirmedCollabs,
  filterOperationScopedBudgets,
  filterUncorroboratedBudgets,
  partitionNegotiationsVsProposals,
} from "./reasoning-v5";
import {
  mergeVerifiedStrategicOpportunities,
  type VerifiedStrategicOpportunity,
} from "./strategic-facts";

const FORBIDDEN_WRITING_RE =
  /mini[- ]?deck|livrable|concept cr[eé]atif|sur[- ]?sollicitation|reconna[iî]tre (la |notre )?sur|excuse.*sollic|propos(er|e).*gifting|offrir un gift|cadeau spontan|objet tr[eè]s sobre|max \d+[-–]\d+ mots|CTA|mini deck/i;

/**
 * Ne laisse passer que des faits / recommandations / restrictions.
 */
export function sanitizeWritingInstructions(items: string[]): string[] {
  return (items || [])
    .map((x) => String(x || "").trim())
    .filter(Boolean)
    .filter((x) => !FORBIDDEN_WRITING_RE.test(x))
    .slice(0, 8);
}

export function pressureIsHigh(pressure: string | null | undefined): boolean {
  return /[eé]lev[eé]|high|forte|fort|intense|tr[eè]s (haute|forte)|critique/i.test(
    String(pressure || "")
  );
}

export type CoverageAudit = {
  technicalComplete: boolean;
  commercialComplete: boolean;
  criticalGaps: string[];
  secondaryGaps: string[];
  forceManualReview: boolean;
  reason: string;
};

/**
 * Audite partial : technique vs commercial, critique vs secondaire.
 */
export function auditPartialCoverage(
  analysis: CommercialIntelAnalysis
): CoverageAudit {
  const criticalGaps: string[] = [];
  const secondaryGaps: string[] = [];

  const threads = analysis.coverage?.threadsRead || 0;
  const incomplete = Boolean(analysis.coverage?.incomplete);
  const technicalComplete =
    !incomplete &&
    analysis.scanStatus !== "partial" &&
    analysis.scanStatus !== "failed";

  if (analysis.scanStatus === "failed") {
    criticalGaps.push("scan_failed");
  }

  // Critiques pour la décision commerciale
  if (analysis.optOutSignals.length > 0) {
    // Opt-out présent → info critique déjà capturée (protection)
  }
  if (
    !analysis.coverage?.periodStart &&
    /historique|relation|depuis|premier/i.test(analysis.relationshipStatus || "")
  ) {
    secondaryGaps.push("first_exchange_unattributed");
  }
  if (
    analysis.talentPreviouslyPitched === null &&
    analysis.scanStatus !== "empty"
  ) {
    secondaryGaps.push("talent_pitch_unknown");
  }
  if (
    !analysis.preferredContact &&
    (analysis.contacts || []).length === 0 &&
    analysis.scanStatus !== "empty"
  ) {
    secondaryGaps.push("no_contact_identified");
  }

  // Pression + historique dense sans couverture : critique
  if (
    pressureIsHigh(analysis.commercialPressure) &&
    incomplete &&
    threads < 5
  ) {
    criticalGaps.push("high_pressure_thin_coverage");
  }

  // Ambiguïté opt-out non étayée déjà filtrée en amont ; si signal fort → critique
  if (
    analysis.optOutSignals.some((s) =>
      /opt[- ]?out|ne plus contact|unsubscribe|blocage/i.test(s)
    )
  ) {
    criticalGaps.push("opt_out_present");
  }

  if (incomplete && analysis.scanStatus === "partial") {
    secondaryGaps.push("scan_marked_incomplete");
  }

  const commercialComplete =
    criticalGaps.length === 0 &&
    analysis.scanStatus !== "failed" &&
    (analysis.scanStatus === "ok" ||
      analysis.scanStatus === "empty" ||
      (analysis.scanStatus === "partial" && criticalGaps.length === 0));

  // MANUAL_REVIEW forcé seulement si gaps critiques OU opt-out/block risk
  const forceManualReview =
    criticalGaps.includes("scan_failed") ||
    criticalGaps.includes("high_pressure_thin_coverage") ||
    criticalGaps.includes("opt_out_present");

  return {
    technicalComplete,
    commercialComplete,
    criticalGaps,
    secondaryGaps: [...new Set(secondaryGaps)],
    forceManualReview,
    reason: forceManualReview
      ? `Gaps critiques: ${criticalGaps.join(", ") || "—"}`
      : secondaryGaps.length
        ? `Gaps secondaires seulement: ${secondaryGaps.join(", ")}`
        : "Couverture commerciale suffisante pour décider",
  };
}

/**
 * Garde-fous déterministes post-submit + cohérence récit ↔ champs.
 */
export function enforceAnalysisGuards(
  analysis: CommercialIntelAnalysis,
  counters: ToolCounters,
  opts?: {
    brandName?: string;
    volumeMetrics?: CommercialIntelVolumeMetrics | null;
    preflightBudgetKeyword?: boolean;
    intermediariesHint?: CommercialIntelIntermediary[];
    /** Délégations internes (Ambre / prêts / giftings). */
    internalHandoffs?: string[];
    /** Faits stratégiques vérifiés — fusionnés si le LLM les omet. */
    verifiedStrategicOpportunities?: VerifiedStrategicOpportunity[];
    talentName?: string | null;
    talentInstagram?: string | null;
  }
): CommercialIntelAnalysis {
  let next: CommercialIntelAnalysis = {
    ...analysis,
    writingInstructions: sanitizeWritingInstructions(
      analysis.writingInstructions
    ),
  };

  const brandName = opts?.brandName || "";

  // Sources citées ⊂ réellement lus
  const verifiedThreads = counters.uniqueThreadIdsRead;
  const verifiedMsgs = counters.uniqueMessageIdsRead;
  next = {
    ...next,
    sourceThreadIds: (next.sourceThreadIds || []).filter((id) =>
      verifiedThreads.has(String(id))
    ),
    sourceMessageIds: (next.sourceMessageIds || []).filter((id) =>
      verifiedMsgs.has(String(id))
    ),
    coverage: {
      ...next.coverage,
      searchesPerformed: counters.searches,
      messagesListed: counters.messagesListed,
      messagesRead: counters.messagesRead,
      threadsRead: counters.threadsRead,
      incomplete:
        next.scanStatus === "partial" ||
        next.scanStatus === "failed" ||
        Boolean(next.coverage?.incomplete),
    },
  };

  // Cohérence récit ↔ structurés (ex. date invalidée pour mauvaise entité)
  const recon = reconcileStructuredWithNarrative(next, brandName);
  if (recon.clearedFields.includes("coverage.periodStart")) {
    next = {
      ...next,
      coverage: { ...next.coverage, periodStart: null },
      limitations: [...next.limitations, ...recon.notes],
    };
  }
  if (recon.clearOptOut) {
    next = {
      ...next,
      optOutSignals: [],
      limitations: [...next.limitations, ...recon.notes],
    };
  }

  // Absence de preuve ≠ preuve d'absence
  if (
    next.scanStatus === "partial" &&
    next.talentPreviouslyPitched === false
  ) {
    const talentChecked =
      (counters.searches >= 1 ||
        counters.uniqueSearchQueries.has("preflight:brand+domain") ||
        counters.uniqueSearchQueries.has("preflight:talent_pitch_probe")) &&
      (next.previousTalentPitches || []).length === 0;
    if (!talentChecked) {
      next = {
        ...next,
        talentPreviouslyPitched: null,
        limitations: [
          ...next.limitations,
          "talentPreviouslyPitched ramené à null (analyse partielle — pas de preuve d'absence)",
        ],
      };
    }
  }

  const audit = auditPartialCoverage(next);
  next = {
    ...next,
    limitations: [
      ...next.limitations,
      `coverage_audit: tech=${audit.technicalComplete} commercial=${audit.commercialComplete} critical=[${audit.criticalGaps.join("|")}] secondary=[${audit.secondaryGaps.join("|")}]`,
    ],
  };

  // Partial ≠ MANUAL_REVIEW automatique.
  // - BLOCK / opt-out réels : inchangés (protections)
  // - Gaps critiques (pression + couverture fine, scan failed) → MANUAL_REVIEW
  // - Gaps secondaires seulement → ADAPT autorisé, PROCEED → ADAPT
  if (next.scanStatus === "partial" && next.decision !== "BLOCK") {
    if (audit.forceManualReview) {
      const decision: CommercialIntelDecision = "MANUAL_REVIEW";
      next = {
        ...next,
        decision,
        decisionReason: `${audit.reason}. ${next.decisionReason}`,
        limitations: [
          ...next.limitations,
          "partial_critical_forces_manual_review",
        ],
      };
    } else if (next.decision === "PROCEED") {
      next = {
        ...next,
        decision: "ADAPT",
        decisionReason: `Analyse partielle (gaps secondaires) — ADAPT plutôt que PROCEED. ${next.decisionReason}`,
        limitations: [
          ...next.limitations,
          "partial_secondary_proceed_to_adapt",
        ],
      };
    } else if (next.decision === "MANUAL_REVIEW" && !audit.forceManualReview) {
      // L'agent a mis MANUAL_REVIEW par réflexe partial — on autorise ADAPT
      // sauf si pression élevée SANS aucun contact/angle (trop risqué)
      if (
        !pressureIsHigh(next.commercialPressure) ||
        (next.preferredContact && next.recommendedAngle)
      ) {
        next = {
          ...next,
          decision: "ADAPT",
          decisionReason: `Partial non critique — ADAPT possible. ${audit.reason}. ${next.decisionReason}`,
          limitations: [
            ...next.limitations,
            "partial_non_critical_manual_to_adapt",
          ],
        };
      }
    }
  }

  // Protections sur-sollicitation : pression élevée + partial critique déjà MANUAL_REVIEW
  // Ne jamais passer BLOCK → autre chose ici.

  // Enrichissement technique léger (ne réécrit PAS la décision / pression LLM) :
  // - dédup listes
  // - retire faux giftings / collabs « confirmées » sans preuve de réalisation
  // - budget opérationnel scoped ≠ contrainte marque générale
  // - attache intermédiaires / handoffs preflight
  const handoffs = (opts?.internalHandoffs || [])
    .map((x) => String(x || "").trim())
    .filter(Boolean);
  const writing = sanitizeWritingInstructions([
    ...next.writingInstructions,
    ...handoffs,
  ]);

  next = {
    ...next,
    confirmedPaidCollaborations: filterUnprovenConfirmedCollabs(
      next.confirmedPaidCollaborations || []
    ),
    confirmedGiftingCollaborations: filterUnprovenConfirmedCollabs(
      filterFakeGifting(next.confirmedGiftingCollaborations || [])
    ),
    previousTalentPitches: dedupeTexts(
      (next.previousTalentPitches || []).filter((p) => {
        const talentName = String(opts?.talentName || "").trim();
        if (!talentName) return true;
        const strength = scoreTalentEntityMatch(
          { subject: p, snippet: p, body: p },
          { name: talentName, instagram: opts?.talentInstagram || null }
        );
        return strength === "strong" || strength === "medium";
      })
    ),
    inboundOpportunities: dedupeTexts(next.inboundOpportunities || []),
    ...(() => {
      const split = partitionNegotiationsVsProposals(
        next.activeNegotiations || []
      );
      return {
        activeNegotiations: split.open,
        unansweredClientRequests: dedupeTexts([
          ...(next.unansweredClientRequests || []),
          ...split.unansweredProposals,
        ]),
      };
    })(),
    historicalBudgetConstraints: filterUncorroboratedBudgets(
      filterOperationScopedBudgets(next.historicalBudgetConstraints || [])
    ),
    intermediaries:
      Array.isArray(next.intermediaries) && next.intermediaries.length > 0
        ? next.intermediaries
        : opts?.intermediariesHint || [],
    writingInstructions: writing,
  };

  // volumeMetrics / opts.preflightBudgetKeyword : info backend pour UI — pas de override LLM.
  void opts?.volumeMetrics;
  void opts?.preflightBudgetKeyword;

  // Conservation déterministe des opportunités stratégiques vérifiées
  if (opts?.verifiedStrategicOpportunities?.length) {
    next = mergeVerifiedStrategicOpportunities(
      next,
      opts.verifiedStrategicOpportunities
    );
  }

  return next;
}
