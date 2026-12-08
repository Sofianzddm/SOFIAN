/**
 * Variante expérimentale COMPACT_CONTEXT.
 * - Conserve le CI intégral en base / UI (non modifié ici).
 * - Brief rédacteur : sections essentielles TOUJOURS complètes.
 * - Secondaires réduits par sélection, jamais par slice global.
 * - Joey : zéro CI / zéro Gmail.
 */

import type { IndivSenderVoice } from "@/lib/indiv-sales-copy/sender-voice";
import {
  applyTalentEligibilityGuards,
  buildRecipientScopes,
  detectEligibilityRequirements,
  extractStrategicFactsFromCi,
  talentMeetsRequirement,
} from "./context";
import { resolveRecipientTutoiement } from "./recipient-drafts";
import type {
  RecipientWritingScope,
  SalesWritingContextBundle,
  SalesWritingLanguage,
  WritingStrategicFact,
} from "./types";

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
    proximity?: string | null;
  }>;
  evidenceClaims?: Array<{
    claim?: string;
    note?: string | null;
    state?: string;
    evidenceState?: string;
    sourceThreadIds?: string[];
    sourceMessageIds?: string[];
    topic?: string;
  }>;
  sourceThreadIds?: string[];
  sourceMessageIds?: string[];
  lastInboundAt?: string | null;
  lastOutboundAt?: string | null;
  limitations?: string[];
  preferredContact?: {
    name?: string | null;
    email?: string | null;
    role?: string | null;
    notes?: string | null;
  } | null;
};

type CiSnapshotLike = {
  global?: CiAnalysisLike;
  context?: CiAnalysisLike;
  canDraft?: boolean;
  canSend?: boolean;
  blockingReasons?: string[];
  suspendProspecting?: boolean;
  suspendReason?: string | null;
  sendGates?: {
    canDraft?: boolean;
    canSend?: boolean;
    blockingReasons?: string[];
    decision?: string;
  };
};

export type CompactOpportunityBucket =
  | "accessible"
  | "conditional"
  | "historical_relation"
  | "other_talent"
  | "uncertain";

export type CompactOpportunity = {
  summary: string;
  status: "confirmed" | "conditional" | "historical";
  certainty: string;
  kind: string;
  date?: string | null;
  sourceRefs: string[];
  bucket: CompactOpportunityBucket;
  /** true seulement si bucket === accessible (rétrocompat). */
  relevantToProposedTalent: boolean;
};

export type CompactCommercialBrief = {
  sender: {
    firstName: string;
    voice: IndivSenderVoice;
  };
  recipients: Array<{
    email: string;
    name?: string | null;
    familiarity: RecipientWritingScope["familiarity"];
    useTutoiement: boolean;
    relationshipSummary: string;
    presentationRule: "cold_intro_required" | "skip_agency_intro";
  }>;
  opportunities: CompactOpportunity[];
  eligibilityNotes: string[];
  uncertainties: string[];
  constraints: string[];
  hypotheses: string[];
  /** Sélection courte utile au rédacteur — pas le dump CI. */
  writerHints: string[];
  /** Talent Research observé (personnalité, contenus, perfs) — pas les niches CRM. */
  talentEditorial: string;
  /** CRM : stats structurées + catégories déclaratives (≠ faits éditoriaux observés). */
  crmTalentBlock: string;
  /** Brand Research : faits / actus / campagnes / produits / positionnement marque. */
  brandRelevant: string;
  commercialObjective: string;
  verifiedLinks: {
    talentInstagramHtml?: string | null;
    mediaKitUrl?: string | null;
  };
  economyNotes: string[];
  /**
   * Échanges other_talent / historiques pertinents pour CE destinataire.
   * Contexte relationnel exploitable — jamais une opportunité accessible
   * ni une offre (gifting/collab) applicable au talent proposé.
   */
  relationalContextNotes: string[];
  joeyCold: boolean;
  /** Texte unique injecté dans le prompt (pas de blocs dupliqués). */
  renderedBrief: string;
};

/** @deprecated alias — préférer writerHints */
export type CompactCommercialBriefLegacyRecos = {
  recommendationsNonImperative?: string[];
};

