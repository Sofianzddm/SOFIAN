/**
 * Déduction du tutoiement depuis les evidenceClaims CI déjà présents.
 * Attribution STRICTE destinataire × Leyna — aucun scan Gmail.
 *
 * Preuve insuffisante (rejetée) :
 * - prénom seul dans un blob
 * - simple présence de l’email quelque part dans le texte
 *
 * Preuve requise :
 * - attribution structurée de l’interlocuteur (ex. « Clarisse Verger <clarisse@…> »)
 * - ET citation / note dirigée vers Leyna avec tutoiement
 */

function normalizeEmail(email: string | null | undefined): string {
  return String(email || "")
    .trim()
    .toLowerCase();
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Citation inbound clairement adressée à Leyna. */
function quoteDirectedAtLeyna(text: string): boolean {
  return /(?:hello|bonjour|hi|salut)\s+leyna\b|leyna\s*[,:]/i.test(text);
}

/** Tutoiement dans une citation vers Leyna (pas un « tu » générique isolé). */
function textShowsTutoiementTowardLeyna(text: string): boolean {
  const t = String(text || "");
  if (!t.trim()) return false;
  const low = t.toLowerCase();

  if (
    /vouvoi|vouvoy|garder le vous|rester en vous|tutoiement\s*[:=]\s*vous|\btone\s*[:=]\s*vous\b/.test(
      low
    )
  ) {
    return false;
  }

  // Labels structurés explicites
  if (
    /tutoi|tutoy|on se tutoie|tutoiement\s*[:=]\s*tu|\btone\s*[:=]\s*tu\b/.test(
      low
    )
  ) {
    return true;
  }

  // Exiger ancrage Leyna + formes tu/toi dans la même preuve
  if (!quoteDirectedAtLeyna(t)) return false;

  return (
    /\b(tu|toi|t['’]as|t['’]es|t['’]en)\b/i.test(t) ||
    /\b(j['’]espère que tu|tu vas bien|et toi\s*\?)/i.test(t)
  );
}

/**
 * Attribution structurée de l’auteur du claim au destinataire.
 * Accepte uniquement des formes du type :
 *   « Prénom Nom <email@domain> »
 *   « <email@domain> — … »
 * dans claim/from/speaker — pas une simple occurrence de l’email ou du prénom.
 */
function claimAttributedToRecipientStrict(
  claim: Record<string, unknown>,
  email: string,
  fullName: string
): boolean {
  const emailRe = escapeRe(email);
  // « Name <email> » ou début « <email> »
  const structuredEmail = new RegExp(
    `(?:^|[\\s\\[\\(—\\-])(?:[^\\n<>]{0,80})?<${emailRe}>|<${emailRe}>`,
    "i"
  );
  const fromSpeakerEmail = new RegExp(`^\\s*[^\\n]{0,120}${emailRe}\\s*$`, "i");

  const claimText = String(claim.claim || "");
  const fromText = String(claim.from || claim.speaker || "");
  const noteText = String(claim.note || "");

  // 1) from/speaker exact email
  if (fromText && normalizeEmail(fromText) === email) return true;
  if (fromText && fromSpeakerEmail.test(fromText) && normalizeEmail(fromText).includes("@")) {
    if (normalizeEmail(fromText).includes(email)) return true;
  }

  // 2) claim porte « … <email> » (pattern CI standard)
  if (structuredEmail.test(claimText)) return true;

  // 3) note d’attribution explicite « de Name <email> » / « From: email »
  if (
    new RegExp(
      `(?:^|[\\n;])\\s*(?:de|from|auteur|speaker)\\s*[:\\s][^\\n]{0,60}<${emailRe}>`,
      "i"
    ).test(noteText)
  ) {
    return true;
  }

  // 4) Nom complet + email structuré dans le claim (ex. Clarisse Verger <clarisse@…>)
  const parts = fullName
    .trim()
    .split(/\s+/)
    .filter((p) => p.length >= 2);
  if (parts.length >= 2) {
    const fullRe = new RegExp(
      `${escapeRe(parts[0])}\\s+${escapeRe(parts.slice(1).join(" "))}\\s*<${emailRe}>`,
      "i"
    );
    if (fullRe.test(claimText)) return true;
  }

  return false;
}

/**
 * true si au moins une evidenceClaim :
 * - est attribuée STRICTEMENT à CE destinataire
 * - et prouve un tutoiement inbound vers Leyna
 */
export function tutoiementFromEvidenceClaims(args: {
  email: string;
  name?: string | null;
  ciSnap?: unknown;
}): boolean {
  const email = normalizeEmail(args.email);
  const fullName = String(args.name || "").trim();
  if (!email.includes("@")) return false;

  const snap =
    args.ciSnap && typeof args.ciSnap === "object"
      ? (args.ciSnap as Record<string, unknown>)
      : null;
  if (!snap) return false;

  const ctx = (snap.context || {}) as Record<string, unknown>;
  const global = (snap.global || {}) as Record<string, unknown>;
  const lists = [ctx.evidenceClaims, global.evidenceClaims];

  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const raw of list) {
      if (!raw || typeof raw !== "object") continue;
      const claim = raw as Record<string, unknown>;
      if (!claimAttributedToRecipientStrict(claim, email, fullName)) continue;
      const text = `${claim.note || ""}\n${claim.claim || ""}`;
      if (textShowsTutoiementTowardLeyna(text)) return true;
    }
  }
  return false;
}
