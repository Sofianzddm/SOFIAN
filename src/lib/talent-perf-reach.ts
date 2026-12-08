/**
 * Mise en avant intelligente des perfs pour les mails casting / outreach.
 *
 * Logique RELATIVE aux abonnés :
 * - 100k vues pour une créa à 500k abonnés → pas waouh
 * - 120k vues pour une créa à 30k abonnés → waouh (4×)
 *
 * Absolu uniquement pour les vrais hits viraux (ex. ≥ 1M vues).
 *
 * Règle plateforme (2026-12-07) : ne jamais attribuer une perf à TikTok/Reel/Story
 * sans association locale dans le texte ou champ CRM structuré.
 */

export type TalentPerfReachInput = {
  igFollowers?: number | null;
  ttFollowers?: number | null;
  igMoyenneVuesReels?: number | null;
  igMeilleurReelVues?: number | null;
  ttMoyenneVues?: number | null;
  ttMeilleurTiktokVues?: number | null;
  /** Peak vues stories (souvent storyViews30d / 7d saisis sur la fiche) */
  storyViewsMax?: number | null;
  storyViews30d?: number | null;
  storyViews7d?: number | null;
};

export type TalentPerfReachHighlight = {
  priority: "must" | "nice";
  /** Fragment FR pour le prompt / filet (ex. "meilleur TikTok 2,1M vues") */
  fr: string;
  /** Fragment EN */
  en: string;
};

export type ReachPlatform = "tiktok" | "reel" | "story" | "instagram" | "unknown";

export type ReachViewClaim = {
  value: number;
  platform: ReachPlatform;
  /** Index dans le texte source (si extrait) */
  index?: number;
};

function compactViews(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0";
  if (n >= 1_000_000) {
    const v = (n / 1_000_000).toFixed(1).replace(/\.0$/, "").replace(".", ",");
    return `${v}M`;
  }
  if (n >= 100_000) {
    return `${Math.round(n / 1_000)}k`;
  }
  if (n >= 1_000) {
    const v = (n / 1_000).toFixed(1).replace(/\.0$/, "").replace(".", ",");
    return `${v}k`;
  }
  return String(Math.round(n));
}

function compactViewsEn(n: number): string {
  return compactViews(n).replace(",", ".");
}

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0;
}

/** Ratio vues / abonnés. Sans abonnés → null (on bascule sur absolu viral). */
function viewsRatio(views: number, followers: number): number | null {
  if (views <= 0) return null;
  if (followers <= 0) return null;
  return views / followers;
}

const REL = {
  must: 2,
  nice: 1.2,
} as const;

const ABS_VIRAL = {
  content: 1_000_000,
  storyFloor: 150_000,
  storyRatioMust: 0.5,
  storyRatioNice: 0.25,
} as const;

type Tier = "must" | "nice" | null;

function tierFromRatio(
  views: number,
  followers: number,
  absoluteMust = ABS_VIRAL.content
): Tier {
  if (views <= 0) return null;
  if (views >= absoluteMust) return "must";
  const r = viewsRatio(views, followers);
  if (r === null) {
    if (views >= 500_000) return "must";
    if (views >= 150_000) return "nice";
    return null;
  }
  if (r >= REL.must) return "must";
  if (r >= REL.nice) return "nice";
  return null;
}

function tierStory(views: number, igFollowers: number): Tier {
  if (views <= 0) return null;
  const r = viewsRatio(views, igFollowers);
  if (views >= ABS_VIRAL.storyFloor) {
    if (r === null) return "must";
    if (r >= ABS_VIRAL.storyRatioMust) return "must";
    if (r >= ABS_VIRAL.storyRatioNice) return "nice";
    return null;
  }
  if (r === null) return null;
  if (r >= REL.must) return "must";
  if (r >= REL.nice) return "nice";
  return null;
}

type Part = { must: boolean; fr: string; en: string; platform: ReachPlatform; value: number };

/**
 * Construit 0..1 highlight à partir des perfs + peak stories, relatif aux abonnés.
 * Source CRM structurée — plateforme toujours explicite.
 */
