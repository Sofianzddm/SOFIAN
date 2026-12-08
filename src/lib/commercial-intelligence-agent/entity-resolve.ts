/**
 * Entity resolution — une occurrence du nom ≠ relation commerciale.
 * Distingue cible, domaine, alias, mentions incidentes, autres marques.
 */

export type BrandEntityContext = {
  brandName: string;
  domain: string | null;
  /** Alias connus (CRM / site) — pas de hardcode marque. */
  aliases?: string[];
};

export type EntityMatchStrength = "strong" | "medium" | "weak" | "reject";

const AGENCY_OR_NOISE =
  /\b(agence|agency|pr\b|publicis|havas|omd|zenith|groupm|wpp|media\.?com)\b/i;

function normalize(s: string): string {
  return String(s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9@.+_-]+/g, " ")
    .trim();
}

function brandTokens(name: string): string[] {
  return normalize(name)
    .split(/\s+/)
    .filter((t) => t.length >= 2 && !/^(the|and|et|de|la|le|les|&)$/i.test(t));
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function domainInAddress(addr: string, domain: string): boolean {
  return new RegExp(`@${escapeRe(domain)}\\b`, "i").test(addr);
}

/**
 * Force de rattachement d'un message/hit à la marque cible.
 */
export function scoreBrandEntityMatch(
  hit: {
    from?: string;
    to?: string;
    subject?: string;
    snippet?: string;
    body?: string;
  },
  ctx: BrandEntityContext
): EntityMatchStrength {
  const domain = ctx.domain ? normalize(ctx.domain) : null;
  const from = String(hit.from || "");
  const to = String(hit.to || "");
  const subject = String(hit.subject || "");
  const blob = `${subject} ${hit.snippet || ""} ${hit.body || ""}`;
  const blobN = normalize(blob);
  const brandN = normalize(ctx.brandName);
  const aliases = (ctx.aliases || []).map(normalize).filter(Boolean);

  const tokens = brandTokens(ctx.brandName);
  const subjectN = normalize(subject);
  const brandInSubject =
    (brandN.length >= 3 && subjectN.includes(brandN)) ||
    aliases.some((a) => a.length >= 3 && subjectN.includes(a)) ||
    (tokens.length > 0 && tokens.every((t) => subjectN.includes(t)));

  const nameHit =
    (brandN.length >= 3 && blobN.includes(brandN)) ||
    aliases.some((a) => a.length >= 3 && blobN.includes(a));
  const tokenHits = tokens.filter((t) => blobN.includes(t)).length;
  const tokenRatio = tokens.length ? tokenHits / tokens.length : 0;

  // Fort : domaine email officiel dans from/to
  if (domain) {
    if (domainInAddress(from, domain) || domainInAddress(to, domain)) {
      return "strong";
    }
    // Domaine connu mais absent du from/to → mention du nom seule = faible / rejet
    // (évite signatures / autres marques dans le même fil)
    if (!brandInSubject) return nameHit ? "weak" : "reject";
    return "medium";
  }

  if (AGENCY_OR_NOISE.test(from) && !brandInSubject) {
    return nameHit ? "weak" : "reject";
  }

  if (brandInSubject && (nameHit || tokenRatio >= 0.5)) return "medium";
  if (nameHit && tokenRatio >= 1) return "medium";
  if (nameHit || tokenRatio >= 0.5) return "weak";
  return "reject";
}

/**
 * Score d'identité talent : évite les homonymes (ex. « Arthur » Norauto ≠ Arthur Garcia).
 * Fort = nom complet ou handle IG ; medium = nom de famille + contexte ;
 * reject = prénom seul.
 */
export function scoreTalentEntityMatch(
  hit: {
    from?: string;
    to?: string;
    subject?: string;
    snippet?: string;
    body?: string;
  },
  talent: {
    name: string;
    instagram?: string | null;
  }
): EntityMatchStrength {
  const blob = normalize(
    `${hit.from || ""} ${hit.to || ""} ${hit.subject || ""} ${hit.snippet || ""} ${hit.body || ""}`
  );
  const full = normalize(talent.name);
  if (!full) return "reject";
  const parts = full.split(/\s+/).filter((p) => p.length >= 2);
  const first = parts[0] || "";
  const last = parts.length > 1 ? parts[parts.length - 1] : "";
  const ig = String(talent.instagram || "")
    .replace(/^@/, "")
    .trim()
    .toLowerCase();

  if (full.length >= 5 && blob.includes(full)) return "strong";
  if (ig && ig.length >= 3 && blob.includes(normalize(ig))) return "strong";

  if (last.length >= 3 && blob.includes(last)) {
    if (first && blob.includes(first)) return "medium";
    if (
      /\b(talent|cr[eé]ateur|cr[eé]atrice|influenceur|influencer|pitch|casting|ig\b|instagram)\b/.test(
        blob
      )
    ) {
      return "medium";
    }
    return "weak";
  }

  if (first && blob.includes(first) && (!last || !blob.includes(last))) {
    return "reject";
  }
  return "reject";
}

export function isAttributedToBrand(
  hit: {
    from?: string;
    to?: string;
    subject?: string;
    snippet?: string;
    body?: string;
  },
  ctx: BrandEntityContext,
  min: EntityMatchStrength = "medium"
): boolean {
  const order: EntityMatchStrength[] = ["reject", "weak", "medium", "strong"];
  const score = scoreBrandEntityMatch(hit, ctx);
  return order.indexOf(score) >= order.indexOf(min);
}

/**
 * Détecte si le texte d'analyse invalide explicitement une date / un premier échange
 * pour la marque cible (générique, sans hardcode enseigne).
 */
export function textInvalidatesFirstExchange(
  text: string,
  brandName?: string
): boolean {
  const t = String(text || "");
  const brand = String(brandName || "").trim();
  const brandAlt = brand
    ? `(?:${escapeRe(brand)}|la marque|cette marque|la cible)`
    : `(?:la marque|cette marque|la cible)`;

  if (
    new RegExp(
      `premier [eé]change[^.\\n]{0,120}(?:ne (?:concern|porte)|n['’]?(?:est|était) pas|pas (?:de |d['’])?${brandAlt}|concern(?:e|ait)\\s+[A-ZÁÉ][\\w'’& -]{2,}|autre marque|pas (?:lié|relatif) (?:à|au))`,
      "i"
    ).test(t)
  ) {
    return true;
  }
  if (
    /first exchange[^.\\n]{0,100}\b(not (about|related)|another brand|wrong brand)/i.test(
      t
    )
  ) {
    return true;
  }
  if (
    /\b(ne (pas )?retenir|invalid[ée]+|écarter|ignorer|ne (pas )?attribut)\b[\s\S]{0,80}\b(premier [eé]change|periodStart|firstExchange)/i.test(
      t
    ) ||
    /\b(premier [eé]change|periodStart|firstExchange)\b[\s\S]{0,80}\b(ne (pas )?retenir|invalid|écarter|ignorer|pas (attribut|valid)|autre marque)/i.test(
      t
    )
  ) {
    return true;
  }
  // « concerne X et non Y » / « porte sur X pas la marque »
  if (
    new RegExp(
      `(?:concerne|porte sur|relatif (?:à|au)|au sujet (?:de|d['’]))[^.\\n]{0,60}\\b(?!${brandAlt})[A-ZÁÉ][\\w'’&-]{2,}[^.\\n]{0,40}(?:et non|pas|plutôt que|au lieu (?:de|d['’]))[^.\\n]{0,40}${brandAlt}`,
      "i"
    ).test(t)
  ) {
    return true;
  }
  return false;
}

/**
 * Cohérence : si l'agent dit que la date n'est pas la marque → nullifier periodStart.
 */
export function reconcileStructuredWithNarrative(
  analysis: {
    relationshipStatus?: string;
    decisionReason?: string;
    recommendedAngle?: string;
    limitations?: string[];
    coverage?: { periodStart?: string | null; periodEnd?: string | null };
    lastInboundAt?: string | null;
    lastOutboundAt?: string | null;
    optOutSignals?: string[];
    confirmedPaidCollaborations?: string[];
    confirmedGiftingCollaborations?: string[];
  },
  brandName: string
): {
  periodStart: string | null;
  clearedFields: string[];
  notes: string[];
  clearOptOut: boolean;
} {
  const narrative = [
    analysis.relationshipStatus,
    analysis.decisionReason,
    analysis.recommendedAngle,
    ...(analysis.limitations || []),
  ]
    .filter(Boolean)
    .join("\n");

  const cleared: string[] = [];
  const notes: string[] = [];
  let periodStart = analysis.coverage?.periodStart ?? null;

  if (periodStart && textInvalidatesFirstExchange(narrative, brandName)) {
    periodStart = null;
    cleared.push("coverage.periodStart");
    notes.push(
      `periodStart annulé — le récit invalide le premier échange pour « ${brandName} »`
    );
  }

  // Opt-out : si le récit nie un opt-out confirmé → signal à purger
  const clearOptOut =
    /pas d['’]?opt[- ]?out|aucun opt[- ]?out|opt[- ]?out non (confirm|trouv|étay)/i.test(
      narrative
    ) && (analysis.optOutSignals || []).length > 0;

  return {
    periodStart,
    clearedFields: clearOptOut
      ? [...cleared, "optOutSignals"]
      : cleared,
    notes: clearOptOut
      ? [
          ...notes,
          "optOutSignals à purger — récit nie un opt-out confirmé",
        ]
      : notes,
    clearOptOut,
  };
}
