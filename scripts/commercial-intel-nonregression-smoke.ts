/**
 * Tests de non-régression réels (au-delà du feature flag).
 */
import {
  isCommercialIntelAgentEnabled,
  getCommercialIntelModel,
  INDIV_SALES_AGENT_PROMPT_VERSION,
  formatCommercialIntelForPrompt,
  commercialIntelToIndivHistory,
} from "../src/lib/commercial-intelligence-agent";
import { INDIV_SALES_PROMPT_VERSION } from "../src/lib/indiv-sales-copy/version";
import { sanitizeWritingInstructions, enforceAnalysisGuards } from "../src/lib/commercial-intelligence-agent/sanitize";
import { createToolCounters } from "../src/lib/commercial-intelligence-agent/tools";
import { emptyFailedAnalysis } from "../src/lib/commercial-intelligence-agent/schema";
import type { CommercialIntelAnalysis, CommercialIntelResult } from "../src/lib/commercial-intelligence-agent/types";
import { emptyMetrics } from "../src/lib/commercial-intelligence-agent/metrics";
import {
  extractDateFromText,
  buildReportTimeline,
} from "../src/lib/commercial-intelligence-agent/report-model";
import {
  computeCommercialSendGates,
  applyCommercialApprovalToGates,
  assertCanDraftCommercial,
  assertCanSendCommercial,
  resolveCommercialSendGatesFromSnapshot,
} from "../src/lib/commercial-intelligence-agent/send-gates";
import { scoreTalentEntityMatch } from "../src/lib/commercial-intelligence-agent/entity-resolve";
import {
  filterUnprovenConfirmedCollabs,
  filterOperationScopedBudgets,
} from "../src/lib/commercial-intelligence-agent/reasoning-v5";

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(msg);
}

const results: Array<{ name: string; ok: boolean }> = [];

function test(name: string, fn: () => void) {
  try {
    fn();
    results.push({ name, ok: true });
    console.log("PASS", name);
  } catch (e) {
    results.push({ name, ok: false });
    console.error("FAIL", name, e instanceof Error ? e.message : e);
  }
}

test("flag_off_by_default", () => {
  delete process.env.COMMERCIAL_INTEL_AGENT_ENABLED;
  assert(isCommercialIntelAgentEnabled() === false, "doit être off");
});

test("flag_on_off", () => {
  process.env.COMMERCIAL_INTEL_AGENT_ENABLED = "1";
  assert(isCommercialIntelAgentEnabled() === true, "1");
  process.env.COMMERCIAL_INTEL_AGENT_ENABLED = "0";
  assert(isCommercialIntelAgentEnabled() === false, "0");
});

test("legacy_prompt_version_untouched", () => {
  assert(
    INDIV_SALES_PROMPT_VERSION === "indiv-sales-v2.1.3",
    "legacy version"
  );
  assert(
    INDIV_SALES_AGENT_PROMPT_VERSION === "indiv-sales-v4.1-enriched",
    "agent version"
  );
});

test("sanitize_strips_minideck_and_oversolicitation", () => {
  const cleaned = sanitizeWritingInstructions([
    "Contacter Agathe en vouvoiement",
    "Proposer un mini-deck d'une page",
    "Reconnaître la sur-sollicitation récente",
    "Proposer spontanément un gifting",
    "Ne pas relancer avant 14 jours",
  ]);
  assert(
    cleaned.every((x) => !/mini-deck|sur-sollicitation|gifting/i.test(x)),
    "interdits restants"
  );
  assert(cleaned.some((x) => /Agathe|14 jours/i.test(x)), "faits conservés");
});

