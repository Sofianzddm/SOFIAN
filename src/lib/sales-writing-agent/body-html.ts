/**
 * Normalisation HTML des corps SWA — préserve les liens inline FREE_WRITING.
 * Ne pas exiger que le HTML commence par « < » (souvent « Bonjour … <a…> »).
 */

import { plainTextToEmailHtml } from "@/lib/email-body-html";
import { plainTextFromHtml } from "./schema";

export function htmlLooksRich(input: string): boolean {
  return /<\/?[a-z][\s\S]*>/i.test(String(input || ""));
}

/**
 * Conserve les sauts de paragraphe d’un corps riche déjà tagué
 * (FREE_WRITING : « Bonjour…\\n\\n…<a>… ») sans retoucher les balises.
 */
export function preserveRichParagraphBreaks(html: string): string {
  const raw = String(html || "");
  if (!raw.trim()) return raw;
  if (/<(?:p|br)\b/i.test(raw)) return raw;
  return raw
    .replace(/\r\n/g, "\n")
    .replace(/\n{2,}/g, "<br /><br />")
    .replace(/\n/g, "<br />");
}

/**
 * Si rawHtml contient déjà des balises (ex. <a href=kit>), le conserver.
 * Sinon convertir depuis texte. Ne jamais préférer bodyText plain au HTML riche.
 */
export function coerceSalesWritingBodyHtml(
  rawHtml: string,
  rawText?: string
): string {
  const html = String(rawHtml || "").trim();
  const text = String(rawText || "").trim();
  if (htmlLooksRich(html)) return preserveRichParagraphBreaks(html);
  if (htmlLooksRich(text)) return preserveRichParagraphBreaks(text);
  if (html) return plainTextToEmailHtml(html) || html;
  if (text) return plainTextToEmailHtml(text) || text;
  return "";
}

export function deriveBodyTextFromFinalHtml(bodyHtml: string): string {
  return plainTextFromHtml(bodyHtml);
}
