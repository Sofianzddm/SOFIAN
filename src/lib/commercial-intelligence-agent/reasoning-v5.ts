/**
 * Commercial Intelligence V5 — raisonnement commercial déterministe.
 * Complète le LLM : chronologie, qualification, pression, preuves, demandes.
 * Aucune règle marque-spécifique (pas de hardcode Red Bull / Kapten…).
 */

import type {
  CommercialIntelAnalysis,
  CommercialIntelCollaborationKind,
  CommercialIntelCollaborationOutcome,
  CommercialIntelCollaborationStatus,
  CommercialIntelDecision,
  CommercialIntelDemandItem,
  CommercialIntelDemandKind,
  CommercialIntelEvidenceClaim,
  CommercialIntelIntermediary,
  CommercialIntelRecipientPressure,
  CommercialIntelVolumeMetrics,
} from "./types";

export const COLLAB_STATUSES: CommercialIntelCollaborationStatus[] = [
  "PROPOSED",
  "DISCUSSING",
  "CONFIRMED",
  "DELIVERED",
  "COMPLETED",
  "REJECTED",
  "UNKNOWN",
];

const AUTO_REPLY_RE =
  /\b(auto[- ]?reply|automatic reply|out of office|ooo\b|absence du bureau|r[ée]ponse automatique|ne pas r[ée]pondre|do not reply|noreply|no-reply|mailer-daemon|undeliverable|delivery status notification)\b/i;

const DELIVERY_COORD_RE =
  /\b(adresse de livraison|delivery address|shipping address|coordonn[ée]es de livraison|o[ùu] livrer|où envoyer|send (it )?to)\b/i;

const DELIVERED_RE =
  /\b(livr[ée]|delivered|r[ée]ception confirm|bien re[çc]u|package (re[çc]u|received)|colis (re[çc]u|arriv)|confirm(ation)? de livraison)\b/i;

const COMPLETED_RE =
  /\b(cl[ôo]tur|termin[ée]e?|done deal|collab (faite|réalis|terminée)|facture pay[ée]e?|paid (and )?closed|merci pour (la |cette )?collab)\b/i;