export function buildTalentPerfReachHighlight(
  perf: TalentPerfReachInput | null | undefined
): TalentPerfReachHighlight | null {
  if (!perf) return null;

  const igFollowers = num(perf.igFollowers);
  const ttFollowers = num(perf.ttFollowers);
  const ttBest = num(perf.ttMeilleurTiktokVues);
  const igBest = num(perf.igMeilleurReelVues);
  const ttAvg = num(perf.ttMoyenneVues);
  const igAvg = num(perf.igMoyenneVuesReels);
  const story = Math.max(
    num(perf.storyViewsMax),
    num(perf.storyViews30d),
    num(perf.storyViews7d)
  );

  const parts: Part[] = [];

  const push = (
    tier: Tier,
    platform: ReachPlatform,
    value: number,
    fr: string,
    en: string
  ) => {
    if (!tier || value <= 0) return;
    parts.push({ must: tier === "must", fr, en, platform, value });
  };

  push(
    tierFromRatio(ttBest, ttFollowers),
    "tiktok",
    ttBest,
    `meilleur TikTok ${compactViews(ttBest)} vues`,
    `best TikTok ${compactViewsEn(ttBest)} views`
  );

  push(
    tierStory(story, igFollowers),
    "story",
    story,
    `jusqu'à ${compactViews(story)} vues en story`,
    `up to ${compactViewsEn(story)} story views`
  );

  push(
    tierFromRatio(igBest, igFollowers),
    "reel",
    igBest,
    `meilleur Reel ${compactViews(igBest)} vues`,
    `best Reel ${compactViewsEn(igBest)} views`
  );

  if (!(ttBest > 0 && ttAvg >= ttBest * 0.85)) {
    push(
      tierFromRatio(ttAvg, ttFollowers),
      "tiktok",
      ttAvg,
      `moy. ${compactViews(ttAvg)} vues TikTok`,
      `avg ${compactViewsEn(ttAvg)} TikTok views`
    );
  }
  if (!(igBest > 0 && igAvg >= igBest * 0.85)) {
    push(
      tierFromRatio(igAvg, igFollowers),
      "reel",
      igAvg,
      `moy. ${compactViews(igAvg)} vues Reels`,
      `avg ${compactViewsEn(igAvg)} Reel views`
    );
  }

  if (parts.length === 0) return null;

  const ordered = [
    ...parts.filter((p) => p.must),
    ...parts.filter((p) => !p.must),
  ].slice(0, 2);
  const isMust = ordered.some((p) => p.must);

  return {
    priority: isMust ? "must" : "nice",
    fr: ordered.map((p) => p.fr).join(" · "),
    en: ordered.map((p) => p.en).join(" · "),
  };
}

/** Bloc de référence factuelle CRM (stats structurées) — pour QC, sans recherche libre. */
export function buildCrmFactualReferenceBlock(
  perf: TalentPerfReachInput | null | undefined,
  language: "fr" | "en" = "fr"
): string {
  if (!perf) return "";
  const bits: string[] = [];
  const ttBest = num(perf.ttMeilleurTiktokVues);
  const ttAvg = num(perf.ttMoyenneVues);
  const igBest = num(perf.igMeilleurReelVues);
  const igAvg = num(perf.igMoyenneVuesReels);
  const story = Math.max(
    num(perf.storyViewsMax),
    num(perf.storyViews30d),
    num(perf.storyViews7d)
  );
  const story30 = num(perf.storyViews30d);
  const story7 = num(perf.storyViews7d);

  if (ttBest)
    bits.push(
      language === "en"
        ? `best TikTok ${compactViewsEn(ttBest)} views`
        : `best TT ${compactViews(ttBest)} vues`
    );
  if (ttAvg)
    bits.push(
      language === "en"
        ? `avg TikTok ${compactViewsEn(ttAvg)} views`
        : `moy. TT ${compactViews(ttAvg)} vues`
    );
  if (igBest)
    bits.push(
      language === "en"
        ? `best Reel ${compactViewsEn(igBest)} views`
        : `best Reel ${compactViews(igBest)} vues`
    );
  if (igAvg)
    bits.push(
      language === "en"
        ? `avg Reels ${compactViewsEn(igAvg)} views`
        : `moy. Reels ${compactViews(igAvg)} vues`
    );
  if (story30)
    bits.push(
      language === "en"
        ? `peak stories 30d ${compactViewsEn(story30)}`
        : `peak stories 30j ${compactViews(story30)}`
    );
  if (story7)
    bits.push(
      language === "en"
        ? `peak stories 7d ${compactViewsEn(story7)}`
        : `peak stories 7j ${compactViews(story7)}`
    );
  if (story && !story30 && !story7)
    bits.push(
      language === "en"
        ? `peak stories ${compactViewsEn(story)}`
        : `peak stories ${compactViews(story)}`
    );

  const crmReach = buildTalentPerfReachHighlight(perf);
  if (crmReach) {
    bits.push(
      language === "en"
        ? `CRM REACH (available${crmReach.priority === "must" ? ", strong signal" : ""}): ${crmReach.en}`
        : `PORTÉE CRM (disponible${crmReach.priority === "must" ? ", signal fort" : ""}): ${crmReach.fr}`
    );
  }
  return bits.join(" · ");
}

