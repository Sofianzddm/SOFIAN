/**
 * Sélection intelligente du contexte commercial (pipeline indiv).
 * Un seul excellent argument > cinq moyens. Ne restitue PAS tout dans le mail.
 */

export type IndivTalentResearchSnap = {
  name?: string | null;
  whoTheyAre?: string | null;
  whatTheyDo?: string | null;
  whyRelevant?: string | null;
  proofPoints?: string | null;
  contentThemes?: string | null;
  suggestedAngle?: string | null;
};

export type IndivBrandResearchSnap = {
  newProducts?: string | null;
  brandPositioning?: string | null;
  influenceStrategy?: string | null;
  recentCampaigns?: string | null;
  availabilityFrEu?: string | null;
};

export type IndivSelectContextInput = {
  brandName: string;
  talentName: string;
  strategyReason?: string | null;
  recommendedAngle?: string | null;
  draftContext?: string | null;
  talentResearch?: IndivTalentResearchSnap | null;
  brandResearch?: IndivBrandResearchSnap | null;
  recipientPersonalHistory?: string | null;
  hasDirectRecipientExchange?: boolean;
  language: "fr" | "en";
};

export type IndivSelectedAngle = {
  kind:
    | "affinity"
    | "performance"
    | "content"
    | "past_collab"
    | "brand_campaign"
    | "strategy"
    | "ops";
  text: string;
  score: number;
};

function firstSentence(raw: string, max = 180): string {
  const t = String(raw || "").replace(/\s+/g, " ").trim();
  if (!t) return "";
  const m = t.match(/^(.+?[.!?])(\s|$)/);
  const s = (m?.[1] || t).trim();
  return s.length > max ? `${s.slice(0, max - 1).trim()}…` : s;
}

function pickProof(proofPoints?: string | null): string {
  const raw = String(proofPoints || "").trim();
  if (!raw) return "";
  const parts = raw
    .split(/[;|•\n]/)
    .map((p) => p.trim())
    .filter(Boolean);
  return parts[0] || firstSentence(raw, 120);
}

function scoreCandidate(
  kind: IndivSelectedAngle["kind"],
  text: string
): IndivSelectedAngle | null {
  const t = firstSentence(text, 200);
  if (!t || t.length < 12) return null;
  const base: Record<IndivSelectedAngle["kind"], number> = {
    affinity: 90,
    performance: 85,
    content: 80,
    past_collab: 70,
    brand_campaign: 75,
    strategy: 65,
    ops: 55,
  };
  let score = base[kind];
  // Bonus chiffres / perf
  if (/\d/.test(t) && (kind === "performance" || kind === "content")) score += 8;
  // Malus vague
  if (/lifestyle|beauté|beauty|fashion/i.test(t) && t.length < 40) score -= 15;
  return { kind, text: t, score };
}

/** Classe les arguments possibles et garde le meilleur (+ optionnel 2e très fort). */
export function selectBestIndivAngles(
  input: IndivSelectContextInput
): IndivSelectedAngle[] {
  const tr = input.talentResearch;
  const br = input.brandResearch;
  const candidates: IndivSelectedAngle[] = [];

  const push = (c: IndivSelectedAngle | null) => {
    if (c) candidates.push(c);
  };

  push(scoreCandidate("affinity", tr?.whyRelevant || ""));
  push(scoreCandidate("affinity", input.strategyReason || ""));
  push(scoreCandidate("content", tr?.whatTheyDo || ""));
  push(scoreCandidate("content", tr?.contentThemes || ""));
  push(scoreCandidate("content", tr?.suggestedAngle || ""));
  push(scoreCandidate("performance", pickProof(tr?.proofPoints)));
  push(scoreCandidate("strategy", input.recommendedAngle || ""));
  push(scoreCandidate("brand_campaign", br?.newProducts || ""));
  push(scoreCandidate("brand_campaign", br?.recentCampaigns || ""));
  push(scoreCandidate("ops", input.draftContext || ""));

  candidates.sort((a, b) => b.score - a.score);
  if (candidates.length === 0) return [];
  const best = candidates[0]!;
  const second = candidates[1];
  // 2e argument seulement s’il est quasi aussi fort et d’un autre kind
  if (second && second.score >= best.score - 12 && second.kind !== best.kind) {
    return [best, second];
  }
  return [best];
}

/**
 * Construit le brief interne « sélection » injecté dans le prompt.
 */
export function buildIndivSelectedContextBrief(
  input: IndivSelectContextInput
): string {
  const angles = selectBestIndivAngles(input);
  const primary = angles[0]?.text || "";
  const secondary = angles[1]?.text || "";
  const history =
    input.hasDirectRecipientExchange && input.recipientPersonalHistory
      ? firstSentence(input.recipientPersonalHistory, 200)
      : "";

  if (input.language === "en") {
    return `INTERNAL ANGLE HINTS (candidates only — NOT mandatory; do NOT dump research):
- Candidate A: ${primary || "— simple direct pitch"}
- Candidate B (optional): ${secondary || "— omit"}
- Personal history with THIS recipient only: ${
      history || "NONE — never invent; never treat brand-wide history as personal"
    }
- These hints compete with ALL commercial facts in context. Prefer the highest-value commercial opportunity for this talent × recipient (strategic collab outlook can beat loan/gifting).
- Affinity angles are HYPOTHESES — phrase as “I thought of them for…”, never as established fact.
- Weave any stats into natural sentences.
- Prefer ONE end question that opens a commercial conversation.`;
  }

  return `PISTES D’ANGLE INTERNES (candidates seulement — NON obligatoires ; ne déverse PAS les recherches) :
- Piste A : ${primary || "— pitch simple et direct"}
- Piste B (optionnelle) : ${secondary || "— omettre"}
- Historique PERSONNEL avec CE destinataire uniquement : ${
    history ||
    "AUCUN — n’invente pas ; ne présente jamais l’historique marque global comme un échange avec cette personne"
  }
- Ces pistes concurrent avec TOUS les faits commerciaux du contexte. Choisis l’opportunité à plus fort potentiel pour ce talent × ce destinataire (une perspective collab stratégique peut primer sur un prêt/gifting).
- Les angles d’affinité sont des HYPOTHÈSES — formule « j’ai pensé à… », jamais comme un fait établi.
- Intègre les stats dans des phrases naturelles.
- Privilégie UNE question finale qui ouvre une conversation commerciale.`;
}