function normalizeEmail(e: string | null | undefined): string {
  return String(e || "")
    .trim()
    .toLowerCase();
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function statusOfFact(
  summary: string
): "confirmed" | "conditional" | "historical" {
  if (/^\[confirmé\]/i.test(summary)) return "confirmed";
  if (/^\[conditionnel\]/i.test(summary)) return "conditional";
  if (/^\[historique\]/i.test(summary)) return "historical";
  return "conditional";
}

function talentNameParts(proposedTalent: string): {
  full: string;
  first: string;
  last: string;
  tokens: string[];
} {
  const full = String(proposedTalent || "").trim();
  const tokens = full.split(/\s+/).filter(Boolean);
  return {
    full,
    first: tokens[0] || "",
    last: tokens.length > 1 ? tokens[tokens.length - 1] : "",
    tokens,
  };
}

function textMentionsProposedTalent(text: string, talent: string): boolean {
  const t = String(text || "");
  const { full, first, last } = talentNameParts(talent);
  if (!full) return false;
  if (new RegExp(`\\b${escapeRe(full)}\\b`, "i").test(t)) return true;
  if (
    first &&
    last &&
    new RegExp(`\\b${escapeRe(first)}\\b`, "i").test(t) &&
    new RegExp(`\\b${escapeRe(last)}\\b`, "i").test(t)
  ) {
    return true;
  }
  return false;
}

/** Token nom de personne (Title Case ou ALL CAPS). */
const PERSON_TOKEN = "([A-ZÀ-Ÿ][A-Za-zÀ-ÿa-zà-ÿ'’-]{1,})";

/**
 * Détecte un autre talent / sujet d’opération nommé (prénom+contexte collab)
 * sans hardcoder une marque. Gère aussi LAURA CAPETA (ALL CAPS).
 */
function extractOtherTalentSubjects(
  text: string,
  proposedTalent: string
): string[] {
  const t = String(text || "");
  const { first, last, full } = talentNameParts(proposedTalent);
  const found = new Set<string>();

  // Patterns opérationnels : « X x MARQUE », « pour X », « à X », « X + compagnon »
  const patterns = [
    new RegExp(
      `\\b${PERSON_TOKEN}(?:\\s+${PERSON_TOKEN})?\\s*[x×]\\s+[A-ZÀ-Ÿ]`,
      "g"
    ),
    new RegExp(
      `\\b(?:pour|à)\\s+${PERSON_TOKEN}(?:\\s+${PERSON_TOKEN})?\\b`,
      "gi"
    ),
    new RegExp(
      `\\b${PERSON_TOKEN}\\s*\\+\\s*(?:compagnon|copain|copine|partenaire)\\b`,
      "gi"
    ),
    new RegExp(
      `\\b(?:confirmation|validation|profil|gifting(?:\\s+pour)?)\\s+${PERSON_TOKEN}(?:\\s*(?:et|&|\\+)\\s*${PERSON_TOKEN})?\\b`,
      "gi"
    ),
    new RegExp(
      `\\b${PERSON_TOKEN}(?:\\s+${PERSON_TOKEN})?\\s+(?:Red\\s*Bull|BMW|Motorrad|Hyrox)\\b`,
      "gi"
    ),
  ];

  for (const re of patterns) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(t))) {
      const a = String(m[1] || "").trim();
      const b = String(m[2] || "").trim();
      const cand = b ? `${a} ${b}` : a;
      if (!cand) continue;
      const low = cand.toLowerCase();
      // Exclure le talent proposé et mots non-personnes
      if (full && low === full.toLowerCase()) continue;
      if (first && !b && low === first.toLowerCase()) continue;
      if (last && !b && low === last.toLowerCase()) continue;
      if (
        /^(ykone|bmw|mini|red|bull|glow|up|france|cannes|villa|hyrox|motorrad|prêt|gifting|brief|reco|visio|janvier|février|décembre|certains|profils)$/i.test(
          a
        )
      ) {
        continue;
      }
      found.add(cand);
    }
  }
  return [...found];
}

function isPaidRefusalFact(summary: string): boolean {
  return /fermeture paid|all good on paid|unable to support with a paid|refus(?:e|é|ée)?\s+(?:explicite\s+)?(?:du\s+)?paid|pas de paid|no paid partnership|paid partnerships?\s*(?:refus|ferm|not|closed)|collaborations?\s+rémunér/i.test(
    summary
  );
}

/**
 * Classifie une opportunité pour le talent proposé.
 * Incertain → jamais « accessible ».
 * Prérequis non vérifié → jamais « accessible » (conditionnel).
 * Autre talent nommé → always other_talent (même si statut conditionnel).
 * Refus paid → jamais « accessible ».
 */
export function classifyOpportunityForTalent(args: {
  summary: string;
  status: "confirmed" | "conditional" | "historical";
  kind: string;
  proposedTalent: string;
  /** Prérequis détectés dans le fait mais non vérifiés dans le talentBlock. */
  unmetEligibilityRequirements?: string[];
}): CompactOpportunityBucket {
  const summary = String(args.summary || "");
  const mentionsTalent = textMentionsProposedTalent(summary, args.proposedTalent);
  const others = extractOtherTalentSubjects(summary, args.proposedTalent);
  const unmet = args.unmetEligibilityRequirements || [];

  // 1) Autre talent nommé → toujours other_talent (même si status=conditional)
  if (others.length > 0 && !mentionsTalent) {
    return "other_talent";
  }

  // 2) Refus collab rémunérée → jamais « accessible »
  if (isPaidRefusalFact(summary) && !mentionsTalent) {
    if (args.status === "historical") return "historical_relation";
    // Ouverture gifting générique (« certains profils ») sans talent nommé = conditionnel
    if (
      /ouverture gifting|gifting pour certains|happy to gift|propose(?:r)?\s+du gifting/i.test(
        summary
      )
    ) {
      return "conditional";
    }
    return "historical_relation";
  }

  // 3) Prérequis non vérifié dans le fait → conditionnel (jamais accessible)
  if (unmet.length > 0) {
    return "conditional";
  }

  // Historique d’opération (gifting/prêt passé) → compréhension relation, pas pitch
  if (args.status === "historical") {
    if (mentionsTalent) return "historical_relation";
    if (others.length > 0) return "other_talent";
    if (
      /historique|mécanique|gifting|prêt|dotation|observée|passée/i.test(summary)
    ) {
      return "historical_relation";
    }
    return "uncertain";
  }

  // Talent explicitement cité → accessible ou conditionnel selon statut
  if (mentionsTalent) {
    return args.status === "conditional" ? "conditional" : "accessible";
  }

  // Ouverture marque / recherche de profils / reco / visio sans autre talent nommé
  if (
    others.length === 0 &&
    (/recherche de profils|recommandation|reco\s*20|visio|rendez|fenêtre|brief|ouverture|piste ci/i.test(
      summary
    ) ||
      args.kind === "commercial_opening" ||
      args.kind === "annual_recommendation" ||
      args.kind === "upcoming_brief" ||
      args.kind === "accepted_meeting")
  ) {
    // « ouverture gifting pour certains profils » sans le talent ≠ accessible
    if (/gifting pour certains|certains profils/i.test(summary)) {
      return "conditional";
    }
    return args.status === "confirmed" ? "accessible" : "conditional";
  }

  if (others.length > 0) return "other_talent";

  return "uncertain";
}

