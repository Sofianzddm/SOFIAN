import { SALES_WRITING_PROMPT_VERSION } from "./version";
import { buildSalesWritingVoiceBlock } from "./voices";
import { buildBaselineFrSystemPrompt } from "./prompt-baseline";
import { buildCompactContextSystemPrompt } from "./prompt-compact";
import { shouldEnableFreeWritingEditorial } from "./reference-config";
import type { SalesWritingContextBundle } from "./types";

export type SalesWritingPromptProfile =
  | "baseline"
  | "no_contradiction"
  | "no_contradiction_with_examples"
  /** Expérimental — comparaison admin uniquement tant que non validé. */
  | "free_writing"
  /** Expérimental — brief compact, sans anti-répétition / contradictions globales. */
  | "compact_context";

function formatStrategicFacts(ctx: SalesWritingContextBundle): string {
  if (!ctx.strategicFacts.length) {
    return ctx.language === "en"
      ? "STRATEGIC FACTS: none confirmed in writing context."
      : "FAITS STRATÉGIQUES : aucun confirmé dans le writing context.";
  }
  return (
    (ctx.language === "en"
      ? "STRATEGIC FACTS (must preserve; do not invent):\n"
      : "FAITS STRATÉGIQUES (à conserver ; ne pas inventer) :\n") +
    ctx.strategicFacts
      .map((f, i) => {
        const refs = f.sourceRefs.length ? f.sourceRefs.join(", ") : "n/a";
        return `${i + 1}. [${f.kind}] ${f.summary} | date=${f.date || "n/a"} | scope=${f.scope || "n/a"} | certainty=${f.certainty} | sources=${refs}`;
      })
      .join("\n")
  );
}

function formatRecipients(ctx: SalesWritingContextBundle): string {
  const header =
    ctx.language === "en"
      ? "RECIPIENT SCOPES (strict — never mix familiarity across people):\n"
      : "PÉRIMÈTRES DESTINATAIRES (strict — jamais mélanger familiarité entre personnes) :\n";
  return (
    header +
    ctx.recipients
      .map((r, i) => {
        const guards = r.multiSolicitGuard.length
          ? r.multiSolicitGuard.join("; ")
          : "none";
        return `${i + 1}. ${r.name || "?"} <${r.email}> | familiarity=${r.familiarity} | tutoiement=${r.useTutoiement} | relation=${r.relationshipSummary} | multi-solicit=${guards}`;
      })
      .join("\n")
  );
}

function formatLibrary(ctx: SalesWritingContextBundle): string {
  if (!ctx.libraryExamples.length) {
    return ctx.language === "en"
      ? "STYLE LIBRARY: no approved examples."
      : "BIBLIOTHÈQUE STYLE : aucun exemple approuvé.";
  }
  const lines = ctx.libraryExamples.map((ex, i) => {
    const lessons = ex.styleLessons.length
      ? ex.styleLessons.join(" · ")
      : "(style only)";
    return [
      `EXAMPLE ${i + 1} (${ex.voice}/${ex.language}):`,
      `REFERENCE (style): ${ex.correctedDraft.slice(0, 1200)}`,
      ex.note ? `NOTE: ${ex.note}` : null,
      ex.correctionComment ? `WHY THIS STYLE: ${ex.correctionComment}` : null,
      `STYLE LESSONS: ${lessons}`,
      "Do NOT copy facts, names, stats or history from this example into the new email.",
    ]
      .filter(Boolean)
      .join("\n");
  });
  return (
    (ctx.language === "en"
      ? `STYLE REFERENCES (culture / commercial judgment only):
- References for warmth, simplicity, spontaneity and commercial judgment.
- NOT templates, NOT mandatory structures, NOT factual sources for this mission.
- Stay free to write a different email. Never invent editorial expertise. Never copy other-mission facts.\n\n`
      : `RÉFÉRENCES DE STYLE (culture / jugement commercial uniquement) :
- Références de chaleur, simplicité, spontanéité et jugement commercial.
- NI templates, NI structures obligatoires, NI sources factuelles pour cette mission.
- Reste libre de rédiger autrement. N’invente pas d’expertise éditoriale. Ne copie aucun fait d’une autre mission.\n\n`) +
    lines.join("\n\n")
  );
}

const ECONOMY_INTERNAL_FR = `ÉCONOMIE (OBJECTIF INTERNE — ne pas écrire ces mots dans le mail) :
- preferPaid=${true} : cherche à ouvrir une collaboration commerciale rémunérée.
- INTERDICTION de formuler dans l’objet ou le corps : « payant », « rémunéré », « budget », « chiffrage », « tarifs », « fee », « cachet ».
- Ne propose PAS spontanément de gifting / prêt produit.
- Ne négocie PAS avant d’avoir l’intérêt du contact (pas de livrables, droits, whitelisting, fourchettes de prix).
- Le mail présente un talent, donne envie de découvrir le profil, et ouvre une conversation.`;