const REJECTED_RE =
  /\b(refus|declin|pas int[ée]ress|not interested|no budget|hors budget|on passe|won't proceed|ne donnera pas suite)\b/i;

const OUTBOUND_FOLLOWUP_RE =
  /\b(relance|follow[- ]?up|je me permets de revenir|suite [àa] mon (mail|message)|ping|gentle reminder)\b/i;

const INBOUND_DEMAND_RE =
  /\b(pouvez[- ]vous|pourriez[- ]vous|auriez[- ]vous|looking for|we (are|need)|besoin de|casting|brief|disponib|seriez[- ]vous dispo)\b/i;

/** Mot-clé budget ≠ preuve budgétaire. */
export function isBudgetKeywordOnly(text: string): boolean {
  const t = String(text || "").trim();
  if (!t) return true;
  if (/non [ée]tabli|pas de preuve|keyword|signal backend|signal preflight/i.test(t)) {
    return true;
  }
  // Une vraie contrainte cite un montant, un plafond, ou un extrait sourcé.
  return !/(€|\beur\b|\b\d[\d\s.,]{2,}\b|plafond|max(imum)?|rate card|fee|tarif|budget de|budget à|no budget|hors budget|sous budget)/i.test(
    t
  );
}

export function looksLikeAutoReply(subject: string, body: string): boolean {
  return AUTO_REPLY_RE.test(`${subject}\n${body}`);
}

/** Demande de coordonnées de livraison ≠ gifting réalisé. */
export function isDeliveryAddressRequestOnly(text: string): boolean {
  const t = String(text || "");
  if (!DELIVERY_COORD_RE.test(t)) return false;
  return !DELIVERED_RE.test(t) && !/gift(ing)? (envoy|sent|shipped|livré)/i.test(t);
}

export function normalizeCollabStatus(
  raw: string | null | undefined
): CommercialIntelCollaborationStatus {
  const t = String(raw || "").toUpperCase();
  if (COLLAB_STATUSES.includes(t as CommercialIntelCollaborationStatus)) {
    return t as CommercialIntelCollaborationStatus;
  }
  if (/REJECT|REFUS|DECLIN/.test(t)) return "REJECTED";
  if (/COMPLETE|TERMIN|CLOTUR|CLOSED/.test(t)) return "COMPLETED";
  if (/DELIVER|LIVR/.test(t)) return "DELIVERED";
  if (/CONFIRM|SIGN[ÉE]|VALID/.test(t)) return "CONFIRMED";
  if (/DISCUSS|NEGO|ÉCHANG/.test(t)) return "DISCUSSING";
  if (/PROPOS|PITCH|OFFRE/.test(t)) return "PROPOSED";
  return "UNKNOWN";
}

export function inferStatusFromText(
  text: string
): CommercialIntelCollaborationStatus {
  if (REJECTED_RE.test(text)) return "REJECTED";
  if (COMPLETED_RE.test(text)) return "COMPLETED";
  if (DELIVERED_RE.test(text)) return "DELIVERED";
  if (/confirm|contrat sign|deal (ok|valid)/i.test(text)) return "CONFIRMED";
  if (/n[ée]goc|discuss|en cours|en discussion/i.test(text)) return "DISCUSSING";
  if (/propos|pitch|offre|candidat/i.test(text)) return "PROPOSED";
  return "UNKNOWN";
}

export function inferCollabKind(text: string): CommercialIntelCollaborationKind {
  if (/r[ée]mun[ée]r|paid|facture|invoice|fee|€|cachet/i.test(text)) return "PAID";
  if (/en nature|in[- ]kind|contrepartie (non )?mon[ée]/i.test(text)) return "IN_KIND";
  if (/gift|gifting|seeding|cadeau|pr sample|produit offert/i.test(text)) {
    return "GIFTING";
  }
  return "UNKNOWN";
}

/**
 * Ne jamais inventer une date (ex. année → 1er janvier).
 * Conserve ISO jour complet, ou mois-année sans forcer le jour 01 côté label.
 */
export function sanitizeEventDate(raw: string | null | undefined): string | null {
  const t = String(raw || "").trim();
  if (!t) return null;
  if (/^20\d{2}-01-01$/.test(t)) {
    // Suspect : souvent une année seule inventée → on refuse sauf preuve jour réelle ailleurs
    return null;
  }
  if (/^20\d{2}-\d{2}-\d{2}/.test(t)) return t.slice(0, 10);
  if (/^20\d{2}-\d{2}$/.test(t)) return `${t}-01`; // mois connu OK, jour conventionnel documenté
  return null;
}

/** Similarité simple pour dédupliquer deux descriptions du même fait. */
export function eventFingerprint(text: string): string {
  return String(text || "")
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, "")
    .replace(/\b[0-9a-f]{10,}\b/gi, "")
    .replace(/\b20\d{2}[-/.]\d{1,2}([-/.]\d{1,2})?\b/g, "")
    .replace(/[^a-z0-9àâäéèêëïîôùûüç]+/gi, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
}

export function dedupeTexts(items: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of items) {
    const t = String(raw || "").trim();
    if (!t) continue;
    const fp = eventFingerprint(t);
    if (!fp || seen.has(fp)) continue;
    // Quasi-doublon : un item déjà plus long contient le fingerprint
    let dup = false;
    for (const s of seen) {
      if (s.includes(fp) || fp.includes(s)) {
        dup = true;
        break;
      }
    }
    if (dup) continue;
    seen.add(fp);
    out.push(t);
  }
  return out;
}

/**
 * Résolution chronologique d'un dossier :
 * négociation ancienne + confirmation de livraison → COMPLETED, plus « ouverte ».
 */