function pickUncertainties(snap: CiSnapshotLike | null): string[] {
  if (!snap) return [];
  const ctx = snap.context || {};
  const global = snap.global || {};
  // Sélection : max 4 limitations les plus actionnables (pas dump)
  return [...(ctx.limitations || []), ...(global.limitations || [])]
    .map((x) => String(x).trim())
    .filter(Boolean)
    .filter(
      (x) =>
        /non (confirm|prouv|vérif)|impossib|analyse partielle|pas de preuve|entity resolution|ownership/i.test(
          x
        )
    )
    .slice(0, 4);
}

function pickConstraints(snap: CiSnapshotLike | null): string[] {
  if (!snap) return [];
  const out: string[] = [];
  if (snap.suspendProspecting) {
    out.push(`SUSPEND: ${snap.suspendReason || "suspendProspecting"}`);
  }
  for (const b of [
    ...(snap.blockingReasons || []),
    ...(snap.sendGates?.blockingReasons || []),
  ]) {
    const s = String(b).trim();
    if (s) out.push(s);
  }
  const ctx = snap.context || {};
  const global = snap.global || {};
  for (const o of [...(ctx.optOutSignals || []), ...(global.optOutSignals || [])]) {
    const s = String(o).trim();
    if (s) out.push(`OPT-OUT: ${s}`);
  }

  // Distinction rédactionnelle — ne modifie AUCUN gate d’envoi.
  const decision = String(
    snap.sendGates?.decision || ctx.decision || global.decision || ""
  )
    .trim()
    .toUpperCase();
  const canDraft =
    snap.canDraft ??
    snap.sendGates?.canDraft ??
    (ctx as { canDraft?: boolean }).canDraft ??
    (global as { canDraft?: boolean }).canDraft;
  const canSend =
    snap.canSend ??
    snap.sendGates?.canSend ??
    (ctx as { canSend?: boolean }).canSend ??
    (global as { canSend?: boolean }).canSend;
  if (canDraft === true && canSend === false) {
    out.push(
      "RÉDACTION ≠ ENVOI : canDraft=true (brouillon autorisé) · canSend=false (envoi interdit par les gates backend). MANUAL_REVIEW / cooldown / pression ≠ décision d’écriture BLOCKED. BLOCKED rédactionnel uniquement si opt-out ou interdiction commerciale explicite."
    );
  } else if (decision === "MANUAL_REVIEW") {
    out.push(
      "MANUAL_REVIEW : prudence rédactionnelle et validation humaine avant envoi — ce n’est PAS un BLOCKED d’écriture. La rédaction reste possible si canDraft=true ; l’envoi reste régi par canSend / gates backend."
    );
  }

  return out.slice(0, 8);
}

const GLOWUP_NAME_RE =
  /\b(Ambre|Leyna|Joey|Manon|Sofian)\b/i;

/**
 * Contexte relationnel issu des ops other_talent liées au destinataire.
 * N’invente aucun interlocuteur / date / fait absent des sources.
 * N’ouvre aucune éligibilité commerciale pour le talent proposé.
 */
function buildRelationalContextNotes(args: {
  opportunities: CompactOpportunity[];
  recipients: Array<{ email: string; name?: string | null }>;
  proposedTalent: string;
}): string[] {
  const recipientTokens = args.recipients.flatMap((r) => {
    const email = normalizeEmail(r.email);
    const local = email.split("@")[0] || "";
    const name = String(r.name || "").trim();
    const nameParts = name.split(/\s+/).filter((p) => p.length > 1);
    const localParts = local.split(/[._+-]+/).filter((p) => p.length > 2);
    return [...new Set([name, ...nameParts, local, ...localParts].filter(Boolean))];
  });

  const tokenInSummary = (token: string, summary: string): boolean => {
    const t = String(token || "").trim();
    if (t.length < 3) return false;
    // Évite le piège email local "emma.kayser" vs prose "Emma Kayser".
    if (/[._+-]/.test(t)) {
      return t
        .split(/[._+-]+/)
        .filter((p) => p.length > 2)
        .some((p) => new RegExp(`\\b${escapeRe(p)}\\b`, "i").test(summary));
    }
    return new RegExp(`\\b${escapeRe(t)}\\b`, "i").test(summary);
  };

  const notes: string[] = [];
  for (const o of args.opportunities) {
    if (o.bucket !== "other_talent") continue;
    const summary = String(o.summary || "").trim();
    if (!summary) continue;

    const touchesRecipient = recipientTokens.some((t) =>
      tokenInSummary(t, summary)
    );
    if (!touchesRecipient) continue;

    const clientHit = recipientTokens.find((t) => tokenInSummary(t, summary));
    const matchedRecipient = args.recipients.find((r) => {
      const n = String(r.name || "");
      const local = normalizeEmail(r.email).split("@")[0] || "";
      if (clientHit && n && n.toLowerCase().includes(clientHit.toLowerCase())) {
        return true;
      }
      if (clientHit && local && tokenInSummary(local, summary)) return true;
      return false;
    });
    const clientLabel =
      matchedRecipient?.name ||
      (clientHit && !/[._+-]/.test(clientHit) ? clientHit : null) ||
      "(non attribué dans les sources)";

    const glow = summary.match(GLOWUP_NAME_RE)?.[1] || null;
    // Préférer une date explicitement écrite dans le fait (souvent plus fiable
    // qu’un timestamp de batch partagé entre plusieurs opportunités).
    const date =
      summary.match(/\b(20\d{2}-\d{2}-\d{2})\b/)?.[1] ||
      summary.match(/\b(\d{1,2}[\/\-]\d{1,2}[\/\-]20\d{2})\b/)?.[1] ||
      (o.date ? String(o.date).slice(0, 10) : null) ||
      "(date non précisée dans les sources)";

    const limits: string[] = [];
    if (/non (vérifiable|prouv|confirm)|sans réponse|statut .*non/i.test(summary)) {
      limits.push("statut final / livraison non confirmé dans les sources");
    }
    if (/gifting|shipping|envoi produits|prêt|dotation/i.test(summary)) {
      limits.push(
        `gifting/prêt éventuel lié à un AUTRE talent — INTERDIT de le proposer pour ${args.proposedTalent}`
      );
    }
    if (/follow-?up/i.test(summary)) {
      limits.push("follow-up mentionné dans les sources");
    }

    const subject = summary
      .replace(/^\[(?:confirmé|conditionnel|historique)\]\s*/i, "")
      .replace(/\s*\|\s*date=.*$/i, "")
      .slice(0, 280);

    notes.push(
      [
        `≠ opportunité accessible à ${args.proposedTalent}`,
        `client: ${clientLabel}`,
        `glowup: ${glow || "(non attribué dans les sources)"}`,
        `date: ${date}`,
        `sujet: ${subject}`,
        limits.length ? `limites: ${limits.join(" · ")}` : null,
        "usage rédacteur: ancrage relationnel facultatif — ne pas transformer en offre pour le talent proposé",
      ]
        .filter(Boolean)
        .join(" | ")
    );
    if (notes.length >= 5) break;
  }
  return notes;
}

