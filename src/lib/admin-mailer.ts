/**
 * Rédacteur de mails admin : logique d'envoi, de programmation et de relances.
 *
 * Un `AdminMail` est rédigé depuis le module admin et envoyé via une boîte
 * Gmail connectée (cf. `lib/gmail.ts`). Il peut être :
 *  - DRAFT      : brouillon non envoyé
 *  - SCHEDULED  : programmé pour `scheduledAt` (envoyé par le cron)
 *  - SENT       : envoyé (les relances éventuelles sont alors programmées)
 *  - FAILED     : échec d'envoi (erreur Gmail consignée)
 *  - CANCELLED  : annulé manuellement
 *
 * Les relances (`AdminMailFollowup`) partent EN RÉPONSE dans le même fil, à
 * N jours ouvrés cumulés après l'envoi initial. Si le destinataire répond et
 * que `stopOnReply` est actif, les relances en attente sont annulées.
 */

import { prisma } from "@/lib/prisma";
import {
  sendGmail,
  getMessageRfcId,
  getGmailFromName,
  checkThreadActivity,
  findRecentSentToRecipient,
} from "@/lib/gmail";
import {
  LEYNA_FROM_EMAIL,
  CASTING_COOLDOWN_DAYS,
} from "@/lib/casting-auto-send";
import {
  normalizeEditorHtmlForEmail,
  buildQuotedOriginal,
} from "@/lib/email-body-html";
import {
  businessDeadlineWithJitter,
  isAgencyClosedDay,
} from "@/lib/business-days";
import {
  injectMailerOpenTracking,
  injectFollowupOpenTracking,
} from "@/lib/mailer-tracking";

export type MailStatus = "DRAFT" | "SCHEDULED" | "SENT" | "FAILED" | "CANCELLED";
export type FollowupStatus =
  | "PENDING"
  | "SENT"
  | "SKIPPED"
  | "CANCELLED"
  | "FAILED";

export type SendResult = {
  ok: boolean;
  error?: string;
  /** True si l'envoi a été reporté (cooldown anti double-contact Leyna). */
  held?: boolean;
  /** Date (ISO) à laquelle le mail sera réessayé si reporté. */
  heldUntil?: string;
};

const DAY_MS = 24 * 60 * 60 * 1000;

/** Jeton de personnalisation : {{prenom}}, {{Prénom}}, {prenom}… */
const PRENOM_TOKEN = /\{\{?\s*pr[eé]nom\s*\}?\}/gi;

/**
 * Remplace le jeton prénom par le prénom du destinataire (premier mot du nom).
 * Sans prénom connu, le jeton est retiré proprement, espaces superflues
 * comprises (« Bonjour {{prenom}}, » → « Bonjour, »).
 */
export function applyPrenomToken(
  text: string,
  name: string | null | undefined
): string {
  const first = (name || "").trim().split(/\s+/)[0] || "";
  if (first) return text.replace(PRENOM_TOKEN, first);
  return text.replace(/[ \u00A0]*\{\{?\s*pr[eé]nom\s*\}?\}/gi, "");
}