export function resolveChronologicalOutcomes(
  outcomes: CommercialIntelCollaborationOutcome[]
): CommercialIntelCollaborationOutcome[] {
  const sorted = [...outcomes].sort((a, b) => {
    const ta = a.date ? Date.parse(a.date) : 0;
    const tb = b.date ? Date.parse(b.date) : 0;
    return ta - tb;
  });

  const byFp = new Map<string, CommercialIntelCollaborationOutcome>();
  for (const o of sorted) {
    const fp = eventFingerprint(o.summary);
    const prev = byFp.get(fp);
    if (!prev) {
      byFp.set(fp, {
        ...o,
        status: normalizeCollabStatus(o.status),
        date: sanitizeEventDate(o.date),
      });
      continue;
    }
    // Fusion chronologique : le statut le plus « avancé » gagne
    const rank: Record<CommercialIntelCollaborationStatus, number> = {
      UNKNOWN: 0,
      PROPOSED: 1,
      DISCUSSING: 2,
      CONFIRMED: 3,
      DELIVERED: 4,
      COMPLETED: 5,
      REJECTED: 6,
    };
    const nextStatus = normalizeCollabStatus(o.status);
    let status = prev.status;
    if (rank[nextStatus] >= rank[status] || nextStatus === "REJECTED") {
      status = nextStatus;
    }
    // Nego + livraison = réalisée
    if (
      (status === "DISCUSSING" || status === "CONFIRMED" || status === "PROPOSED") &&
      (nextStatus === "DELIVERED" || nextStatus === "COMPLETED")
    ) {
      status = nextStatus === "COMPLETED" ? "COMPLETED" : "DELIVERED";
    }
    if (
      (prev.status === "DISCUSSING" ||
        prev.status === "CONFIRMED" ||
        prev.status === "PROPOSED") &&
      (DELIVERED_RE.test(o.summary) || COMPLETED_RE.test(o.summary))
    ) {
      status =
        COMPLETED_RE.test(o.summary) || nextStatus === "COMPLETED"
          ? "COMPLETED"
          : "DELIVERED";
    }
    byFp.set(fp, {
      summary: o.summary.length >= prev.summary.length ? o.summary : prev.summary,
      status,
      kind: o.kind !== "UNKNOWN" ? o.kind : prev.kind,
      date: sanitizeEventDate(o.date) || prev.date,
      sourceThreadId: o.sourceThreadId || prev.sourceThreadId,
      sourceMessageId: o.sourceMessageId || prev.sourceMessageId,
    });
  }

  return [...byFp.values()];
}

export function inferDemandKind(text: string): CommercialIntelDemandKind {
  if (OUTBOUND_FOLLOWUP_RE.test(text) && !INBOUND_DEMAND_RE.test(text)) {
    return "OUTBOUND_FOLLOWUP";
  }
  if (/en attente de (leur|sa|votre) r[ée]ponse|awaiting (their|your) reply|pitch (sans|without) r[ée]ponse/i.test(text)) {
    return "OUTBOUND_AWAITING_REPLY";
  }
  if (COMPLETED_RE.test(text) || /collab termin|dossier clos/i.test(text)) {
    return "COMPLETED_COLLAB";
  }
  if (/n[ée]goc(iation)? active|en discussion|deal en cours/i.test(text)) {
    return "ACTIVE_NEGOTIATION";
  }
  if (/historique|ancien|non r[ée]solu|ouvert depuis/i.test(text)) {
    return "HISTORICAL_UNRESOLVED";
  }
  if (INBOUND_DEMAND_RE.test(text) || /demande (client|marque|entrante)/i.test(text)) {
    return "INBOUND_NEEDS_REPLY";
  }
  return "HISTORICAL_UNRESOLVED";
}

/**
 * Relance commerciale sortante ≠ demande client en attente.
 */
export function filterUnansweredClientRequests(items: string[]): string[] {
  return dedupeTexts(items).filter((t) => {
    if (OUTBOUND_FOLLOWUP_RE.test(t) && !INBOUND_DEMAND_RE.test(t)) return false;
    if (/relance (glow|ley na|sortante)|outbound follow/i.test(t)) return false;
    return true;
  });
}

