/**
 * Source de vérité des brouillons SWA multi-destinataires (INDIV).
 * Les missions legacy (hors SWA) continuent d’utiliser draftEmailSubject/Body.
 */

import { tutoiementFromEvidenceClaims } from "./tutoiement-evidence";

export type SwaRecipientDraft = {
  email: string;
  name?: string | null;
  subject: string;
  bodyHtml: string;
  bodyText?: string;
  decision?: string;
  needsManualReview?: boolean;
  canSendCandidate?: boolean;
  commercialOpportunityChosen?: string;
  commercialOpportunityReason?: string;
  commercialOpportunityFacts?: string[];
  qc?: {
    passed?: boolean;
    blocking?: string[];
    warnings?: string[];
  };
  qualityIssues?: string[];
};

export type SwaClientContact = {
  firstname?: string;
  lastname?: string;
  email?: string;
  role?: string;
  draftSubject?: string | null;
  draftBodyHtml?: string | null;
  draftDecision?: string | null;
  canSendCandidate?: boolean;
  needsManualReview?: boolean;
  [key: string]: unknown;
};

export function isSalesWritingAgentMission(snap: unknown): boolean {
  const s =
    snap && typeof snap === "object" ? (snap as Record<string, unknown>) : {};
  const provider = String(s.writingProvider || "").trim().toLowerCase();
  const version = String(s.promptVersion || "").trim().toLowerCase();
  return (
    provider === "sales-writing-agent" ||
    version.startsWith("sales-writing-")
  );
}

export function normalizeRecipientEmail(email: unknown): string {
  return String(email || "").trim().toLowerCase();
}

export function parseRecipientDraftsFromSnapshot(
  snap: unknown
): SwaRecipientDraft[] {
  const s =
    snap && typeof snap === "object" ? (snap as Record<string, unknown>) : {};
  if (!Array.isArray(s.recipientDrafts)) return [];
  return s.recipientDrafts
    .map((raw) => {
      const d = (raw || {}) as Record<string, unknown>;
      const email = normalizeRecipientEmail(d.email);
      if (!email.includes("@")) return null;
      const facts = Array.isArray(d.commercialOpportunityFacts)
        ? d.commercialOpportunityFacts.map((x) => String(x))
        : undefined;
      return {
        email,
        name: (d.name as string | null) || null,
        subject: String(d.subject || ""),
        bodyHtml: String(d.bodyHtml || ""),
        bodyText:
          typeof d.bodyText === "string" ? d.bodyText : undefined,
        decision:
          typeof d.decision === "string" ? d.decision : undefined,
        needsManualReview: Boolean(d.needsManualReview),
        canSendCandidate: d.canSendCandidate === true,
        commercialOpportunityChosen:
          typeof d.commercialOpportunityChosen === "string"
            ? d.commercialOpportunityChosen
            : undefined,
        commercialOpportunityReason:
          typeof d.commercialOpportunityReason === "string"
            ? d.commercialOpportunityReason
            : undefined,
        commercialOpportunityFacts: facts,
        qc:
          d.qc && typeof d.qc === "object"
            ? (d.qc as SwaRecipientDraft["qc"])
            : undefined,
        qualityIssues: Array.isArray(d.qualityIssues)
          ? d.qualityIssues.map(String)
          : undefined,
      } satisfies SwaRecipientDraft;
    })
    .filter(Boolean) as SwaRecipientDraft[];
}

