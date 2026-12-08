/**
 * Comportements distincts selon la relation commerciale réelle.
 */

export type IndivHistoryTier =
  | "cold"
  | "existing_client"
  | "former_client"
  | "regular_contact";

export type IndivHistorySignals = {
  hasDirectRecipientExchange: boolean;
  /** Échange récent / fil actif avec ce contact. */
  isOngoingThread?: boolean;
  /** Collab / deal actuellement avec Glow Up (marque). */
  isActiveClient?: boolean;
  /** Ancienne collab terminée, pas d’échange récent. */
  isFormerClient?: boolean;
  /** Plusieurs allers-retours avec CE destinataire. */
  isRegularContact?: boolean;
};

export function resolveIndivHistoryTier(
  signals: IndivHistorySignals
): IndivHistoryTier {
  if (signals.isRegularContact && signals.hasDirectRecipientExchange) {
    return "regular_contact";
  }
  if (signals.isActiveClient) return "existing_client";
  if (signals.isFormerClient) return "former_client";
  if (signals.hasDirectRecipientExchange) return "regular_contact";
  return "cold";
}

export function buildIndivHistoryTierBlock(
  tier: IndivHistoryTier,
  language: "fr" | "en",
  senderFirstName?: string
): string {
  const who = String(senderFirstName || "").trim();
  const joeyLeynaEn = /^joey$/i.test(who)
    ? `\n- JOEY: Gmail history is Leyna’s only. Never “following up on our exchange”. If needed: “following up on your exchanges with my colleague Leyna”.`
    : "";
  const joeyLeynaFr = /^joey$/i.test(who)
    ? `\n- JOEY : seule la boîte Leyna est analysée. Jamais « suite à nos échanges ». Si besoin : « suite à vos échanges avec ma collègue Leyna ».`
    : "";
  if (language === "en") {
    switch (tier) {
      case "cold":
        return `RELATIONSHIP TIER — COLD (first contact):
- No personal history with this recipient. Do NOT invent familiarity.
- MANDATORY: introduce yourself + Glow Up in one natural sentence
  (e.g. “I’m ${who || "Joey/Leyna"} from Glow Up Agency and I’d love to introduce…”).
- Then present the talent as in a real sales meeting — warm, concrete, human.
- No “following our exchange”. End with a question about upcoming influence campaigns / briefs.${joeyLeynaEn}`;
      case "existing_client":
        return `RELATIONSHIP TIER — EXISTING CLIENT:
- Brand already works with Glow Up. Skip agency intro.
- Only mention past work if it DIRECTLY supports THIS talent pitch.
- Prefer: “another profile that could fit your next activations / briefs”.${joeyLeynaEn}`;
      case "former_client":
        return `RELATIONSHIP TIER — FORMER CLIENT:
- Past collab OK as a light bridge IF relevant to this pitch — never guilt / “we haven’t spoken”.
- Don’t reopen old deals; propose something new and concrete.
- Light self-intro only if useful; usually skip full agency pitch.${joeyLeynaEn}`;
      case "regular_contact":
        return `RELATIONSHIP TIER — REGULAR CONTACT (this person):
- Short personal anchor allowed ONLY from their real thread.
- Skip Glow Up agency intro. Straight to the talent.
- Then ask about next briefs / upcoming campaigns when natural.${joeyLeynaEn}`;
    }
  }

  switch (tier) {
    case "cold":
      return `PALIER RELATION — COLD (premier contact) :
- Aucun historique perso avec ce destinataire. Pas de fausse proximité.
- OBLIGATOIRE : te présenter + présenter Glow Up en une phrase naturelle
  (ex. « Je suis ${who || "Joey/Leyna"} de l’agence Glow Up et j’aimerais beaucoup vous présenter… »).
- Puis présente le talent comme en vrai RDV commercial — chaleureux, concret, humain.
- Jamais « suite à notre échange ». Termine par une question sur les prochaines campagnes influence / briefs.${joeyLeynaFr}`;
    case "existing_client":
      return `PALIER RELATION — CLIENT EXISTANT :
- La marque travaille déjà avec Glow Up. Pas de présentation d’agence.
- Ne cite une collab passée QUE si elle sert DIRECTEMENT ce pitch talent.
- Préfère : « un autre profil qui pourrait coller à vos prochaines activations / briefs ».${joeyLeynaFr}`;
    case "former_client":
      return `PALIER RELATION — ANCIEN CLIENT :
- Ancienne collab OK en pont léger SI pertinente pour ce pitch — jamais de culpabilisation.
- Ne rouvre pas d’anciens deals ; propose quelque chose de neuf et concret.
- Intro personnelle légère seulement si utile ; en général saute le pitch agence complet.${joeyLeynaFr}`;
    case "regular_contact":
      return `PALIER RELATION — INTERLOCUTEUR RÉGULIER (cette personne) :
- Ancrage perso court autorisé UNIQUEMENT depuis son vrai fil.
- Pas de présentation Glow Up. Puis directement le talent.
- Question sur les prochains briefs / campagnes quand c’est naturel.${joeyLeynaFr}`;
  }
}

/** Clôture adaptée à la relation — jamais « Cordialement » en FR. */
export function resolveIndivClosing(
  tier: IndivHistoryTier,
  language: "fr" | "en"
): string {
  if (language === "en") return "Have a great day,";
  if (tier === "existing_client" || tier === "regular_contact") {
    return "Bonne journée,";
  }
  return "Belle journée,";
}
