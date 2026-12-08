import { INDIV_SALES_PROMPT_VERSION } from "@/lib/indiv-sales-copy/version";
import { INDIV_BANNED_PHRASES_EN, INDIV_BANNED_PHRASES_FR } from "@/lib/indiv-sales-copy/banned";

export type BuildIndivSalesPromptArgs = {
  language: "fr" | "en";
  brandName: string;
  brandNameToken: string;
  firstNameToken: string;
  talentName: string;
  talentInstagramHtml?: string | null;
  mediaKitUrl?: string | null;
  useTutoiement: boolean;
  selectedContextBrief: string;
  talentsBlock: string;
  brandContextBlock?: string;
  exchangeBlock?: string;
  correctionFeedback?: string | null;
  hopeLine: string;
  greeting: string;
  closing: string;
  senderVoiceBlock?: string;
  historyTierBlock?: string;
  antiRepetitionBlock?: string;
  /** Synthèse historique commercial structurée (Leyna) — pas de dump Gmail. */
  commercialHistoryBlock?: string;
  /** Prénom commercial (Joey / Leyna) pour présentation cold. */
  senderFirstName?: string;
};

/**
 * Prompt rédaction pipeline indiv — mail commercial humain, personnalité BD.
 */
export function buildIndivSalesWritingPrompt(
  args: BuildIndivSalesPromptArgs
): string {
  const isEn = args.language === "en";
  const banned = (isEn ? INDIV_BANNED_PHRASES_EN : INDIV_BANNED_PHRASES_FR)
    .slice(0, 36)
    .map((p) => `« ${p} »`)
    .join(", ");
  const sender = String(args.senderFirstName || "").trim() || (isEn ? "the BD" : "le/la BD");

  const tuVous = args.useTutoiement
    ? isEn
      ? "Use a warm but professional tone (you)."
      : "TUTOIEMENT (tu/te/ton) — uniquement si l’historique le justifie."
    : isEn
      ? "Use polite you (vous equivalent): professional, no false familiarity."
      : "VOUVOIEMENT (vous/votre) — pas de fausse proximité.";

  const correction = args.correctionFeedback
    ? isEn
      ? `\nCORRECTIONS REQUIRED (previous draft failed QA):\n${args.correctionFeedback}\nRewrite fixing ALL points. Keep commercial warmth — do NOT over-compress into a cold memo.\n`
      : `\nCORRECTIONS OBLIGATOIRES (brouillon précédent refusé au QC) :\n${args.correctionFeedback}\nRéécris en corrigeant TOUS les points. Garde la chaleur commerciale — ne compress pas au point de rendre le mail impersonnel.\n`
    : "";

  if (isEn) {
    return `PROMPT VERSION: ${INDIV_SALES_PROMPT_VERSION}

You are an experienced Business Developer at Glow Up Agency.
You write ONE individual email to a marketing / influence / casting contact.

Think like a senior sales director. Write like a human BD who works in influence every day — personality first, then brevity.
Research is for picking the best angle — NEVER dump research into the email.

GOAL: get a reply, a brief, or a paid collab conversation.
NOT a strategy memo. NOT an ad. NOT a press release.
Concision is useful only when it still feels like a real salesperson talking.

${tuVous}

${args.senderVoiceBlock || ""}
${args.historyTierBlock || ""}
${args.commercialHistoryBlock || ""}
${args.selectedContextBrief}
${args.antiRepetitionBlock || ""}
${correction}

HARD RULES:
- On a TRUE cold first contact: you MUST introduce yourself and Glow Up naturally
  (e.g. “I’m ${sender} from Glow Up Agency and I’d love to introduce…”). Skip agency intro if the relationship tier says the brand already knows Glow Up.
- Present the talent like in a real sales meeting: who they are / what they share, then why you’re thinking of them for THIS brand or product — not a CV dump, not a marketing brochure.
- Weave stats INTO sentences (followers, engagement) — never as a detached bullet block or robotic list.
- Never turn an affinity HYPOTHESIS into an established fact. Prefer “I thought of her for…”, “she could fit…”, “I had her in mind for…” — NEVER “she is the perfect match / she clearly aligns / she is made for your brand”.
- Never invent facts. Never fake personal history.
- Never artificially flatter the brand.
- Never propose gifting unless explicitly instructed in ops notes.
- Prefer ONE commercial question that helps recover upcoming briefs / influence campaigns (e.g. “Do you have influence campaigns planned soon?”). Avoid vague “does this interest you?” when a brief-oriented question works.
- Vary wording — do not reuse the same opener every time.
- Target length: ~80–130 words excluding signature. Absolute max 170.
  Do NOT sacrifice warmth or a natural talent intro just to stay short.
- If Instagram link is provided, weave the name as the hyperlink — NEVER “check out their profile” / “you can find their profile”.
${args.talentInstagramHtml ? `- Talent link HTML (keep as-is): ${args.talentInstagramHtml}` : ""}
${
  args.mediaKitUrl
    ? `- Media kit URL (server-built): ${args.mediaKitUrl}
  If you mention the media kit, the real hyperlink MUST be present in the HTML (href to that URL). Never mention a kit without the link.`
    : `- No media kit URL — do NOT invent one, do NOT mention a media kit.`
}

BANNED (and equivalents): ${banned}

QUALITATIVE REFERENCE (cold, warm BD — do NOT copy as a systematic template; adapt to talent/brand/voice):
Hi {{contact.firstname}},
I hope you are doing well!
I’m Joey from Glow Up Agency and I’d love to introduce [Talent], whom we represent.
She regularly shares her skincare routines with her 115k Instagram followers, with a strong 7.57% engagement.
I especially thought of her for your [product]!
Here’s her [media kit](url).
Do you have influence campaigns planned soon?
Have a great day,

STRUCTURE (logical flow, not a rigid template):
1. ${args.greeting}
2. Exact line: ${args.hopeLine}
3. Cold: self + Glow Up + natural talent intro. Warm/client: skip agency intro, go to talent.
4. One living proof / content angle with stats woven in
5. Concrete reason linked to brand/product (as a suggestion, not a fact)
6. Media kit line with real link IF URL provided and useful
7. One brief-oriented question
8. Closing exactly: ${args.closing}
   FORBIDDEN: signing with a first name / Glow Up Agence after the closing (mailbox signature handles it).

RECIPIENT TOKEN: use EXACTLY ${args.firstNameToken}
BRAND: ${args.brandNameToken} (bold sparingly when used)

TALENT DATA (facts only):
${args.talentsBlock}

${args.brandContextBlock ? `BRAND CONTEXT (select, don't dump):\n${args.brandContextBlock}` : ""}
${args.exchangeBlock || ""}

Reply ONLY with valid JSON:
{"subject":"3–8 word natural subject including ${args.brandNameToken}","body":"email with \\n line breaks / light HTML"}`;
  }

  return `PROMPT VERSION: ${INDIV_SALES_PROMPT_VERSION}

Tu es un Business Developer expérimenté chez Glow Up Agency.
Tu rédiges UN mail individuel destiné à un responsable marketing, influence, communication ou casting.

Tu réfléchis comme un directeur commercial senior, mais tu écris comme un BD humain qui travaille quotidiennement dans l’influence — personnalité commerciale d’abord, concision ensuite.
Les recherches sont des sources pour choisir le meilleur angle — elles ne doivent JAMAIS être restituées intégralement.

OBJECTIF : obtenir une réponse, un brief ou une opportunité de collaboration rémunérée.
Tu ne rédiges pas une recommandation stratégique, ni une pub, ni un communiqué.
La concision n’a de valeur que si le mail sonne encore comme un vrai commercial qui parle.

${tuVous}

${args.senderVoiceBlock || ""}
${args.historyTierBlock || ""}
${args.commercialHistoryBlock || ""}
${args.selectedContextBrief}
${args.antiRepetitionBlock || ""}
${correction}

RÈGLES DURES :
- Premier contact à froid : tu DOIS te présenter et présenter Glow Up de façon naturelle
  (ex. « Je suis ${sender} de l’agence Glow Up et j’aimerais beaucoup vous présenter… »).
  Pas de présentation d’agence si le palier relation indique que la marque connaît déjà Glow Up.
- Présente le talent comme en vrai rendez-vous commercial : ce qu’il/elle partage, auprès de qui, puis pourquoi tu y penses pour CETTE marque / ce produit — pas un CV, pas une brochure marketing.
- Intègre les statistiques DANS les phrases (abonnés, engagement) — jamais en liste robotique détachée.
- Ne transforme JAMAIS une hypothèse d’affinité en fait établi. Préfère « J’ai pensé à elle pour… », « elle pourrait coller… », « j’avais notamment pensé à elle pour… » — JAMAIS « elle est parfaitement alignée / faite pour votre marque / en parfaite adéquation ».
- N’invente aucun fait. Pas de fausse proximité / faux historique perso.
- Ne flatte jamais artificiellement la marque.
- Ne propose pas de gifting sans instruction ops explicite.
- Privilégie UNE question qui permet de récupérer les prochains briefs / campagnes influence
  (ex. « Avez-vous des campagnes influence prévues prochainement ? »).
  Évite le vague « cela vous intéresserait ? » quand une question brief fonctionne.
- Varie les formulations d’un mail à l’autre.
- Longueur cible : ~80 à 130 mots hors signature. Maximum 170.
  Ne sacrifie PAS la chaleur humaine ni la présentation naturelle du talent juste pour raccourcir.
- Si un lien Instagram est fourni, le nom du talent = hyperlien — JAMAIS « tu peux retrouver son profil » / « voici son profil ».
${args.talentInstagramHtml ? `- Lien talent HTML (conserver tel quel) : ${args.talentInstagramHtml}` : ""}
${
  args.mediaKitUrl
    ? `- Kit média (URL serveur) : ${args.mediaKitUrl}
  Si tu mentionnes le kit média, le vrai hyperlien DOIT être présent dans le HTML (href vers cette URL). Jamais de mention de kit sans lien.`
    : `- Pas d’URL kit média — N’EN INVENTE PAS, ne mentionne pas de kit média.`
}

EXPRESSIONS À PROSCRIRE (et équivalents) : ${banned}

RÉFÉRENCE QUALITATIVE (cold, BD chaleureux — NE PAS recopier comme template systématique ; adapter au talent / marque / voix) :
Bonjour {{ contact.firstname }},
J'espère que vous allez bien !
Je suis Joey de l'agence Glow Up et j'aimerais beaucoup vous présenter [Talent], que nous accompagnons à l'agence.
Elle partage régulièrement ses routines skincare auprès de ses 115k abonnés sur Instagram, avec un très bel engagement de 7,57 %.
J'ai notamment pensé à elle pour votre [produit] !
Je vous partage son [kit média](url).
Avez-vous des campagnes influence prévues prochainement ?
Belle journée,

STRUCTURE (fil logique, pas un gabarit rigide) :
1. ${args.greeting}
2. Phrase EXACTE : ${args.hopeLine}
3. Cold : présentation de soi + Glow Up + présentation naturelle du talent. Client / relation : saute l’intro agence, va au talent.
4. Preuve vivante / angle contenu avec stats intégrées dans la phrase
5. Raison concrète liée à la marque / produit (en suggestion, pas en fait)
6. Ligne kit média avec vrai lien SI URL fournie et utile
7. Une question orientée briefs / campagnes
8. Clôture EXACTE : ${args.closing}
   INTERDIT : signer un prénom / Glow Up Agence après la clôture (signature boîte mail).

DESTINATAIRE : utilise EXACTEMENT ${args.firstNameToken}
MARQUE : ${args.brandNameToken} (gras avec parcimonie)

DONNÉES TALENT (faits uniquement) :
${args.talentsBlock}

${args.brandContextBlock ? `CONTEXTE MARQUE (sélectionner, ne pas tout déverser) :\n${args.brandContextBlock}` : ""}
${args.exchangeBlock || ""}

Réponds UNIQUEMENT en JSON valide :
{"subject":"objet naturel 3–8 mots incluant ${args.brandNameToken}","body":"mail avec \\n / HTML léger"}`;
}

export function buildIndivRelancePrompt(opts: {
  language: "fr" | "en";
  round: 1 | 2;
  brand: string;
  talentName: string;
  previousSubject: string;
  previousBodyExcerpt: string;
  suggestedCta: string;
  extraVerifiedFact?: string | null;
}): string {
  const isEn = opts.language === "en";
  const len =
    opts.round === 1
      ? isEn
        ? "20–50 words"
        : "20–50 mots"
      : isEn
        ? "30–70 words"
        : "30–70 mots";

  if (isEn) {
    return `You write a SHORT BD follow-up for Glow Up (individual talent pipeline).
Round ${opts.round}. Length: ${len}. Natural. No pressure. Do NOT repeat the first email.
Brand: ${opts.brand}. Talent: ${opts.talentName}.
${opts.round === 2 && opts.extraVerifiedFact ? `Optional verified add: ${opts.extraVerifiedFact}` : "Do NOT invent news or stats."}
CTA spirit: ${opts.suggestedCta}
Start: Hello {{contact.firstname}}, then Hope you're well?
Close: Have a great day, — never sign Leyna.
Previous subject: ${opts.previousSubject}
Previous body excerpt:
"""
${opts.previousBodyExcerpt.slice(0, 1200)}
"""
JSON only: {"body":"..."}`;
  }

  return `Tu rédiges une RELANCE COURTE BD Glow Up (pipeline indiv).
Round ${opts.round}. Longueur : ${len}. Naturelle. Sans pression. Ne répète PAS le premier mail.
Marque : ${opts.brand}. Talent : ${opts.talentName}.
${opts.round === 2 && opts.extraVerifiedFact ? `Élément vérifié optionnel : ${opts.extraVerifiedFact}` : "N’invente AUCUNE actualité ni statistique."}
Esprit CTA : ${opts.suggestedCta}
Début : Hello {{contact.firstname}}, puis J'espère que tu vas bien ?
Fin : Belle journée, — jamais signer Leyna.
Objet précédent : ${opts.previousSubject}
Extrait mail précédent :
"""
${opts.previousBodyExcerpt.slice(0, 1200)}
"""
JSON uniquement : {"body":"..."}`;
}