test("partial_high_pressure_forces_manual_review", () => {
  const counters = createToolCounters(50, 5);
  counters.uniqueThreadIdsRead.add("t1");
  counters.threadsRead = 1;
  const raw: CommercialIntelAnalysis = {
    ...emptyFailedAnalysis("brand", "x"),
    scanStatus: "partial",
    decision: "ADAPT",
    decisionReason: "ok to adapt",
    commercialPressure: "Élevée",
    talentPreviouslyPitched: false,
    sourceThreadIds: ["t1", "fake"],
    writingInstructions: ["Proposer un mini-deck"],
    coverage: {
      searchesPerformed: 0,
      messagesListed: 0,
      messagesRead: 0,
      threadsRead: 0,
      periodStart: null,
      periodEnd: null,
      incomplete: true,
    },
  };
  const guarded = enforceAnalysisGuards(raw, counters);
  assert(guarded.decision === "MANUAL_REVIEW", "decision");
  assert(guarded.talentPreviouslyPitched === null, "no false absence");
  assert(guarded.sourceThreadIds.includes("t1"), "verified kept");
  assert(!guarded.sourceThreadIds.includes("fake"), "unverified dropped");
  assert(
    !guarded.writingInstructions.some((x) => /mini-deck/i.test(x)),
    "writing cleaned"
  );
});

test("partial_secondary_allows_adapt", () => {
  const counters = createToolCounters(50, 5);
  for (let i = 0; i < 8; i++) counters.uniqueThreadIdsRead.add(`t${i}`);
  counters.threadsRead = 8;
  counters.uniqueSearchQueries.add("preflight:talent_pitch_probe");
  counters.searches = 1;
  const raw: CommercialIntelAnalysis = {
    ...emptyFailedAnalysis("brand", "x"),
    scanStatus: "partial",
    decision: "MANUAL_REVIEW",
    decisionReason: "partial reflex",
    commercialPressure: "modérée",
    talentPreviouslyPitched: false,
    preferredContact: {
      name: "A",
      email: "a@brand.com",
      role: "CRM",
      proximity: null,
      notes: null,
    },
    recommendedAngle: "collab produit",
    sourceThreadIds: ["t0"],
    writingInstructions: ["Contacter A"],
    coverage: {
      searchesPerformed: 1,
      messagesListed: 10,
      messagesRead: 20,
      threadsRead: 8,
      periodStart: "2024-01-01",
      periodEnd: "2026-01-01",
      incomplete: true,
    },
  };
  const guarded = enforceAnalysisGuards(raw, counters, { brandName: "Brand" });
  assert(guarded.decision === "ADAPT", "secondary partial → ADAPT");
  assert(guarded.talentPreviouslyPitched === false, "probe allows false");
});

test("narrative_invalidates_periodStart", () => {
  const counters = createToolCounters(50, 5);
  counters.uniqueThreadIdsRead.add("t1");
  const raw: CommercialIntelAnalysis = {
    ...emptyFailedAnalysis("brand", "x"),
    scanStatus: "ok",
    decision: "ADAPT",
    decisionReason:
      "Le premier échange du 1er octobre 2024 concerne une autre marque et non BrandX",
    relationshipStatus: "Relation BrandX depuis 2025",
    commercialPressure: "faible",
    coverage: {
      searchesPerformed: 1,
      messagesListed: 5,
      messagesRead: 5,
      threadsRead: 1,
      periodStart: "2024-10-01T00:00:00.000Z",
      periodEnd: "2026-01-01T00:00:00.000Z",
      incomplete: false,
    },
  };
  const guarded = enforceAnalysisGuards(raw, counters, {
    brandName: "BrandX",
  });
  assert(guarded.coverage.periodStart === null, "periodStart cleared");
});

test("format_prompt_blocks_creative_directives", () => {
  const fake = {
    global: emptyFailedAnalysis("b", "g"),
    context: {
      ...emptyFailedAnalysis("b", "c"),
      decision: "MANUAL_REVIEW" as const,
      writingInstructions: ["Ancrer le gifting Cannes déjà fait"],
      recommendedAngle: "daily movement",
    },
    metrics: {
      ...emptyMetrics(getCommercialIntelModel()),
      verifiedThreadIds: [],
    },
    suspendProspecting: false,
    suspendReason: null,
  } satisfies CommercialIntelResult;
  const block = formatCommercialIntelForPrompt(fake, "fr");
  assert(/Ne pas proposer de gifting spontanément/.test(block), "no gift");
  assert(/mini-deck/.test(block), "explicit ban present");
  const hist = commercialIntelToIndivHistory(fake);
  // emptyFailed → failed technique ; MANUAL_REVIEW seul ne force plus failed
  assert(hist.scanStatus === "failed", "failed scan mapped");
  assert(hist.synthesis.scanFailed === true, "synthesis.scanFailed");
});

