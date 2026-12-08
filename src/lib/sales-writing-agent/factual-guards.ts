/**
 * Contrôles factuels génériques (pas de hardcode marque/talent).
 * - Stats : plateforme / métrique du contexte doivent coller au mail.
 * - Traits marque ≠ traits talent automatiques (signal faible → warning).
 */

export type StatPlatform =
  | "tiktok"
  | "instagram"
  | "story"
  | "reel"
  | "youtube"
  | "snap"
  | "unknown";

/** Plus spécifique en premier pour le tie-break de proximité. */
const PLATFORM_PATTERNS: Array<{ id: StatPlatform; re: RegExp; weight: number }> =
  [
    {
      id: "story",
      re: /\b(?:stories?|story\s*views?|vues?\s+en\s+stor(?:y|ies)|peak\s+stories?)\b/gi,
      weight: 3,
    },
    { id: "reel", re: /\b(?:reels?)\b/gi, weight: 3 },
    { id: "tiktok", re: /\b(?:tiktoks?|tt)\b/gi, weight: 2 },
    { id: "instagram", re: /\b(?:instagram|\big\b)\b/gi, weight: 2 },
    { id: "youtube", re: /\b(?:youtube|\byt\b)\b/gi, weight: 2 },
    { id: "snap", re: /\b(?:snap(?:chat)?)\b/gi, weight: 2 },
  ];

function normalizeStatNumber(raw: string): number | null {
  const cleaned = raw
    .toLowerCase()
    .replace(/\s/g, "")
    .replace(/,/g, ".")
    .replace(/[^\dk.]/gi, "");
  if (!cleaned) return null;
  const m = cleaned.match(/^(\d+(?:\.\d+)?)(k)?$/i);
  if (!m) return null;
  let n = Number(m[1]);
  if (!Number.isFinite(n)) return null;
  if (m[2]) n *= 1000;
  return Math.round(n);
}

function windowAround(text: string, index: number, radius = 56): string {
  const start = Math.max(0, index - radius);
  const end = Math.min(text.length, index + radius);
  return text.slice(start, end);
}

/**
 * Plateforme la plus proche du nombre (distance + spécificité).
 * Évite qu’un « TT » distant vole une métrique « story » adjacente.
 */
function detectPlatformNear(
  fullText: string,
  numberIndex: number,
  numberLength: number
): StatPlatform {
  const radius = 56;
  const start = Math.max(0, numberIndex - radius);
  const slice = fullText.slice(
    start,
    Math.min(fullText.length, numberIndex + numberLength + radius)
  );
  const numberCenter = numberIndex - start + numberLength / 2;

  let best: { id: StatPlatform; score: number } | null = null;
  for (const p of PLATFORM_PATTERNS) {
    const re = new RegExp(p.re.source, "gi");
    let m: RegExpExecArray | null;
    while ((m = re.exec(slice))) {
      const platCenter = m.index + m[0].length / 2;
      const dist = Math.abs(platCenter - numberCenter);
      // Plateforme AVANT le chiffre = attribution primaire
      // (« TikTok … 765k »). Après = souvent une queue
      // (« … et ses stories aussi ») → pénalité.
      const afterPenalty = platCenter > numberCenter ? 22 : 0;
      const score = dist + afterPenalty - p.weight * 4;
      if (!best || score < best.score) {
        best = { id: p.id, score };
      }
    }
  }
  return best?.id || "unknown";
}

export type StatClaim = {
  value: number;
  platform: StatPlatform;
};

/** Extrait les couples (valeur, plateforme locale) d’un texte. */
export function extractStatClaims(text: string): StatClaim[] {
  const src = String(text || "");
  const out: StatClaim[] = [];
  const re =
    /(\d{1,3}(?:[ \u00a0]\d{3})+|\d+(?:[.,]\d+)?\s*k|\d{4,})/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    const value = normalizeStatNumber(m[0]);
    if (value == null || value < 1000) continue;
    const platform = detectPlatformNear(src, m.index, m[0].length);
    out.push({ value, platform });
  }
  return out;
}

/**
 * Si le mail attribue une valeur à une plateforme A alors que le contexte
 * ne l’associe qu’à B (≠ unknown), signaler un mismatch.
 *
 * Si le contexte associe la valeur à plusieurs plateformes (A et B),
 * l’email peut citer l’une d’elles sans mismatch.
 */
export function findStatPlatformMismatches(args: {
  contextText: string;
  emailText: string;
}): Array<{
  value: number;
  emailPlatform: StatPlatform;
  contextPlatforms: StatPlatform[];
}> {
  const ctxClaims = extractStatClaims(args.contextText);
  const mailClaims = extractStatClaims(args.emailText);
  const mismatches: Array<{
    value: number;
    emailPlatform: StatPlatform;
    contextPlatforms: StatPlatform[];
  }> = [];

  for (const mail of mailClaims) {
    if (mail.platform === "unknown") continue;
    const ctxSame = ctxClaims.filter((c) => c.value === mail.value);
    if (!ctxSame.length) continue;
    const ctxPlatforms = [
      ...new Set(
        ctxSame.map((c) => c.platform).filter((p) => p !== "unknown")
      ),
    ];
    if (!ctxPlatforms.length) continue;
    if (!ctxPlatforms.includes(mail.platform)) {
      mismatches.push({
        value: mail.value,
        emailPlatform: mail.platform,
        contextPlatforms: ctxPlatforms,
      });
    }
  }
  return mismatches;
}

const TALENT_ATTRIBUTION_RE =
  /\b(?:sp[ée]cialis[ée]e?\s+(?:en|dans)|expert(?:e)?\s+(?:en|dans)|connu(?:e)?\s+pour|reconnu(?:e)?\s+pour|positionn[ée]e?\s+(?:sur|comme)|r[ée]f[ée]rence\s+(?:en|dans))\s+([^.;,\n]{3,60})/gi;

/**
 * Warning soft : formulations qui attribuent au talent un trait
 * présent dans le bloc marque mais absent du bloc talent.
 */
export function detectBrandTraitAsTalentSignal(args: {
  emailText: string;
  talentBlock: string;
  brandBlock: string;
}): string[] {
  const email = String(args.emailText || "");
  const talent = String(args.talentBlock || "").toLowerCase();
  const brand = String(args.brandBlock || "").toLowerCase();
  if (!email.trim() || !brand.trim()) return [];

  const hits: string[] = [];
  let m: RegExpExecArray | null;
  const re = new RegExp(TALENT_ATTRIBUTION_RE.source, "gi");
  while ((m = re.exec(email))) {
    const phrase = String(m[1] || "")
      .trim()
      .toLowerCase()
      .replace(/\s+/g, " ");
    if (phrase.length < 4) continue;
    const tokens = phrase
      .split(/[^a-z0-9àâäéèêëïîôùûüç+-]+/i)
      .map((t) => t.trim())
      .filter((t) => t.length >= 4);
    if (!tokens.length) continue;
    const inTalent = tokens.every((t) => talent.includes(t));
    if (inTalent) continue;
    const inBrand = tokens.some((t) => brand.includes(t));
    if (inBrand) hits.push(phrase.slice(0, 80));
  }
  return hits;
}
