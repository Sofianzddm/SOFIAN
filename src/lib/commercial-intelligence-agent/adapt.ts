import type { IndivCommercialHistoryResult } from "@/lib/indiv-sales-copy/commercial-history";
import { emptyIndivCommercialSynthesis } from "@/lib/indiv-sales-copy/commercial-history";
import { sanitizeWritingInstructions } from "./sanitize";
import { buildReportTimeline } from "./report-model";
import { computeCommercialSendGates } from "./send-gates";
import type { CommercialIntelResult } from "./types";

/**
 * Map agent → format d'injection prompt indiv-sales existant.
 */
export function commercialIntelToIndivHistory(
  result: CommercialIntelResult
): IndivCommercialHistoryResult {
  const a = result.context;
  const g = result.global;
  const scanFailed =
    a.scanStatus === "failed" || g.scanStatus === "failed";
  const partial =
    a.scanStatus === "partial" || g.scanStatus === "partial";
  const noHistory =
    !scanFailed &&
    (a.scanStatus === "empty" || g.scanStatus === "empty") &&
    a.confirmedPaidCollaborations.length === 0 &&
    a.confirmedGiftingCollaborations.length === 0 &&
    g.contacts.length === 0;

  const writing = sanitizeWritingInstructions(a.writingInstructions || []);

  // Partial n'équivaut plus automatiquement à « scan failed » pour le writing :
  // la décision agent (ADAPT/PROCEED/MANUAL_REVIEW/BLOCK) prime.
  const synthesis = emptyIndivCommercialSynthesis({
    noHistory,
    // MANUAL_REVIEW ≠ FAILED technique : prudence rédaction, pas « scan failed »
    scanFailed,
    relationStatus: a.relationshipStatus || g.relationshipStatus,
    prospectNow:
      a.decision === "BLOCK" || result.suspendProspecting
        ? false
        : a.decision === "MANUAL_REVIEW"
          ? null
          : a.decision === "ADAPT" || a.decision === "PROCEED"
            ? true
            : null,
    preferredAngle: a.recommendedAngle || "",
    historyToMention: [
      ...writing.filter((x) =>
        /historique|rappel|mention|fait|ambre|pr[eê]t|gift|d[eé]l[eé]gu|opportun|visio|2027/i.test(
          x
        )
      ),
      ...g.inboundOpportunities.slice(0, 3),
      ...g.unansweredClientRequests.slice(0, 2),
      ...a.previousTalentPitches.slice(0, 2),
      ...g.confirmedGiftingCollaborations.slice(0, 2),
      ...g.confirmedPaidCollaborations.slice(0, 2),
    ].slice(0, 8),
    mustAvoid: [
      ...a.optOutSignals,
      ...g.optOutSignals,
      ...(a.decision === "MANUAL_REVIEW"
        ? ["Ne pas inventer d'historique — revue manuelle"]
        : partial
          ? ["Historique partiel — n'affirmer que les faits sourcés"]
          : []),
      "Ne pas reconnaître explicitement une sur-sollicitation dans le mail",
      "Ne pas proposer de gifting spontanément",
      "Ne pas imposer mini-deck / livrables / concept créatif",
      ...writing
        .filter((x) => /ambre|pr[eê]t|gift|d[eé]l[eé]gu/i.test(x))
        .slice(0, 2),
    ],
    toneAdvice:
      writing.find((x) => /ton|tutoi|vouvoi|proxim/i.test(x)) ||
      "Professionnel, chaleureux, naturel",
    suspendProspecting: result.suspendProspecting,
    suspendReason: result.suspendReason,
    facts: [
      ...g.inboundOpportunities,
      ...g.unansweredClientRequests,
      ...g.confirmedPaidCollaborations,
      ...g.confirmedGiftingCollaborations,
      ...g.activeNegotiations,
      ...writing.filter((x) => /ambre|pr[eê]t|gift|d[eé]l[eé]gu/i.test(x)),
    ].slice(0, 16),
    hypotheses: [
      ...a.limitations.map((l) => `Limite: ${l}`),
      ...(partial
        ? ["Analyse partielle — ne pas traiter comme historique exhaustif"]
        : []),
    ],
    keyExchanges: [],
    knownContacts: [...a.contacts, ...g.contacts]
      .map((c) => [c.name, c.role, c.email].filter(Boolean).join(" — "))
      .filter(Boolean)
      .slice(0, 16),
    pastCollaborations: [
      ...g.confirmedPaidCollaborations,
      ...g.confirmedGiftingCollaborations,
    ].slice(0, 12),
    budgetsMentioned: g.historicalBudgetConstraints
      .filter((b) => !/^\(opération\)/i.test(b))
      .slice(0, 8),
    ongoingNegotiations: g.activeNegotiations.slice(0, 8),
    conclusion: [
      a.decisionReason,
      a.relationshipStatus,
      `Pression: ${a.commercialPressure || g.commercialPressure}`,
      a.recommendedAngle ? `Angle: ${a.recommendedAngle}` : "",
      partial ? "Couverture: partielle — revue humaine recommandée" : "",
    ]
      .filter(Boolean)
      .join("\n"),
  });

  return {
    synthesis,
    analyzedAt: a.analyzedAt || new Date().toISOString(),
    latestExchangeAt:
      a.lastInboundAt ||
      a.lastOutboundAt ||
      g.lastInboundAt ||
      g.lastOutboundAt,
    exchangeRefs: [],
    // Indiv history : "ok"|"empty"|"failed"|"none" — partial/MANUAL_REVIEW ≠ failed technique
    scanStatus: scanFailed
      ? "failed"
      : a.scanStatus === "empty" || g.scanStatus === "empty"
        ? "empty"
        : "ok",
    fromCache:
      result.metrics.fromCacheGlobal || result.metrics.fromCacheContext,
    source: "commercial-intel-agent",
  };
}

