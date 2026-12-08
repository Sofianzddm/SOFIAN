/**
 * Construction du Writing Context — préchargé, compressé, sans nouveau scan Gmail.
 * Conserve les faits stratégiques CI avec refs / date / scope / certitude.
 * Déduplication sémantique + statut d’opportunité + garde-fous d’éligibilité talent.
 */

import type { IndivSenderVoice } from "@/lib/indiv-sales-copy/sender-voice";
import type {
  RecipientWritingScope,
  SalesWritingContextBundle,
  SalesWritingLanguage,
  WritingEconomyGuard,
  WritingLibraryExample,
  WritingStrategicFact,
  StrategicFactKind,
  SalesWritingCertainty,
} from "./types";

export type WritingOpportunityStatus =
  | "confirmed"
  | "conditional"
  | "historical";

type CiAnalysisLike = {
  decision?: string;
  decisionReason?: string;
  relationshipStatus?: string;
  commercialPressure?: string;
  recommendedAngle?: string;
  writingInstructions?: string[];
  inboundOpportunities?: string[];
  activeNegotiations?: string[];
  unansweredClientRequests?: string[];
  historicalBudgetConstraints?: string[];
  confirmedPaidCollaborations?: string[];
  confirmedGiftingCollaborations?: string[];
  previousTalentPitches?: string[];
  optOutSignals?: string[];
  contacts?: Array<{
    name?: string | null;
    email?: string | null;
    role?: string | null;
    notes?: string | null;
  }>;
  evidenceClaims?: Array<{
    claim?: string;
    evidenceState?: string;
    sourceThreadIds?: string[];
    sourceMessageIds?: string[];
  }>;
  sourceThreadIds?: string[];
  sourceMessageIds?: string[];
  lastInboundAt?: string | null;
  lastOutboundAt?: string | null;
  limitations?: string[];
};

type CiSnapshotLike = {
  global?: CiAnalysisLike;
  context?: CiAnalysisLike;
  canDraft?: boolean;
  canSend?: boolean;
  blockingReasons?: string[];
  suspendProspecting?: boolean;
  suspendReason?: string | null;
  sendGates?: { blockingReasons?: string[] };
};

type MutableFact = WritingStrategicFact & {
  opportunityStatus: WritingOpportunityStatus;
  tokenSet: Set<string>;
  coreKey: string;
};

const STOP = new Set([
  "avec",
  "dans",
  "pour",
  "plus",
  "sans",
  "sous",
  "chez",
  "cette",
  "ces",
  "des",
  "les",
  "une",
  "un",
  "du",
  "de",
  "la",
  "le",
  "et",
  "ou",
  "sur",
  "par",
  "aux",
  "via",
  "thread",
  "message",
  "confirmé",
  "confirme",
  "vérifié",
]);

function asCertainty(s?: string | null): SalesWritingCertainty {
  const v = String(s || "").toLowerCase();
  if (v === "confirmed" || v === "proven" || v === "verified") return "confirmed";
  if (v === "probable" || v === "likely") return "probable";
  if (v === "hypothesis" || v === "unproven" || v === "weak") return "hypothesis";
  return "unknown";
}