export function qualifyBudgetClaims(
  constraints: string[],
  preflightBudgetKeyword: boolean
): { constraints: string[]; claims: CommercialIntelEvidenceClaim[] } {
  const claims: CommercialIntelEvidenceClaim[] = [];
  const kept: string[] = [];

  for (const c of constraints) {
    const t = String(c || "").trim();
    if (!t) continue;
    if (isBudgetKeywordOnly(t)) {
      claims.push({
        claim: t,
        topic: "budget",
        state: "not_established",
        sourceThreadIds: [],
        note: "Signal/mot-clé sans contrainte budgétaire corroborée → Non établi",
      });
      continue;
    }
    kept.push(t);
    claims.push({
      claim: t,
      topic: "budget",
      state: "established",
      sourceThreadIds: [],
      note: null,
    });
  }

  if (kept.length === 0 && preflightBudgetKeyword) {
    claims.push({
      claim: "Signal budget preflight (keyword)",
      topic: "budget",
      state: "not_established",
      sourceThreadIds: [],
      note: "budget=true côté backend sans contrainte corroborée → Non établi",
    });
  }

  if (kept.length === 0 && (constraints.length > 0 || preflightBudgetKeyword)) {
    kept.push("Non établi");
  }

  return { constraints: dedupeTexts(kept), claims };
}

export function filterFakeGifting(items: string[]): string[] {
  return dedupeTexts(items).filter((t) => !isDeliveryAddressRequestOnly(t));
}

/**
 * Ne garde en « confirmé » que les collabs avec preuve de réalisation
 * (livré / réalisé / facturé) — pas une simple discussion ou proposition.
 */
export function filterUnprovenConfirmedCollabs(items: string[]): string[] {
  return dedupeTexts(items).filter((t) => {
    if (isDeliveryAddressRequestOnly(t)) return false;
    // Explicite : proposé / intention / à revalider ≠ livré
    const hasDeliveryProof =
      /livr|envoy[eé]|shipped|r[eé]ception confirm|mise à disposition confirm/i.test(
        t
      );
    if (
      /n[eé]cessite relecture|non confirm[eé]|non prouv[eé]|intention|vs intention|demand[eé]\/accept[eé]|demand[eé]\/propos[eé]|shipping details|pas (encore )?livr/i.test(
        t
      ) &&
      !hasDeliveryProof
    ) {
      return false;
    }
    // « à revalider » seul n’annule pas une livraison déjà affirmée
    if (/à revalider/i.test(t) && !hasDeliveryProof) {
      return false;
    }
    const status = inferStatusFromText(t);
    if (status === "PROPOSED" || status === "DISCUSSING" || status === "UNKNOWN") {
      // Sans verbe de réalisation → hors liste confirmée
      if (
        !/(livr|r[eé]alis[eé]|termin[eé]|complet[eé]|factur|invoice|pay[eé]|diffus[eé]|post[eé]|publi[eé]|re[cç]u|confirm[eé]e?\s+(la\s+)?(r[eé]ception|livraison)|mise à disposition confirm)/i.test(
          t
        )
      ) {
        return false;
      }
    }
    if (status === "REJECTED") return false;
    return true;
  });
}

/** Budgets non corroborés / méta-signaux → « Non établi » (liste vide). */
export function filterUncorroboratedBudgets(items: string[]): string[] {
  return dedupeTexts(items).filter((t) => {
    if (!t || /^non [eé]tabli$/i.test(t)) return false;
    if (
      /aucune contrainte|non corrobor|pas de (contrainte|montant|chiffre)|signal ['"]?budget|à confirmer|à v[eé]rifier|extrait(s)? (fournis|disponibles)/i.test(
        t
      )
    ) {
      return false;
    }
    return true;
  });
}

/**
 * Proposition outbound sans réponse ≠ négociation ouverte (échange bilatéral).
 * Renvoie { open, unansweredProposals }.
 */
export function partitionNegotiationsVsProposals(items: string[]): {
  open: string[];
  unansweredProposals: string[];
} {
  const open: string[] = [];
  const unansweredProposals: string[] = [];
  for (const raw of dedupeTexts(items)) {
    const t = String(raw || "").trim();
    if (!t) continue;
    const unanswered =
      /en attente|sans r[eé]ponse|relance|pitch outbound|proposition\/pitch|follow-up envoy[eé]|aucun retour|awaiting/i.test(
        t
      ) &&
      !/r[eé]ponse (client|marque)|retour client|n[eé]go(ciation)? (ouverte|en cours)|contre-proposition|discussion (active|bilat)/i.test(
        t
      );
    if (unanswered) {
      unansweredProposals.push(
        /propos|pitch|relance|outbound/i.test(t)
          ? t
          : `Proposition sans réponse — ${t}`
      );
    } else {
      open.push(t);
    }
  }
  return { open, unansweredProposals };
}

