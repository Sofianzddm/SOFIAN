import { prisma } from "@/lib/prisma";
import { sendGmail } from "@/lib/gmail";
import { bridgeDemandeEntranteAfterSend } from "@/lib/outreach-bridge";

type DemandeRow = {
  id: string;
  from: string;
  sujetPret: string | null;
  emailPret: string | null;
};

function extractEmail(fromValue: string): string {
  const trimmed = fromValue.trim();
  const bracketMatch = trimmed.match(/<([^>]+)>/);
  if (bracketMatch?.[1]) return bracketMatch[1].trim();
  return trimmed;
}

export type DemandeSendResult =
  | { ok: true; messageId: string }
  | { ok: false; status: number; error: string };

export async function executeDemandeEntranteSend(args: {
  demandeId: string;
  userId: string;
}): Promise<DemandeSendResult> {
  const rows = (await prisma.$queryRaw`
    SELECT "id", "from", "sujetPret", "emailPret"
    FROM "DemandeEntrante"
    WHERE "id" = ${args.demandeId}
    LIMIT 1
  `) as DemandeRow[];
  const demande = rows[0];

  if (!demande) {
    return { ok: false, status: 404, error: "Demande introuvable." };
  }
  if (!demande.sujetPret || !demande.emailPret) {
    return { ok: false, status: 400, error: "Sujet et email requis." };
  }

  const destinationEmail = extractEmail(demande.from);
  if (!destinationEmail || !destinationEmail.includes("@")) {
    return { ok: false, status: 400, error: "Email destinataire invalide." };
  }

  let messageId: string;
  try {
    messageId = await sendGmail({
      fromEmail: "leyna@glowupagence.fr",
      to: destinationEmail,
      subject: demande.sujetPret,
      htmlBody: demande.emailPret,
    });
  } catch (error) {
    if (error instanceof Error && error.message === "Gmail non connecté") {
      return { ok: false, status: 400, error: "gmail_not_connected" };
    }
    throw error;
  }

  await prisma.$executeRaw`
    UPDATE "DemandeEntrante"
    SET
      "status" = 'envoye',
      "gmailSentMessageId" = ${messageId},
      "sentAt" = NOW(),
      "updatedAt" = NOW()
    WHERE "id" = ${args.demandeId}
  `;

  try {
    await bridgeDemandeEntranteAfterSend(args.demandeId, args.userId, {
      label: "Réponse demande entrante envoyée",
    });
  } catch (error) {
    console.warn(
      `[demandes-entrantes/send] bridge outreach ${args.demandeId} (${destinationEmail}):`,
      error
    );
  }

  return { ok: true, messageId };
}