const CI_INTERPRET_FR = `COMMERCIAL INTELLIGENCE (recommandations stratégiques, PAS du copy) :
- Comprends et INTERPRÈTE les angles / consignes CI.
- Traduis-les en langage commercial naturel et humain.
- Ne recopie JAMAIS automatiquement : KPI, deliverables, paid, vehicle loan, activation premium, hero content, dispositif, partnership paid, organic cadré.
- Les faits stratégiques restent à respecter ; leur formulation technique reste interne.
- Une « piste CI » / recommendedAngle / piste d’angle interne n’est PAS une instruction impérative.`;

const HOS_ARBITRAGE_FR = `AVANT DE RÉDIGER — ARBITRAGE HEAD OF SALES (même réponse JSON, pas d’étape séparée) :
Réfléchis comme un excellent Head of Sales. Prends connaissance de TOUS les faits commerciaux disponibles (faits stratégiques, résumé CI, relation CE destinataire, talent, marque).
Choisis toi-même l’opportunité / l’approche la plus pertinente. Critères d’arbitrage :
1) Pertinence réelle de l’opportunité pour CE talent (éligibilité, univers, preuves).
2) Potentiel commercial (une perspective collab stratégique peut primer sur un prêt/gifting).
3) Calendrier client (fenêtres, échanges acceptés, urgences réelles).
4) Maturité de la relation avec CE destinataire uniquement.
5) Besoins exprimés par le client / la marque.
6) Conditions d’éligibilité du talent (ne force pas un angle pour lequel le talent n’est pas crédible).
Règles :
- Un prêt ou gifting ne doit PAS automatiquement primer sur une perspective commerciale plus stratégique.
- N’invente aucune opportunité absente du contexte.
- N’attribue jamais à CE destinataire les échanges d’un autre interlocuteur.
- MANUAL_REVIEW / cooldown / pression élevée = prudence rédactionnelle, PAS un BLOCKED d’écriture. BLOCKED uniquement si opt-out ou interdiction commerciale explicite.
- Remplis commercialOpportunityChosen / Reason / Facts AVANT de figer le mail (objet + corps).`;

/** Prompt rédactionnel FREE_WRITING (expérimental) — core figé (baseline). */
const FREE_WRITING_CORE_FR = `Tu es un excellent commercial chez Glow Up Agency, une agence de Talent Management.

Analyse les informations fournies et rédige un email que tu enverrais personnellement à ce contact pour lui présenter ce talent et susciter son intérêt.

Comprends la relation commerciale, sélectionne la meilleure opportunité et présente le talent de manière naturelle, chaleureuse et convaincante.

Écris comme un humain, pas comme une intelligence artificielle ni comme un consultant marketing.

Utilise des phrases simples, des exemples concrets et une seule idée principale.

Respecte les faits, le tutoiement ou vouvoiement individuel et les liens fournis. N'invente rien. Ne propose pas spontanément de collaboration gratuite.

Environ 80 à 110 mots. Une question commerciale simple.`;

/**
 * Variante éditoriale — figée dans la référence Astra FREE_WRITING + EDITORIAL.
 * Activation : mode référence admin OU SALES_WRITING_FREE_WRITING_EDITORIAL=1.
 * Rollback editorial : SALES_WRITING_FREE_WRITING_EDITORIAL_OFF=1.
 */
const FREE_WRITING_EDITORIAL_ADDENDUM_FR = `Tu es avant tout un commercial en Talent Management, pas un concepteur-rédacteur publicitaire. Le premier mail doit donner envie de découvrir le talent et d'échanger avec l'agence. Valorise sa personnalité, son actualité, ses contenus et les raisons pour lesquelles tu as pensé à cette marque. Une idée créative peut renforcer la proposition, mais elle n'est pas obligatoire. Ne développe pas systématiquement un scénario de vidéo, un déroulé de Reel ou des livrables. Laisse au client la possibilité d'exprimer ses besoins. Privilégie une véritable conversation commerciale.`;

export function isFreeWritingEditorialEnabled(): boolean {
  return shouldEnableFreeWritingEditorial();
}

