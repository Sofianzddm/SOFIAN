/**
 * Sécurisation technique des mails pipeline indiv (brouillon + rendu).
 */

import {
  assessIndivSenderConsistency,
  rewriteLocalhostKitUrlsInHtml,
  type IndivAssignedSender,
} from "@/lib/indiv-sales-copy/mission-sender";

export type IndivSecurityIssue = {
  code: string;
  message: string;
  /** true = bloquant à l'envoi ; false = warning brouillon OK (tokens HubSpot). */
  blocking: boolean;
};

const DEV_HOST_RE =
  /\b(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|localtest\.me|lvh\.me)(:\d+)?\b/i;
const DEV_URL_RE =
  /https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|[a-z0-9.-]+\.local)(:\d+)?[^\s"'<>]*/gi;

/** Tokens HubSpot / templates encore acceptés au stade brouillon. */
const DRAFT_ALLOWED_TOKENS = [
  "{{ contact.firstname }}",
  "{{contact.firstname}}",
  "{{ contact.company }}",
  "{{contact.company}}",
];

export function findDevUrls(html: string): string[] {
  const hits = String(html || "").match(DEV_URL_RE) || [];
  const hosts: string[] = [];
  if (DEV_HOST_RE.test(html)) hosts.push("localhost/loopback");
  return [...new Set([...hits, ...hosts])];
}

export function findUnresolvedTokens(
  html: string,
  opts?: { allowDraftTokens?: boolean }
): string[] {
  const allowDraft = opts?.allowDraftTokens !== false;
  const tokens = String(html || "").match(/\{\{\s*[^}]+\s*\}\}/g) || [];
  return tokens.filter((t) => {
    const norm = t.replace(/\s+/g, " ").toLowerCase();
    if (
      allowDraft &&
      DRAFT_ALLOWED_TOKENS.some((a) => a.replace(/\s+/g, " ").toLowerCase() === norm)
    ) {
      return false;
    }
    // company/firstname variants already covered; anything else = unresolved
    if (
      allowDraft &&
      /\{\{\s*contact\.(firstname|company)\s*\}\}/i.test(t)
    ) {
      return false;
    }
    return true;
  });
}

export function assessIndivSalesSecurity(
  html: string,
  opts?: {
    stage?: "draft" | "send";
    firstNameResolved?: string | null;
    /** Commercial portefeuille — cohérence identité / Gmail. */
    assignedSender?: Pick<
      IndivAssignedSender,
      "ownerFirstname" | "fromEmail" | "voice" | "hasGmailToken"
    > | null;
    language?: "fr" | "en";
  }
): IndivSecurityIssue[] {
  const issues: IndivSecurityIssue[] = [];
  const stage = opts?.stage || "draft";
  // Kits : neutralise localhost avant les checks DEV_URL
  const text = rewriteLocalhostKitUrlsInHtml(String(html || ""));

  const dev = findDevUrls(text);
  if (dev.length > 0) {
    issues.push({
      code: "DEV_URL",
      message: `URL de développement interdite : ${dev.slice(0, 3).join(", ")}`,
      blocking: true,
    });
  }

  if (opts?.assignedSender) {
    for (const c of assessIndivSenderConsistency(text, opts.assignedSender, {
      stage,
      language: opts.language || "fr",
    })) {
      issues.push({
        code: c.code,
        message: c.message,
        blocking: c.blocking,
      });
    }
  }

  const tokens = findUnresolvedTokens(text, {
    allowDraftTokens: stage === "draft",
  });
  if (tokens.length > 0) {
    issues.push({
      code: "UNRESOLVED_TOKEN",
      message: `Variable non résolue : ${tokens.slice(0, 5).join(", ")}`,
      blocking: stage === "send",
    });
  }

  if (stage === "send") {
    const fn = String(opts?.firstNameResolved || "").trim();
    if (!fn || /^(\{\{|contact\.firstname)/i.test(fn)) {
      issues.push({
        code: "EMPTY_FIRSTNAME",
        message: "Prénom destinataire vide ou non résolu à l’envoi.",
        blocking: true,
      });
    }
  }

  // Instagram cassé
  const badIg = text.match(
    /href=["']https?:\/\/(www\.)?instagram\.com\/(?:p\/|explore\/|null|undefined|HANDLE)[^"']*/gi
  );
  if (badIg?.length) {
    issues.push({
      code: "BAD_INSTAGRAM",
      message: "Lien Instagram incorrect détecté.",
      blocking: true,
    });
  }

  // Kit media localhost / invalide
  if (/\/kit\/(?:null|undefined)\b/i.test(text)) {
    issues.push({
      code: "BAD_MEDIA_KIT",
      message: "Lien kit média invalide.",
      blocking: true,
    });
  }

  // Mention kit média / media kit sans href réel
  const plainForKit = text
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .toLowerCase();
  const mentionsKit =
    /\b(kit\s*m[eé]dia|media\s*kit|médiakit|mediakit)\b/i.test(plainForKit);
  if (mentionsKit && !/href=["'][^"']*\/kit\/[^"']+["']/i.test(text)) {
    issues.push({
      code: "MEDIA_KIT_MENTION_NO_LINK",
      message:
        "Mention de kit média sans lien /kit/ réel dans le HTML.",
      blocking: true,
    });
  }

  return issues;
}

export function hasBlockingIndivSecurityIssue(
  issues: IndivSecurityIssue[]
): boolean {
  return issues.some((i) => i.blocking);
}