/** Classification stricte — une année seule ≠ recommandation annuelle. */
export function classifyStrategicFactKind(text: string): StrategicFactKind {
  const t = text.toLowerCase();

  // Prêt / gifting mécanique (même si le sujet du fil cite 2027) ≠ reco annuelle
  if (
    /\bmécanique\s+pr[eê]t|pr[eê]t\s*\/\s*gifting [eé]voqu|pr[eê]t v[eé]hicule contre|pr[eê]t de (moto|scooter|v[eé]hicule)/i.test(
      t
    ) &&
    !/recommandation strat[eé]gique en construction|reco\s*20\d{2}\s+\w+\s+en cours/i.test(t)
  ) {
    return "other";
  }

  // Logistique / opérationnel / dotation — jamais annual_recommendation
  const operational =
    /\b(shipping|livraison|dotation|canettes?|frigos?|visa|billets?|adresse|données perso|mise en relation|logistique|envoi (de )?produits?|shipping details)\b/i.test(
      t
    );
  // Reco annuelle = formulation explicite — pas un simple « 2026 » / titre de fil
  const trueAnnual =
    /recommandation strat[eé]gique|reco\s*(annuelle|20\d{2})|perspectives?\s*20\d{2}\s*:|recommandation\s+en\s+cours|horizon\s*20\d{2}/i.test(
      t
    );

  if (operational && !trueAnnual) {
    if (/inbound|ont (écrit|demandé)|demande (d['’]|de )/i.test(t)) {
      return "inbound_request";
    }
    return "other";
  }
  if (trueAnnual) return "annual_recommendation";

  if (/brief|appel d['’]offre|campagne à venir|prochain brief/i.test(t)) {
    return "upcoming_brief";
  }
  if (/visio|rendez[- ]?vous|rdv accept|call accept/i.test(t)) {
    return "accepted_meeting";
  }
  if (/inbound|demande entrante|ils ont (demandé|écrit)/i.test(t)) {
    return "inbound_request";
  }
  if (/payant|rémunér|budget collab|cachet/i.test(t)) {
    return "paid_opportunity";
  }
  if (/opportunit[eé]|ouverture commerciale|fenêtre/i.test(t)) {
    return "commercial_opening";
  }
  return "other";
}

export function classifyOpportunityStatus(
  text: string,
  certainty: SalesWritingCertainty
): WritingOpportunityStatus {
  const t = text.toLowerCase();
  if (
    /\b(historique|passée|passé|ancien|observée|évoquée|mécanique observée|sans budget additionnel|prêt véhicule contre visibilité)\b/i.test(
      t
    ) &&
    /\b(prêt|gifting|mécanique|opération|fil|thread)\b/i.test(t)
  ) {
    return "historical";
  }
  if (
    /\b(possible|ouverture à|à clarifier|non confirmé|non vérifiable|si |conditionnel|fenêtre|jusqu['’]à|sous réserve|hypothèse)\b/i.test(
      t
    ) ||
    certainty === "hypothesis" ||
    certainty === "unknown"
  ) {
    return "conditional";
  }
  if (
    certainty === "confirmed" ||
    /\b(confirmé|validé|accepté|prouvé)\b/i.test(t)
  ) {
    return "confirmed";
  }
  return certainty === "probable" ? "conditional" : "historical";
}

function normalizeForDedupe(text: string): string {
  return text
    .toLowerCase()
    .replace(/\[vérifié[^\]]*\]/gi, " ")
    .replace(/\bthread\s+[a-z0-9]+/gi, " ")
    .replace(/\bmessageid\s+[a-z0-9]+/gi, " ")
    .replace(/\b20\d{2}-\d{2}-\d{2}\b/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Empreinte « cœur » sans noms propres / ids — pour fusionner les mêmes mécaniques répétées. */
function coreFingerprint(text: string): string {
  const n = normalizeForDedupe(text);
  // Patterns stables (évite le poids artificiel de N copies quasi identiques)
  if (/m[eé]canique\s+pr[eê]t|pr[eê]t\s*\/\s*gifting\s+[eé]voqu/.test(n)) {
    return "pattern:mecanique_pret_gifting";
  }
  if (/seb\s+red\s+bull\s+400|visa|billets?/.test(n) && /alessandra|ballabeni|red bull/.test(n)) {
    return "pattern:seb_redbull_400_ops";
  }
  if (/activation\s+cannes|dotation|canettes?|frigos?/.test(n) && /emma|cannes/.test(n)) {
    return "pattern:emma_cannes_dotation";
  }
  if (/shipping\s+details|adresse.*lola|envoi produits?\s+[aà]\s+lola/.test(n)) {
    return "pattern:emma_lola_shipping";
  }
  if (/perspectives?\s*2027|recommandation strat[eé]gique|reco\s*2027/.test(n)) {
    return "pattern:annual_reco_horizon";
  }
  return n
    .replace(
      /\b(clarisse|verger|louise|lesur|camille|gras|cinssia|ines|lettinger|ambre|emma|kayser|arthur|garcia|ykone|glow\s*up|tiphaine|landier|alessandra|ballabeni)\b/g,
      " "
    )
    .replace(/\b[a-f0-9]{8,}\b/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
}

function tokenSet(text: string): Set<string> {
  const parts = normalizeForDedupe(text)
    .split(/\s+/)
    .filter((w) => w.length >= 4 && !STOP.has(w) && !/^\d+$/.test(w));
  return new Set(parts);
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter += 1;
  const union = a.size + b.size - inter;
  return union === 0 ? 0 : inter / union;
}

function statusPrefix(status: WritingOpportunityStatus): string {
  if (status === "confirmed") return "[confirmé]";
  if (status === "conditional") return "[conditionnel]";
  return "[historique]";
}

function stripStatusPrefix(summary: string): string {
  return summary.replace(/^\[(confirmé|conditionnel|historique)\]\s*/i, "").trim();
}

function mergeSourceRefs(a: string[], b: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const r of [...a, ...b]) {
    const k = String(r || "").trim();
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(k);
    if (out.length >= 8) break;
  }
  return out;
}

function certaintyRank(c: SalesWritingCertainty): number {
  if (c === "confirmed") return 3;
  if (c === "probable") return 2;
  if (c === "hypothesis") return 1;
  return 0;
}

function statusRank(s: WritingOpportunityStatus): number {
  if (s === "confirmed") return 3;
  if (s === "conditional") return 2;
  return 1;
}

/**
 * Extrait et déduplique les opportunités stratégiques depuis le snapshot CI.
 * Conserve les sourceRefs en fusionnant les doublons sémantiques.
 */
export function extractStrategicFactsFromCi(
  snap: CiSnapshotLike | null | undefined
): WritingStrategicFact[] {
  if (!snap) return [];
  const ctx = snap.context || {};
  const global = snap.global || {};
  const facts: MutableFact[] = [];

  const push = (
    summary: string,
    opts?: {
      kind?: StrategicFactKind;
      certainty?: SalesWritingCertainty;
      date?: string | null;
      scope?: string | null;
      sourceRefs?: string[];
      opportunityStatus?: WritingOpportunityStatus;
    }
  ) => {
    const raw = String(summary || "").trim();
    if (!raw || raw.length < 8) return;
    const certainty = opts?.certainty || "probable";
    const kind = opts?.kind || classifyStrategicFactKind(raw);
    const opportunityStatus =
      opts?.opportunityStatus || classifyOpportunityStatus(raw, certainty);
    const bare = stripStatusPrefix(raw);
    const tokens = tokenSet(bare);
    const coreKey = coreFingerprint(bare);

    // Dédup sémantique : même cœur OU Jaccard tokens ≥ 0.62 → fusion sources
    for (const existing of facts) {
      const sim = jaccard(tokens, existing.tokenSet);
      const sameKind = existing.kind === kind;
      const sameCore =
        Boolean(coreKey) &&
        coreKey.length >= 24 &&
        existing.coreKey === coreKey;
      if (sameKind && (sameCore || sim >= 0.62)) {
        existing.sourceRefs = mergeSourceRefs(
          existing.sourceRefs,
          opts?.sourceRefs || []
        );
        if (bare.length > stripStatusPrefix(existing.summary).length + 20) {
          existing.summary = `${statusPrefix(opportunityStatus)} ${bare}`.slice(
            0,
            420
          );
          existing.tokenSet = tokens;
        }
        if (certaintyRank(certainty) > certaintyRank(existing.certainty)) {
          existing.certainty = certainty;
        }
        if (statusRank(opportunityStatus) > statusRank(existing.opportunityStatus)) {
          existing.opportunityStatus = opportunityStatus;
          existing.summary = `${statusPrefix(existing.opportunityStatus)} ${stripStatusPrefix(existing.summary)}`.slice(
            0,
            420
          );
        }
        if (opts?.date && !existing.date) existing.date = opts.date;
        return;
      }
    }

    // Exact key fallback (préfixe 140)
    const exactKey = normalizeForDedupe(bare).slice(0, 140);
    if (
      facts.some((f) => normalizeForDedupe(stripStatusPrefix(f.summary)).slice(0, 140) === exactKey)
    ) {
      const hit = facts.find(
        (f) =>
          normalizeForDedupe(stripStatusPrefix(f.summary)).slice(0, 140) ===
          exactKey
      )!;
      hit.sourceRefs = mergeSourceRefs(hit.sourceRefs, opts?.sourceRefs || []);
      return;
    }

    facts.push({
      kind,
      summary: `${statusPrefix(opportunityStatus)} ${bare}`.slice(0, 420),
      date: opts?.date ?? null,
      scope: opts?.scope ?? "brand",
      certainty,
      sourceRefs: opts?.sourceRefs || [],
      opportunityStatus,
      tokenSet: tokens,
      coreKey,
    });
  };

  for (const list of [
    ctx.inboundOpportunities,
    global.inboundOpportunities,
    ctx.activeNegotiations,
    global.activeNegotiations,
    ctx.unansweredClientRequests,
    global.unansweredClientRequests,
    ctx.confirmedPaidCollaborations,
    global.confirmedPaidCollaborations,
  ]) {
    for (const item of list || []) {
      push(item, {
        certainty: "confirmed",
        sourceRefs: [
          ...((ctx.sourceThreadIds || global.sourceThreadIds || []).slice(0, 3)),
        ],
        date: ctx.lastInboundAt || global.lastInboundAt || null,
      });
    }
  }

  for (const claim of [
    ...(ctx.evidenceClaims || []),
    ...(global.evidenceClaims || []),
  ]) {
    const c = String(claim.claim || "").trim();
    if (!c) continue;
    if (
      !/opportun|brief|recommand|visio|rendez|inbound|payant|ouverture|demande|prêt|gifting|dotation|shipping|livraison|perspectives?/i.test(
        c
      )
    ) {
      continue;
    }
    push(c, {
      certainty: asCertainty(claim.evidenceState),
      sourceRefs: [
        ...(claim.sourceThreadIds || []).slice(0, 3),
        ...(claim.sourceMessageIds || []).slice(0, 2),
      ],
    });
  }

  const angle = String(ctx.recommendedAngle || global.recommendedAngle || "").trim();
  if (angle) {
    push(`Piste CI (non impérative) : ${angle}`, {
      kind: "commercial_opening",
      certainty: "probable",
      opportunityStatus: "conditional",
      scope: "writing",
    });
  }

  // Historique gifting/paid = historique, pas une ouverture à généraliser
  for (const g of [
    ...(ctx.confirmedGiftingCollaborations || []),
    ...(global.confirmedGiftingCollaborations || []),
  ].slice(0, 4)) {
    push(`Historique gifting/prêt (opération spécifique, ne pas généraliser) : ${g}`, {
      kind: "other",
      certainty: "confirmed",
      opportunityStatus: "historical",
      scope: "historical_operation",
    });
  }

  return facts
    .slice(0, 18)
    .map(({ tokenSet: _t, opportunityStatus: _s, coreKey: _c, ...rest }) => rest);
}

/** Exigences d’éligibilité détectables dans les faits / pistes. */
export function detectEligibilityRequirements(text: string): string[] {
  const t = text.toLowerCase();
  const reqs: string[] = [];
  if (/permis\s*(moto\s*)?(a\/a2|a2|a\b)|a\/a2/i.test(t)) {
    reqs.push("permis_moto_A_A2");
  }
  if (/permis\s*b\b|permis de conduire/i.test(t) && !/permis\s*(moto|a\/a2|a2)/i.test(t)) {
    reqs.push("permis_B");
  }
  return reqs;
}

export function talentMeetsRequirement(
  talentBlock: string,
  requirement: string
): boolean {
  const t = String(talentBlock || "").toLowerCase();
  if (!t.trim()) return false;
  if (requirement === "permis_moto_A_A2") {
    return /permis\s*(moto\s*)?(a\/a2|a2|a\b)|titulaire.{0,24}(a\/a2|a2)|a\/a2.{0,20}(oui|valid|ok|confirm)/i.test(
      t
    );
  }
  if (requirement === "permis_B") {
    return /permis\s*b\b|permis de conduire.{0,20}(oui|valid|ok|confirm)/i.test(t);
  }
  return false;
}

/**
 * Annote faits + piste d’angle : ne jamais présenter le talent comme éligible
 * si une condition indispensable n’est pas vérifiée dans le talentBlock.
 */
export function applyTalentEligibilityGuards(args: {
  strategicFacts: WritingStrategicFact[];
  selectedAngleBrief: string;
  talentBlock: string;
  talentName: string;
}): {
  strategicFacts: WritingStrategicFact[];
  selectedAngleBrief: string;
  eligibilityNotes: string[];
} {
  const talentBlock = String(args.talentBlock || "");
  const notes: string[] = [];
  const allText = [
    args.selectedAngleBrief,
    ...args.strategicFacts.map((f) => f.summary),
  ].join("\n");
  const reqs = detectEligibilityRequirements(allText);
  const unmet = reqs.filter((r) => !talentMeetsRequirement(talentBlock, r));

  if (unmet.includes("permis_moto_A_A2")) {
    notes.push(
      `ÉLIGIBILITÉ NON VÉRIFIÉE — ${args.talentName || "le talent"} : permis moto A/A2 absent du contexte talent. Ne pas le présenter comme éligible à une opportunité exigeant ce permis.`
    );
  }
  if (unmet.includes("permis_B")) {
    notes.push(
      `ÉLIGIBILITÉ NON VÉRIFIÉE — ${args.talentName || "le talent"} : permis B absent du contexte talent. Ne pas le présenter comme éligible à une opportunité exigeant ce permis.`
    );
  }

  const talentRe = args.talentName
    ? new RegExp(escapeRe(args.talentName.split(/\s+/)[0] || ""), "i")
    : null;
  const strategicFacts = args.strategicFacts.map((f) => {
    const needed = detectEligibilityRequirements(f.summary);
    const missing = needed.filter((r) => unmet.includes(r));
    if (!missing.length) return f;
    // N’annoter que les faits qui concernent CE talent / une piste le visant —
    // pas le simple besoin marque (« recherche de profils avec permis… »).
    const aboutTalent =
      /piste ci|pour (ce )?talent|proposer|éligib|pitch/i.test(f.summary) ||
      (talentRe ? talentRe.test(f.summary) : false);
    if (!aboutTalent) return f;
    const bare = stripStatusPrefix(f.summary);
    return {
      ...f,
      certainty: "hypothesis" as const,
      scope: f.scope || "conditional_eligibility",
      summary: `[conditionnel] ${bare} — éligibilité talent NON VÉRIFIÉE (${missing.join(", ")})`.slice(
        0,
        420
      ),
    };
  });

  let selectedAngleBrief = String(args.selectedAngleBrief || "");
  if (notes.length) {
    selectedAngleBrief = [
      selectedAngleBrief.trim(),
      notes.join(" "),
    ]
      .filter(Boolean)
      .join("\n")
      .slice(0, 1600);
  }

  return { strategicFacts, selectedAngleBrief, eligibilityNotes: notes };
}

function buildEconomyGuard(snap: CiSnapshotLike | null | undefined): WritingEconomyGuard {
  const ctx = snap?.context || {};
  const global = snap?.global || {};
  const budgetNotes = [
    ...(ctx.historicalBudgetConstraints || []),
    ...(global.historicalBudgetConstraints || []),
  ]
    .map((x) => String(x).trim())
    .filter(Boolean)
    .slice(0, 4);
  return {
    preferPaidOpportunities: true,
    banAutoFreeGifting: true,
    budgetConstraintScopeNote: budgetNotes.length
      ? `Contraintes / conditions ÉCONOMIQUES HISTORIQUES d’opérations SPÉCIFIQUES (ne JAMAIS généraliser à toute la marque) : ${budgetNotes.join(" · ")}`
      : "Aucune contrainte budgétaire historique à généraliser à la marque.",
    ambreDelegationNote:
      "Les prêts produits et giftings sont gérés par Ambre — ne pas promettre un gifting / prêt dans ce mail BD sans délégation explicite. Une mécanique historique (ex. prêt contre visibilité) reste liée à CETTE opération, pas à toute la marque.",
  };
}

function compressCiSummary(
  snap: CiSnapshotLike | null | undefined,
  joeyCold: boolean
): string {
  if (joeyCold || !snap) {
    return joeyCold
      ? "JOEY COLD — aucun historique Gmail. Relation = first contact. Pitch talent + angle marque public uniquement."
      : "(pas de snapshot CI)";
  }
  const ctx = snap.context || {};
  const global = snap.global || {};
  const lines: string[] = [];
  lines.push(
    `decision=${ctx.decision || global.decision || "?"} | pressure=${ctx.commercialPressure || global.commercialPressure || "?"} | relation=${ctx.relationshipStatus || global.relationshipStatus || "?"}`
  );
  if (ctx.decisionReason || global.decisionReason) {
    lines.push(`reason: ${ctx.decisionReason || global.decisionReason}`);
  }
  const instr = [
    ...(ctx.writingInstructions || []),
    ...(global.writingInstructions || []),
  ].slice(0, 8);
  if (instr.length) lines.push(`writingInstructions: ${instr.join(" | ")}`);
  const gifts = [
    ...(ctx.confirmedGiftingCollaborations || []),
    ...(global.confirmedGiftingCollaborations || []),
  ].slice(0, 4);
  if (gifts.length) {
    lines.push(
      `giftingHistory (opérations spécifiques — ne pas auto-proposer ni généraliser): ${gifts.join(" · ")}`
    );
  }
  const paid = [
    ...(ctx.confirmedPaidCollaborations || []),
    ...(global.confirmedPaidCollaborations || []),
  ].slice(0, 4);
  if (paid.length) lines.push(`paidHistory: ${paid.join(" · ")}`);
  const pitches = [
    ...(ctx.previousTalentPitches || []),
    ...(global.previousTalentPitches || []),
  ].slice(0, 5);
  if (pitches.length) lines.push(`previousPitches: ${pitches.join(" · ")}`);
  const opt = [...(ctx.optOutSignals || []), ...(global.optOutSignals || [])];
  if (opt.length) lines.push(`optOut: ${opt.join(" · ")}`);
  if (snap.suspendProspecting) {
    lines.push(`SUSPEND: ${snap.suspendReason || "suspendProspecting"}`);
  }
  const block = [
    ...(snap.blockingReasons || []),
    ...(snap.sendGates?.blockingReasons || []),
  ];
  if (block.length) lines.push(`blocking: ${block.join(" · ")}`);
  const lim = [...(ctx.limitations || []), ...(global.limitations || [])].slice(0, 5);
  if (lim.length) lines.push(`limitations: ${lim.join(" · ")}`);
  return lines.join("\n").slice(0, 4500);
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function buildRecipientScopes(args: {
  recipients: Array<{
    email: string;
    name?: string | null;
    messageCount?: number;
    status?: string | null;
    useTutoiement?: boolean;
  }>;
  snap?: CiSnapshotLike | null;
  joeyCold: boolean;
  multiSolicitGuards?: string[];
}): RecipientWritingScope[] {
  const contacts = [
    ...(args.snap?.context?.contacts || []),
    ...(args.snap?.global?.contacts || []),
  ];
  const byEmail = new Map(
    contacts
      .map((c) => [String(c.email || "").trim().toLowerCase(), c] as const)
      .filter(([e]) => e.includes("@"))
  );

  return args.recipients
    .map((r) => {
      const email = String(r.email || "").trim().toLowerCase();
      if (!email.includes("@")) return null;
      const match = byEmail.get(email);
      let familiarity: RecipientWritingScope["familiarity"] = "cold";
      if (args.joeyCold) {
        familiarity = "cold";
      } else if (/client|ongoing|en cours/i.test(String(r.status || ""))) {
        familiarity = "client";
      } else if ((r.messageCount || 0) >= 3) {
        familiarity = "ongoing";
      } else if ((r.messageCount || 0) >= 1 || match) {
        familiarity = "warm";
      }
      // Preuve de tutoiement inbound = relation au moins warm (sauf Joey)
      if (!args.joeyCold && r.useTutoiement && familiarity === "cold") {
        familiarity = "warm";
      }
      const relationParts: string[] = [];
      if (match?.role) relationParts.push(`rôle: ${match.role}`);
      if (match?.notes) relationParts.push(String(match.notes).slice(0, 200));
      if (!relationParts.length) {
        relationParts.push(
          args.joeyCold
            ? "aucun historique avec ce destinataire (Joey cold)"
            : "pas d’échange direct confirmé avec CE destinataire — ne pas emprunter la familiarité d’un autre contact marque"
        );
      }
      return {
        email,
        name: r.name || match?.name || null,
        relationshipSummary: relationParts.join(" · "),
        familiarity,
        useTutoiement: Boolean(r.useTutoiement) && familiarity !== "cold",
        multiSolicitGuard: args.multiSolicitGuards || [],
      } satisfies RecipientWritingScope;
    })
    .filter(Boolean) as RecipientWritingScope[];
}

export function buildSalesWritingContext(args: {
  language: SalesWritingLanguage;
  brandName: string;
  talentName: string;
  talentInstagramHtml?: string | null;
  mediaKitUrl?: string | null;
  senderVoice: IndivSenderVoice;
  senderFirstName: string;
  historyTier: string;
  recipients: Array<{
    email: string;
    name?: string | null;
    messageCount?: number;
    status?: string | null;
    useTutoiement?: boolean;
  }>;
  commercialIntelSnap?: CiSnapshotLike | null;
  brandContextBlock?: string;
  talentBlock?: string;
  selectedAngleBrief?: string;
  antiRepetitionBlock?: string;
  libraryExamples?: WritingLibraryExample[];
  joeyCold: boolean;
  multiSolicitGuards?: string[];
  factualReferenceBlock?: string | null;
}): SalesWritingContextBundle {
  const snap = args.joeyCold ? null : args.commercialIntelSnap || null;
  const talentBlock = String(args.talentBlock || "").slice(0, 2000);
  const rawFacts = args.joeyCold ? [] : extractStrategicFactsFromCi(snap);
  const guarded = applyTalentEligibilityGuards({
    strategicFacts: rawFacts,
    selectedAngleBrief: String(args.selectedAngleBrief || ""),
    talentBlock,
    talentName: args.talentName,
  });
  const eligibilityBlock = guarded.eligibilityNotes.length
    ? guarded.eligibilityNotes.join("\n")
    : "";

  return {
    language: args.language,
    brandName: args.brandName,
    talentName: args.talentName,
    talentInstagramHtml: args.talentInstagramHtml || null,
    mediaKitUrl: args.mediaKitUrl || null,
    senderVoice: args.senderVoice,
    senderFirstName: args.senderFirstName,
    historyTier: args.joeyCold ? "cold" : args.historyTier,
    recipients: buildRecipientScopes({
      recipients: args.recipients,
      snap,
      joeyCold: args.joeyCold,
      multiSolicitGuards: args.multiSolicitGuards,
    }),
    strategicFacts: guarded.strategicFacts,
    economy: buildEconomyGuard(snap),
    commercialIntelSummary: compressCiSummary(snap, args.joeyCold),
    brandContextBlock: String(args.brandContextBlock || "").slice(0, 2500),
    talentBlock,
    selectedAngleBrief: guarded.selectedAngleBrief.slice(0, 1600),
    antiRepetitionBlock: [String(args.antiRepetitionBlock || "").trim(), eligibilityBlock]
      .filter(Boolean)
      .join("\n")
      .slice(0, 1200),
    libraryExamples: (args.libraryExamples || []).slice(0, 5),
    joeyCold: args.joeyCold,
    gmailForbidden: args.joeyCold,
    factualReferenceBlock:
      String(args.factualReferenceBlock || "").trim() || null,
  };
}
