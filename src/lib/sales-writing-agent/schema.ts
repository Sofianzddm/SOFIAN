/**
 * Schéma JSON attendu du LLM — un seul appel structuré.
 */

export const SALES_WRITING_OUTPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [
    "decision",
    "subject",
    "bodyHtml",
    "bodyText",
    "angleUsed",
    "language",
    "commercialOpportunityChosen",
    "commercialOpportunityReason",
    "commercialOpportunityFacts",
  ],
  properties: {
    decision: {
      type: "string",
      enum: ["DRAFT_READY", "NEEDS_REWRITE", "NO_RELEVANT_ANGLE", "BLOCKED"],
      description:
        "DRAFT_READY = mail prêt. NEEDS_REWRITE = auto-flag qualité. NO_RELEVANT_ANGLE = pas d’angle rédactionnel pertinent. BLOCKED = interdiction commerciale (≠ absence d’angle).",
    },
    subject: { type: "string" },
    bodyHtml: { type: "string" },
    bodyText: { type: "string" },
    angleUsed: { type: "string" },
    language: { type: "string", enum: ["fr", "en"] },
    /** Opportunité commerciale retenue après arbitrage Head of Sales (même appel). */
    commercialOpportunityChosen: {
      type: "string",
      description:
        "Opportunité commerciale retenue pour CE mail (pas le recommendedAngle par défaut).",
    },
    commercialOpportunityReason: {
      type: "string",
      description:
        "Pourquoi cette opportunité a été retenue (pertinence talent, potentiel, calendrier, relation, besoins, éligibilité).",
    },
    commercialOpportunityFacts: {
      type: "array",
      items: { type: "string" },
      description:
        "Faits du contexte qui justifient le choix (citations courtes, sans inventer).",
    },
    blockedReason: { type: ["string", "null"] },
    noAngleReason: { type: ["string", "null"] },
    selfQcNotes: {
      type: "array",
      items: { type: "string" },
      description: "Notes internes QC (non affichées au destinataire).",
    },
  },
} as const;

export type SalesWritingLlmOutput = {
  decision: "DRAFT_READY" | "NEEDS_REWRITE" | "NO_RELEVANT_ANGLE" | "BLOCKED";
  subject: string;
  bodyHtml: string;
  bodyText: string;
  angleUsed: string;
  language: "fr" | "en";
  commercialOpportunityChosen: string;
  commercialOpportunityReason: string;
  commercialOpportunityFacts: string[];
  blockedReason?: string | null;
  noAngleReason?: string | null;
  selfQcNotes?: string[];
};

/** Texte brut dérivé du HTML final (source de vérité post-polish). */
export function plainTextFromHtml(html: string): string {
  return String(html || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Dérive HTML + texte depuis un seul champ rédactionnel `body`
 * (variante compact_context) — le backend reste source de vérité HTML.
 */
export function deriveBodyRepresentations(body: string): {
  bodyHtml: string;
  bodyText: string;
} {
  const raw = String(body || "").trim();
  if (!raw) return { bodyHtml: "", bodyText: "" };
  const looksHtml = /<\/?[a-z][\s\S]*>/i.test(raw);
  const bodyHtml = looksHtml
    ? raw
    : raw
        .split(/\n{2,}/)
        .map((p) => p.trim())
        .filter(Boolean)
        .map((p) => `<p>${p.replace(/\n/g, "<br/>")}</p>`)
        .join("") || `<p>${raw}</p>`;
  const bodyText = looksHtml ? plainTextFromHtml(raw) : raw.replace(/\s+/g, " ").trim();
  return { bodyHtml, bodyText };
}

export function parseSalesWritingLlmOutput(
  raw: unknown
): SalesWritingLlmOutput | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const decision = String(o.decision || "").trim();
  if (
    decision !== "DRAFT_READY" &&
    decision !== "NEEDS_REWRITE" &&
    decision !== "NO_RELEVANT_ANGLE" &&
    decision !== "BLOCKED"
  ) {
    return null;
  }
  const language = o.language === "en" ? "en" : "fr";
  // compact_context : un seul champ `body` → dérivation backend
  const singleBody = String(o.body || "").trim();
  let bodyHtml = String(o.bodyHtml || "").trim();
  let bodyText = String(o.bodyText || "").trim();
  if (singleBody && (!bodyHtml || !bodyText)) {
    const derived = deriveBodyRepresentations(singleBody);
    if (!bodyHtml) bodyHtml = derived.bodyHtml;
    if (!bodyText) bodyText = derived.bodyText;
  }
  if (!bodyText && bodyHtml) {
    bodyText = bodyHtml
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }
  return {
    decision,
    subject: String(o.subject || "").trim(),
    bodyHtml,
    bodyText,
    angleUsed: String(o.angleUsed || "").trim(),
    language,
    commercialOpportunityChosen: String(
      o.commercialOpportunityChosen || o.angleUsed || ""
    ).trim(),
    commercialOpportunityReason: String(
      o.commercialOpportunityReason || ""
    ).trim(),
    commercialOpportunityFacts: Array.isArray(o.commercialOpportunityFacts)
      ? o.commercialOpportunityFacts.map((x) => String(x).trim()).filter(Boolean)
      : [],
    blockedReason: o.blockedReason == null ? null : String(o.blockedReason),
    noAngleReason: o.noAngleReason == null ? null : String(o.noAngleReason),
    selfQcNotes: Array.isArray(o.selfQcNotes)
      ? o.selfQcNotes.map((x) => String(x))
      : [],
  };
}