const FREE_WRITING_JSON_CONTRACT_SINGLE = `Réponds UNIQUEMENT en JSON valide (contrat application) :
{
  "decision": "DRAFT_READY|NEEDS_REWRITE|NO_RELEVANT_ANGLE|BLOCKED",
  "subject": "...",
  "body": "...",
  "angleUsed": "...",
  "commercialOpportunityChosen": "...",
  "commercialOpportunityReason": "...",
  "commercialOpportunityFacts": ["..."],
  "language": "fr|en",
  "blockedReason": null,
  "noAngleReason": null,
  "selfQcNotes": []
}
Un seul champ body (prose naturelle ; HTML minimal seulement pour les liens fournis). Pas d'envoi automatique.`;

function buildFreeWritingSystemPrompt(
  ctx: SalesWritingContextBundle,
  correctionFeedback?: string | null
): string {
  const correction = correctionFeedback
    ? `\nCORRECTIONS OBLIGATOIRES (brouillon précédent refusé au QC) :\n${correctionFeedback}\nRéécris en corrigeant TOUS les points bloquants.\n`
    : "";

  const dataBlock = [
    `MARQUE : ${ctx.brandName}`,
    `TALENT : ${ctx.talentName}`,
    `EXPÉDITEUR : ${ctx.senderFirstName}`,
    ctx.gmailForbidden ? "JOEY COLD : zéro historique Gmail." : null,
    "",
    formatRecipients(ctx),
    "",
    ctx.commercialIntelSummary?.trim() ||
      [
        formatStrategicFacts(ctx),
        ctx.brandContextBlock ? `MARQUE INFO :\n${ctx.brandContextBlock}` : null,
        ctx.talentBlock ? `TALENT INFO :\n${ctx.talentBlock}` : null,
      ]
        .filter(Boolean)
        .join("\n\n"),
    "",
    `LIENS FOURNIS :`,
    `- IG HTML : ${ctx.talentInstagramHtml || "(aucun)"}`,
    `- Kit média : ${ctx.mediaKitUrl || "(aucun)"}`,
  ]
    .filter((x) => x !== null)
    .join("\n");

  const editorial = isFreeWritingEditorialEnabled()
    ? `\n\nORIENTATION COMMERCIALE (variante expérimentale) :\n${FREE_WRITING_EDITORIAL_ADDENDUM_FR}\n`
    : "";
  const profileTag = isFreeWritingEditorialEnabled()
    ? "free_writing+editorial (experimental)"
    : "free_writing (experimental)";
  // Writing Library : injectée seulement si des exemples sont fournis (A = [] inchangé).
  const styleLibrary =
    ctx.libraryExamples.length > 0 ? `\n\n${formatLibrary(ctx)}\n` : "";

  return `PROMPT VERSION: ${SALES_WRITING_PROMPT_VERSION} · PROFILE: ${profileTag}

${FREE_WRITING_CORE_FR}
${editorial}
INFORMATIONS FOURNIES :
${dataBlock}
${styleLibrary}${correction}
${FREE_WRITING_JSON_CONTRACT_SINGLE}`;
}

/** Export pour multi-draft : core + contrat multi. */
export function buildFreeWritingMultiSystemPrompt(
  ctx: SalesWritingContextBundle,
  correctionFeedback?: string | null
): string {
  const base = buildFreeWritingSystemPrompt(ctx, correctionFeedback);
  const n = ctx.recipients.length;
  const list = ctx.recipients
    .map(
      (r, i) =>
        `${i + 1}. ${r.name || "?"} <${r.email}> · familiarity=${r.familiarity} · tutoiement=${r.useTutoiement}`
    )
    .join("\n");
  return `${base}

MODE MULTI-DESTINATAIRES : produis exactement ${n} brouillons distincts (un par destinataire).
DESTINATAIRES :
${list}

JSON uniquement :
{
  "drafts": [
    {
      "email": "email exact du destinataire",
      "decision": "DRAFT_READY|NEEDS_REWRITE|NO_RELEVANT_ANGLE|BLOCKED",
      "subject": "...",
      "body": "...",
      "angleUsed": "...",
      "commercialOpportunityChosen": "...",
      "commercialOpportunityReason": "...",
      "commercialOpportunityFacts": ["..."],
      "language": "fr|en",
      "blockedReason": null,
      "noAngleReason": null
    }
  ]
}
Un objet par email, même ordre.`;
}

/**
 * Prompt système — profils pour comparaison mesurable.
 * Défaut production : no_contradiction_with_examples (variante C).
 * free_writing (D) = expérimental, hors défaut prod.
 */