/** Fusionne snapshot.recipientDrafts + miroir clientContacts (priorité snapshot). */
export function resolveSwaRecipientDrafts(args: {
  snap: unknown;
  clientContacts?: unknown;
}): SwaRecipientDraft[] {
  const fromSnap = parseRecipientDraftsFromSnapshot(args.snap);
  const byEmail = new Map(fromSnap.map((d) => [d.email, d]));

  if (Array.isArray(args.clientContacts)) {
    for (const raw of args.clientContacts) {
      const c = (raw || {}) as SwaClientContact;
      const email = normalizeRecipientEmail(c.email);
      if (!email.includes("@")) continue;
      const existing = byEmail.get(email);
      const subject = String(c.draftSubject || "").trim();
      const bodyHtml = String(c.draftBodyHtml || "").trim();
      if (existing) {
        byEmail.set(email, {
          ...existing,
          name:
            existing.name ||
            `${c.firstname || ""} ${c.lastname || ""}`.trim() ||
            null,
          subject: existing.subject || subject,
          bodyHtml: existing.bodyHtml || bodyHtml,
          decision: existing.decision || c.draftDecision || undefined,
          canSendCandidate:
            existing.canSendCandidate === true ||
            c.canSendCandidate === true,
          needsManualReview:
            existing.needsManualReview === true ||
            c.needsManualReview === true,
        });
        continue;
      }
      if (!subject && !bodyHtml) continue;
      byEmail.set(email, {
        email,
        name: `${c.firstname || ""} ${c.lastname || ""}`.trim() || null,
        subject,
        bodyHtml,
        decision: c.draftDecision || undefined,
        canSendCandidate: c.canSendCandidate === true,
        needsManualReview: Boolean(c.needsManualReview),
      });
    }
  }

  return Array.from(byEmail.values());
}

export function syncClientContactsWithSwaDrafts(args: {
  clientContacts: unknown;
  drafts: SwaRecipientDraft[];
}): SwaClientContact[] {
  const draftsByEmail = new Map(
    args.drafts.map((d) => [d.email, d] as const)
  );
  const base = Array.isArray(args.clientContacts)
    ? (args.clientContacts as SwaClientContact[])
    : [];

  if (base.length > 0) {
    return base.map((c) => {
      const email = normalizeRecipientEmail(c.email);
      const d = draftsByEmail.get(email);
      if (!d) {
        return {
          ...c,
          draftSubject: null,
          draftBodyHtml: null,
          draftDecision: null,
          canSendCandidate: false,
          needsManualReview: true,
        };
      }
      return {
        ...c,
        draftSubject: d.subject,
        draftBodyHtml: d.bodyHtml,
        draftDecision: d.decision || null,
        canSendCandidate: d.canSendCandidate === true,
        needsManualReview: Boolean(
          d.needsManualReview ||
            d.decision === "NEEDS_REWRITE" ||
            d.decision === "BLOCKED" ||
            d.qc?.passed === false
        ),
      };
    });
  }

  return args.drafts.map((d) => {
    const parts = String(d.name || "").trim().split(/\s+/);
    return {
      firstname: parts[0] || "",
      lastname: parts.slice(1).join(" ") || "",
      email: d.email,
      role: "",
      draftSubject: d.subject,
      draftBodyHtml: d.bodyHtml,
      draftDecision: d.decision || null,
      canSendCandidate: d.canSendCandidate === true,
      needsManualReview: Boolean(d.needsManualReview),
    };
  });
}

export type RecipientSendBlock = {
  ok: false;
  code: string;
  error: string;
  email: string;
};

export type RecipientSendOk = {
  ok: true;
  email: string;
  subject: string;
  bodyHtml: string;
  draft: SwaRecipientDraft;
};