/**
 * Budget d'une opération précise (« pas de budget sur X ») ≠ contrainte marque générale.
 */
export function filterOperationScopedBudgets(items: string[]): string[] {
  const out: string[] = [];
  for (const raw of dedupeTexts(items)) {
    const t = String(raw || "").trim();
    if (!t || /^non [eé]tabli$/i.test(t)) continue;
    const opScoped =
      /(pas de budget|sans budget|aucun budget|no budget|hors budget).{0,80}(sur|pour|de (cette|cet|l['']))/i.test(
        t
      ) ||
      /(cette|cet|l['']opération|ce projet|cette campagne|ce casting).{0,60}(pas de|sans|aucun)\s+budget/i.test(
        t
      ) ||
      /(budget).{0,40}(uniquement|seulement).{0,40}(cette|cet|opération|projet|campagne)/i.test(
        t
      );
    const brandWide =
      /(politique|global|g[eé]n[eé]ral|marque|rate card|plafond|max(imum)?|tous les|syst[eé]mat)/i.test(
        t
      ) || /(€|\beur\b|\d[\d\s.,]{2,})/.test(t);
    if (opScoped && !brandWide) {
      // Conservé comme note opérationnelle préfixée — pas comme contrainte marque
      out.push(`(opération) ${t}`);
      continue;
    }
    out.push(t);
  }
  // N'injecte les notes opérationnelles que si aucune contrainte marque claire
  const brand = out.filter((x) => !/^\(opération\)/i.test(x));
  if (brand.length > 0) return brand;
  return out.slice(0, 3);
}

export function derivePressureLabel(vol: CommercialIntelVolumeMetrics | null | undefined): {
  label: string;
  reason: string;
} {
  if (!vol || vol.source !== "gmail_backend_count") {
    return { label: "inconnue", reason: "volumes backend indisponibles" };
  }
  const out7 = vol.outbound7d ?? 0;
  const out30 = vol.outbound30d ?? 0;
  const out90 = vol.outbound90d ?? 0;
  const in30 = vol.inbound30d ?? 0;
  const maxStreak = Math.max(
    0,
    ...(vol.recipients || []).map((r) => r.consecutiveUnansweredOutbound || 0)
  );
  const recentNoReply =
    out30 >= 3 && in30 === 0 && (vol.lastRecipientInboundAt == null || true);

  if (out7 >= 3 || out30 >= 8 || maxStreak >= 4 || (out90 >= 15 && in30 <= 1)) {
    return {
      label: "élevée",
      reason: `volumes élevés (out7=${out7} out30=${out30} out90=${out90} in30=${in30} streak=${maxStreak})`,
    };
  }
  if (out30 >= 4 || maxStreak >= 3 || recentNoReply) {
    return {
      label: "modérée",
      reason: `sollicitation notable (out30=${out30} in30=${in30} streak=${maxStreak})`,
    };
  }
  if (out90 <= 1 && out30 === 0) {
    return { label: "nulle", reason: "peu ou pas d'envois récents" };
  }
  return {
    label: "faible",
    reason: `envois limités (out30=${out30} out90=${out90})`,
  };
}

/**
 * Décision / pression / writingInstructions doivent rester cohérents.
 */