function detectPlatformNear(
  text: string,
  numberIndex: number,
  numberLength: number
): ReachPlatform {
  const radius = 56;
  const start = Math.max(0, numberIndex - radius);
  const slice = text.slice(
    start,
    Math.min(text.length, numberIndex + numberLength + radius)
  );
  const numberCenter = numberIndex - start + numberLength / 2;
  const patterns: Array<{ id: ReachPlatform; re: RegExp; weight: number }> = [
    {
      id: "story",
      re: /\b(?:stories?|story\s*views?|vues?\s+en\s+stor(?:y|ies)|peak\s+stories?)\b/gi,
      weight: 3,
    },
    { id: "reel", re: /\b(?:reels?)\b/gi, weight: 3 },
    { id: "tiktok", re: /\b(?:tiktoks?|tt)\b/gi, weight: 2 },
    { id: "instagram", re: /\b(?:instagram|\big\b)\b/gi, weight: 2 },
  ];
  let best: { id: ReachPlatform; score: number } | null = null;
  for (const p of patterns) {
    const re = new RegExp(p.re.source, "gi");
    let m: RegExpExecArray | null;
    while ((m = re.exec(slice))) {
      const platCenter = m.index + m[0].length / 2;
      const dist = Math.abs(platCenter - numberCenter);
      const afterPenalty = platCenter > numberCenter ? 22 : 0;
      const score = dist + afterPenalty - p.weight * 4;
      if (!best || score < best.score) best = { id: p.id, score };
    }
  }
  return best?.id || "unknown";
}

/**
 * Extrait les couples (valeur, plateforme locale) d’un texte libre.
 * Ne suppose JAMAIS TikTok par défaut.
 */
export function extractViewClaimsFromText(
  text: string | null | undefined
): ReachViewClaim[] {
  if (!text) return [];
  const src = String(text);
  const out: ReachViewClaim[] = [];
  const re =
    /(\d{1,3}(?:[.,]\d+)?)\s*([mMkK]|millions?)|\b(\d{1,3}(?:[ \u00a0]\d{3})+|\d{4,})\b(?:\s*(?:vues?|views?))?/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    let value = 0;
    if (m[3]) {
      value = Number(m[3].replace(/[\s\u00a0]/g, ""));
    } else {
      const raw = Number(String(m[1]).replace(",", "."));
      if (!Number.isFinite(raw)) continue;
      const unit = String(m[2] || "").toLowerCase();
      value = unit.startsWith("m")
        ? raw * 1_000_000
        : unit.startsWith("k")
          ? raw * 1_000
          : raw;
    }
    if (!Number.isFinite(value) || value < 1000) continue;
    const platform = detectPlatformNear(src, m.index, m[0].length);
    out.push({ value: Math.round(value), platform, index: m.index });
  }
  return out;
}

/** Extrait le plus gros volume de vues cité (rétrocompat). */
export function extractMaxViewsFromText(text: string | null | undefined): number {
  const claims = extractViewClaimsFromText(text);
  return claims.reduce((max, c) => (c.value > max ? c.value : max), 0);
}

/**
 * Si l'analyse créateur cite des hits viraux absents du CRM,
 * produit un highlight MUST — plateforme dérivée du texte, jamais forcée.
 */