/** Découpe un champ toEmail potentiellement multi-destinataires (« a, b »). */
function splitRecipients(toEmail: string): string[] {
  return toEmail
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Vérifie si la boîte de Leyna a déjà contacté `toEmail` durant les
 * `CASTING_COOLDOWN_DAYS` derniers jours (toutes sources confondues : casting,
 * outreach, séquences HubSpot, mails manuels…). Sert de garde-fou anti
 * double-contact partagé avec le module casting.
 *
 * Fail-open : si la vérification est impossible (boîte Leyna non connectée,
 * erreur API Gmail), on n'empêche pas l'envoi pour ne pas bloquer le module.
 */
async function checkLeynaCooldown(toEmail: string): Promise<{
  blocked: boolean;
  lastContactAt: Date | null;
  nextAllowedAt: Date | null;
}> {
  try {
    const recent = await findRecentSentToRecipient(
      LEYNA_FROM_EMAIL,
      toEmail,
      CASTING_COOLDOWN_DAYS
    );
    if (recent.length === 0) {
      return { blocked: false, lastContactAt: null, nextAllowedAt: null };
    }
    const dates = recent
      .map((r) => r.internalDate)
      .filter((d): d is number => typeof d === "number" && Number.isFinite(d));
    const lastContactAt = dates.length ? new Date(Math.max(...dates)) : null;
    const nextAllowedAt = lastContactAt
      ? new Date(lastContactAt.getTime() + CASTING_COOLDOWN_DAYS * DAY_MS)
      : new Date(Date.now() + CASTING_COOLDOWN_DAYS * DAY_MS);
    return { blocked: true, lastContactAt, nextAllowedAt };
  } catch (error) {
    console.warn("[admin-mailer.checkLeynaCooldown]", toEmail, error);
    return { blocked: false, lastContactAt: null, nextAllowedAt: null };
  }
}

/** Sujet de relance : préfixe « Re: » si absent. */
function toReplySubject(subject: string): string {
  const s = (subject || "").trim();
  if (!s) return "Re:";
  return s.toLowerCase().startsWith("re:") ? s : `Re: ${s}`;
}

function formatFrDate(date: Date): string {
  return new Intl.DateTimeFormat("fr-FR", {
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(date);
}

/**
 * Programme (ou reprogramme) les échéances des relances PENDING d'un mail à
 * partir de son `anchor` (date d'envoi initiale), en cumulant les jours ouvrés.
 * Un décalage anti-robot stable est ajouté à chaque échéance.
 */
export async function scheduleFollowups(
  mailId: string,
  anchor: Date,
  followups: { id: string; status: string; delayBusinessDays: number }[]
): Promise<void> {
  let cursor = anchor;
  for (const f of followups) {
    if (f.status !== "PENDING") continue;
    const delay = Math.max(1, f.delayBusinessDays || 1);
    const due = businessDeadlineWithJitter(cursor, delay, f.id);
    cursor = due;
    await prisma.adminMailFollowup.update({
      where: { id: f.id },
      data: { scheduledAt: due },
    });
  }
}

/**
 * Envoie le mail initial via Gmail, passe le mail en SENT et programme ses
 * relances. Idempotent : un mail déjà SENT n'est pas renvoyé.
 */
export async function executeMailSend(mailId: string): Promise<SendResult> {
  const mail = await prisma.adminMail.findUnique({
    where: { id: mailId },
    include: { followups: { orderBy: { order: "asc" } } },
  });
  if (!mail) return { ok: false, error: "Mail introuvable" };
  if (mail.status === "SENT") return { ok: true };
  if (mail.status === "CANCELLED") return { ok: false, error: "Mail annulé" };

  const subject = applyPrenomToken(mail.subject, mail.toName).trim();
  const bodyHtml = normalizeEditorHtmlForEmail(
    applyPrenomToken(mail.bodyHtml, mail.toName)
  );
  if (!subject || !bodyHtml) {
    const msg = "Sujet et corps requis.";
    await prisma.adminMail.update({
      where: { id: mailId },
      data: { status: "FAILED", sendError: msg },
    });
    return { ok: false, error: msg };
  }

  // Garde-fou anti double-contact : si Leyna a écrit à ce destinataire il y a
  // moins de 20 jours, on reporte (« remis dans le cycle ») au lieu d'envoyer.
  // Le cron repassera à `nextAllowedAt` et renverra si le cooldown est levé.
  if (!mail.forceSend) {
    for (const recipient of splitRecipients(mail.toEmail)) {
      const cooldown = await checkLeynaCooldown(recipient);
      if (!cooldown.blocked) continue;
      const when =
        cooldown.nextAllowedAt ??
        new Date(Date.now() + CASTING_COOLDOWN_DAYS * DAY_MS);
      const lastLabel = cooldown.lastContactAt
        ? formatFrDate(cooldown.lastContactAt)
        : "récemment";
      const reason = `Leyna a déjà contacté ${recipient} le ${lastLabel} (cooldown ${CASTING_COOLDOWN_DAYS} j). Mail remis dans le cycle — réessai le ${formatFrDate(when)}.`;
      await prisma.adminMail.update({
        where: { id: mailId },
        data: {
          status: "SCHEDULED",
          scheduledAt: when,
          holdReason: reason,
          sendError: null,
        },
      });
      return { ok: false, held: true, heldUntil: when.toISOString(), error: reason };
    }
  }

  try {
    const trackedBody = injectMailerOpenTracking(bodyHtml, mail.id);
    const messageId = await sendGmail({
      fromEmail: mail.fromEmail,
      to: mail.toEmail,
      subject,
      htmlBody: trackedBody,
    });
    const messageRfcId = await getMessageRfcId(mail.fromEmail, messageId);
    const sentAt = new Date();

    await prisma.adminMail.update({
      where: { id: mailId },
      data: {
        status: "SENT",
        sentAt,
        scheduledAt: null,
        threadId: messageId,
        gmailMessageId: messageId,
        messageRfcId: messageRfcId ?? undefined,
        sendError: null,
        holdReason: null,
      },
    });

    await scheduleFollowups(mailId, sentAt, mail.followups);

    return { ok: true };
  } catch (error) {
    const msg = error instanceof Error ? error.message : "Erreur Gmail inconnue";
    await prisma.adminMail.update({
      where: { id: mailId },
      data: { status: "FAILED", sendError: msg },
    });
    console.error("[admin-mailer.executeMailSend]", mailId, msg);
    return { ok: false, error: msg };
  }
}

type MailWithFollowups = {
  id: string;
  fromEmail: string;
  toEmail: string;
  toName: string | null;
  subject: string;
  bodyHtml: string;
  sentAt: Date | null;
  threadId: string | null;
  messageRfcId: string | null;
};

type FollowupRow = {
  id: string;
  subject: string | null;
  bodyHtml: string;
};

/** Envoie une relance en réponse dans le fil du mail initial. */
export async function executeFollowupSend(
  mail: MailWithFollowups,
  followup: FollowupRow
): Promise<SendResult> {
  const subject = toReplySubject(
    applyPrenomToken(followup.subject || mail.subject, mail.toName)
  );
  const body = normalizeEditorHtmlForEmail(
    applyPrenomToken(followup.bodyHtml, mail.toName)
  );
  if (!body) {
    const msg = "Corps de relance vide.";
    await prisma.adminMailFollowup.update({
      where: { id: followup.id },
      data: { status: "FAILED", sendError: msg },
    });
    return { ok: false, error: msg };
  }

  const fromName = await getGmailFromName(mail.fromEmail);
  const senderLabel = `${fromName} <${mail.fromEmail}>`;
  const dateLabel = mail.sentAt ? formatFrDate(mail.sentAt) : "";
  const quoted = buildQuotedOriginal(
    applyPrenomToken(mail.bodyHtml, mail.toName),
    { dateLabel, senderLabel }
  );
  const finalHtml = injectFollowupOpenTracking(`${body}${quoted}`, followup.id);

  try {
    const messageId = await sendGmail({
      fromEmail: mail.fromEmail,
      to: mail.toEmail,
      subject,
      htmlBody: finalHtml,
      threadId: mail.threadId || undefined,
      inReplyTo: mail.messageRfcId || undefined,
    });
    await prisma.adminMailFollowup.update({
      where: { id: followup.id },
      data: {
        status: "SENT",
        sentAt: new Date(),
        gmailMessageId: messageId,
        sendError: null,
      },
    });
    return { ok: true };
  } catch (error) {
    const msg = error instanceof Error ? error.message : "Erreur Gmail inconnue";
    await prisma.adminMailFollowup.update({
      where: { id: followup.id },
      data: { status: "FAILED", sendError: msg },
    });
    console.error("[admin-mailer.executeFollowupSend]", followup.id, msg);
    return { ok: false, error: msg };
  }
}

/** Cron : envoie tous les mails programmés dont l'échéance est atteinte. */
export async function processScheduledMails(limit = 50) {
  const now = new Date();
  const due = await prisma.adminMail.findMany({
    where: { status: "SCHEDULED", scheduledAt: { lte: now, not: null } },
    select: { id: true },
    take: limit,
  });

  const results: Array<{ id: string } & SendResult> = [];
  for (const row of due) {
    const r = await executeMailSend(row.id);
    results.push({ id: row.id, ...r });
  }
  return { processed: due.length, results };
}

/**
 * Cron : pour chaque mail envoyé ayant des relances en attente, détecte une
 * éventuelle réponse (et annule les relances le cas échéant), puis envoie la
 * relance échue la plus ancienne (une par passage pour garder l'ordre du fil).
 */
export async function processMailFollowups(limit = 50) {
  const now = new Date();
  // Fermeture agence (24/12 → 03/01) : les relances reprennent le 04/01.
  if (isAgencyClosedDay(now)) {
    return { processed: 0, results: [], skipped: "fermeture" as const };
  }
  const mails = await prisma.adminMail.findMany({
    where: {
      status: "SENT",
      threadId: { not: null },
      followups: { some: { status: "PENDING" } },
    },
    include: {
      followups: { where: { status: "PENDING" }, orderBy: { order: "asc" } },
    },
    take: limit,
  });

  const results: Array<Record<string, unknown>> = [];

  for (const mail of mails) {
    // 1) Détection de réponse → annule les relances en attente.
    if (mail.stopOnReply && !mail.repliedAt && mail.threadId) {
      try {
        const activity = await checkThreadActivity(mail.fromEmail, mail.threadId);
        if (activity.replied) {
          await prisma.adminMail.update({
            where: { id: mail.id },
            data: { repliedAt: new Date(), lastReplyCheckAt: new Date() },
          });
          await prisma.adminMailFollowup.updateMany({
            where: { mailId: mail.id, status: "PENDING" },
            data: { status: "SKIPPED" },
          });
          results.push({
            id: mail.id,
            skipped: mail.followups.length,
            reason: "replied",
          });
          continue;
        }
        await prisma.adminMail.update({
          where: { id: mail.id },
          data: { lastReplyCheckAt: new Date() },
        });
      } catch (error) {
        console.warn(
          "[admin-mailer.processMailFollowups] reply-check",
          mail.id,
          error
        );
      }
    }

    // 2) Relance échue la plus ancienne.
    const dueFollowup = mail.followups.find(
      (f) => f.scheduledAt && f.scheduledAt.getTime() <= now.getTime()
    );
    if (!dueFollowup) continue;

    const r = await executeFollowupSend(mail, dueFollowup);
    results.push({ id: mail.id, followupId: dueFollowup.id, ...r });
  }

  return { processed: mails.length, results };
}

const MAX_FOLLOWUPS_PER_MAIL = 10;

/**
 * Ajoute une relance supplémentaire à des mails déjà envoyés — même s'ils
 * ont déjà une (ou plusieurs) relances SENT. Utile depuis le rédacteur admin
 * pour relancer une sélection de destinataires avec un contenu libre.
 *
 * - `sendNow: true` → envoi immédiat dans le thread
 * - sinon → programmation à N jours ouvrés après la dernière étape (mail
 *   initial ou dernière relance envoyée)
 */
export async function addFollowupToMails(params: {
  mailIds: string[];
  delayBusinessDays: number;
  subject?: string | null;
  bodyHtml: string;
  sendNow?: boolean;
}): Promise<{
  ok: number;
  failed: { id: string; email?: string; error: string }[];
}> {
  const bodyHtml = (params.bodyHtml || "").trim();
  if (!bodyHtml) {
    return { ok: 0, failed: params.mailIds.map((id) => ({ id, error: "Corps de relance vide." })) };
  }
  const delay = Math.max(1, Math.min(60, params.delayBusinessDays || 3));
  const subject = params.subject?.trim() || null;
  const failed: { id: string; email?: string; error: string }[] = [];
  let ok = 0;

  for (const mailId of params.mailIds) {
    try {
      const mail = await prisma.adminMail.findUnique({
        where: { id: mailId },
        include: { followups: { orderBy: { order: "asc" } } },
      });
      if (!mail) {
        failed.push({ id: mailId, error: "Mail introuvable." });
        continue;
      }
      if (mail.status !== "SENT" || !mail.sentAt) {
        failed.push({
          id: mailId,
          email: mail.toEmail,
          error: "Le mail initial n'a pas encore été envoyé.",
        });
        continue;
      }
      if (!mail.threadId) {
        failed.push({
          id: mailId,
          email: mail.toEmail,
          error: "Thread Gmail introuvable — impossible de relancer.",
        });
        continue;
      }
      if (mail.followups.length >= MAX_FOLLOWUPS_PER_MAIL) {
        failed.push({
          id: mailId,
          email: mail.toEmail,
          error: `Limite de ${MAX_FOLLOWUPS_PER_MAIL} relances atteinte.`,
        });
        continue;
      }

      const nextOrder =
        mail.followups.reduce((max, f) => Math.max(max, f.order), 0) + 1;

      const created = await prisma.adminMailFollowup.create({
        data: {
          mailId,
          order: nextOrder,
          delayBusinessDays: delay,
          subject,
          bodyHtml,
          status: "PENDING",
        },
      });

      if (params.sendNow) {
        const result = await executeFollowupSend(mail, created);
        if (!result.ok) {
          failed.push({
            id: mailId,
            email: mail.toEmail,
            error: result.error || "Échec d'envoi de la relance.",
          });
          continue;
        }
      } else {
        // Ancre = dernière relance envoyée, sinon l'envoi initial.
        const lastSent = [...mail.followups]
          .filter((f) => f.status === "SENT" && f.sentAt)
          .sort((a, b) => a.order - b.order)
          .at(-1);
        const anchor = lastSent?.sentAt || mail.sentAt;
        await scheduleFollowups(mailId, anchor, [
          {
            id: created.id,
            status: "PENDING",
            delayBusinessDays: delay,
          },
        ]);
      }
      ok += 1;
    } catch (error) {
      failed.push({
        id: mailId,
        error: error instanceof Error ? error.message : "Erreur inconnue",
      });
    }
  }

  return { ok, failed };
}
