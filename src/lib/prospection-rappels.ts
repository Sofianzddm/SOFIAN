import { Resend } from "resend";
import { prisma } from "@/lib/prisma";

const RAPPEL_TITRE = "Rappel prospection à traiter";

export type ProspectionRappelResult = {
  fichierId: string;
  dueCount: number;
  sent: boolean;
  skippedReason?: "none_due" | "already_sent_today" | "no_email_config" | "no_owner_email";
};

function dayStart(now: Date): Date {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d;
}

function baseUrl(): string {
  const raw =
    (process.env.NEXT_PUBLIC_BASE_URL || "https://app.glowupagence.fr")?.trim() ||
    "";
  return raw.replace(/\/$/, "");
}

/**
 * Envoie (max 1×/jour/fichier) notif + mail Resend au propriétaire du
 * fichier si des contacts ont une prochaine action échue.
 */
export async function sendProspectionRappelsForFichier(
  fichierId: string,
  opts?: { actorId?: string | null; now?: Date }
): Promise<ProspectionRappelResult> {
  const now = opts?.now ?? new Date();
  const actorId = opts?.actorId ?? null;

  const fichier = await prisma.fichierProspection.findUnique({
    where: { id: fichierId },
    include: {
      user: {
        select: {
          id: true,
          prenom: true,
          nom: true,
          email: true,
        },
      },
      contacts: {
        where: {
          prochainDate: { lte: now },
          prochainStatut: { in: ["A_FAIRE", "EN_ATTENTE"] },
          statut: { notIn: ["GAGNE", "PERDU"] },
        },
        orderBy: { prochainDate: "asc" },
        select: {
          id: true,
          nomOpportunite: true,
          prochainDate: true,
          prochainStatut: true,
        },
      },
    },
  });

  if (!fichier) {
    return {
      fichierId,
      dueCount: 0,
      sent: false,
      skippedReason: "none_due",
    };
  }

  const dueCount = fichier.contacts.length;
  if (dueCount === 0) {
    return {
      fichierId,
      dueCount: 0,
      sent: false,
      skippedReason: "none_due",
    };
  }

  const lien = `/prospection/${fichier.id}`;
  const existingNotif = await prisma.notification.findFirst({
    where: {
      userId: fichier.user.id,
      titre: RAPPEL_TITRE,
      lien,
      createdAt: { gte: dayStart(now) },
    },
    select: { id: true },
  });

  if (existingNotif) {
    return {
      fichierId,
      dueCount,
      sent: false,
      skippedReason: "already_sent_today",
    };
  }

  await prisma.notification.create({
    data: {
      userId: fichier.user.id,
      type: "GENERAL",
      titre: RAPPEL_TITRE,
      message: `${dueCount} rappel(s) à traiter dans ${fichier.titre}`,
      lien,
      actorId,
    },
  });

  const resendKey = process.env.RESEND_API_KEY;
  const fromEmail = process.env.RESEND_FROM_EMAIL?.trim();
  if (!resendKey || !fromEmail) {
    return {
      fichierId,
      dueCount,
      sent: false,
      skippedReason: "no_email_config",
    };
  }
  if (!fichier.user.email) {
    return {
      fichierId,
      dueCount,
      sent: false,
      skippedReason: "no_owner_email",
    };
  }

  const resend = new Resend(resendKey);
  const url = `${baseUrl()}${lien}`;
  const preview = fichier.contacts
    .slice(0, 8)
    .map((c) => {
      const d = c.prochainDate
        ? new Date(c.prochainDate).toLocaleDateString("fr-FR")
        : "Sans date";
      return `<li><strong>${c.nomOpportunite}</strong> — ${c.prochainStatut || "A_FAIRE"} (${d})</li>`;
    })
    .join("");

  const tmName =
    fichier.user.prenom && fichier.user.nom
      ? `${fichier.user.prenom} ${fichier.user.nom}`.trim()
      : "Talent Manager";

  await resend.emails.send({
    from: fromEmail.includes("<") ? fromEmail : `Glow Up Agence <${fromEmail}>`,
    to: fichier.user.email,
    subject: `⏰ ${dueCount} rappel(s) prospection à traiter`,
    html: `
      <div style="font-family:Arial,Helvetica,sans-serif;line-height:1.5;color:#1f2937">
        <h2 style="margin:0 0 12px">Rappels de prospection</h2>
        <p>Bonjour ${tmName},</p>
        <p>Tu as <strong>${dueCount} rappel(s)</strong> à traiter dans <strong>${fichier.titre}</strong>.</p>
        <ul>${preview}</ul>
        <p style="margin-top:16px">
          <a href="${url}" style="display:inline-block;background:#1A1110;color:#fff;padding:10px 14px;border-radius:8px;text-decoration:none">
            Ouvrir la prospection
          </a>
        </p>
      </div>
    `,
  });

  return { fichierId, dueCount, sent: true };
}

/**
 * Cron : tous les fichiers avec au moins une action échue → 1 mail/notif
 * max par fichier et par jour (anti-spam).
 */
export async function runProspectionRappelsCron(opts?: {
  now?: Date;
}): Promise<{
  fichiersWithDue: number;
  emailed: number;
  results: ProspectionRappelResult[];
}> {
  const now = opts?.now ?? new Date();

  const dueContacts = await prisma.prospectionContact.findMany({
    where: {
      prochainDate: { lte: now },
      prochainStatut: { in: ["A_FAIRE", "EN_ATTENTE"] },
      statut: { notIn: ["GAGNE", "PERDU"] },
    },
    select: { fichierId: true },
    distinct: ["fichierId"],
  });

  const results: ProspectionRappelResult[] = [];
  let emailed = 0;

  for (const { fichierId } of dueContacts) {
    try {
      const result = await sendProspectionRappelsForFichier(fichierId, { now });
      results.push(result);
      if (result.sent) emailed += 1;
    } catch (error) {
      console.error(
        `[prospection-rappels] échec fichier ${fichierId}:`,
        error
      );
      results.push({
        fichierId,
        dueCount: 0,
        sent: false,
        skippedReason: "none_due",
      });
    }
  }

  return {
    fichiersWithDue: dueContacts.length,
    emailed,
    results,
  };
}