export function buildReachFromResearchText(
  text: string | null | undefined,
  opts?: {
    ttFollowers?: number | null;
    igFollowers?: number | null;
    /** Hint faible : utilisé SEULEMENT si plateforme locale = unknown */
    platformHint?: "tiktok" | "reel" | "story" | "auto";
  }
): TalentPerfReachHighlight | null {
  const claims = extractViewClaimsFromText(text);
  if (!claims.length) return null;

  const tt = num(opts?.ttFollowers);
  const ig = num(opts?.igFollowers);

  // Choisir la meilleure claim avec plateforme résolue
  const scored = claims
    .map((c) => {
      let platform = c.platform;
      if (platform === "unknown" && opts?.platformHint && opts.platformHint !== "auto") {
        platform = opts.platformHint;
      }
      // Ne jamais promouvoir unknown → tiktok sans hint explicite
      return { ...c, platform };
    })
    .filter((c) => c.platform !== "unknown");

  if (!scored.length) return null;

  // Prefer must-tier claims
  const eligible = scored.filter((c) => {
    if (c.platform === "story") return Boolean(tierStory(c.value, ig));
    if (c.platform === "tiktok") return Boolean(tierFromRatio(c.value, tt));
    if (c.platform === "reel" || c.platform === "instagram")
      return Boolean(tierFromRatio(c.value, ig));
    return c.value >= ABS_VIRAL.content;
  });
  const pool = eligible.length ? eligible : scored.filter((c) => c.value >= 150_000);
  if (!pool.length) return null;

  pool.sort((a, b) => b.value - a.value);
  const best = pool[0]!;
  const labelFr =
    best.platform === "story"
      ? "story"
      : best.platform === "reel"
        ? "Reel"
        : best.platform === "tiktok"
          ? "TikTok"
          : "contenu";
  const labelEn =
    best.platform === "story"
      ? "story"
      : best.platform === "reel"
        ? "Reel"
        : best.platform === "tiktok"
          ? "TikTok"
          : "content";

  const fr =
    best.platform === "story"
      ? `jusqu'à ${compactViews(best.value)} vues en story (analyse)`
      : `hits ${labelFr} jusqu'à ${compactViews(best.value)} vues (analyse)`;
  const en =
    best.platform === "story"
      ? `up to ${compactViewsEn(best.value)} story views (research)`
      : `${labelEn} hits up to ${compactViewsEn(best.value)} views (research)`;

  return { priority: "must", fr, en };
}

function parseHighlightParts(
  h: TalentPerfReachHighlight
): Array<{ fr: string; en: string; value: number | null; platform: ReachPlatform }> {
  const frParts = h.fr.split(" · ").map((s) => s.trim()).filter(Boolean);
  const enParts = h.en.split(" · ").map((s) => s.trim()).filter(Boolean);
  return frParts.map((fr, i) => {
    const claims = extractViewClaimsFromText(fr);
    return {
      fr,
      en: enParts[i] || fr,
      value: claims[0]?.value ?? null,
      platform: claims[0]?.platform ?? "unknown",
    };
  });
}

/**
 * Fusionne CRM + analyse.
 * CRM prime : une valeur déjà couverte par le CRM (même nombre) ne peut pas
 * être ré-étiquetée par la recherche sur une autre plateforme.
 */
export function mergeReachHighlights(
  ...items: Array<TalentPerfReachHighlight | null | undefined>
): TalentPerfReachHighlight | null {
  const list = items.filter((x): x is TalentPerfReachHighlight => Boolean(x));
  if (list.length === 0) return null;

  // Premier argument = source prioritaire (CRM si appelé correctement)
  const primary = list[0]!;
  const primaryParts = parseHighlightParts(primary);
  const coveredValues = new Set(
    primaryParts.map((p) => p.value).filter((v): v is number => v != null)
  );
  const coveredByPlatform = new Map<number, ReachPlatform>();
  for (const p of primaryParts) {
    if (p.value != null) coveredByPlatform.set(p.value, p.platform);
  }

  const mergedFr: string[] = [...primaryParts.map((p) => p.fr)];
  const mergedEn: string[] = [...primaryParts.map((p) => p.en)];
  let anyMust = primary.priority === "must";

  for (const extra of list.slice(1)) {
    if (extra.priority === "must") anyMust = true;
    for (const part of parseHighlightParts(extra)) {
      if (part.value != null && coveredValues.has(part.value)) {
        const crmPlat = coveredByPlatform.get(part.value);
        // Contradiction plateforme → ignorer le fragment recherche
        if (
          crmPlat &&
          crmPlat !== "unknown" &&
          part.platform !== "unknown" &&
          part.platform !== crmPlat
        ) {
          continue;
        }
        // Même valeur déjà couverte → skip doublon
        continue;
      }
      if (mergedFr.length >= 2) break;
      mergedFr.push(part.fr);
      mergedEn.push(part.en);
      if (part.value != null) {
        coveredValues.add(part.value);
        coveredByPlatform.set(part.value, part.platform);
      }
    }
  }

  return {
    priority: anyMust ? "must" : "nice",
    fr: Array.from(new Set(mergedFr)).slice(0, 2).join(" · "),
    en: Array.from(new Set(mergedEn)).slice(0, 2).join(" · "),
  };
}