export function formatCommercialIntelForPrompt(
  result: CommercialIntelResult,
  language: "fr" | "en" = "fr"
): string {
  const a = result.context;
  const g = result.global;
  const writing = sanitizeWritingInstructions(a.writingInstructions || []);
  const verified = new Set(result.metrics.verifiedThreadIds || []);
  const threads = [
    ...new Set([...a.sourceThreadIds, ...g.sourceThreadIds]),
  ].filter((id) => verified.size === 0 || verified.has(id));

  if (language === "en") {
    return [
      "COMMERCIAL INTELLIGENCE (agent) — facts & restrictions only",
      `Decision: ${a.decision} — ${a.decisionReason}`,
      `Scan: ${a.scanStatus}${a.coverage?.incomplete ? " (incomplete)" : ""}`,
      `Relationship: ${a.relationshipStatus}`,
      `Pressure: ${a.commercialPressure || g.commercialPressure}`,
      `Angle: ${a.recommendedAngle || "—"}`,
      `Talent previously pitched: ${
        a.talentPreviouslyPitched === null
          ? "unknown"
          : String(a.talentPreviouslyPitched)
      }`,
      `Restrictions / facts for copy:`,
      ...writing.map((x) => `- ${x}`),
      `- Do NOT acknowledge over-solicitation in the client email`,
      `- Do NOT spontaneously propose gifting`,
      `- Do NOT impose mini-deck / deliverables / creative concepts`,
      `Key contacts: ${g.contacts
        .slice(0, 6)
        .map((c) => c.name)
        .join(", ")}`,
      `Limitations: ${a.limitations.join(" | ") || "none"}`,
      `Verified Gmail threads: ${threads.slice(0, 8).join(", ")}`,
    ].join("\n");
  }

  return [
    "INTELLIGENCE COMMERCIALE (agent Glow Up) — faits & restrictions uniquement",
    `Décision: ${a.decision} — ${a.decisionReason}`,
    `Scan: ${a.scanStatus}${a.coverage?.incomplete ? " (incomplet)" : ""}`,
    `Relation: ${a.relationshipStatus}`,
    `Pression commerciale: ${a.commercialPressure || g.commercialPressure}`,
    `Angle recommandé: ${a.recommendedAngle || "—"}`,
    `Talent déjà pitché: ${
      a.talentPreviouslyPitched === null
        ? "inconnu (pas de preuve d'absence)"
        : a.talentPreviouslyPitched
          ? "oui"
          : "non"
    }`,
    `Faits / restrictions pour la rédaction:`,
    ...writing.map((x) => `- ${x}`),
    `- Ne pas reconnaître explicitement une sur-sollicitation dans le mail client`,
    `- Ne pas proposer de gifting spontanément`,
    `- Ne pas imposer mini-deck / livrables / concept créatif`,
    `Contacts clés: ${g.contacts
      .slice(0, 6)
      .map((c) => `${c.name}${c.email ? ` <${c.email}>` : ""}`)
      .join(", ")}`,
    `Opportunités inbound: ${
      g.inboundOpportunities.slice(0, 4).join(" | ") || "—"
    }`,
    `Demandes client sans réponse: ${
      g.unansweredClientRequests.slice(0, 3).join(" | ") || "—"
    }`,
    `Collabs paid (preuve réalisation): ${
      g.confirmedPaidCollaborations.slice(0, 4).join(" | ") || "—"
    }`,
    `Gifting (historique factuel): ${
      g.confirmedGiftingCollaborations.slice(0, 4).join(" | ") || "—"
    }`,
    `Budgets (contraintes marque, pas notes opérationnelles seules): ${
      g.historicalBudgetConstraints
        .filter((b) => !/^\(opération\)/i.test(b))
        .slice(0, 4)
        .join(" | ") || "—"
    }`,
    `Limites: ${a.limitations.join(" | ") || "aucune"}`,
    `Sources Gmail vérifiées (threads lus): ${threads.slice(0, 8).join(", ")}`,
  ].join("\n");
}

