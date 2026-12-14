/**
 * Vérifie que la réponse Chat parle bien de la marque demandée
 * (évite de structurer MAC alors qu'on a lancé Avène).
 *
 * Matching souple : espaces / ponctuation ignorés
 * → « Redbull » matche « Red Bull », « L'Oréal » matche « Loreal », etc.
 */

function norm(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    // M·A·C / M.A.C → mac (sinon « m a c » trop fragile)
    .replace(/\bm\s*[·.\-_]?\s*a\s*[·.\-_]?\s*c\b/g, "mac")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Sans espaces : Red Bull / Redbull / red-bull → redbull */
function compact(s: string): string {
  return norm(s).replace(/\s+/g, "");
}

/** Tokens marque utiles (ignore cosmétiques / france / etc.). */
function companyTokens(company: string): string[] {
  const stop = new Set([
    "cosmetics",
    "cosmetic",
    "paris",
    "france",
    "fr",
    "the",
    "le",
    "la",
    "les",
    "de",
    "du",
    "des",
    "et",
    "group",
    "groupe",
    "company",
    "companies",
    "makeup",
    "beauty",
    "skincare",
    "professional",
  ]);
  return norm(company)
    .split(/\s+/)
    .map((t) => t.trim())
    // min 4 : évite faux positifs (« mal », « spa », « the »…)
    .filter((t) => t.length >= 4 && !stop.has(t));
}

export function answerMatchesCompany(
  answer: string,
  company: string
): { ok: true } | { ok: false; reason: string } {
  const slice = answer.slice(0, 8000);
  const a = norm(slice);
  const aCompact = compact(slice);
  const cCompact = compact(company);

  // 1) Forme compacte : « Redbull » ↔ « Red Bull », « nyxcosmetics » ↔ « NYX Cosmetics »
  if (cCompact.length >= 4 && aCompact.includes(cCompact)) {
    return { ok: true };
  }

  // 2) Préfixe compact (marque courte / Chat tronque) — min 5 pour limiter les faux positifs
  if (cCompact.length >= 5) {
    const prefix = cCompact.slice(0, Math.min(8, cCompact.length));
    if (prefix.length >= 5 && aCompact.includes(prefix)) {
      return { ok: true };
    }
  }

  // 3) Tokens individuels — frontières de mot (évite « labo » ⊂ « laboratoire »)
  const tokens = companyTokens(company);
  if (tokens.length) {
    const hit = tokens.filter((t) => {
      const re = new RegExp(`(?:^|[^a-z0-9])${t}(?:[^a-z0-9]|$)`);
      if (re.test(a)) return true;
      // Compact OK seulement si token assez long (évite sous-chaînes)
      const tc = t.replace(/\s+/g, "");
      return tc.length >= 6 && aCompact.includes(tc);
    });
    if (hit.length >= 1) return { ok: true };
  } else if (cCompact.length >= 3 && aCompact.includes(cCompact)) {
    return { ok: true };
  }

  return {
    ok: false,
    reason: `Réponse Chat ne mentionne pas « ${company} » — relance Analyse`,
  };
}

/**
 * Contabo a parfois capturé le PROMPT collé (pas la réponse assistant).
 * → structure 0 contact, item coincé en « Classification… ».
 */
export function isCartoPromptEcho(answer: string): boolean {
  const a = String(answer || "");
  if (a.length < 2000) return false;
  // Un vrai livrable commence rarement par le system prompt collé
  const startsAsPrompt =
    /^Tu es un \*\*Head of Research Influence/i.test(a.trim()) ||
    /^CANNES_CARTO\b/i.test(a.trim()) ||
    /^Tu es un \*\*Head of Research Festival/i.test(a.trim());
  if (!startsAsPrompt) return false;
  const hits = [
    /RÈGLE ABSOLUE\s*[—-]\s*3 CIRCUITS OBLIGATOIRES/i,
    /À la TOUTE FIN de ta réponse/i,
    /Ce code est UNIQUE à cette recherche/i,
    /si tu oublies ce code, la cartographie est considérée INCOMPLÈTE/i,
    /MARQUE À ANALYSER\s*\(CANNES\)/i,
  ].filter((re) => re.test(a)).length;
  // Prompt entier renvoyé tel quel (pas un scrap qui ré-affiche le user bubble)
  return hits >= 3;
}

/** Extrait la marque déclarée dans le prompt/réponse (« MARQUE À ANALYSER : X »). */
export function extractDeclaredMarque(answer: string): string | null {
  // Accepte aussi « MARQUE À ANALYSER (CANNES) : X »
  const m =
    answer.match(
      /MARQUE\s*[ÀA]\s*ANALYSER(?:\s*\([^)]*\))?\s*[:：]\s*([^\n*]+)/i
    ) ||
    answer.match(
      /\*\*\s*MARQUE\s*[ÀA]\s*ANALYSER(?:\s*\([^)]*\))?\s*[:：]\s*([^*]+)\*\*/i
    );
  const raw = String(m?.[1] || "").replace(/\*+/g, "").trim();
  return raw || null;
}

/**
 * Préfixes / suffixes corporate acceptés dans un titre élargi
 * (« Nestlé Nespresso », « Nespresso Nestlé ») sans être une autre marque.
 */
const PARENT_OR_GEO_TOKENS = new Set([
  "nestle",
  "waters",
  "group",
  "groupe",
  "holding",
  "holdings",
  "international",
  "intl",
  "france",
  "paris",
  "company",
  "companies",
  "maison", // « Maison Perrier » titré « Perrier »
]);