function pickHypotheses(facts: WritingStrategicFact[]): string[] {
  return facts
    .filter((f) => f.certainty === "hypothesis" || f.certainty === "unknown")
    .map((f) => f.summary)
    .slice(0, 4);
}

/**
 * Hints utiles au rédacteur — sélection courte, pas réinjection de toutes les writingInstructions.
 */
function pickWriterHints(snap: CiSnapshotLike | null): string[] {
  if (!snap) return [];
  const ctx = snap.context || {};
  const global = snap.global || {};
  const out: string[] = [];

  const pressure = String(
    ctx.commercialPressure || global.commercialPressure || ""
  ).trim();
  if (/élevée|haute|high|forte/i.test(pressure)) {
    out.push(
      "Pression relationnelle élevée : un seul message à forte valeur ; éviter les relances rapprochées."
    );
  }

  // Les recommendedAngle CI vont dans HYPOTHÈSES (fit facultatif), pas ici.

  // Extraire au plus 3 consignes « éviter / cadence » — jamais les ordres « DOIT / MUST / OBLIGATOIRE »
  const instr = [
    ...(ctx.writingInstructions || []),
    ...(global.writingInstructions || []),
  ]
    .map((x) => String(x).trim())
    .filter(Boolean)
    .filter(
      (line) =>
        !/\b(OBLIGATOIRE|MANDATORY|tu DOIS|you MUST|DOIT s['’]appuyer|PRIORITÉ à|PORTÉE OBLIGATOIRE|REACH MUST)\b/i.test(
          line
        )
    );
  for (const line of instr) {
    if (out.length >= 3) break;
    if (/^éviter|^cadence|^ton\b|^ne (pas|jamais)|^éviter/i.test(line)) {
      out.push(line.slice(0, 220));
    }
  }
  return out.slice(0, 3);
}

/**
 * Fit / angles / recommendedAngle = hypothèses facultatives.
 * Jamais des faits établis sur le talent ni des caractéristiques éditoriales prouvées.
 */
function pickFitHypotheses(args: {
  selectedAngleBrief?: string | null;
  snap: CiSnapshotLike | null;
}): string[] {
  const out: string[] = [];
  const brief = String(args.selectedAngleBrief || "").trim();
  if (brief) {
    for (const line of brief.split(/\n+/)) {
      const t = line.trim();
      if (!t) continue;
      // Garder les pistes d’angle / candidats, pas les méta-consignes longues
      if (
        /^(PISTES|INTERNAL ANGLE|Ces pistes|These hints|Les angles|Affinity|ÉLIGIBILITÉ|ELIGIBILITY)/i.test(
          t
        )
      ) {
        continue;
      }
      const cleaned = t.replace(/^[-•]\s*/, "").replace(/^Piste [A-Z]\s*:\s*/i, "");
      if (cleaned.length < 12) continue;
      if (/^—|^AUCUN|^NONE\b/i.test(cleaned)) continue;
      out.push(`Hypothèse de fit (facultative — pas un fait talent) : ${cleaned.slice(0, 320)}`);
      if (out.length >= 3) break;
    }
  }

  if (!args.snap) return out.slice(0, 4);
  const ctx = args.snap.context || {};
  const global = args.snap.global || {};
  for (const angle of [
    String(ctx.recommendedAngle || "").trim(),
    String(global.recommendedAngle || "").trim(),
  ]) {
    if (!angle || angle.length < 20) continue;
    const snippet = angle.slice(0, 360);
    const already = out.some((x) => x.includes(snippet.slice(0, 80)));
    if (already) continue;
    out.push(
      `Hypothèse de fit CI (facultative — pas un fait talent) : ${snippet}${
        angle.length > 360 ? "…" : ""
      }`
    );
    if (out.length >= 4) break;
  }
  return out.slice(0, 4);
}

function economyNotesForBrief(
  snap: CiSnapshotLike | null,
  opportunities: CompactOpportunity[]
): string[] {
  if (!snap) return [];
  const ctx = snap.context || {};
  const global = snap.global || {};
  const notes: string[] = [
    "Objectif interne : ouvrir une collaboration commerciale de valeur. Ne pas écrire payant/budget/fee dans le mail.",
    "Ne pas promettre gifting/prêt sans délégation Ambre. Une mécanique historique reste liée à SON opération.",
  ];
  const historicalOpp = opportunities.filter(
    (o) => o.bucket === "historical_relation"
  );
  const budget = [
    ...(ctx.historicalBudgetConstraints || []),
    ...(global.historicalBudgetConstraints || []),
  ]
    .map((x) => String(x).trim())
    .filter(Boolean)
    .slice(0, 2);
  if (historicalOpp.length && budget.length) {
    notes.push(
      `Conditions économiques historiques (uniquement si l’opportunité retenue est historique) : ${budget.join(" · ")}`
    );
  }
  return notes;
}

/** Talent Research — texte complet (who/what/themes/why/proof), sans troncature. */
function selectTalentEditorial(talentBlock: string): string {
  const raw = String(talentBlock || "").trim();
  if (!raw) return "(aucune info talent research)";
  return raw;
}

/**
 * Brand Research — conserver faits, actus, campagnes, produits et positionnement
 * dans leur intégralité (pas de purge tech / nouveautés).
 */
function selectBrandRelevant(brandBlock: string): string {
  const raw = String(brandBlock || "").trim();
  if (!raw) return "(aucune info marque)";
  const lines = raw.split(/\n+/).map((l) => l.trim()).filter(Boolean);
  // Ordre stable : produits / campagnes / positionnement / influence, puis le reste
  const rank = (l: string): number => {
    if (/new products|nouveaut/i.test(l)) return 0;
    if (/campaign/i.test(l)) return 1;
    if (/positioning|positionnement/i.test(l)) return 2;
    if (/influence/i.test(l)) return 3;
    if (/availability|dispo/i.test(l)) return 4;
    return 5;
  };
  return [...lines].sort((a, b) => rank(a) - rank(b)).join("\n");
}

function selectCrmTalentBlock(crmBlock: string): string {
  const raw = String(crmBlock || "").trim();
  if (!raw) return "";
  return raw;
}

function renderOppLine(o: CompactOpportunity): string {
  return `- [${o.status}/${o.certainty}/${o.kind}] ${o.summary} | date=${o.date || "n/a"} | sources=${o.sourceRefs.join(",") || "n/a"}`;
}

/**
 * Rendu sans troncature globale.
 * Sections essentielles toujours intégrales.
 * Secondaires déjà pré-sélectionnés en amont.
 */
function renderBrief(b: Omit<CompactCommercialBrief, "renderedBrief">): string {
  const accessible = b.opportunities.filter((o) => o.bucket === "accessible");
  const conditional = b.opportunities.filter((o) => o.bucket === "conditional");
  const historical = b.opportunities.filter(
    (o) => o.bucket === "historical_relation"
  );
  const otherTalent = b.opportunities.filter((o) => o.bucket === "other_talent");
  const uncertain = b.opportunities.filter((o) => o.bucket === "uncertain");

  const lines: string[] = [];
  lines.push("=== BRIEF COMMERCIAL COMPACT (source unique — ne pas dupliquer) ===");
  lines.push(
    `EXPÉDITEUR : ${b.sender.firstName} · voix=${b.sender.voice}${b.joeyCold ? " · JOEY COLD (zéro Gmail)" : ""}`
  );
  lines.push("");
  lines.push("SÉPARATION DES SOURCES (obligatoire) :");
  lines.push(
    "- BRAND RESEARCH = faits / actus / campagnes / produits / positionnement DE LA MARQUE uniquement."
  );
  lines.push(
    "- TALENT RESEARCH = personnalité, contenus réellement observés, actualités et performances vérifiées DU TALENT."
  );
  lines.push(
    "- CRM = statistiques structurées et catégories déclaratives (niches ≠ spécialités éditoriales prouvées)."
  );
  lines.push(
    "- CI = historique, relation et opportunités commerciales (pas des traits du talent)."
  );
  lines.push(
    "- HYPOTHÈSES DE FIT / ANGLES = facultatives ; jamais des faits établis sur le talent."
  );
  lines.push(
    "- Une caractéristique de la marque ne devient JAMAIS automatiquement une caractéristique du talent."
  );
  lines.push(
    "- Éligibilité commerciale (opportunité accessible au talent) ≠ pertinence relationnelle (échange historique avec CE destinataire)."
  );
  lines.push(
    "- Un échange other_talent peut ancrer une reprise de contact sans devenir une offre pour le talent proposé."
  );

  // ——— ESSENTIEL ———
  lines.push("");
  lines.push("DESTINATAIRES (relation individuelle — jamais mélanger) :");
  for (const r of b.recipients) {
    lines.push(
      `- ${r.name || "?"} <${r.email}> · familiarity=${r.familiarity} · tutoiement=${r.useTutoiement} · présentation=${r.presentationRule} · ${r.relationshipSummary}`
    );
  }

  lines.push("");
  lines.push("OBJECTIF COMMERCIAL :");
  lines.push(b.commercialObjective);

  lines.push("");
  lines.push(
    "OPPORTUNITÉS ACCESSIBLES AU TALENT PROPOSÉ (informations — choix libre du rédacteur) :"
  );
  if (!accessible.length) lines.push("- (aucune opportunité directement accessible identifiée)");
  else accessible.forEach((o) => lines.push(renderOppLine(o)));

  lines.push("");
  lines.push(
    "OPPORTUNITÉS CONDITIONNELLES (éligibilité / calendrier à clarifier — ne pas affirmer) :"
  );
  if (!conditional.length) lines.push("- (aucune)");
  else conditional.forEach((o) => lines.push(renderOppLine(o)));

  lines.push("");
  lines.push(
    "FAITS HISTORIQUES UTILES À LA RELATION (compréhension seule — pas argument de prospection) :"
  );
  if (!historical.length) lines.push("- (aucun)");
  else historical.forEach((o) => lines.push(renderOppLine(o)));

  if (otherTalent.length) {
    lines.push("");
    lines.push(
      "OPÉRATIONS AUTRES TALENTS (ne PAS présenter comme accessibles au talent proposé) :"
    );
    otherTalent.forEach((o) => lines.push(renderOppLine(o)));
  }

  if (b.relationalContextNotes.length) {
    lines.push("");
    lines.push(
      "CONTEXTE RELATIONNEL (échanges historiques avec CE destinataire — pertinence relationnelle ; ≠ opportunité accessible au talent proposé) :"
    );
    lines.push(
      "- Lecture : peut servir d’ancrage naturel pour reprendre contact. Astra reste libre de l’utiliser ou non. INTERDIT d’en déduire un gifting, prêt, collab ou offre applicable au talent présenté."
    );
    for (const n of b.relationalContextNotes) lines.push(`- ${n}`);
  }

  if (uncertain.length) {
    lines.push("");
    lines.push(
      "ATTRIBUTION INCERTAINE (ne pas qualifier comme accessible) :"
    );
    uncertain.forEach((o) => lines.push(renderOppLine(o)));
  }

  if (b.eligibilityNotes.length) {
    lines.push("");
    lines.push("ÉLIGIBILITÉ TALENT :");
    for (const n of b.eligibilityNotes) lines.push(`- ${n}`);
  }

  lines.push("");
  lines.push(
    "TALENT RESEARCH (observé — personnalité, contenus, actualités, performances vérifiées ; pas arguments imposés) :"
  );
  lines.push(b.talentEditorial || "(vide)");

  if (b.crmTalentBlock) {
    lines.push("");
    lines.push(
      "CRM TALENT (stats structurées + catégories déclaratives — niches ≠ spécialités prouvées) :"
    );
    lines.push(b.crmTalentBlock);
  }

  lines.push("");
  lines.push("LIENS VÉRIFIÉS :");
  const ig = b.verifiedLinks.talentInstagramHtml?.trim() || "";
  const kit = b.verifiedLinks.mediaKitUrl?.trim() || "";
  lines.push(`- IG HTML : ${ig || "(aucun — INTERDIT d’inventer un Instagram ou un placeholder)"}`);
  lines.push(
    `- Kit média : ${kit || "(aucun — INTERDIT d’inventer un lien kit ou un placeholder)"}`
  );
  if (!ig && !kit) {
    lines.push(
      "- Règle liens : citer le talent par son nom sans URL inventée ; ne pas écrire « (lien à ajouter) » ni d’URL /kit/ ou instagram.com non fournie."
    );
  }

  // ——— MARQUE (Brand Research intégral) ———
  lines.push("");
  lines.push(
    "BRAND RESEARCH (faits marque — actus, campagnes, produits, positionnement ; ≠ traits du talent) :"
  );
  lines.push(b.brandRelevant || "(vide)");

  if (b.constraints.length) {
    lines.push("");
    lines.push("CONTRAINTES (CI / gates) :");
    for (const c of b.constraints) lines.push(`- ${c}`);
  }
  if (b.uncertainties.length) {
    lines.push("");
    lines.push("INCERTITUDES CI (absence de preuve ≠ preuve d’absence) :");
    for (const u of b.uncertainties) lines.push(`- ${u}`);
  }
  if (b.hypotheses.length) {
    lines.push("");
    lines.push(
      "HYPOTHÈSES DE FIT / ANGLES (facultatives — jamais des faits établis sur le talent) :"
    );
    for (const h of b.hypotheses) lines.push(`- ${h}`);
  }
  if (b.writerHints.length) {
    lines.push("");
    lines.push("INDICES RÉDACTEUR CI (cadence / prudence — non impératifs) :");
    for (const r of b.writerHints) lines.push(`- ${r}`);
  }
  if (b.economyNotes.length) {
    lines.push("");
    lines.push("ÉCONOMIE (interne CI) :");
    for (const e of b.economyNotes) lines.push(`- ${e}`);
  }

  // PAS de .slice(0, N) global
  return lines.join("\n");
}

/** Vérifie qu’aucune section essentielle n’est absente / coupée. */
export function assertCompactBriefIntegrity(
  brief: CompactCommercialBrief
): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  const text = brief.renderedBrief || "";
  const requiredHeaders = [
    "SÉPARATION DES SOURCES",
    "DESTINATAIRES",
    "OBJECTIF COMMERCIAL",
    "OPPORTUNITÉS ACCESSIBLES AU TALENT PROPOSÉ",
    "OPPORTUNITÉS CONDITIONNELLES",
    "FAITS HISTORIQUES UTILES À LA RELATION",
    "TALENT RESEARCH (observé",
    "BRAND RESEARCH (faits marque",
    "LIENS VÉRIFIÉS",
  ];
  for (const h of requiredHeaders) {
    if (!text.includes(h)) errors.push(`section manquante: ${h}`);
  }
  if (!brief.recipients.length) errors.push("aucun destinataire");
  if (
    !brief.talentEditorial ||
    brief.talentEditorial === "(vide)" ||
    brief.talentEditorial === "(aucune info talent research)"
  ) {
    errors.push("talentEditorial vide");
  }
  // Talent doit apparaître intégralement dans le rendu
  if (
    brief.talentEditorial &&
    brief.talentEditorial !== "(aucune info talent)" &&
    !text.includes(brief.talentEditorial.slice(0, Math.min(80, brief.talentEditorial.length)))
  ) {
    errors.push("talentEditorial tronqué ou absent du rendu");
  }
  // Fin du talentBlock doit être présente (détecte slice global)
  if (brief.talentEditorial.length > 100) {
    const tail = brief.talentEditorial.slice(-60);
    if (!text.includes(tail)) {
      errors.push("fin du bloc talent absente du rendu (troncature suspecte)");
    }
  }
  for (const r of brief.recipients) {
    if (!text.includes(r.email)) {
      errors.push(`destinataire absent du rendu: ${r.email}`);
    }
  }
  // Liens : si fournis, présents ; si absents, mention d’interdiction d’inventer
  if (brief.verifiedLinks.mediaKitUrl) {
    if (!text.includes(brief.verifiedLinks.mediaKitUrl)) {
      errors.push("mediaKitUrl absent du rendu");
    }
  } else if (!/INTERDIT d’inventer un lien kit/i.test(text)) {
    errors.push("règle anti-invention kit manquante");
  }
  if (brief.verifiedLinks.talentInstagramHtml) {
    if (!text.includes(brief.verifiedLinks.talentInstagramHtml.slice(0, 40))) {
      errors.push("talentInstagramHtml absent du rendu");
    }
  } else if (!/INTERDIT d’inventer un Instagram/i.test(text)) {
    errors.push("règle anti-invention IG manquante");
  }
  // Opportunités accessibles listées
  for (const o of brief.opportunities.filter((x) => x.bucket === "accessible")) {
    const snip = o.summary.slice(0, 40);
    if (snip && !text.includes(snip)) {
      errors.push(`opportunité accessible absente du rendu: ${snip}`);
    }
  }
  return { ok: errors.length === 0, errors };
}