test("manual_review_partial_not_failed_for_indiv", () => {
  const fake = {
    global: {
      ...emptyFailedAnalysis("b", "g"),
      scanStatus: "partial" as const,
      decision: "MANUAL_REVIEW" as const,
      decisionReason: "forced_finalize",
      limitations: ["forced_finalize_from_collected_evidence"],
    },
    context: {
      ...emptyFailedAnalysis("b", "c"),
      scanStatus: "partial" as const,
      decision: "MANUAL_REVIEW" as const,
      decisionReason: "forced_finalize",
      writingInstructions: ["Ancrer opportunités inbound sourcées"],
      recommendedAngle: "BMW 2027",
    },
    metrics: {
      ...emptyMetrics(getCommercialIntelModel()),
      verifiedThreadIds: [],
    },
    suspendProspecting: false,
    suspendReason: null,
  } satisfies CommercialIntelResult;
  const hist = commercialIntelToIndivHistory(fake);
  assert(hist.scanStatus === "ok", "partial ≠ failed technique");
  assert(hist.synthesis.scanFailed === false, "pas scanFailed");
});

test("model_configurable", () => {
  assert(Boolean(getCommercialIntelModel()), "model");
});

test("v41_delivery_address_not_gifting_keeps_budgets", () => {
  const counters = createToolCounters(50, 5);
  counters.uniqueThreadIdsRead.add("t1");
  const raw: CommercialIntelAnalysis = {
    ...emptyFailedAnalysis("brand", "x"),
    scanStatus: "ok",
    decision: "ADAPT",
    decisionReason: "ok",
    commercialPressure: "faible",
    confirmedGiftingCollaborations: [
      "Peux-tu m'envoyer ton adresse de livraison pour le PR?",
      "Gifting Cannes livré et réception confirmée 2025-05-12",
    ],
    historicalBudgetConstraints: ["Budget max 1500€ évoqué"],
    unansweredClientRequests: [
      "Relance Glow Up du 12 mars — follow-up",
      "La marque demande un casting cette semaine",
    ],
    coverage: {
      searchesPerformed: 2,
      messagesListed: 10,
      messagesRead: 10,
      threadsRead: 3,
      periodStart: "2024-03-12",
      periodEnd: null,
      incomplete: false,
    },
  };
  const guarded = enforceAnalysisGuards(raw, counters, {
    brandName: "Brand",
    preflightBudgetKeyword: true,
  });
  assert(
    !guarded.confirmedGiftingCollaborations.some((x) =>
      /adresse de livraison/i.test(x)
    ),
    "adresse livraison retirée"
  );
  assert(
    guarded.confirmedGiftingCollaborations.some((x) => /cannes/i.test(x)),
    "vrai gifting conservé"
  );
  // Budgets LLM non écrasés en « Non établi »
  assert(
    guarded.historicalBudgetConstraints.some((x) => /1500/.test(x)),
    "budget LLM conservé"
  );
});