/**
 * Sous-chaîne OK seulement si le reste est vide ou purement corporate.
 * Bloque Maison Perrier ⊂ Maison Perrier-Jouët (reste « jouet »).
 */
function compactContainsAsSameBrand(shorter: string, longer: string): boolean {
  if (shorter.length < 5 || !longer.includes(shorter)) return false;
  const rest = longer.replace(shorter, " ").replace(/\s+/g, " ").trim();
  if (!rest) return true;
  const restTokens = rest
    .split(/\s+/)
    .flatMap((chunk) =>
      // découpe camel / collé : nestlejouet → tentative token brute
      chunk.match(/[a-z]{3,}/g) || [chunk]
    )
    .map((t) => t.trim())
    .filter((t) => t.length >= 4);
  if (!restTokens.length) return true;
  return restTokens.every((t) => PARENT_OR_GEO_TOKENS.has(t));
}

function brandsLooseMatch(a: string, b: string): boolean {
  const ca = compact(a);
  const cb = compact(b);
  if (!ca || !cb) return false;
  if (ca === cb) return true;

  // Sous-chaîne : autorise Nestlé+marque, refuse homonymes (Perrier-Jouët)
  if (ca.length >= cb.length) {
    if (compactContainsAsSameBrand(cb, ca)) return true;
  } else if (compactContainsAsSameBrand(ca, cb)) {
    return true;
  }

  const ta = companyTokens(a);
  const tb = companyTokens(b);
  if (!ta.length || !tb.length) return false;
  const tbSet = new Set(tb);
  if (!ta.every((t) => tbSet.has(t))) return false;
  // Tous les tokens de A sont dans B — B ne doit pas ajouter une autre marque
  // (ex. titre « Maison Perrier-Jouët » vs demandé « Maison Perrier »)
  const taSet = new Set(ta);
  const extra = tb.filter(
    (t) => !taSet.has(t) && !PARENT_OR_GEO_TOKENS.has(t)
  );
  return extra.length === 0;
}

/**
 * Extrait la marque du titre livrable :
 * « CARTOGRAPHIE … — RAY-BAN France » / « Cartographie Influence — Première Vision »
 * Le titre = seule vérité. Pas de comptage de mentions (Accor cité dans Gertrude ≠ contamination).
 */
export function extractCartoTitleBrand(answer: string): string | null {
  const head = String(answer || "").slice(0, 1500);
  const patterns = [
    // em/en dash avec espaces
    /CARTOGRAPHIE[^.\n]{0,120}?\s+[—–]\s*([^\n—–]{2,80})/i,
    // ASCII hyphen / sans espace autour du tiret long
    /CARTOGRAPHIE[^.\n]{0,120}?[—–\-]\s*([A-ZÀÂÄÉÈÊËÏÎÔÙÛÜÇ][^\n]{1,80})/i,
  ];
  for (const re of patterns) {
    const m = head.match(re);
    if (!m?.[1]) continue;
    let raw = m[1]
      .replace(/\*+/g, "")
      .replace(/\s+/g, " ")
      .trim();
    // Coupe le bruit collé : « PREMIÈRE VISION FRANCEGlow Up » → avant Glow/Agency/Date
    raw = raw
      .split(
        /\b(?:Glow\s*Up|Agency|Research|Date|Périmètre|Perimetre|Business)\b/i
      )[0]
      .replace(/\s*(?:FRANCE|FR|BENELUX|BE|Belgique)\s*$/i, "")
      .trim();
    if (raw.length >= 2) return raw;
  }
  return null;
}

/**
 * Gate anti-mélange : le TITRE du livrable décide.
 * Rayban titré « Première Vision » → reject. Point.
 * On ne compte PAS les mentions d’autres marques dans le corps
 * (une carto peut citer Accor / agences / clients sans être « contaminée »).
 *
 * Exception : `trustedByEndMarker` — le jeton GLOWUP_CART_DONE_* de CE run
 * est déjà dans la réponse (job Contabo done) → l’identité du run est le
 * marker, pas le titre (évite Boss « | COTY », typo « vorwek » / VORWERK…).
 */
export function answerBelongsToCompany(
  answer: string,
  company: string,
  opts?: { siblingBrands?: string[]; trustedByEndMarker?: boolean }
): { ok: true } | { ok: false; reason: string } {
  if (isCartoPromptEcho(answer)) {
    return {
      ok: false,
      reason: "Réponse = prompt collé (pas le livrable Chat) — relance",
    };
  }

  // Chrome UI scrapé (pas un livrable) → reject
  if (
    /^Skip to content/i.test(answer.trim()) ||
    /\bHome\s+Space\s+Scheduled\s+Plugins\b/i.test(answer.slice(0, 400))
  ) {
    return {
      ok: false,
      reason: "Capture écran ChatGPT (pas le livrable) — relance",
    };
  }

  // Jeton de CE run présent / job done lié → skip gate titre + mentions
  if (opts?.trustedByEndMarker) {
    return { ok: true };
  }

  const title = extractCartoTitleBrand(answer);
  if (title && !brandsLooseMatch(company, title)) {
    return {
      ok: false,
      reason: `Réponse titrée « ${title} » (attendu « ${company} ») — autre marque`,
    };
  }

  const declared = extractDeclaredMarque(answer);
  if (declared && !brandsLooseMatch(company, declared)) {
    return {
      ok: false,
      reason: `Réponse pour « ${declared} » (attendu « ${company} ») — autre marque`,
    };
  }

  // Titre OK (ou absent) → la marque demandée doit quand même apparaître
  const base = answerMatchesCompany(answer, company);
  if (!base.ok) return base;

  return { ok: true };
}
