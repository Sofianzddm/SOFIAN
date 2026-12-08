/**
 * QC rédactionnel — contrôles techniques bloquants vs préférences stylistiques = warnings.
 * preferPaid est interne : le QC ne doit PAS pousser le modèle à écrire « payant ».
 */

import {
  INDIV_BANNED_PHRASES_EN,
  INDIV_BANNED_PHRASES_FR,
} from "@/lib/indiv-sales-copy/banned";
import {
  detectBrandTraitAsTalentSignal,
  findStatPlatformMismatches,
} from "./factual-guards";
import {
  hasUnresolvedTemplateVars,
  textHasUnauthorizedTutoiement,
} from "./recipient-drafts";
import type { SalesWritingContextBundle, SalesWritingLanguage } from "./types";

export type SalesWritingQcResult = {
  passed: boolean;
  blocking: string[];
  warnings: string[];
};

const PLACEHOLDER_RE =
  /\[PRÉNOM\]|\[PRENOM\]|\[NOM\]|\[BRAND\]|\[TALENT\]|TODO|TBD|FIXME/i;

const FAKE_CLAIM_MARKERS =
  /\b(garanti|garantie|assuré|assurée|100\s*%|certifié sans réserve)\b/i;

/** Vocabulaire commercial prématuré / fuite d’objectif interne. */
const PREMATURE_COMMERCIAL_VOCAB_FR =
  /\b(payant|paid|rémunér\w*|budget|chiffrage|tarifs?|cachet|fee|kpi|deliverables?|livrables?|whitelisting|vehicle\s*loan|activation\s+premium|hero\s+content|dispositif)\b/i;

const PREMATURE_COMMERCIAL_VOCAB_EN =
  /\b(paid\s+collab|remunerat\w*|budget|pricing|rate\s*card|fee|kpi|deliverables?|whitelisting|vehicle\s*loan|premium\s+activation|hero\s+content)\b/i;