test("v41_does_not_override_llm_decision_from_volumes", () => {
  const counters = createToolCounters(50, 5);
  for (let i = 0; i < 6; i++) counters.uniqueThreadIdsRead.add(`t${i}`);
  counters.threadsRead = 6;
  const raw: CommercialIntelAnalysis = {
    ...emptyFailedAnalysis("brand", "x"),
    scanStatus: "ok",
    decision: "PROCEED",
    decisionReason: "go",
    commercialPressure: "nulle",
    preferredContact: {
      name: "Emma",
      email: "emma@brand.com",
      role: null,
      proximity: null,
      notes: null,
    },
    recommendedAngle: "collab",
    confirmedGiftingCollaborations: [
      "Envoie ton adresse de livraison SVP",
      "Canettes reçues à Cannes — merci",
    ],
    coverage: {
      searchesPerformed: 2,
      messagesListed: 20,
      messagesRead: 20,
      threadsRead: 6,
      periodStart: "2023-06-01",
      periodEnd: null,
      incomplete: false,
    },
  };
  const guarded = enforceAnalysisGuards(raw, counters, {
    brandName: "Brand",
    volumeMetrics: {
      outbound7d: 4,
      outbound30d: 10,
      outbound90d: 20,
      outbound365d: 40,
      inbound7d: 0,
      inbound30d: 0,
      inbound90d: 1,
      inbound365d: 2,
      scopeQuery: "to:@brand.com",
      recipients: [],
      source: "gmail_backend_count",
    },
  });
  // V4.1 enrichi : pas d'override décision/pression par volumes backend
  assert(guarded.decision === "PROCEED", "décision LLM conservée");
  assert(guarded.commercialPressure === "nulle", "pression LLM conservée");
  assert(
    !guarded.confirmedGiftingCollaborations.some((x) =>
      /adresse de livraison/i.test(x)
    ),
    "faux gifting adresse retiré"
  );
  assert(
    guarded.confirmedGiftingCollaborations.some((x) => /cannes/i.test(x)),
    "vrai gifting conservé"
  );
});

test("v5_no_year_only_jan1_in_timeline", () => {
  assert(extractDateFromText("en 2023") === null, "year-only null");
  assert(extractDateFromText("2023-05-12") === "2023-05-12", "iso kept");
  const tl = buildReportTimeline({
    global: {
      confirmedPaidCollaborations: ["Collab réalisée en 2022 sans jour"],
      lastInboundAt: "2025-03-01T00:00:00.000Z",
    },
  });
  assert(
    !tl.some(
      (e) => e.date === "2022-01-01" && /2022/.test(e.summary || "")
    ),
    "pas de 2022-01-01 inventé"
  );
});

test("send_gates_adapt_high_pressure_draft_ok_send_blocked", () => {
  const gates = computeCommercialSendGates({
    decision: "ADAPT",
    commercialPressure: "élevée",
    lastOutboundAt: new Date(Date.now() - 2 * 24 * 3600 * 1000).toISOString(),
    hasSendableRecipient: true,
  });
  assert(assertCanDraftCommercial(gates).ok, "canDraft");
  assert(gates.commerciallyEligible === true, "commerciallyEligible");
  assert(!assertCanSendCommercial(gates).ok, "canSend blocked");
  assert(gates.requiresHumanApproval === true, "requiresHumanApproval");
  const approved = applyCommercialApprovalToGates(gates, {
    acknowledgedAt: new Date().toISOString(),
    acknowledgedBy: "user-1",
    justification: "Relance ciblée validée par Head of Sales",
  });
  assert(assertCanSendCommercial(approved).ok, "send after human ack");
});

test("send_gates_eligible_without_recipient_cannot_send", () => {
  const gates = computeCommercialSendGates({
    decision: "PROCEED",
    commercialPressure: "faible",
    hasSendableRecipient: false,
  });
  assert(gates.commerciallyEligible === true, "eligible");
  assert(gates.canSend === false, "no send without recipient");
  assert(
    gates.blockingReasons.some((b) => /destinataire/i.test(b)),
    "reason destinataire"
  );
});

test("send_gates_optout_not_bypassable", () => {
  const gates = computeCommercialSendGates({
    decision: "ADAPT",
    commercialPressure: "faible",
    optOutSignals: ["opt-out — ne plus contacter"],
    suspendProspecting: true,
    suspendReason: "Opt-out client",
  });
  assert(!assertCanDraftCommercial(gates).ok, "draft blocked");
  const approved = applyCommercialApprovalToGates(gates, {
    acknowledgedAt: new Date().toISOString(),
    acknowledgedBy: "user-1",
    justification: "Je force quand même l'envoi",
  });
  assert(!assertCanSendCommercial(approved).ok, "opt-out non contournable");
});

