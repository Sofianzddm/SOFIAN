import { prisma } from "@/lib/prisma";
import { sendGmail } from "@/lib/gmail";
import { LEYNA_FROM_EMAIL } from "@/lib/casting-auto-send";
import {
  normalizeEditorHtmlForEmail,
  plainTextToEmailHtml,
} from "@/lib/email-body-html";
import {
  applyProjetVars,
  injectProjetTracking,
  projetOppMailContacts,
  type ProjetEmailThread,
} from "@/lib/projet-prospection";
import { CANNES_PARTENAIRES_SLUG } from "@/lib/cannes-partenaires/constants";
import { resolveGiftSenderMailbox } from "@/lib/gifts/gift-sender-mailbox";

export type CannesSendRecipient = {
  email?: string;
  firstname?: string;
  firstName?: string;
  lastname?: string;
  lastName?: string;
};

export type CannesSendResult =
  | {
      ok: true;
      fromEmail: string;
      recipients: string[];
      failed: string[];
      statut: string;
      sentAt: Date | null;
    }
  | { ok: false; status: number; error: string };

export async function executeCannesPartenairesSend(args: {
  opportuniteId: string;
  subject: string;
  bodyHtml?: string;
  bodyText?: string;
  fromEmail?: string | null;
  recipients?: CannesSendRecipient[];
  userId?: string | null;
}): Promise<CannesSendResult> {
  const subject = (args.subject || "").trim();
  const htmlBody = args.bodyHtml
    ? normalizeEditorHtmlForEmail(args.bodyHtml)
    : plainTextToEmailHtml(args.bodyText || "");
  const hasText = htmlBody.replace(/<[^>]*>/g, "").trim().length > 0;
  if (!subject || !hasText) {
    return { ok: false, status: 400, error: "Sujet et corps du mail requis." };
  }

  const opportunite = await prisma.opportuniteMarque.findFirst({
    where: { id: args.opportuniteId, projet: { slug: CANNES_PARTENAIRES_SLUG } },
    include: { projet: { select: { senderEmail: true, slug: true } } },
  });
  if (!opportunite) {
    return { ok: false, status: 404, error: "Opportunité introuvable." };
  }

  let mailContacts = projetOppMailContacts(opportunite.contacts);

  if (Array.isArray(args.recipients) && args.recipients.length > 0) {
    const picked = args.recipients
      .map((r) => ({
        email: String(r.email || "")
          .trim()
          .toLowerCase(),
        firstName: String(r.firstname || r.firstName || "").trim(),
        lastName: String(r.lastname || r.lastName || "").trim(),
      }))
      .filter((r) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(r.email));
    if (picked.length > 0) mailContacts = picked;
  }

  if (mailContacts.length === 0) {
    const crm = await prisma.cannesPartenairesContact.findMany({
      where: {
        opportuniteId: opportunite.id,
        email: { not: null },
      },
      select: { prenom: true, nom: true, email: true },
    });
    mailContacts = projetOppMailContacts(
      crm.map((c) => ({
        firstName: c.prenom,
        lastName: c.nom,
        email: c.email,
      }))
    );
  }

  if (mailContacts.length === 0) {
    return {
      ok: false,
      status: 400,
      error:
        "Aucun contact avec email valide. Qualifie d'abord les contacts (carto / fiche marque).",
    };
  }

  const requestedFrom = (args.fromEmail || "").trim().toLowerCase();
  const projetFrom = (opportunite.projet?.senderEmail || "").trim().toLowerCase();
  const userMailbox = args.userId
    ? await resolveGiftSenderMailbox(args.userId)
    : null;
  const userFrom = (userMailbox?.email || "").trim().toLowerCase();

  const candidates = [requestedFrom, projetFrom, userFrom, LEYNA_FROM_EMAIL]
    .map((e) => e.trim().toLowerCase())
    .filter((e) => e.includes("@"));

  let fromEmail: string | null = null;
  for (const email of candidates) {
    const token = await prisma.gmailToken.findUnique({
      where: { email },
      select: { id: true },
    });
    if (token) {
      fromEmail = email;
      break;
    }
  }

  if (!fromEmail) {
    return {
      ok: false,
      status: 400,
      error:
        "Aucune boîte d'envoi connectée. Branche ta Gmail dans Réglages → Gmail (ex. ines@glowupagence.fr), puis choisis-la ici.",
    };
  }

  const threads: ProjetEmailThread[] = [];
  const errors: string[] = [];
  for (const contact of mailContacts) {
    const vars = {
      prenom: contact.firstName,
      nom: contact.lastName,
      marque: opportunite.nomMarque,
    };
    try {
      const messageId = await sendGmail({
        fromEmail,
        to: contact.email,
        subject: applyProjetVars(subject, vars),
        htmlBody: injectProjetTracking(
          applyProjetVars(htmlBody, vars),
          opportunite.id
        ),
      });
      threads.push({
        email: contact.email,
        firstName: contact.firstName,
        lastName: contact.lastName,
        threadId: messageId,
        repliedAt: null,
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : "Erreur Gmail";
      errors.push(`${contact.email} : ${msg}`);
    }
  }

  if (threads.length === 0) {
    return {
      ok: false,
      status: 502,
      error: `Échec Gmail : ${errors.join(" / ")}`,
    };
  }

  const updated = await prisma.opportuniteMarque.update({
    where: { id: opportunite.id },
    data: {
      lastEmailSentAt: new Date(),
      lastEmailFrom: fromEmail,
      lastEmailThreadId: threads[0].threadId,
      emailThreads: threads,
      emailSubject: subject,
      emailOpenedAt: null,
      emailOpenCount: 0,
      emailRepliedAt: null,
      relanceSentAt: null,
      relanceError: errors.length > 0 ? errors.join(" / ") : null,
      ...(opportunite.statut === "IDENTIFIEE" ||
      opportunite.statut === "A_QUALIFIER"
        ? { statut: "CONTACTEE" }
        : {}),
    },
  });

  return {
    ok: true,
    fromEmail,
    recipients: threads.map((t) => t.email),
    failed: errors,
    statut: updated.statut,
    sentAt: updated.lastEmailSentAt,
  };
}
