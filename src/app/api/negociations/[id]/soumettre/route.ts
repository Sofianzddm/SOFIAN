import React from "react";
import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getResponsableTmId } from "@/lib/delegations";
import { Resend } from "resend";
import { render } from "@react-email/render";
import { NewNegociationEmail } from "@/lib/emails/NewNegociationEmail";

/** Destinataire toujours notifié dès qu'une négo est soumise. */
const NEGO_ALERT_EMAIL = "s.zeddam@glowupagence.fr";

// POST - Soumettre une négociation (BROUILLON → EN_ATTENTE)
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.id) {
      return NextResponse.json({ error: "Non authentifié" }, { status: 401 });
    }

    const { id } = await params;

    // Récupérer la négociation
    const nego = await prisma.negociation.findUnique({
      where: { id },
      include: {
        tm: {
          select: { id: true, prenom: true, nom: true },
        },
        talent: {
          select: { prenom: true, nom: true },
        },
        marque: {
          select: { nom: true },
        },
      },
    });

    if (!nego) {
      return NextResponse.json({ error: "Négociation non trouvée" }, { status: 404 });
    }

    // Soumission réservée au responsable courant du talent : la TM relai pendant
    // une délégation active, sinon la TM du talent.
    const responsableId = await getResponsableTmId(nego.talentId);
    if (
      nego.tmId !== session.user.id &&
      responsableId !== session.user.id &&
      session.user.role !== "ADMIN"
    ) {
      return NextResponse.json({ error: "Non autorisé" }, { status: 403 });
    }

    // Vérifier que la négociation est bien en brouillon
    if (nego.statut !== "BROUILLON") {
      return NextResponse.json(
        { error: `Impossible de soumettre une négociation au statut ${nego.statut}` },
        { status: 400 }
      );
    }

    // Valider que la négociation est complète
    const livrables = await prisma.negoLivrable.count({
      where: { negociationId: id },
    });

    if (livrables === 0) {
      return NextResponse.json(
        { error: "Ajoutez au moins un livrable avant de soumettre" },
        { status: 400 }
      );
    }

    // L'email du contact client est obligatoire avant soumission
    const emailContact = nego.emailContact?.trim() || "";
    if (!emailContact || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailContact)) {
      return NextResponse.json(
        { error: "Renseignez l'email du contact client avant de soumettre" },
        { status: 400 }
      );
    }

    // Mettre à jour la négociation
    await prisma.$transaction(async (tx) => {
      // Passer EN_ATTENTE
      await tx.negociation.update({
        where: { id },
        data: {
          statut: "EN_ATTENTE",
          dateSubmitted: new Date(),
          modifiedSinceReview: false,
        },
      });

      // Notifier tous les HEAD_OF, Head of Influence et ADMIN
      const validateurs = await tx.user.findMany({
        where: {
          role: { in: ["HEAD_OF", "HEAD_OF_INFLUENCE", "ADMIN"] },
          actif: true,
        },
      });

      for (const validateur of validateurs) {
        await tx.notification.create({
          data: {
            userId: validateur.id,
            type: "GENERAL",
            titre: "Nouvelle négociation à valider",
            message: `${nego.tm.prenom} ${nego.tm.nom} a soumis la négociation ${nego.reference} pour validation`,
            lien: `/negociations/${id}`,
          },
        });
      }
    });

    // Email immédiat dès soumission (négociation « rentrée »)
    try {
      const resendKey = process.env.RESEND_API_KEY?.trim();
      const fromEmail = process.env.RESEND_FROM_EMAIL?.trim();
      if (resendKey && fromEmail) {
        const heads = await prisma.user.findMany({
          where: {
            actif: true,
            role: "HEAD_OF_INFLUENCE",
          },
          select: {
            email: true,
            prenom: true,
          },
        });

        const recipients = new Map<string, string>();
        recipients.set(NEGO_ALERT_EMAIL.toLowerCase(), "Sofian");
        for (const head of heads) {
          const email = head.email?.trim();
          if (!email) continue;
          const key = email.toLowerCase();
          if (!recipients.has(key)) {
            recipients.set(key, head.prenom?.trim() || "Head of Influence");
          }
        }

        const tmName = `${nego.tm.prenom} ${nego.tm.nom}`.trim();
        const talentName = nego.talent
          ? `${nego.talent.prenom} ${nego.talent.nom}`.trim()
          : "—";
        const marqueName = nego.marque?.nom || nego.nomMarqueSaisi || "—";
        const brief =
          (nego.brief && String(nego.brief).trim().slice(0, 280)) ||
          "Aucun brief renseigné.";

        const rawBase = (
          process.env.NEXT_PUBLIC_BASE_URL || "https://app.glowupagence.fr"
        ).trim();
        const url = `${rawBase.replace(/\/$/, "")}/negociations/${id}`;
        const subject = `[NÉGO] Nouvelle négociation ${marqueName}`;
        const resend = new Resend(resendKey);
        const from = fromEmail.includes("<")
          ? fromEmail
          : `Glow Up Agence <${fromEmail}>`;

        for (const [email, headName] of recipients) {
          try {
            const html = await render(
              React.createElement(NewNegociationEmail, {
                headName,
                reference: nego.reference,
                talentName,
                marqueName,
                tmName,
                source: nego.source,
                brief,
                url,
                variant: "created",
              })
            );
            await resend.emails.send({
              from,
              to: email,
              subject,
              html,
            });
          } catch (err) {
            console.error("Erreur envoi email négo soumise:", email, err);
          }
        }
      } else {
        console.warn(
          "[negociations/soumettre] RESEND_API_KEY ou RESEND_FROM_EMAIL manquant — email non envoyé"
        );
      }
    } catch (err) {
      console.error("Erreur notifications email soumission négo:", err);
    }

    return NextResponse.json({
      success: true,
      message: "Négociation soumise pour validation",
    });
  } catch (error) {
    console.error("Erreur POST soumettre:", error);
    return NextResponse.json(
      { error: "Erreur lors de la soumission" },
      { status: 500 }
    );
  }
}
