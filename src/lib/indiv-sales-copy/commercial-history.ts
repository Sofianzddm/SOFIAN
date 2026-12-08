/**
 * Synthèse historique commercial Gmail — pipeline indiv (Leyna uniquement).
 * Types + format d’injection rédactionnelle (sans dump des fils complets).
 */

export const INDIV_COMMERCIAL_HISTORY_TTL_MS = 48 * 60 * 60 * 1000;

export type IndivCommercialExchangeRef = {
  date?: string | null;
  subject?: string | null;
  contact?: string | null;
  email?: string | null;
  summary: string;
};

export type IndivCommercialHistorySynthesis = {
  /** Aucun historique après recherche réussie. */
  noHistory: boolean;
  /** Scan Gmail en échec technique. */
  scanFailed: boolean;
  relationStatus: string;
  prospectNow: boolean | null;
  preferredAngle: string;
  historyToMention: string[];
  mustAvoid: string[];
  toneAdvice: string;
  suspendProspecting: boolean;
  suspendReason: string | null;
  facts: string[];
  hypotheses: string[];
  keyExchanges: IndivCommercialExchangeRef[];
  knownContacts: string[];
  pastCollaborations: string[];
  budgetsMentioned: string[];
  ongoingNegotiations: string[];
  /** Synthèse BD concise, exploitable. */
  conclusion: string;
};

export type IndivCommercialHistoryResult = {
  synthesis: IndivCommercialHistorySynthesis;
  analyzedAt: string;
  latestExchangeAt: string | null;
  exchangeRefs: IndivCommercialExchangeRef[];
  scanStatus: "ok" | "empty" | "failed" | "none";
  fromCache: boolean;
  source: string;
};

export function emptyIndivCommercialSynthesis(
  opts?: Partial<IndivCommercialHistorySynthesis>
): IndivCommercialHistorySynthesis {
  return {
    noHistory: true,
    scanFailed: false,
    relationStatus: "Aucun historique commercial identifié",
    prospectNow: true,
    preferredAngle: "",
    historyToMention: [],
    mustAvoid: [],
    toneAdvice: "Professionnel, chaleureux, cold",
    suspendProspecting: false,
    suspendReason: null,
    facts: [],
    hypotheses: [],
    keyExchanges: [],
    knownContacts: [],
    pastCollaborations: [],
    budgetsMentioned: [],
    ongoingNegotiations: [],
    conclusion: "Aucun historique commercial identifié",
    ...opts,
  };
}

const JSON_SCHEMA = `{
  "noHistory": boolean,
  "scanFailed": boolean,
  "relationStatus": "phrase courte",
  "prospectNow": true | false | null,
  "preferredAngle": "angle commercial à privilégier",
  "historyToMention": ["faits pertinents à rappeler dans le mail"],
  "mustAvoid": ["éléments interdits / sensibles"],
  "toneAdvice": "tutoiement/vouvoiement + proximité",
  "suspendProspecting": boolean,
  "suspendReason": "null ou motif",
  "facts": ["faits établis datés"],
  "hypotheses": ["hypothèses clairement marquées"],
  "keyExchanges": [{"date":"JJ/MM/AAAA","subject":"...","contact":"...","summary":"..."}],
  "knownContacts": ["Prénom — rôle"],
  "pastCollaborations": ["..."],
  "budgetsMentioned": ["..."],
  "ongoingNegotiations": ["..."],
  "conclusion": "5–10 lignes max, synthèse BD"
}`;

/**
 * Prompt synthèse commerciale.
 * - chatgpt-web : ChatGPT lit Gmail Leyna lui-même (Contabo / Casting Outreach).
 * - api : s’appuie sur un dossier factuel déjà scanné (fallback).
 */