test("send_gates_from_snapshot_with_approval_audit", () => {
  const snap = {
    indivPipeline: true,
    commercialIntelligence: {
      context: {
        decision: "ADAPT",
        commercialPressure: "élevée",
        scanStatus: "ok",
        preferredContact: { email: "a@brand.com", name: "A" },
      },
      global: {
        decision: "ADAPT",
        commercialPressure: "élevée",
        optOutSignals: [],
        preferredContact: { email: "a@brand.com", name: "A" },
      },
      sendGates: computeCommercialSendGates({
        decision: "ADAPT",
        commercialPressure: "élevée",
        hasSendableRecipient: true,
      }),
      suspendProspecting: false,
    },
    commercialSendApprovals: [
      {
        acknowledgedAt: new Date().toISOString(),
        acknowledgedBy: "u1",
        acknowledgedByEmail: "sales@glowupagence.fr",
        justification: "OK Head of Sales — angle adapté",
      },
    ],
  };
  const gates = resolveCommercialSendGatesFromSnapshot(snap);
  assert(gates.canDraft === true, "draft");
  assert(gates.canSend === true, "send after audit approval");
});

test("send_gates_admin_test_phase_forces_human_approval", () => {
  const snap = {
    indivPipeline: true,
    commercialIntelligenceAccess: "admin_test",
    commercialIntelligence: {
      context: {
        decision: "PROCEED",
        commercialPressure: "faible",
        scanStatus: "ok",
        preferredContact: { email: "a@bmw.com", name: "A" },
      },
      global: {
        decision: "PROCEED",
        commercialPressure: "faible",
        optOutSignals: [],
        preferredContact: { email: "a@bmw.com", name: "A" },
      },
      sendGates: computeCommercialSendGates({
        decision: "PROCEED",
        commercialPressure: "faible",
        hasSendableRecipient: true,
      }),
      suspendProspecting: false,
    },
  };
  const gates = resolveCommercialSendGatesFromSnapshot(snap);
  assert(gates.canDraft === true, "draft ok en test");
  assert(gates.requiresHumanApproval === true, "approval forcée phase test");
  assert(gates.canSend === false, "send bloqué phase test");
});

test("talent_identity_rejects_firstname_only_homonym", () => {
  const norauto = scoreTalentEntityMatch(
    {
      subject: "Norauto x Arthur — devis",
      snippet: "Bonjour Arthur, suite à notre échange Norauto",
      from: "ops@norauto.fr",
    },
    { name: "Arthur Garcia", instagram: "arthurgarcia" }
  );
  assert(norauto === "reject", "Arthur Norauto rejeté");
  const real = scoreTalentEntityMatch(
    {
      subject: "BMW x Arthur Garcia",
      snippet: "Pitch Arthur Garcia pour BMW",
      from: "leyna@glowupagence.fr",
    },
    { name: "Arthur Garcia", instagram: "arthurgarcia" }
  );
  assert(real === "strong" || real === "medium", "Arthur Garcia conservé");
});

test("budget_operation_not_brand_wide_constraint", () => {
  const filtered = filterOperationScopedBudgets([
    "Pas de budget sur cette opération de prêts février",
    "Rate card marque max 5k€",
  ]);
  assert(
    filtered.some((x) => /rate card|5k/i.test(x)),
    "contrainte marque gardée"
  );
  assert(
    !filtered.some((x) => /prêts février/i.test(x) && !/^\(opération\)/i.test(x)),
    "note opérationnelle exclue des contraintes marque"
  );
});

test("unproven_collab_not_confirmed", () => {
  const kept = filterUnprovenConfirmedCollabs([
    "Discussion collab BMW en cours",
    "Collab livrée et facturée mars 2025",
  ]);
  assert(
    !kept.some((x) => /discussion|en cours/i.test(x)),
    "discussion retirée"
  );
  assert(
    kept.some((x) => /livrée|facturée/i.test(x)),
    "réalisée conservée"
  );
});