const PREMATURE_NEGOTIATION_FR =
  /\b(fourchette de (prix|budget)|droits d['’]usage|cession de droits|grille tarifaire|devis|proposition tarifaire)\b/i;

export function runSalesWritingQc(args: {
  subject: string;
  bodyHtml: string;
  bodyText: string;
  language: SalesWritingLanguage;
  context: SalesWritingContextBundle;
}): SalesWritingQcResult {
  const blocking: string[] = [];
  const warnings: string[] = [];
  const subject = String(args.subject || "").trim();
  const html = String(args.bodyHtml || "").trim();
  const textRaw = String(args.bodyText || "").trim();
  const textFromHtml = html
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  // Texte effectif : bodyText prioritaire, sinon dérivé du HTML (évite QC faux-négatif)
  const text = (textRaw || textFromHtml).replace(/\s+/g, " ").trim();
  const lang = args.language;
  const hay = `${subject}\n${text}`;

  if (!subject) blocking.push("SUBJECT_EMPTY");
  if (!html && !text) blocking.push("BODY_EMPTY");
  if (html && !textRaw) {
    // Anomalie : HTML présent mais bodyText vide — bloquant (le parcours doit normaliser)
    blocking.push("BODY_TEXT_EMPTY");
  }
  if (
    PLACEHOLDER_RE.test(subject) ||
    PLACEHOLDER_RE.test(html) ||
    PLACEHOLDER_RE.test(text) ||
    hasUnresolvedTemplateVars(subject) ||
    hasUnresolvedTemplateVars(html) ||
    hasUnresolvedTemplateVars(text)
  ) {
    blocking.push("PLACEHOLDER_LEAK");
  }

  const banned =
    lang === "en" ? INDIV_BANNED_PHRASES_EN : INDIV_BANNED_PHRASES_FR;
  const hayLower = hay.toLowerCase();
  for (const phrase of banned.slice(0, 40)) {
    const p = phrase.toLowerCase().trim();
    if (p.length >= 6 && hayLower.includes(p)) {
      blocking.push(`BANNED_PHRASE:${phrase}`);
      break;
    }
  }

  // Tutoiement = strictement par destinataire du CONTEXTE QC.
  // Le multi-draft scope toujours à 1 recipient avant QC : Clarisse (tu)
  // n’autorise jamais Louise. Si plusieurs recipients restent dans le contexte,
  // TOUS doivent autoriser le tu (jamais un OR / some).
  const allowTutoiement =
    args.context.recipients.length > 0 &&
    args.context.recipients.every((r) => Boolean(r.useTutoiement));
  if (!allowTutoiement && lang === "fr") {
    if (textHasUnauthorizedTutoiement(text)) {
      blocking.push("TU_WITHOUT_JUSTIFICATION");
    }
  }

  if (args.context.gmailForbidden || args.context.joeyCold) {
    if (
      /gmail|thread id|message-id|in-reply-to|échange précédent avec|comme on en a parlé/i.test(
        text
      )
    ) {
      blocking.push("JOEY_GMAIL_LEAK");
    }
  }

  if (args.context.recipients.length > 1) {
    for (const r of args.context.recipients) {
      const otherNames = args.context.recipients
        .filter((x) => x.email !== r.email)
        .map((x) => String(x.name || "").trim())
        .filter(Boolean);
      for (const n of otherNames) {
        if (
          n.length >= 3 &&
          new RegExp(`comme avec\\s+${escapeRe(n)}`, "i").test(text)
        ) {
          blocking.push("CROSS_RECIPIENT_FAMILIARITY");
        }
      }
    }
  }

  // Gifting auto — SANS exiger « payant » en contrepartie
  if (
    args.context.economy.banAutoFreeGifting &&
    /\b(gifting|prêt de (produit|véhicule)|prêter|produit offert|envoi gratuit|dotation)\b/i.test(
      hay
    )
  ) {
    warnings.push("POSSIBLE_AUTO_GIFTING_PITCH");
  }

  // Fuite vocabulaire économique / jargon CI dans le mail prospect
  const vocabRe =
    lang === "en" ? PREMATURE_COMMERCIAL_VOCAB_EN : PREMATURE_COMMERCIAL_VOCAB_FR;
  if (vocabRe.test(hay)) {
    warnings.push("PREMATURE_COMMERCIAL_VOCAB");
  }
  if (lang === "fr" && PREMATURE_NEGOTIATION_FR.test(hay)) {
    warnings.push("PREMATURE_NEGOTIATION");
  }

  if (FAKE_CLAIM_MARKERS.test(text)) {
    warnings.push("OVERCLAIM_LANGUAGE");
  }

  const words = text.split(/\s+/).filter(Boolean).length;
  // Longueur = préférence stylistique (warning). free_writing tolère plus large.
  if (words > 420) warnings.push("TOO_LONG");
  else if (words > 280) warnings.push("LONGER_THAN_USUAL");
  if (words > 0 && words < 35) warnings.push("TOO_SHORT");

  // Formulations artificielles / anglicismes marketing
  if (
    /\b(skincare\s*tech|relatable|post-training|self-care|end of day reset|morning reset|beauty-tech)\b/i.test(
      hay
    ) ||
    /son univers peut bien servir|match naturel entre|très “?vraie vie”?/i.test(
      hay
    )
  ) {
    warnings.push("ARTIFICIAL_MARKETING_PHRASE");
  }

  // Liens obligatoires quand le contexte les fournit (bloquant — pas seulement warning)
  const kitUrl = String(args.context.mediaKitUrl || "").trim();
  if (kitUrl) {
    const hasKitHref =
      html.includes(kitUrl) ||
      /href=["'][^"']*\/kit\/[^"']+["']/i.test(html);
    if (!hasKitHref) {
      blocking.push("MISSING_MEDIA_KIT_LINK");
    }
  } else if (
    /href=["'][^"']*\/kit\/[^"']+["']/i.test(html) ||
    /\bhttps?:\/\/[^\s<"']*\/kit\/[^\s<"']+/i.test(hay) ||
    /\(lien à ajouter\)|\(kit à ajouter\)|lien kit (manquant|à ajouter)/i.test(
      hay
    )
  ) {
    // Pas de kit vérifié dans le contexte → interdiction d’en inventer un
    blocking.push("INVENTED_MEDIA_KIT_LINK");
  }

  const igHtml = String(args.context.talentInstagramHtml || "").trim();
  const talentName = String(args.context.talentName || "").trim();
  if (igHtml && talentName) {
    const hasTalentIgLink =
      new RegExp(
        `<a\\b[^>]*href=["'][^"']*instagram\\.com[^"']*["'][^>]*>\\s*(?:<strong>)?\\s*${escapeRe(talentName)}`,
        "i"
      ).test(html) ||
      (html.includes("instagram.com") &&
        new RegExp(`<a\\b[^>]*>[^<]*${escapeRe(talentName)}`, "i").test(html));
    if (!hasTalentIgLink) {
      // Warning si le nom est cité sans lien — le backend peut encore upgrader ;
      // bloquant seulement si le nom apparaît en clair sans aucun lien IG dans le mail.
      if (
        new RegExp(escapeRe(talentName), "i").test(html) &&
        !/instagram\.com/i.test(html)
      ) {
        blocking.push("MISSING_TALENT_INSTAGRAM_LINK");
      } else if (!/instagram\.com/i.test(html)) {
        warnings.push("MISSING_TALENT_INSTAGRAM_LINK");
      }
    }
  } else if (
    /instagram\.com/i.test(html) ||
    /\(lien à ajouter\)|\(instagram à ajouter\)|ig\s*:\s*\(lien/i.test(hay)
  ) {
    // Pas d’IG vérifié dans le contexte → interdiction d’inventer URL / placeholder
    blocking.push("INVENTED_INSTAGRAM_LINK");
  }

  // Fiabilité factuelle : référence CRM structurée prioritaire (pas le brief contaminable)
  const factualRef = String(args.context.factualReferenceBlock || "").trim();
  const briefEvidence = [
    args.context.talentBlock,
    args.context.commercialIntelSummary,
    args.context.selectedAngleBrief,
  ]
    .map((x) => String(x || ""))
    .join("\n");
  const contextEvidence = factualRef || [
    briefEvidence,
    args.context.brandContextBlock,
  ]
    .map((x) => String(x || ""))
    .join("\n");
  const mismatches = findStatPlatformMismatches({
    contextText: contextEvidence,
    emailText: hay,
  });
  for (const m of mismatches) {
    blocking.push(
      `FACT_STAT_PLATFORM_MISMATCH:${m.value}:${m.contextPlatforms.join("|")}→${m.emailPlatform}`
    );
  }
  // Contradiction brief vs référence CRM → revue humaine (non bloquant rewrite)
  if (factualRef && briefEvidence.trim()) {
    const briefVsRef = findStatPlatformMismatches({
      contextText: factualRef,
      emailText: briefEvidence,
    });
    if (briefVsRef.length) {
      warnings.push(
        `FACT_BRIEF_PLATFORM_CONTAMINATION:${briefVsRef[0]!.value}:${briefVsRef[0]!.contextPlatforms.join("|")}→${briefVsRef[0]!.emailPlatform}`
      );
    }
  }
  const brandAsTalent = detectBrandTraitAsTalentSignal({
    emailText: text,
    talentBlock: String(args.context.talentBlock || ""),
    brandBlock: String(args.context.brandContextBlock || ""),
  });
  if (brandAsTalent.length) {
    warnings.push(`BRAND_TRAIT_AS_TALENT:${brandAsTalent[0]}`);
  }

  return {
    passed: blocking.length === 0,
    blocking,
    warnings,
  };
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function formatQcFeedback(qc: SalesWritingQcResult): string {
  const lines: string[] = [];
  if (qc.blocking.length) {
    lines.push("BLOCKING:");
    for (const b of qc.blocking) lines.push(`- ${b}`);
  }
  if (qc.warnings.length) {
    lines.push("WARNINGS (fix if possible, not always fatal):");
    for (const w of qc.warnings) lines.push(`- ${w}`);
  }
  return lines.join("\n");
}