export function buildCompactCommercialBrief(args: {
  language: SalesWritingLanguage;
  brandName: string;
  talentName: string;
  talentInstagramHtml?: string | null;
  mediaKitUrl?: string | null;
  senderVoice: IndivSenderVoice;
  senderFirstName: string;
  recipients: Array<{
    email: string;
    name?: string | null;
    messageCount?: number;
    status?: string | null;
    useTutoiement?: boolean;
  }>;
  commercialIntelSnap?: CiSnapshotLike | null;
  brandContextBlock?: string;
  /** Talent Research observé (who/what/themes/why/proof). */
  talentBlock?: string;
  /** CRM : stats + niches déclaratives (séparé du Talent Research). */
  crmTalentBlock?: string;
  selectedAngleBrief?: string;
  joeyCold: boolean;
  multiSolicitGuards?: string[];
}): CompactCommercialBrief {
  const snap = args.joeyCold ? null : args.commercialIntelSnap || null;
  const talentEditorial = selectTalentEditorial(String(args.talentBlock || ""));
  const brandRelevant = selectBrandRelevant(String(args.brandContextBlock || ""));
  const crmTalentBlock = selectCrmTalentBlock(String(args.crmTalentBlock || ""));

  const recipientsWithTu = args.recipients.map((r) => ({
    ...r,
    useTutoiement:
      Boolean(r.useTutoiement) ||
      resolveRecipientTutoiement({
        email: r.email,
        name: r.name,
        joeyCold: args.joeyCold,
        ciSnap: snap,
      }),
  }));

  const scopes = buildRecipientScopes({
    recipients: recipientsWithTu,
    snap,
    joeyCold: args.joeyCold,
    multiSolicitGuards: args.multiSolicitGuards,
  });

  const refinedScopes = scopes.map((s) => {
    const presentationRule: CompactCommercialBrief["recipients"][0]["presentationRule"] =
      s.familiarity === "cold" || args.joeyCold
        ? "cold_intro_required"
        : "skip_agency_intro";
    return {
      email: s.email,
      name: s.name,
      familiarity: s.familiarity,
      useTutoiement: s.useTutoiement,
      relationshipSummary: s.relationshipSummary,
      presentationRule,
    };
  });

  const rawFacts = args.joeyCold ? [] : extractStrategicFactsFromCi(snap);
  // Éligibilité : Talent Research + CRM (permis / stats peuvent être dans l’un ou l’autre)
  const eligibilityTalentText = [talentEditorial, crmTalentBlock]
    .filter(Boolean)
    .join("\n");
  const guarded = applyTalentEligibilityGuards({
    strategicFacts: rawFacts,
    selectedAngleBrief: String(args.selectedAngleBrief || ""),
    talentBlock: eligibilityTalentText,
    talentName: args.talentName,
  });

  const opportunities: CompactOpportunity[] = guarded.strategicFacts.map((f) => {
    const status = statusOfFact(f.summary);
    const needed = detectEligibilityRequirements(f.summary);
    const unmetForFact = needed.filter(
      (r) => !talentMeetsRequirement(eligibilityTalentText, r)
    );
    const bucket = classifyOpportunityForTalent({
      summary: f.summary,
      status,
      kind: f.kind,
      proposedTalent: args.talentName,
      unmetEligibilityRequirements: unmetForFact,
    });
    return {
      summary: f.summary,
      status,
      certainty: f.certainty,
      kind: f.kind,
      date: f.date ?? null,
      sourceRefs: f.sourceRefs || [],
      bucket,
      relevantToProposedTalent: bucket === "accessible",
    };
  });

  const commercialObjective = args.joeyCold
    ? `Premier contact Joey : présenter ${args.talentName} à ${args.brandName}, donner envie de découvrir le profil, ouvrir une conversation. Zéro historique Gmail.`
    : `Présenter ${args.talentName} à ${args.brandName} de façon pertinente pour CE destinataire, ouvrir une conversation commerciale utile — sans négociation prématurée ni promesse hors délégation.`;

  const factHypotheses = pickHypotheses(guarded.strategicFacts);
  const fitHypotheses = pickFitHypotheses({
    selectedAngleBrief: args.selectedAngleBrief,
    snap,
  });
  const hypotheses = [...fitHypotheses, ...factHypotheses].slice(0, 6);

  const relationalContextNotes = buildRelationalContextNotes({
    opportunities,
    recipients: refinedScopes,
    proposedTalent: args.talentName,
  });

  const base: Omit<CompactCommercialBrief, "renderedBrief"> = {
    sender: {
      firstName: args.senderFirstName,
      voice: args.senderVoice,
    },
    recipients: refinedScopes,
    opportunities,
    eligibilityNotes: guarded.eligibilityNotes,
    uncertainties: pickUncertainties(snap),
    constraints: pickConstraints(snap),
    hypotheses,
    writerHints: pickWriterHints(snap),
    talentEditorial,
    crmTalentBlock,
    brandRelevant,
    commercialObjective,
    verifiedLinks: {
      talentInstagramHtml: args.talentInstagramHtml || null,
      mediaKitUrl: args.mediaKitUrl || null,
    },
    economyNotes: economyNotesForBrief(snap, opportunities),
    relationalContextNotes,
    joeyCold: args.joeyCold,
  };

  return {
    ...base,
    renderedBrief: renderBrief(base),
  };
}