test("lola_gifting_proposed_not_confirmed", () => {
  const kept = filterUnprovenConfirmedCollabs([
    "Gifting produits demandé/accepté pour Lola (shipping details) (nécessite relecture pour confirmer envoi effectif vs intention).",
    "Gifting / mise à disposition confirmée pour Villa Cannes : livraison canettes (confirmé).",
  ]);
  assert(!kept.some((x) => /Lola/i.test(x)), "Lola proposé retiré");
  assert(kept.some((x) => /Villa|livraison canettes/i.test(x)), "Villa conservé");
});

test("budget_uncorroborated_becomes_empty", () => {
  const {
    filterUncorroboratedBudgets,
  } = require("../src/lib/commercial-intelligence-agent/reasoning-v5") as typeof import("../src/lib/commercial-intelligence-agent/reasoning-v5");
  const kept = filterUncorroboratedBudgets([
    "Signal 'budget=true' côté preflight mais aucune contrainte budgétaire chiffrée corroborée.",
    "Rate card max 2500€ marque",
  ]);
  assert(kept.length === 1, "méta retirée");
  assert(/2500/.test(kept[0]), "contrainte réelle gardée");
});

test("proposal_without_reply_not_open_negotiation", () => {
  const {
    partitionNegotiationsVsProposals,
  } = require("../src/lib/commercial-intelligence-agent/reasoning-v5") as typeof import("../src/lib/commercial-intelligence-agent/reasoning-v5");
  const { open, unansweredProposals } = partitionNegotiationsVsProposals([
    "Proposition/pitch calendrier de l’Avent — en attente de retour",
    "Négociation ouverte budget fee en discussion avec la marque",
  ]);
  assert(
    unansweredProposals.some((x) => /Avent|attente/i.test(x)),
    "pitch → unanswered"
  );
  assert(open.some((x) => /Négociation ouverte/i.test(x)), "négo ouverte gardée");
});

test("failed_scan_blocks_draft_partial_allows_draft", () => {
  const failed = computeCommercialSendGates({
    decision: "MANUAL_REVIEW",
    commercialPressure: "faible",
    scanStatus: "failed",
    hasSendableRecipient: true,
  });
  assert(failed.canDraft === false, "failed → no draft");
  assert(failed.canSend === false, "failed → no send");

  const partial = computeCommercialSendGates({
    decision: "MANUAL_REVIEW",
    commercialPressure: "faible",
    scanStatus: "partial",
    hasSendableRecipient: true,
  });
  assert(partial.canDraft === true, "partial MANUAL_REVIEW → draft OK");
  assert(partial.requiresHumanApproval === true, "approval");
  assert(partial.canSend === false, "no send until approval");
});

test("strategic_facts_preserved_after_llm_omit", () => {
  const {
    mergeVerifiedStrategicOpportunities,
    siblingBrandQueryExclusion,
  } = require("../src/lib/commercial-intelligence-agent/strategic-facts") as typeof import("../src/lib/commercial-intelligence-agent/strategic-facts");
  const base = emptyFailedAnalysis("bmw", "x");
  const partial = {
    ...base,
    scanStatus: "partial" as const,
    decision: "ADAPT" as const,
    inboundOpportunities: [
      "Inbound Ykone prêts Motorrad Laura",
    ],
    recommendedAngle: "Demander si fenêtres 2027 existent",
    writingInstructions: ["Ancrer Ykone"],
  };
  const merged = mergeVerifiedStrategicOpportunities(partial, [
    {
      summary:
        "[vérifié 1a23bc039a4fb276] clarisse@ykone.com — recommandation stratégique en construction (horizon 2027) ; visio / RDV accepté ou proposé (début janvier) ; prêts / giftings possibles jusqu’à début février",
      messageId: "1a23bc039a4fb276",
      threadId: "thr1",
      date: "2026-12-03",
      evidence: "recommandation BMW 2027 + visio janvier + prêts février",
    },
  ]);
  assert(
    merged.inboundOpportunities.some((x) => /1a23bc039a4fb276/.test(x)),
    "pinned fact in inbound"
  );
  assert(
    merged.inboundOpportunities.some((x) => /recommandation|2027/i.test(x)),
    "2027 kept"
  );
  assert(
    /MINI/i.test(siblingBrandQueryExclusion("BMW")),
    "BMW excludes MINI from volume scope"
  );
});

