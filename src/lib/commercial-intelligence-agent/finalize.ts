/**
 * Finalisation déterministe / forcée — sans relecture Gmail.
 * Utilisée quand l'agent atteint une limite sans submit_analysis valide.
 * Jamais présentée comme rapport final validé (scanStatus=partial + MANUAL_REVIEW).
 */

import type { CommercialIntelAnalysis } from "./types";
import type { ToolCounters } from "./tools";
import type { PreflightDossier } from "./preflight";
import {
  parseCommercialIntelAnalysis,
  SUBMIT_ANALYSIS_JSON_SCHEMA,
} from "./schema";

export const SUBMIT_ONLY_TOOLS = [
  {
    type: "function" as const,
    name: "submit_analysis",
    description:
      "Soumet IMMÉDIATEMENT la synthèse commerciale structurée à partir des faits déjà collectés. N'invente rien. scanStatus=partial si couverture incomplète.",
    parameters: SUBMIT_ANALYSIS_JSON_SCHEMA,
  },
];

/** Soft-parse : tolère champs manquants en les complétant (partial). */
export function softParseSubmittedAnalysis(
  raw: unknown,
  brandId: string
): CommercialIntelAnalysis | null {
  try {
    return parseCommercialIntelAnalysis(raw);
  } catch {
    /* soft fill */
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const decision = String(o.decision || "MANUAL_REVIEW").toUpperCase();
  const allowed = ["PROCEED", "ADAPT", "MANUAL_REVIEW", "BLOCK"] as const;
  const cov = (o.coverage || {}) as Record<string, unknown>;
  try {
    return parseCommercialIntelAnalysis({
      brandId: String(o.brandId || brandId),
      analyzedAt: String(o.analyzedAt || new Date().toISOString()),
      scanStatus: "partial",
      coverage: {
        searchesPerformed: Number(cov.searchesPerformed || 0),
        messagesListed: Number(cov.messagesListed || 0),
        messagesRead: Number(cov.messagesRead || 0),
        threadsRead: Number(cov.threadsRead || 0),
        periodStart: (cov.periodStart as string | null) ?? null,
        periodEnd: (cov.periodEnd as string | null) ?? null,
        incomplete: true,
      },
      relationshipStatus: String(
        o.relationshipStatus || "Relation partielle — finalisation forcée"
      ),
      contacts: Array.isArray(o.contacts) ? o.contacts : [],
      preferredContact: o.preferredContact ?? null,
      confirmedPaidCollaborations: Array.isArray(o.confirmedPaidCollaborations)
        ? o.confirmedPaidCollaborations
        : [],
      confirmedGiftingCollaborations: Array.isArray(
        o.confirmedGiftingCollaborations
      )
        ? o.confirmedGiftingCollaborations
        : [],
      previousTalentPitches: Array.isArray(o.previousTalentPitches)
        ? o.previousTalentPitches
        : [],
      inboundOpportunities: Array.isArray(o.inboundOpportunities)
        ? o.inboundOpportunities
        : [],
      historicalBudgetConstraints: Array.isArray(o.historicalBudgetConstraints)
        ? o.historicalBudgetConstraints
        : [],
      activeNegotiations: Array.isArray(o.activeNegotiations)
        ? o.activeNegotiations
        : [],
      unansweredClientRequests: Array.isArray(o.unansweredClientRequests)
        ? o.unansweredClientRequests
        : [],
      optOutSignals: Array.isArray(o.optOutSignals) ? o.optOutSignals : [],
      commercialPressure: String(o.commercialPressure || "inconnue"),
      lastInboundAt: (o.lastInboundAt as string | null) ?? null,
      lastOutboundAt: (o.lastOutboundAt as string | null) ?? null,
      talentPreviouslyPitched:
        typeof o.talentPreviouslyPitched === "boolean"
          ? o.talentPreviouslyPitched
          : null,
      recommendedAngle: String(o.recommendedAngle || ""),
      writingInstructions: Array.isArray(o.writingInstructions)
        ? o.writingInstructions
        : [
            "Finalisation forcée — ne pas inventer d'historique.",
            "Revue humaine obligatoire avant envoi.",
          ],
      decision: (allowed.includes(decision as (typeof allowed)[number])
        ? decision
        : "MANUAL_REVIEW") as (typeof allowed)[number],
      decisionReason: String(
        o.decisionReason ||
          "Finalisation forcée après limite d'investigation — revue humaine."
      ),
      sourceMessageIds: Array.isArray(o.sourceMessageIds)
        ? o.sourceMessageIds.map(String)
        : [],
      sourceThreadIds: Array.isArray(o.sourceThreadIds)
        ? o.sourceThreadIds.map(String)
        : [],
      limitations: [
        ...(Array.isArray(o.limitations) ? o.limitations.map(String) : []),
        "forced_finalize_soft_parse — rapport incomplet, non validé comme exhaustif",
      ],
    });
  } catch {
    return null;
  }
}

/**
 * Construit une synthèse partielle à partir du preflight + compteurs déjà lus.
 * Aucun appel Gmail. Explicitement non validée comme rapport final.
 */
export function buildPartialAnalysisFromCollectedEvidence(args: {
  brandId: string;
  brandName: string;
  talentName?: string | null;
  counters: ToolCounters;
  dossier?: PreflightDossier | null;
  preflightText?: string | null;
  reason: string;
}): CommercialIntelAnalysis {
  const d = args.dossier;
  const threads = d?.threads || [];
  const hits = d?.searchHits || [];
  const handoffs = d?.internalHandoffs || [];

  const inboundOpp: string[] = [];
  for (const t of threads) {
    const blob = `${t.subject}\n${t.excerpt}`.toLowerCase();
    if (
      /opportun|recommandation|2027|visio|pr[eê]t|janvier|f[eé]vrier|casting|invite/.test(
        blob
      )
    ) {
      inboundOpp.push(
        `[preflight/${t.bucket}] ${t.subject.slice(0, 120)} — extrait non exhaustif`
      );
    }
  }

  const contacts = (d?.crmContacts || [])
    .filter((c) => c.email)
    .slice(0, 8)
    .map((c) => ({
      name: c.name,
      email: c.email,
      role: c.role,
      proximity: null as string | null,
      notes: c.optOut ? "CRM opt-out" : "CRM",
    }));

  const preferred = contacts[0] || null;
  const threadIds = [
    ...new Set([
      ...threads.map((t) => t.threadId),
      ...Array.from(args.counters.uniqueThreadIdsRead),
    ]),
  ];
  const msgIds = Array.from(args.counters.uniqueMessageIdsRead);

  return {
    brandId: args.brandId,
    analyzedAt: new Date().toISOString(),
    scanStatus: "partial",
    coverage: {
      searchesPerformed: Math.max(
        args.counters.searches,
        hits.length > 0 ? 1 : 0
      ),
      messagesListed: args.counters.messagesListed,
      messagesRead: args.counters.messagesRead,
      threadsRead: args.counters.threadsRead || threadIds.length,
      periodStart: d?.signals.oldestHitAt || null,
      periodEnd: d?.signals.newestHitAt || null,
      incomplete: true,
    },
    relationshipStatus: d
      ? `Historique ${args.brandName} partiellement lu (preflight + ${args.counters.threadsRead} threads) — finalisation forcée, non exhaustive`
      : "Analyse partielle — finalisation forcée sans synthèse agent",
    contacts,
    preferredContact: preferred,
    confirmedPaidCollaborations: [],
    confirmedGiftingCollaborations: [],
    previousTalentPitches:
      d && d.signals.talentPitchHitCount > 0
        ? d.talentPitchHits.slice(0, 3).map(
            (h) =>
              `Signal pitch (à vérifier identité talent) : ${h.subject.slice(0, 80)}`
          )
        : [],
    inboundOpportunities: inboundOpp.slice(0, 6),
    historicalBudgetConstraints: [],
    activeNegotiations: inboundOpp
      .filter((x) => /2027|visio|pr[eê]t/i.test(x))
      .slice(0, 3),
    unansweredClientRequests: [],
    optOutSignals: (d?.crmContacts || [])
      .filter((c) => c.optOut)
      .map((c) => `CRM opt-out: ${c.email || c.name}`),
    commercialPressure: "inconnue",
    lastInboundAt: d?.signals.newestHitAt || null,
    lastOutboundAt: null,
    talentPreviouslyPitched:
      d && d.signals.talentPitchProbeDone
        ? d.signals.talentPitchHitCount > 0
          ? null
          : false
        : null,
    recommendedAngle: inboundOpp.length
      ? "Ancrer les opportunités inbound déjà sourcées (preflight) — revue humaine"
      : "",
    writingInstructions: [
      "Rapport PARTIEL — finalisation forcée après limite d'investigation.",
      "Ne pas inventer de faits hors extraits déjà lus.",
      "Revue humaine obligatoire avant envoi.",
      ...handoffs.slice(0, 2),
    ],
    decision: "MANUAL_REVIEW",
    decisionReason: args.reason,
    sourceMessageIds: msgIds.slice(0, 40),
    sourceThreadIds: threadIds.slice(0, 20),
    limitations: [
      args.reason,
      "forced_finalize_from_collected_evidence",
      "Ce n'est PAS un rapport final validé — extraction / synthèse incomplète",
      ...(d?.error ? [`preflight_error: ${d.error}`] : []),
    ],
    intermediaries: d?.intermediariesHint || [],
    collaborationOutcomes: [],
    demandItems: [],
    evidenceClaims: [],
  };
}
