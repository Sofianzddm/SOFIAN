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

const APP_BASE =
  process.env.NEXT_PUBLIC_BASE_URL?.replace(/\/$/, "") ||
  process.env.APP_URL?.replace(/\/$/, "") ||
  process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, "") ||
  "https://app.glowupagence.fr";

export function hasCustomKitMedia(slug: string): boolean {
  return Boolean(CUSTOM_KIT_HTML[slug.toLowerCase()]);
}

export function customKitPublicUrl(
  slug: string,
  baseUrl: string = APP_BASE
): string | null {
  const key = slug.toLowerCase();
  if (!CUSTOM_KIT_HTML[key]) return null;
  return `${baseUrl.replace(/\/$/, "")}/kit/${key}`;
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

/**
 * Si un talent à kit custom est cité mais sans son URL kit, injecte une phrase
 * avec le lien juste après la 1re mention du nom.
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
    if (out.includes(t.kitUrl)) continue;
    const nameRe = new RegExp(escapeRegex(t.name), "i");
    if (!nameRe.test(out)) continue;
    const linkLabel =
      language === "en"
        ? `${t.name.split(/\s+/)[0] || "their"} media kit`
        : `kit média de ${t.name.split(/\s+/)[0] || "la créatrice"}`;
    const sentence =
      language === "en"
        ? `<p>You can also browse <a href="${t.kitUrl}">${linkLabel}</a>.</p>`
        : `<p>Vous pouvez aussi consulter le <a href="${t.kitUrl}">${linkLabel}</a>.</p>`;
    // Injecte avant la clôture si possible, sinon à la fin du body utile.
    const closingRe =
      language === "en"
        ? /(<p>\s*)?Best regards,?(\s*<\/p>)?/i
        : /(<p>\s*)?Cordialement,?(\s*<\/p>)?/i;
    if (closingRe.test(out)) {
      out = out.replace(closingRe, `${sentence}\n$&`);
    } else {
      out = `${out.trim()}\n${sentence}`;
    }
  }
  return out;
}