export function buildIndivCommercialHistoryPrompt(args: {
  brandName: string;
  talentName: string;
  dossier?: string;
  hasExchange?: boolean;
  scanStatus?: string;
  mode?: "chatgpt-web" | "api";
}): string {
  const mode = args.mode || "api";
  const brand = args.brandName;
  const talent = args.talentName;

  const core = `Tu es un directeur commercial senior chez Glow Up Agency.

Analyse l'ensemble des échanges professionnels disponibles dans la boîte Gmail de Leyna concernant la marque suivante : ${brand}.

Recherche également les échanges avec les agences partenaires concernant cette marque.

Ton objectif est de comprendre l'état réel de notre relation commerciale avec cette marque avant une nouvelle prospection individuelle pour le talent suivant : ${talent}.

Identifie :
- Les précédentes collaborations réalisées.
- Les talents déjà proposés et les retours obtenus.
- Les interlocuteurs connus et leurs responsabilités.
- Les derniers échanges significatifs.
- Les préférences et besoins de la marque.
- Les budgets précédemment évoqués.
- Les négociations et demandes actuellement en cours.
- Les éventuels refus, restrictions ou demandes de ne plus être contacté.
- Le niveau de proximité avec chaque interlocuteur.
- Les opportunités commerciales identifiées.

À partir de ces éléments, formule une conclusion commerciale claire :
- Quelle est notre relation actuelle avec cette marque ?
- Est-il pertinent de prospecter maintenant ?
- Quel angle commercial privilégier ?
- Quel historique est pertinent de mentionner dans le prochain mail ?
- Quels éléments faut-il absolument éviter de mentionner ?
- Quel ton adopter ?
- Existe-t-il un motif justifiant de suspendre la prospection ?

Ne rédige pas le mail.
N'invente aucune information. Distingue les faits établis des hypothèses. Indique les dates et les références des échanges importants.
Si aucun historique n'est trouvé après une recherche réussie, indique simplement « Aucun historique commercial identifié » (noHistory=true).
Si tu ne peux pas accéder à Gmail / la recherche échoue, scanFailed=true et explique-le dans conclusion.

Fournis une synthèse concise, directement exploitable par le Business Developer et le moteur de rédaction commerciale.

Réponds UNIQUEMENT en JSON valide :
${JSON_SCHEMA}`;

  if (mode === "chatgpt-web") {
    return `PIPELINE INDIV · SYNTHÈSE HISTORIQUE COMMERCIAL — ${brand}
Tu es dans ChatGPT web (session Glow Up / Contabo), comme le tour historique Casting Outreach.

## MISSION
${core}

## MÉTHODE GMAIL (OBLIGATOIRE — comme Casting Outreach tour 1)
Recherche toi-même dans toute la boîte Gmail Leyna accessible :
1. Nom / variantes / domaines de **${brand}**
2. Agences partenaires et interlocuteurs liés à cette marque
3. Tous les talents Glow Up déjà associés à cette marque (pas seulement ${talent})
4. Propositions, négociations, refus, opt-out, budgets, activations

Ne limite PAS l’audit aux destinataires CRM du moment.
Pour chaque fait important : date + interlocuteur + preuve (sujet / fil).
Ne considère pas l’audit terminé après les premières réponses — vérifie les suites.

N’écris RIEN avant le JSON. Pas de markdown autour du JSON.`;
  }

  return `${core}

État scan Gmail API : ${args.scanStatus || "—"}
Échanges détectés (faits API) : ${args.hasExchange ? "oui" : "non"}

DOSSIER FACTUEL GMAIL (extraits / notes — ne pas restituer intégralement) :
${args.dossier || "(vide)"}`;
}

/**
 * Bloc compact pour indiv-sales — pas de dump des fils.
 */