export function buildCompactSalesWritingContext(args: {
  language: SalesWritingLanguage;
  brandName: string;
  talentName: string;
  talentInstagramHtml?: string | null;
  mediaKitUrl?: string | null;
  senderVoice: IndivSenderVoice;
  senderFirstName: string;
  recipients: Array<{
    email: string;
    name?: string | null;
    messageCount?: number;
    status?: string | null;
    useTutoiement?: boolean;
  }>;
  commercialIntelSnap?: CiSnapshotLike | null;
  brandContextBlock?: string;
  /** Talent Research observé. */
  talentBlock?: string;
  /** CRM stats + niches déclaratives. */
  crmTalentBlock?: string;
  selectedAngleBrief?: string;
  /** Stats CRM structurées — QC factuel (hors brief rédactionnel). */
  factualReferenceBlock?: string | null;
  /**
   * Writing Library (expérimentation style CEO).
   * Production free_writing : laisser vide. Benchmark B : exemples approved.
   */
  libraryExamples?: SalesWritingContextBundle["libraryExamples"];
  joeyCold: boolean;
  multiSolicitGuards?: string[];
}): {
  context: SalesWritingContextBundle;
  compactBrief: CompactCommercialBrief;
} {
  const compactBrief = buildCompactCommercialBrief(args);

  const recipients: RecipientWritingScope[] = compactBrief.recipients.map(
    (r) => ({
      email: r.email,
      name: r.name,
      relationshipSummary: r.relationshipSummary,
      familiarity: r.familiarity,
      useTutoiement: r.useTutoiement,
      multiSolicitGuard: args.multiSolicitGuards || [],
    })
  );

  // Faits injectés dans le contexte structuré : accessibles + conditionnels + historiques relation
  // (pas other_talent / uncertain comme « pitchables »)
  const strategicFacts = compactBrief.opportunities
    .filter((o) =>
      ["accessible", "conditional", "historical_relation"].includes(o.bucket)
    )
    .slice(0, 16)
    .map(
      (o) =>
        ({
          kind: o.kind as WritingStrategicFact["kind"],
          summary: `[${o.bucket}] ${o.summary}`,
          date: o.date,
          scope:
            o.bucket === "accessible"
              ? "accessible_talent"
              : o.bucket === "conditional"
                ? "conditional"
                : "historical_relation",
          certainty: o.certainty as WritingStrategicFact["certainty"],
          sourceRefs: o.sourceRefs,
        }) satisfies WritingStrategicFact
    );

  const context: SalesWritingContextBundle = {
    language: args.language,
    brandName: args.brandName,
    talentName: args.talentName,
    talentInstagramHtml: args.talentInstagramHtml || null,
    mediaKitUrl: args.mediaKitUrl || null,
    senderVoice: args.senderVoice,
    senderFirstName: args.senderFirstName,
    historyTier: args.joeyCold ? "cold" : "per_recipient",
    recipients,
    strategicFacts,
    economy: {
      preferPaidOpportunities: true,
      banAutoFreeGifting: true,
      budgetConstraintScopeNote:
        compactBrief.economyNotes.find((n) => /historiques/i.test(n)) ||
        "Aucune contrainte budgétaire historique à généraliser.",
      ambreDelegationNote:
        "Les prêts produits et giftings sont gérés par Ambre — ne pas promettre un gifting / prêt sans délégation explicite.",
    },
    commercialIntelSummary: compactBrief.renderedBrief,
    brandContextBlock: "",
    talentBlock: "",
    selectedAngleBrief: "",
    antiRepetitionBlock: "",
    libraryExamples: (args.libraryExamples || []).slice(0, 5),
    joeyCold: args.joeyCold,
    gmailForbidden: args.joeyCold,
    factualReferenceBlock: String(args.factualReferenceBlock || "").trim() || null,
  };

  return { context, compactBrief };
}

export function findRecipientEmailInList(
  list: Array<{ email?: string | null }>,
  email: string
): boolean {
  const e = normalizeEmail(email);
  return list.some((x) => normalizeEmail(x.email) === e);
}