test("resolve_snapshot_ignores_discovered_preferred_as_recipient", () => {
  const snap = {
    commercialIntelligence: {
      global: {
        decision: "ADAPT",
        preferredContact: { email: "clarisse@ykone.com" },
        contacts: [{ email: "clarisse@ykone.com" }],
        optOutSignals: [],
      },
      context: {
        decision: "ADAPT",
        commercialPressure: "faible",
        scanStatus: "partial",
        preferredContact: { email: "clarisse@ykone.com" },
        contacts: [],
        optOutSignals: [],
      },
      sendGates: {
        canDraft: true,
        commerciallyEligible: true,
        canSend: false,
        requiresHumanApproval: false,
        blockingReasons: [
          "Aucun destinataire email — éligible commercialement, envoi non autorisé",
        ],
        cooldownUntil: null,
        hasSendableRecipient: false,
        decision: "ADAPT",
        pressureHigh: false,
      },
      canSend: false,
      hasSendableRecipient: false,
      volumeMetrics: { recipients: [] },
    },
  };
  const gates = resolveCommercialSendGatesFromSnapshot(snap);
  assert(gates.hasSendableRecipient === false, "Ykone ≠ destinataire");
  assert(gates.canSend === false, "canSend false sans mission recipient");
});

test("snapshot_send_requires_mission_recipient_not_discovered_contact", () => {
  const { snapshotCommercialIntelligence } = require("../src/lib/commercial-intelligence-agent/adapt") as typeof import("../src/lib/commercial-intelligence-agent/adapt");
  const fake = {
    global: {
      ...emptyFailedAnalysis("b", "g"),
      scanStatus: "partial" as const,
      decision: "ADAPT" as const,
      preferredContact: {
        name: "Clarisse",
        email: "clarisse@ykone.com",
        role: null,
        proximity: null,
        notes: null,
      },
      contacts: [
        {
          name: "Clarisse",
          email: "clarisse@ykone.com",
          role: null,
          proximity: null,
          notes: null,
        },
      ],
    },
    context: {
      ...emptyFailedAnalysis("b", "c"),
      scanStatus: "partial" as const,
      decision: "ADAPT" as const,
      preferredContact: {
        name: "Clarisse",
        email: "clarisse@ykone.com",
        role: null,
        proximity: null,
        notes: null,
      },
      contacts: [],
    },
    metrics: {
      ...emptyMetrics(getCommercialIntelModel()),
      verifiedThreadIds: [],
    },
    suspendProspecting: false,
    suspendReason: null,
  } satisfies CommercialIntelResult;

  const noMission = snapshotCommercialIntelligence(fake, {
    missionRecipientEmails: [],
  });
  assert(noMission.canSend === false, "no mission recipient → no send");
  assert(noMission.hasSendableRecipient === false, "hasSendable false");

  const withMission = snapshotCommercialIntelligence(fake, {
    missionRecipientEmails: ["client@brand.com"],
  });
  assert(withMission.hasSendableRecipient === true, "mission recipient ok");
  assert(withMission.canSend === true, "ADAPT + recipient → send");
});

const failed = results.filter((r) => !r.ok);
console.log(
  JSON.stringify(
    {
      ok: failed.length === 0,
      passed: results.filter((r) => r.ok).length,
      failed: failed.map((f) => f.name),
      notes: [
        "SOLO/MULTI/gifting/relances non branchés sur l'agent",
        "Joey court-circuite avant runCommercialIntelligenceAgent",
        "Prod: COMMERCIAL_INTEL_AGENT_ENABLED unset/0",
      ],
    },
    null,
    2
  )
);
if (failed.length) process.exitCode = 1;