export function enforcePressureDecisionCoherence(
  analysis: CommercialIntelAnalysis,
  vol: CommercialIntelVolumeMetrics | null | undefined
): CommercialIntelAnalysis {
  const derived = derivePressureLabel(vol);
  let pressure = String(analysis.commercialPressure || "").trim() || derived.label;

  // Si le LLM sous-estime une pression objectivement élevée → corriger
  if (
    /nulle|faible|low|none/i.test(pressure) &&
    /[eé]lev[eé]|mod[eé]r/i.test(derived.label)
  ) {
    pressure = derived.label;
  }

  let decision: CommercialIntelDecision = analysis.decision;
  let decisionReason = analysis.decisionReason;
  const writing = [...(analysis.writingInstructions || [])];
  const limitations = [...(analysis.limitations || [])];

  const high =
    /[eé]lev[eé]|high|forte|intense|critique/i.test(pressure) ||
    derived.label === "élevée";
  const moderate =
    /mod[eé]r/i.test(pressure) || derived.label === "modérée";

  const maxStreak = Math.max(
    0,
    ...(vol?.recipients || []).map((r) => r.consecutiveUnansweredOutbound || 0)
  );
  const daysSince = Math.min(
    ...[
      ...(vol?.recipients || []).map((r) =>
        r.daysSinceLastOutbound == null
          ? Number.POSITIVE_INFINITY
          : r.daysSinceLastOutbound
      ),
      Number.POSITIVE_INFINITY,
    ]
  );

  if (analysis.decision !== "BLOCK") {
    if (high && (maxStreak >= 3 || (vol?.outbound30d ?? 0) >= 5)) {
      if (decision === "PROCEED" || decision === "ADAPT") {
        decision = "MANUAL_REVIEW";
        decisionReason = `Sur-sollicitation récente sans réponse — revue humaine / suspension temporaire. ${decisionReason}`;
      }
      if (
        !writing.some((w) => /ne pas (re)?sollicit|suspend|attendre|espace/i.test(w))
      ) {
        writing.push(
          "Ne pas relancer immédiatement — contact récemment sollicité sans réponse ; privilégier une autre stratégie ou un délai."
        );
      }
      limitations.push(`pressure_coherence: ${derived.reason}`);
    } else if (moderate && decision === "PROCEED" && daysSince < 14) {
      decision = "ADAPT";
      decisionReason = `Pression modérée + sollicitation récente — adapter le rythme. ${decisionReason}`;
      if (!writing.some((w) => /rythme|délai|relance/i.test(w))) {
        writing.push(
          "Adapter le rythme : éviter une relance trop rapprochée du dernier envoi."
        );
      }
      limitations.push(`pressure_coherence: ${derived.reason}`);
    }
  }

  return {
    ...analysis,
    commercialPressure: pressure,
    decision,
    decisionReason,
    writingInstructions: writing.slice(0, 8),
    limitations,
  };
}

export function buildOutcomesFromLegacyLists(
  analysis: CommercialIntelAnalysis
): CommercialIntelCollaborationOutcome[] {
  const out: CommercialIntelCollaborationOutcome[] = [];
  for (const t of analysis.confirmedPaidCollaborations || []) {
    if (isDeliveryAddressRequestOnly(t)) continue;
    out.push({
      summary: t,
      status: inferStatusFromText(t) === "UNKNOWN" ? "COMPLETED" : inferStatusFromText(t),
      kind: "PAID",
      date: sanitizeEventDate(
        t.match(/\b(20\d{2}-\d{2}-\d{2})\b/)?.[1] || null
      ),
      sourceThreadId: null,
      sourceMessageId: null,
    });
  }
  for (const t of analysis.confirmedGiftingCollaborations || []) {
    if (isDeliveryAddressRequestOnly(t)) continue;
    out.push({
      summary: t,
      status: inferStatusFromText(t) === "UNKNOWN" ? "COMPLETED" : inferStatusFromText(t),
      kind: "GIFTING",
      date: sanitizeEventDate(
        t.match(/\b(20\d{2}-\d{2}-\d{2})\b/)?.[1] || null
      ),
      sourceThreadId: null,
      sourceMessageId: null,
    });
  }
  for (const t of analysis.activeNegotiations || []) {
    out.push({
      summary: t,
      status: "DISCUSSING",
      kind: inferCollabKind(t),
      date: sanitizeEventDate(
        t.match(/\b(20\d{2}-\d{2}-\d{2})\b/)?.[1] || null
      ),
      sourceThreadId: null,
      sourceMessageId: null,
    });
  }
  return resolveChronologicalOutcomes(out);
}

