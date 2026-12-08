import { talentSlug } from "@/lib/talent-slug";

/**
 * Kits média HTML custom (importés) servis via /kit/[slug].
 * Source de vérité partagée : page kit + prompts casting.
 */
export const CUSTOM_KIT_HTML: Record<string, string> = {
  "roy-zamora": "/custom-kits/roy-zamora.html",
  "mae-brun": "/custom-kits/mae-brun.html",
  "arthur-garcia": "/custom-kits/arthur-garcia.html",
  "oceane-andrieu": "/custom-kits/oceane-andrieu.html",
};

/**
 * Kits type « deck » (tap gauche/droite, pas de scroll vertical).
 * Pour ceux-là on force scrolling="no" sur l’iframe (iOS Safari).
 * Les autres (ex. Roy, slides en scroll-snap vertical) DOIVENT pouvoir scroller.
 */
export const CUSTOM_KIT_DECK_NO_SCROLL = new Set([
  "roy-zamora",
  "mae-brun",
  "arthur-garcia",
  "oceane-andrieu",
]);

export function customKitAllowsIframeScroll(slug: string): boolean {
  return !CUSTOM_KIT_DECK_NO_SCROLL.has(slug.toLowerCase());
}

const PROD_KIT_BASE = "https://app.glowupagence.fr";

const RAW_APP_BASE =
  process.env.NEXT_PUBLIC_BASE_URL?.replace(/\/$/, "") ||
  process.env.APP_URL?.replace(/\/$/, "") ||
  process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, "") ||
  PROD_KIT_BASE;

/** Base publique des kits — jamais localhost (mails / QC / envoi). */
export function publicKitAppBase(explicit?: string | null): string {
  const raw = String(explicit || RAW_APP_BASE || PROD_KIT_BASE).replace(
    /\/$/,
    ""
  );
  if (
    /localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|\.local\b/i.test(raw) ||
    !/^https?:\/\//i.test(raw)
  ) {
    return PROD_KIT_BASE;
  }
  return raw;
}

const APP_BASE = publicKitAppBase();

export function hasCustomKitMedia(slug: string): boolean {
  return Boolean(CUSTOM_KIT_HTML[slug.toLowerCase()]);
}

export function customKitPublicUrl(
  slug: string,
  baseUrl: string = APP_BASE
): string | null {
  const key = slug.toLowerCase();
  if (!CUSTOM_KIT_HTML[key]) return null;
  const base = publicKitAppBase(baseUrl);
  return `${base}/kit/${key}`;
}

/** Résout le kit custom d’un talent (prénom+nom ou nom complet). */
export function resolveTalentCustomKitUrl(opts: {
  prenom?: string | null;
  nom?: string | null;
  fullName?: string | null;
  baseUrl?: string;
}): string | null {
  let prenom = (opts.prenom || "").trim();
  let nom = (opts.nom || "").trim();
  if ((!prenom || !nom) && opts.fullName) {
    const parts = String(opts.fullName).trim().split(/\s+/);
    prenom = prenom || parts[0] || "";
    nom = nom || parts.slice(1).join(" ") || "";
  }
  if (!prenom && !nom) return null;
  const slug = talentSlug(prenom, nom);
  return customKitPublicUrl(slug, opts.baseUrl);
}

export type CustomKitTalentRef = {
  name: string;
  prenom?: string | null;
  nom?: string | null;
  kitUrl: string;
};