export function assertSwaRecipientDraftSendable(
  draft: SwaRecipientDraft | null | undefined,
  email: string
): RecipientSendOk | RecipientSendBlock {
  const em = normalizeRecipientEmail(email);
  if (!draft) {
    return {
      ok: false,
      email: em,
      code: "SWA_DRAFT_MISSING",
      error: `Brouillon SWA manquant pour ${em} — aucun fallback sur le mail partagé.`,
    };
  }
  const subject = String(draft.subject || "").trim();
  const bodyHtml = String(draft.bodyHtml || "").trim();
  if (!subject || !bodyHtml) {
    return {
      ok: false,
      email: em,
      code: "SWA_DRAFT_EMPTY",
      error: `Brouillon SWA vide pour ${em}.`,
    };
  }
  if (hasUnresolvedTemplateVars(`${subject}\n${bodyHtml}`)) {
    return {
      ok: false,
      email: em,
      code: "SWA_UNRESOLVED_VARS",
      error: `Variables non résolues dans le brouillon ${em}.`,
    };
  }
  if (draft.decision === "BLOCKED") {
    return {
      ok: false,
      email: em,
      code: "SWA_BLOCKED",
      error: `Brouillon ${em} bloqué (interdiction commerciale).`,
    };
  }
  if (draft.decision === "NEEDS_REWRITE") {
    return {
      ok: false,
      email: em,
      code: "SWA_NEEDS_REWRITE",
      error: `Brouillon ${em} en NEEDS_REWRITE — envoi interdit.`,
    };
  }
  if (draft.decision === "NO_RELEVANT_ANGLE") {
    return {
      ok: false,
      email: em,
      code: "SWA_NO_ANGLE",
      error: `Brouillon ${em} sans angle — envoi interdit.`,
    };
  }
  if (draft.qc && draft.qc.passed === false) {
    return {
      ok: false,
      email: em,
      code: "SWA_QC_FAILED",
      error: `QC technique KO pour ${em}: ${(draft.qc.blocking || []).join(", ") || "failed"}`,
    };
  }
  // canSendCandidate = qualité rédaction OK — ≠ autorisation CI d’envoi
  // (canDraft vs canSend restent distincts ; evaluateSwaMissionSendReadiness
  // vérifie encore ci.sendGates.canSend / commercialSendHold).
  if (draft.canSendCandidate !== true) {
    return {
      ok: false,
      email: em,
      code: "SWA_NOT_CANDIDATE",
      error: `canSendCandidate=false pour ${em} — envoi interdit (qualité rédaction).`,
    };
  }
  if (draft.needsManualReview === true) {
    return {
      ok: false,
      email: em,
      code: "SWA_MANUAL_REVIEW",
      error: `Revue manuelle requise pour ${em}.`,
    };
  }
  return {
    ok: true,
    email: em,
    subject,
    bodyHtml,
    draft,
  };
}

/** Variables type {{ contact.company }} / {{contact.firstname}} non résolues. */
export function hasUnresolvedTemplateVars(haystack: string): boolean {
  return /\{\{\s*[\w.\s]+\s*\}\}/.test(String(haystack || ""));
}

/** Résout les jetons SWA connus — refuse de laisser {{ contact.company }} en sortie. */
export function resolveSwaTemplateVars(
  input: string,
  vars: {
    company?: string;
    firstname?: string;
    lastname?: string;
    ownerFirstname?: string;
  }
): string {
  let out = String(input || "");
  const company = String(vars.company || "").trim();
  const firstname = String(vars.firstname || "").trim();
  const lastname = String(vars.lastname || "").trim();
  const owner = String(vars.ownerFirstname || "").trim();
  if (company) {
    out = out.replace(/\{\{\s*contact\.company\s*\}\}/gi, company);
  }
  if (firstname) {
    out = out.replace(/\{\{\s*contact\.firstname\s*\}\}/gi, firstname);
  }
  if (lastname) {
    out = out.replace(/\{\{\s*contact\.lastname\s*\}\}/gi, lastname);
  }
  if (owner) {
    out = out.replace(/\{\{\s*owner\.firstname\s*\}\}/gi, owner);
  }
  return out;
}

/**
 * Tutoiement non autorisé — ignore « ton » stylistique (« un ton naturel »).
 * Important: ne pas s’appuyer sur `\b` après des lettres accentuées (JS: é ∉ \w),
 * sinon « ton très spontané » / « athlète » (…è + te…) faux-positif et rewrite LLM inutile.
 * Les pronoms (tu/toi/te/t’) exigent des frontières lettre Unicode, pas `\b` ASCII.
 */
const LETTER_CLASS = "A-Za-zÀ-ÖØ-öø-ÿ";

