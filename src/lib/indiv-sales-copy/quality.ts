import { findBannedPhrase } from "@/lib/indiv-sales-copy/banned";
import type { IndivHistoryTier } from "@/lib/indiv-sales-copy/history-tier";

export type IndivQualityIssue = {
  code: string;
  message: string;
};

export type IndivQualityInput = {
  subject: string;
  bodyHtml: string;
  language: "fr" | "en";
  talentName: string;
  brandName: string;
  hasDirectRecipientExchange: boolean;
  /** Si true, une PJ est réellement jointe côté produit. */
  hasRealAttachment?: boolean;
  historyTier?: IndivHistoryTier;
  mediaKitUrl?: string | null;
  senderFirstName?: string | null;
};

function stripHtml(html: string): string {
  return String(html || "")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function wordCount(text: string): number {
  const t = text.trim();
  if (!t) return 0;
  return t.split(/\s+/).filter(Boolean).length;
}

/** Corps hors salut / clôture approximatifs. */
function bodyCoreWords(plain: string, language: "fr" | "en"): number {
  let t = plain;
  t = t.replace(/^(hello|hi|bonjour|hey)\b[^,]*,?\s*/i, "");
  t = t.replace(
    /\b(j['’]espère que tu vas bien|j['’]espère que vous allez bien|hope you(?:'re| are) (?:doing )?well)\s*[?.!]?\s*/gi,
    ""
  );
  t = t.replace(
    /\b(cordialement|belle journ[eé]e|bonne journ[eé]e|best regards|have a great day|au plaisir)\b[\s\S]*$/i,
    ""
  );
  return wordCount(t);
}

const AFFINITY_AS_FACT_FR =
  /\b(parfaitement (align[ée]e?|adapt[ée]e?)|en parfaite adéquation|faite? pour (votre|ta) marque|match parfait|correspond parfaitement|est (l['’]idéal|l['’]incarnation)| incarne (parfaitement|idéalement))\b/i;

const AFFINITY_AS_FACT_EN =
  /\b(perfectly aligned|perfect match for|made for your brand|ideally suited|embodies (perfectly|ideally)|is the ideal (fit|profile))\b/i;

export function assessIndivSalesEmailQuality(
  input: IndivQualityInput
): IndivQualityIssue[] {
  const issues: IndivQualityIssue[] = [];
  const plain = stripHtml(input.bodyHtml);
  const words = bodyCoreWords(plain, input.language);
  const html = String(input.bodyHtml || "");
  const tier = input.historyTier || "cold";

  if (words < 45) {
    issues.push({
      code: "TOO_SHORT",
      message: `Trop court (${words} mots noyau) — viser ~80–130 avec chaleur commerciale.`,
    });
  } else if (words > 170) {
    issues.push({
      code: "TOO_LONG",
      message: `Trop long (${words} mots noyau) — max 170 ; garder le souffle humain sans digresser.`,
    });
  }

  const banned = findBannedPhrase(plain, input.language);
  if (banned) {
    issues.push({
      code: "BANNED_PHRASE",
      message: `Formulation IA interdite : « ${banned} ».`,
    });
  }

  // Em-dashes / tirets cadratins typiques LLM
  if (/[—–]{1,}/.test(html) || /\s-\s[A-ZÀÂÄÉÈÊËÎÏÔÙÛÜ]/.test(plain)) {
    if ((html.match(/—/g) || []).length >= 2) {
      issues.push({
        code: "EM_DASH",
        message: "Trop de tirets cadratins — reformuler en phrases simples.",
      });
    }
  }

  if (!/[?]/.test(plain)) {
    issues.push({
      code: "NO_QUESTION",
      message: "Pas de question commerciale finale.",
    });
  }

  // Question préférentiellement orientée briefs / campagnes (soft warning via retry)
  const hasBriefQuestion =
    input.language === "en"
      ? /\b(campaigns?|briefs?|activations?|coming up|planned|upcoming)\b/i.test(
          plain
        )
      : /\b(campagne|campagnes|brief|briefs|activations?|prévue|prévues|prochainement|à venir)\b/i.test(
          plain
        );
  if (!hasBriefQuestion && /[?]/.test(plain)) {
    issues.push({
      code: "WEAK_CTA_QUESTION",
      message:
        input.language === "en"
          ? "Prefer a question that recovers upcoming briefs / influence campaigns."
          : "Privilégier une question qui récupère les prochains briefs / campagnes influence.",
    });
  }

  const talent = String(input.talentName || "").trim();
  if (talent) {
    const norm = (s: string) =>
      s
        .normalize("NFD")
        .replace(/\p{M}/gu, "")
        .toLowerCase();
    const first = talent.split(/\s+/)[0] || talent;
    if (
      !norm(plain).includes(norm(talent)) &&
      !norm(plain).includes(norm(first))
    ) {
      issues.push({
        code: "MISSING_TALENT",
        message: `Le talent « ${talent} » n’apparaît pas clairement.`,
      });
    }
  }

  const claimsOwnExchange =
    /\b(suite à (notre|nos) (échange|échanges)|on avait (échangé|parlé)|comme on en avait parl|je reviens vers (toi|vous) suite|following up on our (exchange|conversation|chat)|as we (discussed|talked))\b/i.test(
      plain
    );
  const attributesToLeynaColleague =
    /\b(ma collègue\s+Leyna|mes échanges avec\s+Leyna|vos échanges avec\s+(ma collègue\s+)?Leyna|comme vous en aviez parl[ée] avec\s+Leyna|my colleague\s+Leyna|your (exchange|exchanges|conversation) with (my colleague\s+)?Leyna)\b/i.test(
      plain
    );
  const senderIsJoey = /^joey$/i.test(
    String(input.senderFirstName || "").trim()
  );

  // Joey : la boîte analysée est Leyna — interdiction de s’approprier l’historique.
  if (senderIsJoey && claimsOwnExchange && !attributesToLeynaColleague) {
    issues.push({
      code: "JOEY_CLAIMS_LEYNA_HISTORY",
      message:
        "Joey ne doit pas écrire « suite à nos échanges » : l’historique Gmail est celui de Leyna. Formuler « suite à vos échanges avec ma collègue Leyna ».",
    });
  } else if (!input.hasDirectRecipientExchange && claimsOwnExchange) {
    issues.push({
      code: "FALSE_PERSONAL_HISTORY",
      message:
        "Historique personnel inventé / attribué sans échange direct avec ce destinataire.",
    });
  }

  if (
    /\b(ci[- ]joint|pièce jointe|attached|please find attached|en pièce jointe)\b/i.test(
      plain
    ) &&
    !input.hasRealAttachment
  ) {
    issues.push({
      code: "FAKE_ATTACHMENT",
      message: "Mention de pièce jointe sans PJ réelle.",
    });
  }

  // Trop « powerpoint » : beaucoup de puces
  const bullets = (html.match(/<li\b/gi) || []).length;
  if (bullets >= 3) {
    issues.push({
      code: "TOO_MANY_BULLETS",
      message: "Trop de puces — un mail indiv = prose courte, pas une liste.",
    });
  }

  // Cold : présentation commerciale + Glow Up
  if (tier === "cold") {
    const sender = String(input.senderFirstName || "").trim();
    const hasAgency =
      /\bglow\s*up\b/i.test(plain) &&
      (input.language === "en"
        ? /\b(i['’]?m|i am|from)\b/i.test(plain)
        : /\b(je suis|de l['’]agence|chez)\b/i.test(plain));
    const hasSender =
      !sender || new RegExp(`\\b${sender.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(plain);
    if (!hasAgency || !hasSender) {
      issues.push({
        code: "MISSING_COLD_INTRO",
        message:
          input.language === "en"
            ? "Cold first contact must introduce the BD and Glow Up naturally."
            : "Premier contact à froid : présentation obligatoire du commercial et de Glow Up.",
      });
    }
  }

  // Kit média mentionné ⇒ lien réel obligatoire
  const mentionsKit =
    /\b(kit\s*m[eé]dia|media\s*kit|médiakit|mediakit)\b/i.test(plain);
  if (mentionsKit) {
    const kitUrl = String(input.mediaKitUrl || "").trim();
    const hasHrefKit =
      /href=["'][^"']*\/kit\/[^"']+["']/i.test(html) ||
      (kitUrl.length > 0 && html.includes(kitUrl));
    if (!hasHrefKit) {
      issues.push({
        code: "MEDIA_KIT_LINK_MISSING",
        message:
          "Kit média mentionné sans lien hypertexte réel — ajouter l’URL serveur ou retirer la mention.",
      });
    }
  }

  // Hypothèse d’affinité présentée comme fait
  const affinityFact =
    input.language === "en"
      ? AFFINITY_AS_FACT_EN.test(plain)
      : AFFINITY_AS_FACT_FR.test(plain);
  if (affinityFact) {
    issues.push({
      code: "AFFINITY_AS_FACT",
      message:
        "Ne pas transformer une hypothèse d’affinité en fait établi — reformuler en suggestion (« j’ai pensé à… »).",
    });
  }

  // Clôture Cordialement / Best regards interdite sur indiv FR/EN
  if (
    input.language === "fr"
      ? /\bcordialement\b/i.test(plain)
      : /\bbest regards\b/i.test(plain)
  ) {
    issues.push({
      code: "STIFF_CLOSING",
      message:
        input.language === "en"
          ? "Prefer “Have a great day,” over “Best regards,”."
          : "Privilégier « Belle journée » / « Bonne journée » plutôt que « Cordialement ».",
    });
  }

  return issues;
}

export function formatIndivQualityFeedback(issues: IndivQualityIssue[]): string {
  if (issues.length === 0) return "";
  return issues.map((i) => `- [${i.code}] ${i.message}`).join("\n");
}
