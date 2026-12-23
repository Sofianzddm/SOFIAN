import { prisma } from "@/lib/prisma";
import { sendGmail } from "@/lib/gmail";
import { injectInboundTracking } from "@/lib/email-tracking";
import { bridgeInboundOpportunityAfterSend } from "@/lib/outreach-bridge";

const COOLDOWN_DAYS = 20;

export type InboundSendResult =
  | { ok: true }
  | {
      ok: false;
      status: number;
      error: string;
      message?: string;
      previous?: {
        id: string;
        sentAt: string;
        subject: string;
        daysAgo: number;
      };
      cooldownDays?: number;
    };

export async function executeInboundOpportunitySend(args: {
  opportunityId: string;
  subject: string;
  htmlBody: string;
  userId: string;
}): Promise<InboundSendResult> {
  const subject = (args.subject || "").trim();
  const htmlBody = args.htmlBody || "";
  if (!subject || !htmlBody.trim()) {
    return { ok: false, status: 400, error: "subject et htmlBody requis." };
  }

  const opportunity = await prisma.inboundOpportunity.findUnique({
    where: { id: args.opportunityId },
    select: { id: true, senderEmail: true, threadId: true },
  });
  if (!opportunity) {
    return { ok: false, status: 404, error: "Not found" };
  }

  const senderEmail = (opportunity.senderEmail || "").toLowerCase().trim();
  if (senderEmail) {
    const since = new Date(Date.now() - COOLDOWN_DAYS * 24 * 60 * 60 * 1000);
    const previous = await prisma.inboundOpportunity.findFirst({
      where: {
        id: { not: args.opportunityId },
        sentAt: { gte: since, not: null },
        senderEmail: { equals: senderEmail, mode: "insensitive" },
      },
      select: { id: true, sentAt: true, subject: true },
      orderBy: { sentAt: "desc" },
    });
    if (previous && previous.sentAt) {
      const daysAgo = Math.max(
        1,
        Math.round(
          (Date.now() - previous.sentAt.getTime()) / (24 * 60 * 60 * 1000)
        )
      );
      return {
        ok: false,
        status: 409,
        error: "recent_send_blocked",
        message: `Un mail a déjà été envoyé à ${opportunity.senderEmail} il y a ${daysAgo} jour(s). Renvoi bloqué pendant ${COOLDOWN_DAYS} jours.`,
        previous: {
          id: previous.id,
          sentAt: previous.sentAt.toISOString(),
          subject: previous.subject,
          daysAgo,
        },
        cooldownDays: COOLDOWN_DAYS,
      };
    }
  }

  const trackedHtmlBody = injectInboundTracking(htmlBody, args.opportunityId);

  let messageId = "";
  try {
    messageId = await sendGmail({
      fromEmail: "leyna@glowupagence.fr",
      to: opportunity.senderEmail,
      subject,
      htmlBody: trackedHtmlBody,
    });
  } catch (error) {
    if (error instanceof Error && error.message === "Gmail non connecté") {
      return { ok: false, status: 400, error: "gmail_not_connected" };
    }
    const message = error instanceof Error ? error.message : "Échec envoi Gmail";
    console.error("inbound send gmail error:", message);
    return {
      ok: false,
      status: 502,
      error: "gmail_send_failed",
      message,
    };
  }

  await prisma.$executeRaw`
    UPDATE "inbound_opportunities"
    SET
      "status" = 'READY',
      "gmailSentMessageId" = ${messageId},
      "sentAt" = NOW(),
      "updatedAt" = NOW()
    WHERE "id" = ${args.opportunityId}
  `;

  try {
    await bridgeInboundOpportunityAfterSend(args.opportunityId, args.userId, {
      lastExchangeAt: new Date(),
      label: "Réponse inbound envoyée",
    });
  } catch (error) {
    console.warn(
      `[inbound/send] bridge outreach ${args.opportunityId} (${opportunity.senderEmail}):`,
      error
    );
  }

  return { ok: true };
}