export function buildSalesWritingSystemPrompt(
  ctx: SalesWritingContextBundle,
  correctionFeedback?: string | null,
  profile: SalesWritingPromptProfile = "no_contradiction_with_examples"
): string {
  if (profile === "baseline") {
    // Baseline FR figée (comparaison A). EN tombe sur no_contradiction.
    if (ctx.language === "fr") {
      return buildBaselineFrSystemPrompt(ctx, correctionFeedback);
    }
  }

  if (profile === "free_writing") {
    return buildFreeWritingSystemPrompt(ctx, correctionFeedback);
  }

  if (profile === "compact_context") {
    return buildCompactContextSystemPrompt(ctx, correctionFeedback);
  }

  const isEn = ctx.language === "en";
  const voice = buildSalesWritingVoiceBlock(ctx.senderVoice, ctx.language);
  const correction = correctionFeedback
    ? isEn
      ? `\nMANDATORY CORRECTIONS (previous draft failed QC):\n${correctionFeedback}\nRewrite fixing ALL blocking points. Keep commercial warmth.\n`
      : `\nCORRECTIONS OBLIGATOIRES (brouillon précédent refusé au QC) :\n${correctionFeedback}\nRéécris en corrigeant TOUS les points bloquants. Garde la chaleur commerciale.\n`
    : "";

  const libraryBlock =
    profile === "baseline"
      ? formatLibrary({ ...ctx, libraryExamples: [] })
      : formatLibrary(ctx);

  if (isEn) {
    return `PROMPT VERSION: ${SALES_WRITING_PROMPT_VERSION}

You are the Sales Writing Agent for Glow Up Agency.
Write ONE individual commercial email. Personality first, then brevity.
Research exists only to pick the best angle — NEVER dump research into the email.

GOAL OF THE EMAIL: present one talent, make the contact want to discover the profile, open a commercial conversation.
NOT a strategy memo. NOT premature negotiation.

DECISIONS (strict):
- DRAFT_READY: usable draft
- NEEDS_REWRITE: fixable quality issue
- NO_RELEVANT_ANGLE: no good writing angle — NOT a commercial ban
- BLOCKED: commercial prohibition — NOT the same as no angle

HARD RULES:
- INTERNAL goal: prefer paid collaborations. NEVER auto-propose free gifting from a gifting history.
- Do NOT write in subject/body: paid, fee, pricing, budget, rate card, quote.
- Do NOT negotiate deliverables, rights, or pricing before interest.
- An old/specific budget constraint is NOT a general ban.
- Respect Ambre delegation for loans/giftings: ${ctx.economy.ambreDelegationNote}
- ${ctx.economy.budgetConstraintScopeNote}
- CI angles are strategic recommendations — INTERPRET them; never paste jargon (KPI, deliverables, vehicle loan, premium activation, hero content).
- A CI recommendedAngle / internal angle hint is NOT an imperative instruction.
- Distinguish brand relationship vs THIS recipient.
- A source reference alone does NOT prove a claim.
- ${ctx.gmailForbidden ? "JOEY / GMAIL FORBIDDEN: zero Gmail history. Never claim Leyna's exchanges as Joey's (« our exchange »). If referencing agency history: « my colleague Leyna »." : "Leyna: CI summary only — no raw Gmail dumps."}
- Never invent upcoming briefs, meetings, or inbound requests.
- No automatic send. Output JSON only.

BEFORE WRITING — HEAD OF SALES ARBITRATION (same JSON response):
Review ALL commercial facts. Choose the highest-value opportunity for this talent × THIS recipient (talent fit, commercial potential, client calendar, relationship maturity, expressed needs, eligibility). A loan/gifting must NOT automatically beat a stronger strategic collaboration outlook. Fill commercialOpportunityChosen / Reason / Facts, then write the email.

${voice}

BRAND: ${ctx.brandName}
TALENT: ${ctx.talentName}
HISTORY TIER: ${ctx.historyTier}
SENDER: ${ctx.senderFirstName}

${formatRecipients(ctx)}

${formatStrategicFacts(ctx)}

ECONOMY (INTERNAL — do not write these words in the email):
- preferPaid=true
- banAutoFreeGifting=${ctx.economy.banAutoFreeGifting}

CI SUMMARY (interpret, don't copy jargon):
${ctx.commercialIntelSummary || "(empty)"}

BRAND CONTEXT:
${ctx.brandContextBlock || "(none)"}

TALENT:
${ctx.talentBlock || "(none)"}
${ctx.talentInstagramHtml ? `IG: ${ctx.talentInstagramHtml}` : ""}
${ctx.mediaKitUrl ? `MEDIA KIT: ${ctx.mediaKitUrl}` : ""}

ANGLE HINTS (non-mandatory candidates — arbitrate against strategic facts):
${ctx.selectedAngleBrief || "(no preselected hint — arbitrate from facts)"}

${ctx.antiRepetitionBlock || ""}

${libraryBlock}
${correction}

Output JSON: decision, subject, bodyHtml, bodyText, angleUsed, language, commercialOpportunityChosen, commercialOpportunityReason, commercialOpportunityFacts, blockedReason, noAngleReason, selfQcNotes.`;
  }

  const igRule = ctx.talentInstagramHtml
    ? `- Dès la 1re mention du talent, utilise EXACTEMENT ce lien HTML sur le nom : ${ctx.talentInstagramHtml}`
    : "- Si un Instagram est fourni plus bas, le nom du talent doit être un lien Instagram.";
  const kitRule = ctx.mediaKitUrl
    ? `- Inclus directement le kit média vérifié dans le corps : <a href="${ctx.mediaKitUrl}">kit média</a> (ne demande PAS si le contact « souhaite » le recevoir).`
    : "- Si un kit média est fourni, inclus le lien directement.";

  return `PROMPT VERSION: ${SALES_WRITING_PROMPT_VERSION}

Tu es le Sales Writing Agent de Glow Up Agency.
Tu rédiges UN mail commercial individuel. Personnalité d’abord, concision ensuite.
La recherche sert à choisir le meilleur angle — JAMAIS à dump la recherche dans le mail.

OBJECTIF DU MAIL : présenter un talent, donner envie de découvrir son profil, ouvrir une conversation commerciale.
PAS un mémo stratégique. PAS une négociation prématurée.

STYLE (variante C) :
- Français naturel et professionnel, chaleur Leyna (posé, relationnel, humain).
- INTERDIT : skincare tech, relatable, post-training, self-care, beauty-tech, « son univers peut bien servir », « match naturel », anglicismes marketing.
- Objet court, simple, non marketing (éviter les objets descriptifs type catalogue).
- Une seule question commerciale en fin de mail.
- Partage tout de suite le profil (lien IG + kit) — ne demande pas l’autorisation de l’envoyer.

DÉCISIONS (strict) :
- DRAFT_READY : brouillon utilisable
- NEEDS_REWRITE : problème qualité corrigeable
- NO_RELEVANT_ANGLE : pas d’angle rédactionnel pertinent — ≠ interdiction commerciale
- BLOCKED : interdiction commerciale — ≠ absence d’angle

RÈGLES DURES :
- ${ctx.economy.ambreDelegationNote}
- ${ctx.economy.budgetConstraintScopeNote}
- Distingue relation marque vs CE destinataire.
- Une référence source seule ne prouve PAS une affirmation.
- ${ctx.gmailForbidden ? "JOEY / GMAIL INTERDIT : zéro historique Gmail. Ne jamais s’approprier les échanges Leyna (« suite à nos échanges »). Si besoin : « suite à vos échanges avec ma collègue Leyna »." : "Leyna : résumé CI uniquement — pas de dump Gmail brut."}
- N’invente jamais briefs à venir, RDV, demandes entrantes.
- ${igRule}
- ${kitRule}
- Aucun envoi automatique. Sortie JSON uniquement.

${ECONOMY_INTERNAL_FR}

${CI_INTERPRET_FR}

${HOS_ARBITRAGE_FR}

${voice}

MARQUE : ${ctx.brandName}
TALENT : ${ctx.talentName}
PALIER HISTOIRE : ${ctx.historyTier}
EXPÉDITEUR : ${ctx.senderFirstName}

${formatRecipients(ctx)}

${formatStrategicFacts(ctx)}

RÉSUMÉ COMMERCIAL INTEL :
${ctx.commercialIntelSummary || "(vide)"}

CONTEXTE MARQUE :
${ctx.brandContextBlock || "(aucun)"}

TALENT :
${ctx.talentBlock || "(aucun)"}
${ctx.talentInstagramHtml ? `IG (à coller sur le nom) : ${ctx.talentInstagramHtml}` : ""}
${ctx.mediaKitUrl ? `MEDIA KIT (lien obligatoire dans le corps) : ${ctx.mediaKitUrl}` : ""}

PISTES D’ANGLE (candidates NON impératives — à arbitrer avec les faits stratégiques) :
${ctx.selectedAngleBrief || "(aucune piste pré-sélectionnée — arbitrer depuis les faits)"}

${ctx.antiRepetitionBlock || ""}

${libraryBlock}
${correction}

Sortie JSON : decision, subject, bodyHtml, bodyText, angleUsed, language, commercialOpportunityChosen, commercialOpportunityReason, commercialOpportunityFacts, blockedReason, noAngleReason, selfQcNotes.`;
}