export function snapshotCommercialIntelligence(
  result: CommercialIntelResult,
  opts?: { missionRecipientEmails?: string[] | null }
) {
  const verified = new Set(result.metrics.verifiedThreadIds || []);
  const cited = [
    ...new Set([
      ...result.global.sourceThreadIds,
      ...result.context.sourceThreadIds,
    ]),
  ];
  const gmailLinks = cited.slice(0, 30).map((threadId) => ({
    threadId,
    verified: verified.has(threadId),
    url: `https://mail.google.com/mail/u/0/#all/${threadId}`,
  }));
  const snapCore = {
    global: {
      ...result.global,
      writingInstructions: sanitizeWritingInstructions(
        result.global.writingInstructions
      ),
    },
    context: {
      ...result.context,
      writingInstructions: sanitizeWritingInstructions(
        result.context.writingInstructions
      ),
    },
    gmailLinks,
  };
  const volumeMetrics = result.volumeMetrics || {
    outbound7d: null,
    outbound30d: null,
    outbound90d: null,
    outbound365d: null,
    inbound7d: null,
    inbound30d: null,
    inbound90d: null,
    inbound365d: null,
    scopeQuery: null,
    recipients: [],
    source: "unavailable" as const,
  };
  const recipientLastOutbound =
    (volumeMetrics.recipients || [])
      .map((r) => r.lastOutboundAt)
      .filter(Boolean)
      .sort()
      .at(-1) || null;

  // Destinataire d'envoi = emails mission / CRM passés au run — PAS les contacts
  // découverts dans l'analyse (ex. Clarisse Ykone ≠ destinataire du draft Arthur×BMW).
  const missionRecipients = [
    ...new Set(
      (opts?.missionRecipientEmails || [])
        .map((e) => String(e || "").trim().toLowerCase())
        .filter((e) => e.includes("@") && !/@glowupagence\.fr$/i.test(e))
    ),
  ];
  const volumeRecipients = (volumeMetrics.recipients || [])
    .map((r) => String(r.email || "").trim().toLowerCase())
    .filter((e) => e.includes("@") && !/@glowupagence\.fr$/i.test(e));
  const sendableRecipients = [
    ...new Set([...missionRecipients, ...volumeRecipients]),
  ];
  const hasSendableRecipient = sendableRecipients.length > 0;

  const sendGates = computeCommercialSendGates({
    decision: result.context.decision || result.global.decision,
    commercialPressure:
      result.context.commercialPressure || result.global.commercialPressure,
    suspendProspecting: result.suspendProspecting,
    suspendReason: result.suspendReason,
    optOutSignals: [
      ...result.global.optOutSignals,
      ...result.context.optOutSignals,
    ],
    lastOutboundAt:
      result.global.lastOutboundAt || result.context.lastOutboundAt,
    recipientLastOutboundAt: recipientLastOutbound,
    scanStatus: result.context.scanStatus || result.global.scanStatus,
    hasSendableRecipient,
  });

  return {
    version: "indiv-sales-v4.1-enriched",
    title: "Commercial Intelligence — Glow Up",
    ...snapCore,
    metrics: result.metrics,
    volumeMetrics,
    /** Gates déterministes — indépendants de la reco LLM. */
    sendGates,
    canDraft: sendGates.canDraft,
    /** Éligibilité commerciale (politique) ≠ autorisation d'envoi effective. */
    commerciallyEligible: sendGates.commerciallyEligible,
    canSend: sendGates.canSend,
    requiresHumanApproval: sendGates.requiresHumanApproval,
    blockingReasons: sendGates.blockingReasons,
    cooldownUntil: sendGates.cooldownUntil,
    hasSendableRecipient: sendGates.hasSendableRecipient,
    /** Dates structurées validées (null si invalidées par le récit / entity resolve). */
    firstExchangeAt: result.global.coverage?.periodStart || null,
    lastExchangeAt:
      result.global.lastInboundAt ||
      result.global.lastOutboundAt ||
      result.context.lastInboundAt ||
      result.context.lastOutboundAt ||
      null,
    timeline: buildReportTimeline(snapCore),
    suspendProspecting: result.suspendProspecting,
    suspendReason: result.suspendReason,
    sourceIntegrity: {
      citedThreadIds: cited.length,
      verifiedThreadIds: verified.size,
      unverifiedCitations: cited.filter((id) => !verified.has(id)),
    },
  };
}
