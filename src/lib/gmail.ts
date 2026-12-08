import { createHmac, timingSafeEqual } from "crypto";
import { prisma } from "@/lib/prisma";
import { getNextAuthSecret } from "@/lib/nextAuthSecret";

const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GMAIL_SEND_URL = "https://gmail.googleapis.com/gmail/v1/users/me/messages/send";
const GMAIL_THREADS_BASE_URL = "https://gmail.googleapis.com/gmail/v1/users/me/threads";
const GMAIL_SEND_AS_URL = "https://gmail.googleapis.com/gmail/v1/users/me/settings/sendAs";

const SIGNATURE_CACHE = new Map<string, { value: string; expiresAt: number }>();
const SIGNATURE_TTL_MS = 60 * 60 * 1000;

const FROM_NAME_CACHE = new Map<string, { value: string; expiresAt: number }>();
const FROM_NAME_TTL_MS = 10 * 60 * 1000;

/** Nom historique conservé pour la boîte Leyna (comportement inchangé). */
const LEGACY_FROM_NAMES: Record<string, string> = {
  "leyna@glowupagence.fr": "Leyna Khaled",
};

function fallbackNameFromEmail(email: string): string {
  const local = email.split("@")[0] || email;
  return local
    .split(/[._-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

/**
 * Nom affiché dans le From : displayName de la boîte, sinon prénom/nom du
 * user plateforme lié, sinon nom historique (Leyna), sinon dérivé de l'email.
 */
export async function getGmailFromName(email: string): Promise<string> {
  const key = email.toLowerCase();
  const cached = FROM_NAME_CACHE.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.value;

  let name = "";
  try {
    const token = await prisma.gmailToken.findUnique({
      where: { email: key },
      select: {
        displayName: true,
        user: { select: { prenom: true, nom: true } },
      },
    });
    name =
      token?.displayName?.trim() ||
      (token?.user ? `${token.user.prenom} ${token.user.nom}`.trim() : "");
  } catch {
    name = "";
  }
  if (!name) name = LEGACY_FROM_NAMES[key] || fallbackNameFromEmail(key);

  FROM_NAME_CACHE.set(key, { value: name, expiresAt: Date.now() + FROM_NAME_TTL_MS });
  return name;
}

export function clearGmailFromNameCache(email?: string): void {
  if (email) FROM_NAME_CACHE.delete(email.toLowerCase());
  else FROM_NAME_CACHE.clear();
}

function toBase64Url(input: string): string {
  return Buffer.from(input, "utf-8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

/**
 * Encode un en-tête MIME en RFC 2047 si nécessaire (caractères non-ASCII).
 * Sans ça, Gmail interprète parfois le sujet en latin-1 et affiche des
 * mojibakes type "DA©couvre" au lieu de "Découvre".
 */
function encodeMimeHeader(value: string): string {
  if (/^[\x00-\x7F]*$/.test(value)) return value;
  const base64 = Buffer.from(value, "utf-8").toString("base64");
  return `=?UTF-8?B?${base64}?=`;
}

export async function getValidAccessToken(email: string): Promise<string> {
  const token = await prisma.gmailToken.findUnique({ where: { email } });
  if (!token) {
    throw new Error("Gmail non connecté");
  }

  const refreshThresholdMs = 5 * 60 * 1000;
  const shouldRefresh = token.expiresAt.getTime() <= Date.now() + refreshThresholdMs;
  if (!shouldRefresh) return token.accessToken;

  const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) {
    throw new Error("Google OAuth non configuré");
  }

  const refreshResponse = await fetch(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: token.refreshToken,
      grant_type: "refresh_token",
    }),
  });

  const refreshJson = (await refreshResponse.json().catch(() => null)) as
    | { access_token?: string; expires_in?: number }
    | null;
  if (!refreshResponse.ok || !refreshJson?.access_token || typeof refreshJson.expires_in !== "number") {
    throw new Error("Impossible de rafraîchir le token Gmail");
  }

  const expiresAt = new Date(Date.now() + refreshJson.expires_in * 1000);
  await prisma.gmailToken.update({
    where: { email },
    data: {
      accessToken: refreshJson.access_token,
      expiresAt,
    },
  });

  return refreshJson.access_token;
}

export async function getGmailSignature(email: string): Promise<string> {
  const key = email.trim().toLowerCase();
  const cached = SIGNATURE_CACHE.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.value;

  try {
    const accessToken = await getValidAccessToken(key);

    // 1) sendAs exact de la boîte
    const directUrl = `${GMAIL_SEND_AS_URL}/${encodeURIComponent(key)}`;
    const directRes = await fetch(directUrl, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (directRes.ok) {
      const json = (await directRes.json().catch(() => null)) as {
        signature?: string;
      } | null;
      const signature =
        typeof json?.signature === "string" ? json.signature.trim() : "";
      if (signature) {
        SIGNATURE_CACHE.set(key, {
          value: signature,
          expiresAt: Date.now() + SIGNATURE_TTL_MS,
        });
        return signature;
      }
    }

    // 2) Fallback : liste sendAs → primaire / isDefault / même email
    const listRes = await fetch(GMAIL_SEND_AS_URL, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (listRes.ok) {
      const listJson = (await listRes.json().catch(() => null)) as {
        sendAs?: Array<{
          sendAsEmail?: string;
          signature?: string;
          isPrimary?: boolean;
          isDefault?: boolean;
        }>;
      } | null;
      const rows = Array.isArray(listJson?.sendAs) ? listJson!.sendAs! : [];
      const match =
        rows.find(
          (r) => (r.sendAsEmail || "").toLowerCase() === key && r.signature?.trim()
        ) ||
        rows.find((r) => r.isDefault && r.signature?.trim()) ||
        rows.find((r) => r.isPrimary && r.signature?.trim()) ||
        rows.find((r) => r.signature?.trim());
      const signature = match?.signature?.trim() || "";
      SIGNATURE_CACHE.set(key, {
        value: signature,
        expiresAt: Date.now() + SIGNATURE_TTL_MS,
      });
      return signature;
    }

    SIGNATURE_CACHE.set(key, {
      value: "",
      expiresAt: Date.now() + SIGNATURE_TTL_MS,
    });
    return "";
  } catch {
    return "";
  }
}

export function clearGmailSignatureCache(email?: string): void {
  if (email) SIGNATURE_CACHE.delete(email);
  else SIGNATURE_CACHE.clear();
}

function appendSignature(htmlBody: string, signature: string): string {
  if (!signature.trim()) return htmlBody;
  const block = `<br><br><div class="gmail-signature">${signature}</div>`;
  const trimmedBody = htmlBody.trimEnd();
  // Injecte avant </body> si HTML complet (react-email), sinon à la fin
  if (/<\/body>/i.test(trimmedBody)) {
    return trimmedBody.replace(/<\/body>/i, `${block}</body>`);
  }
  return `${trimmedBody}${block}`;
}

export type GmailAttachment = {
  filename: string;
  contentType: string;
  /** Contenu binaire du fichier. */
  content: Buffer;
};

function sanitizeAttachmentFilename(name: string): string {
  const cleaned = name
    .replace(/[\r\n"\\]/g, "")
    .replace(/[^\w.\- ()àâäéèêëïîôùûüçÀÂÄÉÈÊËÏÎÔÙÛÜÇ]+/g, "_")
    .trim();
  return cleaned || "piece-jointe.pdf";
}

function mimeBoundary(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Version texte dérivée du HTML — uniquement pour la part `text/plain`
 * (clients / filtres). Le HTML affiché reste strictement inchangé.
 */
export function htmlToPlainTextForMime(html: string): string {
  return String(html || "")
    .replace(/\r\n/g, "\n")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n\n")
    .replace(/<\/div>/gi, "\n")
    .replace(/<\/tr>/gi, "\n")
    .replace(/<\/li>/gi, "\n")
    .replace(/<\/h[1-6]>/gi, "\n\n")
    .replace(
      /<a\s+[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi,
      (_m, href: string, text: string) => {
        const t = text.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
        return t ? `${t} (${href})` : href;
      }
    )
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

function publicAppBaseUrl(): string {
  return (
    process.env.NEXT_PUBLIC_BASE_URL ||
    process.env.NEXT_PUBLIC_APP_URL ||
    "https://app.glowupagence.fr"
  ).replace(/\/$/, "");
}

/** URL one-click signée pour List-Unsubscribe (RFC 8058). */
export function buildListUnsubscribeHttpsUrl(recipientEmail: string): string {
  const email = recipientEmail.trim().toLowerCase();
  const e = Buffer.from(email, "utf8").toString("base64url");
  const s = createHmac("sha256", getNextAuthSecret())
    .update(`unsub:v1:${email}`)
    .digest("base64url");
  return `${publicAppBaseUrl()}/api/public/unsubscribe?e=${e}&s=${s}`;
}

export function verifyListUnsubscribeToken(
  recipientEmail: string,
  signature: string
): boolean {
  const email = recipientEmail.trim().toLowerCase();
  if (!email || !signature) return false;
  const expected = createHmac("sha256", getNextAuthSecret())
    .update(`unsub:v1:${email}`)
    .digest("base64url");
  try {
    const a = Buffer.from(expected);
    const b = Buffer.from(signature);
    return a.length === b.length && timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

function listUnsubscribeHeaders(fromEmail: string, toEmail: string): string[] {
  const httpsUrl = buildListUnsubscribeHttpsUrl(toEmail);
  const mailto = `mailto:${fromEmail}?subject=${encodeURIComponent("Unsubscribe")}`;
  return [
    `List-Unsubscribe: <${httpsUrl}>, <${mailto}>`,
    "List-Unsubscribe-Post: List-Unsubscribe=One-Click",
  ];
}

/** Partie multipart/alternative : plain d'abord, HTML ensuite (préféré par les clients). */
function buildAlternativeBodyParts(htmlBody: string, altBoundary: string): string[] {
  const plain = htmlToPlainTextForMime(htmlBody) || " ";
  return [
    `--${altBoundary}`,
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: 8bit",
    "",
    plain,
    `--${altBoundary}`,
    "Content-Type: text/html; charset=utf-8",
    "Content-Transfer-Encoding: 8bit",
    "",
    htmlBody,
    `--${altBoundary}--`,
  ];
}

/**
 * Construit le MIME brut. Le `htmlBody` est recopié tel quel dans la part HTML
 * — aucun wrapping, aucun style injecté (forme visuelle inchangée).
 */
export function buildMimeMessage(options: {
  fromName: string;
  fromEmail: string;
  to: string;
  subject: string;
  htmlBody: string;
  inReplyTo?: string;
  attachments?: GmailAttachment[];
}): string {
  const headers = [
    `From: ${encodeMimeHeader(options.fromName)} <${options.fromEmail}>`,
    `To: ${options.to}`,
    `Subject: ${encodeMimeHeader(options.subject)}`,
  ];
  // Date + Reply-To : signaux deliverability / réponses directes sur la même boîte
  headers.push(`Date: ${new Date().toUTCString()}`);
  headers.push(`Reply-To: ${encodeMimeHeader(options.fromName)} <${options.fromEmail}>`);
  if (options.inReplyTo) {
    // RFC822 Message-ID (ex. <...>@mail.gmail.com) — pas l'id API Gmail
    const rfcId = options.inReplyTo.trim();
    headers.push(`In-Reply-To: ${rfcId}`);
    headers.push(`References: ${rfcId}`);
  }
  headers.push(...listUnsubscribeHeaders(options.fromEmail, options.to));
  headers.push("MIME-Version: 1.0");
  headers.push("X-Mailer: Glow Up Platform");

  const attachments = options.attachments?.filter((a) => a.content?.length) ?? [];
  const altBoundary = mimeBoundary("alt");

  if (attachments.length === 0) {
    return [
      ...headers,
      `Content-Type: multipart/alternative; boundary="${altBoundary}"`,
      "",
      ...buildAlternativeBodyParts(options.htmlBody, altBoundary),
      "",
    ].join("\r\n");
  }

  const mixedBoundary = mimeBoundary("glowup");
  const parts: string[] = [
    ...headers,
    `Content-Type: multipart/mixed; boundary="${mixedBoundary}"`,
    "",
    `--${mixedBoundary}`,
    `Content-Type: multipart/alternative; boundary="${altBoundary}"`,
    "",
    ...buildAlternativeBodyParts(options.htmlBody, altBoundary),
  ];

  for (const att of attachments) {
    const filename = sanitizeAttachmentFilename(att.filename);
    const b64 = att.content.toString("base64").replace(/(.{76})/g, "$1\r\n");
    parts.push(
      `--${mixedBoundary}`,
      `Content-Type: ${att.contentType || "application/octet-stream"}; name="${filename}"`,
      "Content-Transfer-Encoding: base64",
      `Content-Disposition: attachment; filename="${filename}"`,
      "",
      b64
    );
  }
  parts.push(`--${mixedBoundary}--`, "");
  return parts.join("\r\n");
}

export type SendGmailOptions = {
  fromEmail: string;
  to: string;
  subject: string;
  htmlBody: string;
  threadId?: string;
  includeSignature?: boolean;
  /**
   * Message-ID RFC822 du mail d'origine. Renseigné pour une relance : pose les
   * en-têtes In-Reply-To/References afin que le client (Gmail, Outlook…) range
   * la relance dans le MÊME fil de discussion que l'original, de son côté.
   */
  inReplyTo?: string;
  /** Pièces jointes (ex. PDF de présentation projet outreach). */
  attachments?: GmailAttachment[];
};

export type SendGmailResult = {
  /** Id interne Gmail du message. */
  id: string;
  /** Id du thread Gmail (pour messages.send?threadId= + check activité). */
  threadId: string;
};

/** Envoi Gmail — retourne id + threadId (préférer pour relances / suivi fil). */
export async function sendGmailDetailed(
  options: SendGmailOptions
): Promise<SendGmailResult> {
  const accessToken = await getValidAccessToken(options.fromEmail);

  const shouldAppend = options.includeSignature !== false;
  const signature = shouldAppend ? await getGmailSignature(options.fromEmail) : "";
  const finalBody = appendSignature(options.htmlBody, signature);

  const fromName = await getGmailFromName(options.fromEmail);
  const message = buildMimeMessage({
    fromName,
    fromEmail: options.fromEmail,
    to: options.to,
    subject: options.subject,
    htmlBody: finalBody,
    inReplyTo: options.inReplyTo,
    attachments: options.attachments,
  });

  const sendResponse = await fetch(GMAIL_SEND_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      raw: toBase64Url(message),
      ...(options.threadId ? { threadId: options.threadId } : {}),
    }),
  });

  const rawText = await sendResponse.text();
  type GmailSendResponse = {
    id?: string;
    threadId?: string;
    error?: { code?: number; message?: string; status?: string };
  };
  let sendJson: GmailSendResponse | null = null;
  try {
    sendJson = rawText ? (JSON.parse(rawText) as GmailSendResponse) : null;
  } catch {
    sendJson = null;
  }

  if (!sendResponse.ok || !sendJson?.id) {
    const gmailMessage =
      sendJson?.error?.message ||
      rawText.slice(0, 500) ||
      "Réponse Gmail vide";
    const gmailStatus = sendJson?.error?.status || sendJson?.error?.code || sendResponse.status;
    console.error("[gmail.sendGmail] échec", {
      httpStatus: sendResponse.status,
      gmailStatus,
      gmailMessage,
      from: options.fromEmail,
      to: options.to,
      threadId: options.threadId || null,
    });
    throw new Error(`Gmail a refusé l'envoi (${gmailStatus}) : ${gmailMessage}`);
  }

  return {
    id: sendJson.id,
    threadId: sendJson.threadId || sendJson.id,
  };
}

export async function sendGmail(options: SendGmailOptions): Promise<string> {
  const result = await sendGmailDetailed(options);
  return result.id;
}

async function enrichGmailMessagesMinimal(
  accessToken: string,
  messages: { id: string; threadId: string }[]
): Promise<{ id: string; threadId: string; internalDate: number | null }[]> {
  return Promise.all(
    messages.map(async (m) => {
      try {
        const r = await fetch(
          `https://gmail.googleapis.com/gmail/v1/users/me/messages/${m.id}?format=minimal`,
          { headers: { Authorization: `Bearer ${accessToken}` } }
        );
        const j = (await r.json().catch(() => null)) as { internalDate?: string } | null;
        const parsed = j?.internalDate ? Number(j.internalDate) : NaN;
        return {
          id: m.id,
          threadId: m.threadId,
          internalDate: Number.isFinite(parsed) ? parsed : null,
        };
      } catch {
        return { id: m.id, threadId: m.threadId, internalDate: null };
      }
    })
  );
}

/**
 * Cherche dans les messages ENVOYÉS de la boîte les mails adressés à `to`
 * durant les `days` derniers jours. Renvoie les threads concernés — permet
 * de vérifier qu'on n'a pas déjà contacté un client récemment (séquence
 * HubSpot, mail manuel, autre module…).
 */
export async function findRecentSentToRecipient(
  fromEmail: string,
  to: string,
  days: number
): Promise<{ id: string; threadId: string; internalDate: number | null }[]> {
  const accessToken = await getValidAccessToken(fromEmail);
  const query = `in:sent to:${to} newer_than:${days}d`;
  const url = `https://gmail.googleapis.com/gmail/v1/users/me/messages?q=${encodeURIComponent(query)}&maxResults=40`;

  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const json = (await response.json().catch(() => null)) as {
    messages?: { id: string; threadId: string }[];
    error?: { message?: string };
  } | null;

  if (!response.ok) {
    throw new Error(json?.error?.message || `Gmail search a échoué (${response.status})`);
  }

  return enrichGmailMessagesMinimal(accessToken, json?.messages || []);
}

/**
 * Recherche libre Gmail (syntaxe `q`) — pour historique marque
 * (domaine @rituals.com, subject:Rituals, etc.).
 */
export async function findRecentMessagesByQuery(
  mailboxEmail: string,
  query: string,
  maxResults = 25
): Promise<{ id: string; threadId: string; internalDate: number | null }[]> {
  const accessToken = await getValidAccessToken(mailboxEmail);
  const q = String(query || "").trim();
  if (!q) return [];
  const url = `https://gmail.googleapis.com/gmail/v1/users/me/messages?q=${encodeURIComponent(q)}&maxResults=${Math.min(50, Math.max(1, maxResults))}`;
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const json = (await response.json().catch(() => null)) as {
    messages?: { id: string; threadId: string }[];
    error?: { message?: string };
  } | null;
  if (!response.ok) {
    throw new Error(json?.error?.message || `Gmail search a échoué (${response.status})`);
  }
  return enrichGmailMessagesMinimal(accessToken, json?.messages || []);
}

/**
 * Meta d'un mail déjà envoyé (id API Gmail) : threadId + Message-ID RFC822.
 * Indispensable pour relancer dans le même fil (In-Reply-To + threadId).
 */
export async function getGmailMessageMeta(
  fromEmail: string,
  gmailMessageId: string
): Promise<{ threadId: string | null; rfcMessageId: string | null }> {
  try {
    const accessToken = await getValidAccessToken(fromEmail);
    const url = `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(
      gmailMessageId
    )}?format=metadata&metadataHeaders=Message-ID`;
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    const json = (await res.json().catch(() => null)) as {
      threadId?: string;
      payload?: { headers?: { name: string; value: string }[] };
    } | null;
    if (!res.ok || !json) return { threadId: null, rfcMessageId: null };
    const header = json.payload?.headers?.find(
      (h) => h.name.toLowerCase() === "message-id"
    );
    return {
      threadId: json.threadId?.trim() || null,
      rfcMessageId: header?.value?.trim() || null,
    };
  } catch (error) {
    console.warn(`[gmail] meta introuvable pour ${gmailMessageId}:`, error);
    return { threadId: null, rfcMessageId: null };
  }
}

/**
 * Récupère l'en-tête Message-ID RFC822 d'un mail déjà envoyé (à partir de son
 * id interne Gmail). Indispensable pour qu'une relance pose un In-Reply-To
 * valide et soit threadée côté destinataire. Renvoie null si introuvable.
 */
export async function getMessageRfcId(
  fromEmail: string,
  gmailMessageId: string
): Promise<string | null> {
  const meta = await getGmailMessageMeta(fromEmail, gmailMessageId);
  return meta.rfcMessageId;
}

/**
 * True s'il y a une vraie réponse externe dans le thread.
 * Délègue à checkThreadActivity : nos propres mails (envoi + relances) et les
 * bounces ne comptent PAS. L'ancienne heuristique `messages.length > 1`
 * bloquait la R2 dès que la R1 était partie (notre mail comptait comme réponse).
 */
export async function checkThreadForReply(email: string, threadId: string): Promise<boolean> {
  const activity = await checkThreadActivity(email, threadId);
  return activity.replied;
}

export type ThreadActivity = {
  /** Au moins une vraie réponse humaine (ni nos mails, ni un bounce). */
  replied: boolean;
  /** Au moins une notification d'échec de remise (postmaster, mailer-daemon…). */
  bounced: boolean;
};

const BOUNCE_FROM_RE = /mailer-daemon|postmaster|mail delivery (subsystem|system)/i;
const BOUNCE_SUBJECT_RE =
  /undeliver|delivery (has )?failed|delivery status notification|delivery failure|mail delivery failed|address not found|échec de la remise|impossible de remettre|non remis|message non distribué/i;

/**
 * Inspecte un thread Gmail et distingue les vraies réponses des bounces
 * (échec de remise) et de nos propres mails (envoi initial + relance dans le
 * même thread). checkThreadForReply s'appuie sur cette logique.
 */
export async function checkThreadActivity(
  email: string,
  threadId: string
): Promise<ThreadActivity> {
  const accessToken = await getValidAccessToken(email);
  const url = `${GMAIL_THREADS_BASE_URL}/${encodeURIComponent(
    threadId
  )}?format=metadata&metadataHeaders=From&metadataHeaders=Subject`;
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });

  const json = (await response.json().catch(() => null)) as {
    messages?: {
      payload?: { headers?: { name?: string; value?: string }[] };
    }[];
  } | null;
  if (!response.ok || !Array.isArray(json?.messages)) {
    return { replied: false, bounced: false };
  }

  const ownEmail = email.trim().toLowerCase();
  let replied = false;
  let bounced = false;

  for (const message of json.messages) {
    const headers = message?.payload?.headers || [];
    const header = (name: string) =>
      headers.find((h) => (h.name || "").toLowerCase() === name)?.value || "";
    const from = header("from").toLowerCase();
    const subject = header("subject");

    if (!from || from.includes(ownEmail)) continue;
    if (BOUNCE_FROM_RE.test(from) || BOUNCE_SUBJECT_RE.test(subject)) {
      bounced = true;
      continue;
    }
    replied = true;
  }

  return { replied, bounced };
}

type GmailPayloadPart = {
  mimeType?: string;
  body?: { data?: string; size?: number };
  parts?: GmailPayloadPart[];
  headers?: { name?: string; value?: string }[];
};

function decodeGmailBase64(data: string): string {
  try {
    const normalized = data.replace(/-/g, "+").replace(/_/g, "/");
    return Buffer.from(normalized, "base64").toString("utf8");
  } catch {
    return "";
  }
}

function collectGmailBody(payload: GmailPayloadPart | undefined): string {
  if (!payload) return "";
  const mime = (payload.mimeType || "").toLowerCase();
  if (mime === "text/plain" && payload.body?.data) {
    return decodeGmailBase64(payload.body.data);
  }
  if (Array.isArray(payload.parts)) {
    let plain = "";
    let html = "";
    for (const part of payload.parts) {
      const nested = collectGmailBody(part);
      const partMime = (part.mimeType || "").toLowerCase();
      if (partMime === "text/plain" && nested) plain = nested;
      else if (partMime === "text/html" && nested) html = nested;
      else if (!plain && nested) plain = nested;
    }
    if (plain) return plain;
    if (html) {
      return html
        .replace(/<style[\s\S]*?<\/style>/gi, " ")
        .replace(/<script[\s\S]*?<\/script>/gi, " ")
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<\/p>/gi, "\n\n")
        .replace(/<[^>]+>/g, " ")
        .replace(/&nbsp;/g, " ")
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/[ \t]+\n/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
    }
  }
  if (payload.body?.data) return decodeGmailBase64(payload.body.data);
  return "";
}

function stripQuotedReply(text: string): string {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const cutPatterns = [
    /^le .+ a écrit\s*:/i,
    /^on .+ wrote\s*:/i,
    /^from:\s+/i,
    /^-{2,}\s*original message\s*-{2,}/i,
    /^_{5,}/,
  ];
  const kept: string[] = [];
  for (const line of lines) {
    if (line.trim().startsWith(">")) break;
    if (cutPatterns.some((re) => re.test(line.trim()))) break;
    kept.push(line);
  }
  return kept.join("\n").trim();
}

export type ThreadClientReply = {
  id: string;
  from: string;
  date: string | null;
  subject: string;
  body: string;
  snippet: string;
};

/**
 * Lit le thread Gmail et renvoie les messages externes (réponses client),
 * hors nos envois et hors bounces — pour affichage métier (Suivi).
 */
export async function fetchThreadClientReplies(
  email: string,
  threadId: string
): Promise<ThreadClientReply[]> {
  const accessToken = await getValidAccessToken(email);
  const url = `${GMAIL_THREADS_BASE_URL}/${encodeURIComponent(threadId)}?format=full`;
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });

  const json = (await response.json().catch(() => null)) as {
    messages?: {
      id?: string;
      snippet?: string;
      internalDate?: string;
      payload?: GmailPayloadPart;
    }[];
  } | null;

  if (!response.ok || !Array.isArray(json?.messages)) return [];

  const ownEmail = email.trim().toLowerCase();
  const replies: ThreadClientReply[] = [];

  for (const message of json.messages) {
    const headers = message?.payload?.headers || [];
    const header = (name: string) =>
      headers.find((h) => (h.name || "").toLowerCase() === name)?.value || "";
    const fromRaw = header("from");
    const from = fromRaw.toLowerCase();
    const subject = header("subject") || "";
    const dateHeader = header("date") || null;

    if (!from || from.includes(ownEmail)) continue;
    if (BOUNCE_FROM_RE.test(from) || BOUNCE_SUBJECT_RE.test(subject)) continue;

    const rawBody = collectGmailBody(message.payload);
    const body = stripQuotedReply(rawBody) || (message.snippet || "").trim();
    if (!body) continue;

    replies.push({
      id: String(message.id || `${from}-${message.internalDate || ""}`),
      from: fromRaw || from,
      date: dateHeader
        ? new Date(dateHeader).toISOString()
        : message.internalDate
          ? new Date(Number(message.internalDate)).toISOString()
          : null,
      subject,
      body: body.slice(0, 8000),
      snippet: (message.snippet || body.slice(0, 180)).trim(),
    });
  }

  return replies;
}

/** Message résumé pour agent Commercial Intelligence (search paginé). */
export type GmailSearchHit = {
  id: string;
  threadId: string;
  internalDate: number | null;
  date: string | null;
  from: string;
  to: string;
  subject: string;
  snippet: string;
};

export type GmailSearchPage = {
  messages: GmailSearchHit[];
  nextPageToken: string | null;
  resultSizeEstimate: number | null;
};

/**
 * Recherche Gmail paginée (syntaxe `q`) — Commercial Intelligence Agent.
 * Pas de plafond artificiel à 50 : maxResults plafonné à 500 (limite API).
 */
export async function searchGmailMessages(args: {
  mailboxEmail: string;
  query: string;
  maxResults?: number;
  pageToken?: string | null;
}): Promise<GmailSearchPage> {
  const accessToken = await getValidAccessToken(args.mailboxEmail);
  const q = String(args.query || "").trim();
  if (!q) {
    return { messages: [], nextPageToken: null, resultSizeEstimate: null };
  }
  const maxResults = Math.min(500, Math.max(1, Number(args.maxResults) || 50));
  const params = new URLSearchParams({
    q,
    maxResults: String(maxResults),
  });
  const pageToken = String(args.pageToken || "").trim();
  if (pageToken) params.set("pageToken", pageToken);

  const listUrl = `https://gmail.googleapis.com/gmail/v1/users/me/messages?${params}`;
  const listRes = await fetch(listUrl, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const listJson = (await listRes.json().catch(() => null)) as {
    messages?: { id: string; threadId: string }[];
    nextPageToken?: string;
    resultSizeEstimate?: number;
    error?: { message?: string };
  } | null;
  if (!listRes.ok) {
    throw new Error(
      listJson?.error?.message || `Gmail search a échoué (${listRes.status})`
    );
  }

  const raw = listJson?.messages || [];
  const enriched = await Promise.all(
    raw.map(async (m) => {
      try {
        const r = await fetch(
          `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(
            m.id
          )}?format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Subject&metadataHeaders=Date`,
          { headers: { Authorization: `Bearer ${accessToken}` } }
        );
        const j = (await r.json().catch(() => null)) as {
          id?: string;
          threadId?: string;
          snippet?: string;
          internalDate?: string;
          payload?: { headers?: { name?: string; value?: string }[] };
        } | null;
        const headers = j?.payload?.headers || [];
        const header = (name: string) =>
          headers.find((h) => (h.name || "").toLowerCase() === name)?.value ||
          "";
        const internalDate = j?.internalDate ? Number(j.internalDate) : NaN;
        const dateHeader = header("date");
        return {
          id: String(j?.id || m.id),
          threadId: String(j?.threadId || m.threadId),
          internalDate: Number.isFinite(internalDate) ? internalDate : null,
          date: dateHeader
            ? new Date(dateHeader).toISOString()
            : Number.isFinite(internalDate)
              ? new Date(internalDate).toISOString()
              : null,
          from: header("from"),
          to: header("to"),
          subject: header("subject"),
          snippet: String(j?.snippet || "").trim(),
        } satisfies GmailSearchHit;
      } catch {
        return {
          id: m.id,
          threadId: m.threadId,
          internalDate: null,
          date: null,
          from: "",
          to: "",
          subject: "",
          snippet: "",
        } satisfies GmailSearchHit;
      }
    })
  );

  return {
    messages: enriched,
    nextPageToken: listJson?.nextPageToken?.trim() || null,
    resultSizeEstimate:
      typeof listJson?.resultSizeEstimate === "number"
        ? listJson.resultSizeEstimate
        : null,
  };
}

/**
 * Comptage exact + dédupliqué des message ids pour une query Gmail.
 * Pagine jusqu’à épuisement (plafond de sécurité configurable).
 */
export async function countGmailMessages(args: {
  mailboxEmail: string;
  query: string;
  /** Sécurité anti-boucle (défaut 20 000). */
  hardCap?: number;
}): Promise<{ count: number; truncated: boolean }> {
  const accessToken = await getValidAccessToken(args.mailboxEmail);
  const q = String(args.query || "").trim();
  if (!q) return { count: 0, truncated: false };
  const hardCap = Math.max(1, Number(args.hardCap) || 20_000);
  const seen = new Set<string>();
  let pageToken: string | null = null;
  let truncated = false;

  for (;;) {
    const params = new URLSearchParams({
      q,
      maxResults: "500",
      fields: "messages(id),nextPageToken",
    });
    if (pageToken) params.set("pageToken", pageToken);
    const url = `https://gmail.googleapis.com/gmail/v1/users/me/messages?${params}`;
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    const json = (await res.json().catch(() => null)) as {
      messages?: { id?: string }[];
      nextPageToken?: string;
      error?: { message?: string };
    } | null;
    if (!res.ok) {
      throw new Error(
        json?.error?.message || `Gmail count a échoué (${res.status})`
      );
    }
    for (const m of json?.messages || []) {
      const id = String(m.id || "").trim();
      if (!id) continue;
      seen.add(id);
      if (seen.size >= hardCap) {
        truncated = true;
        return { count: seen.size, truncated };
      }
    }
    pageToken = json?.nextPageToken?.trim() || null;
    if (!pageToken) break;
  }

  return { count: seen.size, truncated: false };
}

export type GmailThreadMessage = {
  id: string;
  threadId: string;
  from: string;
  to: string;
  cc: string;
  date: string | null;
  subject: string;
  body: string;
  snippet: string;
  isOwn: boolean;
  isBounce: boolean;
};

/**
 * Lit un thread Gmail complet (format=full), corps nettoyés.
 */
export async function readGmailThread(args: {
  mailboxEmail: string;
  threadId: string;
  /** Truncature corps par message (défaut 6000). */
  maxBodyChars?: number;
}): Promise<{
  threadId: string;
  subject: string;
  messages: GmailThreadMessage[];
}> {
  const mailbox = String(args.mailboxEmail || "")
    .trim()
    .toLowerCase();
  const threadId = String(args.threadId || "").trim();
  if (!threadId) return { threadId: "", subject: "", messages: [] };

  const accessToken = await getValidAccessToken(mailbox);
  const url = `${GMAIL_THREADS_BASE_URL}/${encodeURIComponent(
    threadId
  )}?format=full`;
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const json = (await response.json().catch(() => null)) as {
    id?: string;
    messages?: {
      id?: string;
      threadId?: string;
      snippet?: string;
      internalDate?: string;
      payload?: GmailPayloadPart;
    }[];
    error?: { message?: string };
  } | null;
  if (!response.ok) {
    throw new Error(
      json?.error?.message || `Gmail thread read a échoué (${response.status})`
    );
  }

  const maxBody = Math.max(500, Number(args.maxBodyChars) || 6000);
  const messages: GmailThreadMessage[] = [];
  let subject = "";

  for (const message of json?.messages || []) {
    const headers = message?.payload?.headers || [];
    const header = (name: string) =>
      headers.find((h) => (h.name || "").toLowerCase() === name)?.value || "";
    const fromRaw = header("from");
    const from = fromRaw.toLowerCase();
    const subj = header("subject") || "";
    if (!subject && subj) subject = subj;
    const dateHeader = header("date") || null;
    const isOwn = Boolean(from && from.includes(mailbox));
    const isBounce =
      BOUNCE_FROM_RE.test(from) || BOUNCE_SUBJECT_RE.test(subj);
    const rawBody = collectGmailBody(message.payload);
    const body =
      stripQuotedReply(rawBody) || String(message.snippet || "").trim();

    messages.push({
      id: String(message.id || ""),
      threadId: String(message.threadId || threadId),
      from: fromRaw || from,
      to: header("to"),
      cc: header("cc"),
      date: dateHeader
        ? new Date(dateHeader).toISOString()
        : message.internalDate
          ? new Date(Number(message.internalDate)).toISOString()
          : null,
      subject: subj,
      body: body.slice(0, maxBody),
      snippet: String(message.snippet || body.slice(0, 180)).trim(),
      isOwn,
      isBounce,
    });
  }

  messages.sort((a, b) => {
    const ta = a.date ? Date.parse(a.date) : 0;
    const tb = b.date ? Date.parse(b.date) : 0;
    return ta - tb;
  });

  return { threadId, subject, messages };
}