export function collectCustomKitTalents(
  talents: Array<{
    name?: string | null;
    prenom?: string | null;
    nom?: string | null;
  }>,
  baseUrl: string = APP_BASE
): CustomKitTalentRef[] {
  const out: CustomKitTalentRef[] = [];
  const seen = new Set<string>();
  for (const t of talents) {
    const name = String(t.name || `${t.prenom || ""} ${t.nom || ""}`).trim();
    const kitUrl = resolveTalentCustomKitUrl({
      prenom: t.prenom,
      nom: t.nom,
      fullName: name,
      baseUrl,
    });
    if (!kitUrl || seen.has(kitUrl)) continue;
    seen.add(kitUrl);
    const parts = name.split(/\s+/);
    out.push({
      name,
      prenom: t.prenom || parts[0] || "",
      nom: t.nom || parts.slice(1).join(" ") || "",
      kitUrl,
    });
  }
  return out;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Chemin canonique `/kit/{slug}` extrait d’une URL kit (host ignoré). */
export function kitPathFromUrl(url: string): string | null {
  const m = String(url || "").match(/\/kit\/([a-z0-9-]+)/i);
  return m ? `/kit/${m[1].toLowerCase()}` : null;
}

function htmlHasKitPath(html: string, kitPath: string): boolean {
  const esc = escapeRegex(kitPath);
  return new RegExp(`href=["'][^"']*${esc}[^"']*["']`, "i").test(html);
}

function textOutsideAnchors(html: string): string {
  return String(html || "")
    .split(/(<a\b[^>]*>[\s\S]*?<\/a>)/gi)
    .filter((part) => !/^<a\b/i.test(part))
    .join(" ");
}

/**
 * Si un talent à kit custom est cité mais sans son URL kit, injecte une phrase
 * avec le lien juste après la 1re mention du nom.
 */
function upgradeFirstPlainKitMention(
  html: string,
  kitUrl: string,
  language: "fr" | "en"
): string {
  const mentionRe =
    language === "en"
      ? /\b((?:his|her|their|the)\s+)?media\s+kit\b/i
      : /\b((?:son|sa|leur|le|un)\s+)?kit\s+m[eé]dia(?:\s+de\s+[A-Za-zÀ-ÿ-]+)?\b/i;
  // Ne modifier que les segments hors <a>…</a>
  const parts = String(html || "").split(/(<a\b[^>]*>[\s\S]*?<\/a>)/gi);
  let done = false;
  return parts
    .map((part) => {
      if (done || /^<a\b/i.test(part)) return part;
      return part.replace(mentionRe, (full) => {
        if (done) return full;
        done = true;
        return `<a href="${kitUrl}">${full}</a>`;
      });
    })
    .join("");
}

/**
 * Retire les paragraphs d’injection kit en trop (garde le 1er lien `/kit/{slug}`).
 * Cas : plain « kit média » + « Voici le… » OU double inject localhost/prod.
 */
function stripRedundantKitInjectParagraphs(
  html: string,
  kitPath: string,
  language: "fr" | "en"
): string {
  const esc = escapeRegex(kitPath);
  const hrefRe = new RegExp(`href=["'][^"']*${esc}[^"']*["']`, "gi");
  const hrefCount = (String(html || "").match(hrefRe) || []).length;
  if (hrefCount < 2) return html;

  const injectRe =
    language === "en"
      ? new RegExp(
          `<p>\\s*Here is\\s*<a\\b[^>]*href=["'][^"']*${esc}[^"']*["'][^>]*>[\\s\\S]*?<\\/a>\\.?\\s*<\\/p>\\s*`,
          "gi"
        )
      : new RegExp(
          `<p>\\s*Voici le\\s*<a\\b[^>]*href=["'][^"']*${esc}[^"']*["'][^>]*>[\\s\\S]*?<\\/a>\\.?\\s*<\\/p>\\s*`,
          "gi"
        );

  // Y a-t-il un lien kit HORS paragraph d’injection ?
  const withoutInjects = String(html).replace(injectRe, "");
  const hasEarlierKit = hrefRe.test(withoutInjects);
  hrefRe.lastIndex = 0;

  let keptInject = 0;
  return String(html).replace(injectRe, (full) => {
    if (hasEarlierKit) return ""; // lien inline déjà là → drop tous les injects
    keptInject += 1;
    return keptInject === 1 ? full : ""; // sinon garder le 1er inject seulement
  });
}

/**
 * Idempotent :
 * - tout href `/kit/{slug}` (localhost ou prod) → no-op (après dédoublonnage inject)
 * - mention « kit média » hors <a> → upgrade du 1er texte (pas de 2ᵉ phrase)
 * - sinon → une seule injection avant signature
 * Toujours injecte l’URL publique (jamais localhost).
 */
export function ensureCustomKitLinksInHtml(
  html: string,
  talents: CustomKitTalentRef[],
  language: "fr" | "en" = "fr"
): string {
  if (!html || talents.length === 0) return html;
  let out = html;
  for (const t of talents) {
    if (!t.kitUrl || !t.name) continue;
    const kitPath = kitPathFromUrl(t.kitUrl);
    if (!kitPath) continue;
    // Canonique public — évite localhost puis rewrite → double injection
    const publicUrl =
      customKitPublicUrl(kitPath.replace(/^\/kit\//, "")) ||
      `${PROD_KIT_BASE}${kitPath}`;

    const nameRe = new RegExp(escapeRegex(t.name), "i");
    if (!nameRe.test(out)) continue;

    const shortName = t.name.split(/\s+/)[0] || "";
    const linkLabel =
      language === "en"
        ? `${shortName || "their"} media kit`
        : `kit média de ${shortName || "la créatrice"}`;

    // 1) Upgrade mention texte hors <a> (même si un inject « Voici le » existe déjà)
    const outside = textOutsideAnchors(out);
    const hasPlainMention =
      language === "en"
        ? /\bmedia\s+kit\b/i.test(outside)
        : /\bkit\s+m[eé]dia\b/i.test(outside);
    if (hasPlainMention) {
      out = upgradeFirstPlainKitMention(out, publicUrl, language);
    }

    // 2) Dédupe injects redondants (garde le 1er lien kit)
    out = stripRedundantKitInjectParagraphs(out, kitPath, language);

    if (htmlHasKitPath(out, kitPath) || out.includes(publicUrl)) continue;

    // 3) Aucun lien kit → une seule injection
    const sentence =
      language === "en"
        ? `<p>Here is <a href="${publicUrl}">${linkLabel}</a>.</p>`
        : `<p>Voici le <a href="${publicUrl}">${linkLabel}</a>.</p>`;
    const closingRe =
      language === "en"
        ? /(<p>\s*)?(?:Best regards|Have a great day|Looking forward|Speak soon|Thanks),?(\s*<\/p>)?/i
        : /(<p>\s*)?(?:Cordialement|Belle journ[eé]e|Bonne journ[eé]e|[ÀA]\s+bient[oô]t|Bien [àa] vous|Au plaisir),?(\s*<\/p>)?/i;
    const signatureRe =
      /(<p>\s*)?(?:Leyna|Joey|Sofian)(?:\s*<\/p>)?\s*$/i;
    if (closingRe.test(out)) {
      out = out.replace(closingRe, `${sentence}\n$&`);
    } else if (signatureRe.test(out)) {
      out = out.replace(signatureRe, `${sentence}\n$&`);
    } else {
      out = `${out.trim()}\n${sentence}`;
    }
  }
  return out;
}