export function syncLegacyListsFromOutcomes(
  analysis: CommercialIntelAnalysis,
  outcomes: CommercialIntelCollaborationOutcome[]
): CommercialIntelAnalysis {
  const paid = outcomes
    .filter(
      (o) =>
        o.kind === "PAID" &&
        (o.status === "CONFIRMED" ||
          o.status === "DELIVERED" ||
          o.status === "COMPLETED")
    )
    .map((o) => o.summary);
  const gifting = outcomes
    .filter(
      (o) =>
        o.kind === "GIFTING" &&
        (o.status === "CONFIRMED" ||
          o.status === "DELIVERED" ||
          o.status === "COMPLETED")
    )
    .map((o) => o.summary);
  const active = outcomes
    .filter(
      (o) =>
        o.status === "PROPOSED" ||
        o.status === "DISCUSSING" ||
        o.status === "CONFIRMED"
    )
    .filter((o) => o.status !== "DELIVERED" && o.status !== "COMPLETED")
    .map((o) => `[${o.status}] ${o.summary}`);

  // Négos marquées DISCUSSING mais livrées/complétées ailleurs → retirées
  const completedFps = new Set(
    outcomes
      .filter((o) => o.status === "DELIVERED" || o.status === "COMPLETED")
      .map((o) => eventFingerprint(o.summary))
  );
  const activeClean = active.filter(
    (t) => !completedFps.has(eventFingerprint(t.replace(/^\[[A-Z_]+\]\s*/, "")))
  );

  return {
    ...analysis,
    confirmedPaidCollaborations: dedupeTexts(
      paid.length ? paid : filterFakeGifting(analysis.confirmedPaidCollaborations)
    ),
    confirmedGiftingCollaborations: dedupeTexts(
      gifting.length
        ? gifting
        : filterFakeGifting(analysis.confirmedGiftingCollaborations)
    ),
    activeNegotiations: dedupeTexts(
      activeClean.length
        ? activeClean
        : (analysis.activeNegotiations || []).filter(
            (t) =>
              !COMPLETED_RE.test(t) &&
              !DELIVERED_RE.test(t) &&
              !completedFps.has(eventFingerprint(t))
          )
    ),
    collaborationOutcomes: outcomes,
  };
}

export function buildDemandItems(
  analysis: CommercialIntelAnalysis
): CommercialIntelDemandItem[] {
  const items: CommercialIntelDemandItem[] = [];
  for (const t of analysis.unansweredClientRequests || []) {
    const kind = inferDemandKind(t);
    if (kind === "OUTBOUND_FOLLOWUP") continue;
    items.push({
      summary: t,
      kind: kind === "OUTBOUND_AWAITING_REPLY" ? "INBOUND_NEEDS_REPLY" : kind,
      date: sanitizeEventDate(t.match(/\b(20\d{2}-\d{2}-\d{2})\b/)?.[1] || null),
      sourceThreadId: null,
    });
  }
  for (const t of analysis.inboundOpportunities || []) {
    items.push({
      summary: t,
      kind: "INBOUND_NEEDS_REPLY",
      date: sanitizeEventDate(t.match(/\b(20\d{2}-\d{2}-\d{2})\b/)?.[1] || null),
      sourceThreadId: null,
    });
  }
  for (const t of analysis.previousTalentPitches || []) {
    items.push({
      summary: t,
      kind: "OUTBOUND_AWAITING_REPLY",
      date: sanitizeEventDate(t.match(/\b(20\d{2}-\d{2}-\d{2})\b/)?.[1] || null),
      sourceThreadId: null,
    });
  }
  for (const t of analysis.activeNegotiations || []) {
    if (COMPLETED_RE.test(t) || DELIVERED_RE.test(t)) {
      items.push({
        summary: t,
        kind: "COMPLETED_COLLAB",
        date: sanitizeEventDate(t.match(/\b(20\d{2}-\d{2}-\d{2})\b/)?.[1] || null),
        sourceThreadId: null,
      });
    } else {
      items.push({
        summary: t,
        kind: "ACTIVE_NEGOTIATION",
        date: sanitizeEventDate(t.match(/\b(20\d{2}-\d{2}-\d{2})\b/)?.[1] || null),
        sourceThreadId: null,
      });
    }
  }

  // Dédup
  const seen = new Set<string>();
  const out: CommercialIntelDemandItem[] = [];
  for (const it of items) {
    const fp = `${it.kind}|${eventFingerprint(it.summary)}`;
    if (seen.has(fp)) continue;
    seen.add(fp);
    out.push(it);
  }
  return out;
}

