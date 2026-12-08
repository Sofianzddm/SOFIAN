/**
 * Identité commerciale pipeline indiv — contrôles déterministes (jamais l’IA).
 */

import type { IndivSenderVoice } from "@/lib/indiv-sales-copy/sender-voice";
import {
  ownerFirstnameFromEmail,
  PORTFOLIO_FALLBACK_FROM_EMAIL,
  PORTFOLIO_FALLBACK_OWNER_FIRSTNAME,
} from "@/lib/marque-portfolio";

export type IndivAssignedSender = {
  fromEmail: string;
  ownerFirstname: string;
  voice: IndivSenderVoice;
  assignedToId: string | null;
  /** Token Gmail présent pour cette boîte — requis pour l’envoi. */
  hasGmailToken: boolean;
  /** true seulement si la marque n’a pas d’assignee BD → fallback Leyna. */
  usedUnassignedFallback: boolean;
  /**
   * Affectation incohérente (rôle non portefeuille, email manquant, etc.).
   * Sur le chemin agent : MANUAL_REVIEW — ne pas basculer silencieusement vers Leyna.
   */
  invalidAssignment?: boolean;
  invalidAssignmentReason?: string | null;
};

export type IndivSenderConsistencyIssue = {
  code: string;
  message: string;
  blocking: boolean;
};

const KNOWN_BD_FIRSTNAMES = ["Joey", "Leyna"] as const;

export function indivVoiceFromEmail(email: string | null | undefined): IndivSenderVoice {
  const e = String(email || "")
    .trim()
    .toLowerCase();
  if (e.startsWith("joey@") || e.includes("joey@")) return "joey";
  return "leyna";
}

export function buildIndivAssignedSenderFromParts(opts: {
  fromEmail: string;
  ownerFirstname: string;
  assignedToId?: string | null;
  hasGmailToken: boolean;
  usedUnassignedFallback: boolean;
  invalidAssignment?: boolean;
  invalidAssignmentReason?: string | null;
}): IndivAssignedSender {
  const fromEmail = String(opts.fromEmail || "")
    .trim()
    .toLowerCase();
  const ownerFirstname =
    String(opts.ownerFirstname || "").trim() ||
    ownerFirstnameFromEmail(fromEmail) ||
    PORTFOLIO_FALLBACK_OWNER_FIRSTNAME;
  return {
    fromEmail: fromEmail.includes("@")
      ? fromEmail
      : PORTFOLIO_FALLBACK_FROM_EMAIL,
    ownerFirstname,
    voice: indivVoiceFromEmail(fromEmail),
    assignedToId: opts.assignedToId ?? null,
    hasGmailToken: Boolean(opts.hasGmailToken),
    usedUnassignedFallback: Boolean(opts.usedUnassignedFallback),
    invalidAssignment: Boolean(opts.invalidAssignment),
    invalidAssignmentReason: opts.invalidAssignmentReason ?? null,
  };
}

/** Fallback Leyna (marque non attribuée). */
export function leynaIndivAssignedSender(
  assignedToId: string | null = null
): IndivAssignedSender {
  return buildIndivAssignedSenderFromParts({
    fromEmail: PORTFOLIO_FALLBACK_FROM_EMAIL,
    ownerFirstname: PORTFOLIO_FALLBACK_OWNER_FIRSTNAME,
    assignedToId,
    hasGmailToken: true, // boîte fallback connue
    usedUnassignedFallback: true,
  });
}

/**
 * Remplace toute auto-présentation « Je suis X de l’agence Glow Up »
 * par le prénom portefeuille — déterministe, pas d’IA.
 */