export function textHasUnauthorizedTutoiement(text: string): boolean {
  let cleaned = String(text || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ");
  // « un ton … » = nom commun (style), jamais possessif
  cleaned = cleaned.replace(/\bun\s+ton\b/gi, " ");
  // « ton très/assez + adj » (naturel, spontané, …) — \w+ évite le piège \b/accents
  cleaned = cleaned.replace(
    /\bton\s+(?:tr[eè]s|tres|assez|plut[oô]t|plutot)\s+\w+/gi,
    " "
  );
  // « ton naturel|spontané|… » sans adverbe
  cleaned = cleaned.replace(
    /\bton\s+(?:naturel|authentique|spontan\w*|incarn\w*|l[eé]ger|chaleureux|pro|direct)\b/gi,
    " "
  );
  cleaned = cleaned.replace(/\s+/g, " ").trim();

  const standalone = (word: string) =>
    new RegExp(`(?:^|[^${LETTER_CLASS}])${word}(?=[^${LETTER_CLASS}]|$)`, "i");

  if (standalone("tu|toi").test(cleaned)) return true;
  // Pronom objet « te » — ex. « Je te partage » ; pas le « te » de « athlète »
  if (standalone("te").test(cleaned)) return true;
  if (
    new RegExp(
      `(?:^|[^${LETTER_CLASS}])t['\\u2019](?=[${LETTER_CLASS}])`,
      "i"
    ).test(cleaned)
  ) {
    return true;
  }
  // Possessifs restants (ton profil, ta dispo, tes retours…)
  if (
    new RegExp(
      `(?:^|[^${LETTER_CLASS}])(ton|ta|tes)\\s+[${LETTER_CLASS}]`,
      "i"
    ).test(cleaned)
  ) {
    return true;
  }
  return false;
}

export function resolveRecipientTutoiement(args: {
  email: string;
  name?: string | null;
  joeyCold?: boolean;
  leynaContactTone?: "tu" | "vous" | null;
  ciSnap?: unknown;
}): boolean {
  if (args.joeyCold) return false;
  if (args.leynaContactTone === "vous") return false;
  if (args.leynaContactTone === "tu") return true;

  // Preuves déjà présentes dans le snapshot CI (evidenceClaims.note / claim)
  // avec attribution exacte au destinataire — aucun scan Gmail.
  if (
    tutoiementFromEvidenceClaims({
      email: args.email,
      name: args.name,
      ciSnap: args.ciSnap,
    })
  ) {
    return true;
  }

  const email = normalizeRecipientEmail(args.email);
  const name = String(args.name || "").trim().toLowerCase();
  const first = name.split(/\s+/)[0] || "";
  const snap =
    args.ciSnap && typeof args.ciSnap === "object"
      ? (args.ciSnap as Record<string, unknown>)
      : null;
  if (!snap) return false;

  const blobs: string[] = [];
  const collectContact = (c: Record<string, unknown> | null | undefined) => {
    if (!c) return;
    const cEmail = normalizeRecipientEmail(c.email);
    if (cEmail && cEmail !== email) return;
    // Si email absent sur la fiche CI, exiger le prénom dans notes/proximity
    if (!cEmail && first) {
      const hay = `${c.name || ""} ${c.notes || ""} ${c.proximity || ""}`.toLowerCase();
      if (!hay.includes(first)) return;
    }
    blobs.push(
      String(c.notes || ""),
      String(c.proximity || ""),
      String(c.tone || ""),
      String(c.tutoiement || ""),
      String(c.addressForm || "")
    );
  };

  const ctx = (snap.context || {}) as Record<string, unknown>;
  const global = (snap.global || {}) as Record<string, unknown>;
  for (const list of [ctx.contacts, global.contacts]) {
    if (!Array.isArray(list)) continue;
    for (const raw of list) {
      collectContact(raw as Record<string, unknown>);
    }
  }
  collectContact(ctx.preferredContact as Record<string, unknown>);
  collectContact(global.preferredContact as Record<string, unknown>);

  for (const list of [ctx.writingInstructions, global.writingInstructions]) {
    if (!Array.isArray(list)) continue;
    for (const line of list) {
      const t = String(line || "");
      const low = t.toLowerCase();
      if (email && low.includes(email)) blobs.push(t);
      else if (first && low.includes(first)) blobs.push(t);
    }
  }

  const joined = blobs.join("\n").toLowerCase();
  if (!joined.trim()) return false;
  if (
    /vouvoi|vouvoy|formel|formellement|garder le vous|rester en vous/.test(
      joined
    )
  ) {
    return false;
  }
  return /tutoi|tutoy|on se tutoie|tutoiement\s*[:=]\s*tu|\btone\s*[:=]\s*tu\b/.test(
    joined
  );
}

export type SwaMissionSendReadiness = {
  isSwa: boolean;
  canShowReadyToSend: boolean;
  allDraftsSendable: boolean;
  blockingReasons: string[];
  drafts: SwaRecipientDraft[];
};

export function evaluateSwaMissionSendReadiness(args: {
  snap: unknown;
  clientContacts?: unknown;
  /** Si fourni : ne juger QUE ces emails (ex. Clarisse cochée, pas Louise). */
  emails?: string[];
  /**
   * Clic explicite « Envoyer » depuis Rédiger = revue humaine.
   * Saute needsManualReview / hold CI soft — pas les hard blocks
   * (canSendCandidate, NEEDS_REWRITE, QC, BLOCKED).
   */
  humanSendAck?: boolean;
}): SwaMissionSendReadiness {
  const isSwa = isSalesWritingAgentMission(args.snap);
  let drafts = resolveSwaRecipientDrafts(args);
  const emailFilter = (args.emails || [])
    .map((e) => normalizeRecipientEmail(e))
    .filter((e) => e.includes("@"));
  if (emailFilter.length > 0) {
    const allow = new Set(emailFilter);
    drafts = drafts.filter((d) => allow.has(d.email));
  }
  if (!isSwa) {
    return {
      isSwa: false,
      canShowReadyToSend: true,
      allDraftsSendable: true,
      blockingReasons: [],
      drafts,
    };
  }

  const snap =
    args.snap && typeof args.snap === "object"
      ? (args.snap as Record<string, unknown>)
      : {};
  const blocking: string[] = [];
  const humanAck = args.humanSendAck === true;

  if (drafts.length === 0) {
    blocking.push(
      emailFilter.length > 0
        ? `Aucun recipientDraft SWA pour ${emailFilter.join(", ")}`
        : "Aucun recipientDraft SWA persisté"
    );
  }

  for (const d of drafts) {
    const draftForCheck = humanAck
      ? { ...d, needsManualReview: false }
      : d;
    const check = assertSwaRecipientDraftSendable(draftForCheck, d.email);
    if (!check.ok) blocking.push(check.error);
  }

  if (
    !humanAck &&
    snap.needsManualReview === true &&
    snap.manualReviewAcknowledged !== true
  ) {
    blocking.push("Revue QC manuelle non acquittée");
  }

  if (!humanAck) {
    const hold = snap.commercialSendHold as
      | { requiresHumanApproval?: boolean; reason?: string }
      | null
      | undefined;
    if (hold?.requiresHumanApproval) {
      blocking.push(
        hold.reason || "Validation humaine commerciale requise"
      );
    }

    const ci = snap.commercialIntelligence as
      | { canSend?: boolean; sendGates?: { canSend?: boolean } }
      | null
      | undefined;
    if (ci && (ci.sendGates?.canSend === false || ci.canSend === false)) {
      blocking.push("Gates commerciales CI : canSend=false");
    }
  }

  return {
    isSwa: true,
    canShowReadyToSend: blocking.length === 0,
    allDraftsSendable: drafts.length > 0 && blocking.length === 0,
    blockingReasons: blocking,
    drafts,
  };
}