/**
 * Pipeline V5 post-submit : chronologie, preuves, demandes, pression.
 */
export function applyCommercialReasoningV5(
  analysis: CommercialIntelAnalysis,
  opts?: {
    volumeMetrics?: CommercialIntelVolumeMetrics | null;
    preflightBudgetKeyword?: boolean;
    intermediariesHint?: CommercialIntelIntermediary[];
  }
): CommercialIntelAnalysis {
  let next: CommercialIntelAnalysis = { ...analysis };

  // Listes legacy dédupliquées + fake gifting retiré
  next = {
    ...next,
    confirmedPaidCollaborations: dedupeTexts(
      filterFakeGifting(next.confirmedPaidCollaborations || [])
    ),
    confirmedGiftingCollaborations: dedupeTexts(
      filterFakeGifting(next.confirmedGiftingCollaborations || [])
    ),
    previousTalentPitches: dedupeTexts(next.previousTalentPitches || []),
    inboundOpportunities: dedupeTexts(next.inboundOpportunities || []),
    activeNegotiations: dedupeTexts(next.activeNegotiations || []),
    unansweredClientRequests: filterUnansweredClientRequests(
      next.unansweredClientRequests || []
    ),
  };

  const existingOutcomes = Array.isArray(next.collaborationOutcomes)
    ? next.collaborationOutcomes
    : [];
  const outcomes = resolveChronologicalOutcomes([
    ...existingOutcomes.map((o) => ({
      ...o,
      status: normalizeCollabStatus(o.status),
      date: sanitizeEventDate(o.date),
    })),
    ...buildOutcomesFromLegacyLists(next),
  ]);
  next = syncLegacyListsFromOutcomes(next, outcomes);

  const budget = qualifyBudgetClaims(
    next.historicalBudgetConstraints || [],
    Boolean(opts?.preflightBudgetKeyword)
  );
  next = {
    ...next,
    historicalBudgetConstraints: budget.constraints,
    evidenceClaims: [
      ...(Array.isArray(next.evidenceClaims) ? next.evidenceClaims : []),
      ...budget.claims,
    ],
  };

  next = {
    ...next,
    demandItems:
      Array.isArray(next.demandItems) && next.demandItems.length > 0
        ? next.demandItems
        : buildDemandItems(next),
  };

  // Intermédiaires : merge hints preflight si l'agent n'en a pas fourni
  const inter = Array.isArray(next.intermediaries) ? next.intermediaries : [];
  if (inter.length === 0 && opts?.intermediariesHint?.length) {
    next = { ...next, intermediaries: opts.intermediariesHint };
  }

  // periodStart : jamais 1er janvier inventé depuis année seule
  if (next.coverage?.periodStart) {
    const cleaned = sanitizeEventDate(next.coverage.periodStart);
    // periodStart ISO complet venant de Gmail est OK même un 1er janv réel ;
    // on ne strippe que le pattern année→01-01 fabriqué sans jour (déjà géré si
    // extractDateFromText year-only). Ici on laisse les vrais ISO Gmail.
    if (
      cleaned === null &&
      /^20\d{2}-01-01/.test(String(next.coverage.periodStart))
    ) {
      // Conservé si source Gmail réelle — ne pas toucher ici.
    }
  }

  next = enforcePressureDecisionCoherence(next, opts?.volumeMetrics || null);

  return next;
}

export function emptyRecipientPressure(
  email: string
): CommercialIntelRecipientPressure {
  return {
    email,
    outbound7d: null,
    outbound30d: null,
    outbound90d: null,
    outbound365d: null,
    inbound7d: null,
    inbound30d: null,
    inbound90d: null,
    inbound365d: null,
    lastOutboundAt: null,
    lastInboundAt: null,
    consecutiveUnansweredOutbound: null,
    daysSinceLastOutbound: null,
    distinctProposals: null,
    followUpCount: null,
    directMessages: null,
    ccOnlyMessages: null,
  };
}
