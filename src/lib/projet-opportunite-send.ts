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

export type ProjetOppSendResult =
  | {
      ok: true;
      fromEmail: string;
      recipients: string[];
      failed: string[];
      statut: string;
      sentAt: Date | null;
    }
  | { ok: false; status: number; error: string };

export async function executeProjetOpportuniteSend(args: {
  opportuniteId: string;
  subject: string;
  bodyHtml?: string;
  bodyText?: string;
}): Promise<ProjetOppSendResult> {
  const subject = (args.subject || "").trim();
  const htmlBody = args.bodyHtml
    ? normalizeEditorHtmlForEmail(args.bodyHtml)
    : plainTextToEmailHtml(args.bodyText || "");
  const hasText = htmlBody.replace(/<[^>]*>/g, "").trim().length > 0;
  if (!subject || !hasText) {
    return { ok: false, status: 400, error: "Sujet et corps du mail requis." };
  }

  const opportunite = await prisma.opportuniteMarque.findUnique({
    where: { id: args.opportuniteId },
    include: { projet: { select: { senderEmail: true, slug: true } } },
  });
  if (!opportunite) {
    return { ok: false, status: 404, error: "Opportunité introuvable." };
  }

  const mailContacts = projetOppMailContacts(opportunite.contacts);
  if (mailContacts.length === 0) {
    return {
      ok: false,
      status: 400,
      error:
        "Aucun contact avec email valide sur cette marque. Qualifie d'abord les contacts.",
    };
  }

  const fromEmail =
    (opportunite.projet?.senderEmail || "").trim().toLowerCase() ||
    LEYNA_FROM_EMAIL;
  const token = await prisma.gmailToken.findUnique({
    where: { email: fromEmail },
    select: { id: true },
  });
  if (!token) {
    return {
      ok: false,
      status: 400,
      error: `La boîte d'envoi du projet (${fromEmail}) n'est pas connectée. Connecte-la dans Réglages → Gmail.`,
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
      const msg =
        error instanceof Error ? error.message : "Erreur Gmail inconnue";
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
      ...(opportunite.statut === "IDENTIFIEE" ? { statut: "CONTACTEE" } : {}),
    },
  });

  console.info(
    `[strategy/send-email] ${opportunite.nomMarque} (${opportunite.projet?.slug}) → ${threads.length}/${mailContacts.length} contacts depuis ${fromEmail}`
  );

  return {
    ok: true,
    fromEmail,
    recipients: threads.map((t) => t.email),
    failed: errors,
    statut: updated.statut,
    sentAt: updated.lastEmailSentAt,
  };
}