export function formatIndivCommercialHistoryForPrompt(
  result: IndivCommercialHistoryResult | null | undefined,
  language: "fr" | "en" = "fr"
): string {
  if (!result) return "";
  const s = result.synthesis;
  if (result.scanStatus === "failed" || s.scanFailed) {
    return language === "en"
      ? `COMMERCIAL HISTORY (Leyna Gmail): COULD NOT BE VERIFIED (scan failed). Do not invent prior relationship. Cold cautious tone.`
      : `HISTORIQUE COMMERCIAL (Gmail Leyna) : N’A PAS PU ÊTRE VÉRIFIÉ (échec scan). N’invente aucune relation. Cold prudent.`;
  }
  if (s.noHistory || result.scanStatus === "empty" || result.scanStatus === "none") {
    return language === "en"
      ? `COMMERCIAL HISTORY: No commercial history identified. Cold prospecting. Do not invent past exchanges.`
      : `HISTORIQUE COMMERCIAL : Aucun historique commercial identifié. Prospection cold. N’invente aucun échange passé.`;
  }

  const lines = [
    language === "en"
      ? `COMMERCIAL HISTORY BRIEF (structured — do NOT dump raw threads; analyzed ${result.analyzedAt.slice(0, 10)}):`
      : `BRIEF HISTORIQUE COMMERCIAL (structuré — ne déverse PAS les fils bruts ; analysé le ${result.analyzedAt.slice(0, 10)}) :`,
    `- Relation : ${s.relationStatus}`,
    `- Prospecter maintenant : ${
      s.prospectNow === null ? "à juger" : s.prospectNow ? "oui" : "non"
    }`,
    s.suspendProspecting
      ? `- SUSPENDRE PROSPECTION : ${s.suspendReason || "oui"}`
      : null,
    s.preferredAngle ? `- Angle privilégié : ${s.preferredAngle}` : null,
    s.toneAdvice ? `- Ton : ${s.toneAdvice}` : null,
    s.historyToMention.length
      ? `- À mentionner si pertinent : ${s.historyToMention.slice(0, 4).join(" · ")}`
      : `- À mentionner : rien d’historique obligatoire`,
    s.mustAvoid.length
      ? `- À ÉVITER ABSOLUMENT : ${s.mustAvoid.slice(0, 6).join(" · ")}`
      : null,
    s.pastCollaborations.length
      ? `- Collabs passées : ${s.pastCollaborations.slice(0, 4).join(" · ")}`
      : null,
    s.ongoingNegotiations.length
      ? `- Négos en cours : ${s.ongoingNegotiations.slice(0, 3).join(" · ")}`
      : null,
    s.budgetsMentioned.length
      ? `- Budgets évoqués : ${s.budgetsMentioned.slice(0, 3).join(" · ")}`
      : null,
    s.knownContacts.length
      ? `- Interlocuteurs : ${s.knownContacts.slice(0, 5).join(" · ")}`
      : null,
    s.keyExchanges.length
      ? `- Échanges clés : ${s.keyExchanges
          .slice(0, 4)
          .map(
            (e) =>
              `${e.date || "?"} ${e.contact || ""} « ${e.subject || "—" } » — ${e.summary}`
          )
          .join(" | ")}`
      : null,
    s.conclusion ? `- Conclusion BD : ${s.conclusion}` : null,
    language === "en"
      ? `- RULE: only use historyToMention as optional light anchors; never invent; never treat brand-wide history as personal with this recipient unless listed.`
      : `- RÈGLE : n’utilise que historyToMention comme ancrages légers optionnels ; n’invente rien ; ne présente jamais l’historique marque global comme un échange perso avec CE destinataire sauf s’il est listé.`,
  ].filter(Boolean);

  return lines.join("\n");
}

export function parseIndivCommercialHistorySynthesis(
  raw: unknown
): IndivCommercialHistorySynthesis {
  const o =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  const strList = (v: unknown, max = 12): string[] =>
    Array.isArray(v)
      ? v
          .map((x) => String(x || "").trim())
          .filter(Boolean)
          .slice(0, max)
      : [];
  const refs = Array.isArray(o.keyExchanges)
    ? o.keyExchanges
        .map((x): IndivCommercialExchangeRef | null => {
          if (!x || typeof x !== "object") return null;
          const r = x as Record<string, unknown>;
          const summary = String(r.summary || "").trim();
          if (!summary) return null;
          return {
            date: String(r.date || "").trim() || null,
            subject: String(r.subject || "").trim() || null,
            contact: String(r.contact || "").trim() || null,
            email: String(r.email || "").trim() || null,
            summary: summary.slice(0, 400),
          };
        })
        .filter((x): x is IndivCommercialExchangeRef => Boolean(x))
        .slice(0, 10)
    : [];

  const prospectRaw = o.prospectNow;
  const prospectNow =
    prospectRaw === true ? true : prospectRaw === false ? false : null;

  return {
    noHistory: Boolean(o.noHistory),
    scanFailed: Boolean(o.scanFailed),
    relationStatus: String(o.relationStatus || "")
      .trim()
      .slice(0, 500),
    prospectNow,
    preferredAngle: String(o.preferredAngle || "").trim().slice(0, 800),
    historyToMention: strList(o.historyToMention, 8),
    mustAvoid: strList(o.mustAvoid, 10),
    toneAdvice: String(o.toneAdvice || "").trim().slice(0, 300),
    suspendProspecting: Boolean(o.suspendProspecting),
    suspendReason: o.suspendReason
      ? String(o.suspendReason).trim().slice(0, 400)
      : null,
    facts: strList(o.facts, 12),
    hypotheses: strList(o.hypotheses, 8),
    keyExchanges: refs,
    knownContacts: strList(o.knownContacts, 10),
    pastCollaborations: strList(o.pastCollaborations, 8),
    budgetsMentioned: strList(o.budgetsMentioned, 6),
    ongoingNegotiations: strList(o.ongoingNegotiations, 6),
    conclusion: String(o.conclusion || "").trim().slice(0, 2000),
  };
}
