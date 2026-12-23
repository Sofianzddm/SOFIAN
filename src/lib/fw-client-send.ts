import { prisma } from "@/lib/prisma";
import { sendGmail } from "@/lib/gmail";
import { LEYNA_FROM_EMAIL } from "@/lib/casting-auto-send";
import {
  normalizeEditorHtmlForEmail,
  plainTextToEmailHtml,
} from "@/lib/email-body-html";
import {
  applyProjetVars,
  projetOppMailContacts,
  type ProjetEmailThread,
} from "@/lib/projet-prospection";
import { FW_PROJET_SLUG, injectFwTracking } from "@/lib/fw-prospection";
import { getOrCreateVillaProject } from "@/app/api/strategy/_utils";

export type FwSendResult =
  | {
      ok: true;
      fromEmail: string;
      recipients: string[];
      failed: string[];
      statut: string;
      sentAt: Date | null;
    }
  | { ok: false; status: number; error: string };

export async function executeFwClientSend(args: {
  clientId: string;
  subject: string;
  bodyHtml?: string;
  bodyText?: string;
}): Promise<FwSendResult> {
  const subject = (args.subject || "").trim();
  const htmlBody = args.bodyHtml
    ? normalizeEditorHtmlForEmail(args.bodyHtml)
    : plainTextToEmailHtml(args.bodyText || "");
  const hasText = htmlBody.replace(/<[^>]*>/g, "").trim().length > 0;
  if (!subject || !hasText) {
    return { ok: false, status: 400, error: "Sujet et corps du mail requis." };
  }

  const client = await prisma.fwClient.findUnique({
    where: { id: args.clientId },
    include: { contacts: true },
  });
  if (!client) {
    return { ok: false, status: 404, error: "Client introuvable." };
  }

  const mailContacts = projetOppMailContacts(client.contacts);
  if (mailContacts.length === 0) {
    return {
      ok: false,
      status: 400,
      error: "Aucun email noté sur ce client. Sofian doit d'abord noter les mails.",
    };
  }

  const projet = await getOrCreateVillaProject(FW_PROJET_SLUG);
  const fromEmail =
    (projet.senderEmail || "").trim().toLowerCase() || LEYNA_FROM_EMAIL;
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
      marque: client.nom,
    };
    try {
      const messageId = await sendGmail({
        fromEmail,
        to: contact.email,
        subject: applyProjetVars(subject, vars),
        htmlBody: injectFwTracking(applyProjetVars(htmlBody, vars), client.id),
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

  const nextStatut =
    client.statut === "ATTENTE_EMAILS" || client.statut === "PRET"
      ? "ENVOYE"
      : client.statut;

  const updated = await prisma.fwClient.update({
    where: { id: client.id },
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
      statut: nextStatut,
    },
  });

  console.info(
    `[strategy/fw/send-email] ${client.nom} → ${threads.length}/${mailContacts.length} contacts depuis ${fromEmail}`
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
