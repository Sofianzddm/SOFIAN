/**
 * Filet liens IG + kit média avant QC — aligné sur polish generate-email.
 * Le LLM doit déjà inclure les liens ; ce module évite faux négatifs QC
 * et garantit un HTML final exploitable même si le modèle oublie un href.
 */

import { ensureCustomKitLinksInHtml } from "@/lib/custom-kit-media";
import { upgradeTalentLinksInHtml } from "@/lib/talent-email-links";
import type { SalesWritingContextBundle } from "./types";

function instagramHandleFromHtml(html: string | null | undefined): string | null {
  const raw = String(html || "");
  const href = raw.match(/href=["']([^"']+)["']/i)?.[1] || "";
  const m =
    href.match(/instagram\.com\/([^/?#]+)/i) ||
    raw.match(/instagram\.com\/([^/?#"'\s>]+)/i);
  if (m?.[1]) return m[1].replace(/^@/, "");
  const at = raw.match(/@([A-Za-z0-9._]+)/);
  return at?.[1] || null;
}

/** Applique IG-sur-nom + injection kit si manquants. */
export function polishSalesWritingLinks(
  bodyHtml: string,
  ctx: SalesWritingContextBundle
): string {
  let out = String(bodyHtml || "");
  if (!out.trim()) return out;

  const name = String(ctx.talentName || "").trim();
  const handle = instagramHandleFromHtml(ctx.talentInstagramHtml);
  // Idempotent : si le nom est déjà un lien Instagram, ne pas re-upgrader.
  const alreadyLinked =
    Boolean(name) &&
    new RegExp(
      `<a\\b[^>]*href=["'][^"']*instagram\\.com[^"']*["'][^>]*>[\\s\\S]*?${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`,
      "i"
    ).test(out);
  if (name && handle && !alreadyLinked) {
    const parts = name.split(/\s+/);
    out = upgradeTalentLinksInHtml(out, [
      {
        prenom: parts[0] || "",
        nom: parts.slice(1).join(" ") || "",
        instagram: handle,
      },
    ]);
  }

  const kitUrl = String(ctx.mediaKitUrl || "").trim();
  if (kitUrl && name) {
    out = ensureCustomKitLinksInHtml(
      out,
      [{ name, kitUrl }],
      ctx.language === "en" ? "en" : "fr"
    );
  }

  return out;
}
