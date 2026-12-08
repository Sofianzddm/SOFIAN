/**
 * Personnalités rédactionnelles distinctes — pipeline indiv.
 * Inspirées des vrais patterns Leyna / Joey (mails gold + BD), adaptées au pitch 1 talent.
 */

export type IndivSenderVoice = "leyna" | "joey";

export function resolveIndivSenderVoice(
  fromEmail?: string | null
): IndivSenderVoice {
  const e = String(fromEmail || "")
    .trim()
    .toLowerCase();
  if (e.startsWith("joey@") || e.includes("joey@")) return "joey";
  return "leyna";
}

export function indivSenderFirstName(voice: IndivSenderVoice): string {
  return voice === "joey" ? "Joey" : "Leyna";
}

/**
 * Bloc prompt : style d’écriture distinct (pas les mêmes intros / fins).
 */
export function buildIndivSenderVoiceBlock(
  voice: IndivSenderVoice,
  language: "fr" | "en"
): string {
  if (language === "en") {
    if (voice === "joey") {
      return `SENDER VOICE — JOEY (Business Developer):
- Warm, slightly more energetic; curious about how the brand runs influence.
- On COLD: mandatory natural self-intro — “I’m Joey from Glow Up Agency and I’d love to introduce…” then the talent as in a real sales meeting. Do NOT paste a long “I just joined BD…” casting spiel.
- On warm/client tiers: skip agency intro; go straight to the talent.
- Before the mandated closing, vary the last commercial question — prefer upcoming campaigns / briefs.
- Avoid sounding like Leyna’s longer relationship-anchored style when there is no history.
- CRITICAL — Gmail history is Leyna’s mailbox only. NEVER write “following up on our exchange / our conversation” as if Joey himself spoke with the client.
- If you must reference prior agency contact found in Leyna’s inbox, attribute it explicitly: “following up on your exchanges with my colleague Leyna…” (never “our exchanges”).`;
    }
    return `SENDER VOICE — LEYNA (Head of Sales / long-standing BD):
- Calm, precise, relationship-aware. Speaks like someone who already knows the market.
- On COLD: still mandatory self + Glow Up intro, but more composed — “I’m Leyna from Glow Up Agency…” then a clean talent presentation.
- When history exists with THIS recipient: short anchor, then the talent — never a brand-wide history dump. Skip agency intro.
- Closings: composed; question preferably recovers next briefs.
- Never use Joey’s “just joined the BD team” intro.`;
  }

  if (voice === "joey") {
    return `VOIX EXPÉDITEUR — JOEY (Business Developer) :
- Ton chaleureux, un cran plus dynamique ; curieuse de comprendre comment la marque mène l’influence.
- En COLD : présentation OBLIGATOIRE naturelle — « Je suis Joey de l’agence Glow Up et j’aimerais beaucoup vous présenter… » puis le talent comme en vrai RDV commercial. JAMAIS coller l’intro casting longue « je viens de rejoindre le pôle BD… ».
- En palier client / relation : saute l’intro agence ; va directement au talent.
- Avant la formule de fin imposée, varie la question — privilégie campagnes / briefs à venir.
- Évite le style « relation installée » de Leyna quand il n’y a pas d’historique.
- CRITIQUE — Seule la boîte Gmail de Leyna est analysée. N’écris JAMAIS « suite à nos échanges / notre conversation » comme si Joey avait lui-même échangé avec le client.
- Si tu dois t’appuyer sur un historique trouvé dans la boîte Leyna, attribue-le clairement : « suite à vos échanges avec ma collègue Leyna… » (jamais « nos échanges »).`;
  }

  return `VOIX EXPÉDITEUR — LEYNA (Head of Sales / BD installée) :
- Ton posé, précis, relationnel. Comme quelqu’un qui connaît déjà le marché.
- En COLD : présentation OBLIGATOIRE de soi + Glow Up, plus posée — « Je suis Leyna de l’agence Glow Up… » puis présentation nette du talent.
- Si historique avec CE destinataire : ancrage court puis le talent — jamais un dump d’historique marque global. Pas d’intro agence.
- Questions : idéalement récupérer les prochains briefs.
- N’utilise JAMAIS l’intro Joey « je viens de rejoindre le pôle BD ».`;
}