export function enforceIndivSenderIdentityInHtml(
  html: string,
  ownerFirstname: string,
  language: "fr" | "en" = "fr"
): string {
  const name = String(ownerFirstname || "").trim();
  if (!html || !name) return html;
  let out = String(html);

  if (language === "en") {
    out = out.replace(
      /\bI(?:['’]m| am)\s+(Joey|Leyna|[A-Z][a-z]+)\s+from\s+(?:the\s+)?(?:Glow\s*Up(?:\s+Agency)?)\b/gi,
      `I'm ${name} from Glow Up Agency`
    );
  } else {
    out = out.replace(
      /\bJe suis\s+(Joey|Leyna|[A-ZÀ-Ÿ][a-zà-ÿ]+)\s+de l['’]agence\s+Glow\s*Up\b/gi,
      `Je suis ${name} de l'agence Glow Up`
    );
    out = out.replace(
      /\bJe suis\s+(Joey|Leyna|[A-ZÀ-Ÿ][a-zà-ÿ]+)\s+chez\s+Glow\s*Up\b/gi,
      `Je suis ${name} chez Glow Up`
    );
  }

  // Signature collée après clôture (si l’IA en a mis une) → prénom correct
  out = out.replace(
    new RegExp(
      `((?:Belle journ[eé]e|Bonne journ[eé]e|Have a great day)\\s*,)\\s*(?:<br\\s*\\/?>|\\n|&nbsp;|\\s)*(Joey|Leyna)`,
      "gi"
    ),
    `$1<br />${name}`
  );

  return out;
}

function stripHtml(html: string): string {
  return String(html || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Vérifie cohérence corps ↔ commercial affecté.
 */
export function assessIndivSenderConsistency(
  html: string,
  sender: Pick<IndivAssignedSender, "ownerFirstname" | "fromEmail" | "voice" | "hasGmailToken">,
  opts?: { stage?: "draft" | "send"; language?: "fr" | "en" }
): IndivSenderConsistencyIssue[] {
  const issues: IndivSenderConsistencyIssue[] = [];
  const stage = opts?.stage || "draft";
  const language = opts?.language || "fr";
  const plain = stripHtml(html);
  const expected = String(sender.ownerFirstname || "").trim();
  if (!expected) {
    issues.push({
      code: "SENDER_NAME_MISSING",
      message: "Prénom commercial portefeuille manquant.",
      blocking: true,
    });
    return issues;
  }

  const selfIntro =
    language === "en"
      ? plain.match(
          /\bI(?:['’]m| am)\s+([A-Za-zÀ-Ÿ]+)\s+from\s+(?:the\s+)?(?:Glow\s*Up)/i
        )
      : plain.match(
          /\bJe suis\s+([A-Za-zÀ-Ÿ]+)\s+(?:de l['’]agence|chez)\s+Glow\s*Up/i
        );

  if (selfIntro?.[1]) {
    const said = selfIntro[1];
    if (said.localeCompare(expected, undefined, { sensitivity: "accent" }) !== 0) {
      issues.push({
        code: "SENDER_IDENTITY_MISMATCH",
        message: `Le mail présente « ${said} » mais le portefeuille impose « ${expected} » (${sender.fromEmail}).`,
        blocking: true,
      });
    }
  }

  // Autre BD connu présenté comme expéditeur
  for (const other of KNOWN_BD_FIRSTNAMES) {
    if (other.toLowerCase() === expected.toLowerCase()) continue;
    const wrongIntro =
      language === "en"
        ? new RegExp(
            `\\bI(?:['’]m| am)\\s+${other}\\s+from\\s+(?:the\\s+)?(?:Glow\\s*Up)`,
            "i"
          )
        : new RegExp(
            `\\bJe suis\\s+${other}\\s+(?:de l['’]agence|chez)\\s+Glow\\s*Up`,
            "i"
          );
    if (wrongIntro.test(plain)) {
      issues.push({
        code: "WRONG_BD_INTRO",
        message: `Intro « Je suis ${other} » incompatible avec ${expected} / ${sender.fromEmail}.`,
        blocking: true,
      });
    }
  }

  if (stage === "send" && !sender.hasGmailToken) {
    issues.push({
      code: "SENDER_GMAIL_TOKEN_MISSING",
      message: `Pas de token Gmail pour ${sender.fromEmail} — envoi bloqué (pas de bascule silencieuse).`,
      blocking: true,
    });
  }

  const voice = indivVoiceFromEmail(sender.fromEmail);
  if (voice !== sender.voice) {
    issues.push({
      code: "SENDER_VOICE_MISMATCH",
      message: `Voix « ${sender.voice} » incohérente avec ${sender.fromEmail}.`,
      blocking: true,
    });
  }

  return issues;
}

/** Réécrit les href kit localhost → prod. */
export function rewriteLocalhostKitUrlsInHtml(
  html: string,
  prodBase = "https://app.glowupagence.fr"
): string {
  if (!html) return html;
  const base = prodBase.replace(/\/$/, "");
  return String(html).replace(
    /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|[a-z0-9.-]+\.local)(?::\d+)?(\/kit\/[a-z0-9-]+)/gi,
    `${base}$1`
  );
}
