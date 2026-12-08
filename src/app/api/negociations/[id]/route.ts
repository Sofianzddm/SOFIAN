import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import {
  getResponsableTmId,
  getTalentIdsAccessibles,
  logDelegationActivite,
} from "@/lib/delegations";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";

// GET - Détail d'une négociation
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.id) {
      return NextResponse.json({ message: "Non autorisé" }, { status: 401 });
    }

    const { id } = await params;
    const negociation = await prisma.negociation.findUnique({
      where: { id: id },
      include: {
        tm: {
          select: { id: true, prenom: true, nom: true, email: true },
        },
        talent: {
          include: {
            tarifs: true,
            manager: { select: { prenom: true, nom: true } },
            delegations: {
              where: { actif: true },
              select: { actif: true },
            },
          },
        },
        marque: {
          select: { id: true, nom: true, secteur: true },
        },
        livrables: {
          orderBy: { createdAt: "asc" },
        },
        validateur: {
          select: { id: true, prenom: true, nom: true },
        },
        commentaires: {
          include: {
            user: {
              select: { id: true, prenom: true, nom: true, role: true },
            },
          },
          orderBy: { createdAt: "asc" },
        },
        collaboration: {
          select: { id: true, reference: true },
        },
      },
    });

    if (!negociation) {
      return NextResponse.json({ message: "Non trouvée" }, { status: 404 });
    }

    const role = (session.user as { role?: string }).role ?? "";
    const talentIds = await getTalentIdsAccessibles(session.user.id as string);
    const hasAccess =
      negociation.tmId === session.user.id ||
      talentIds.includes(negociation.talentId) ||
      ["ADMIN", "HEAD_OF", "HEAD_OF_INFLUENCE"].includes(role);

    if (!hasAccess) {
      return NextResponse.json({ message: "Accès refusé" }, { status: 403 });
    }

    return NextResponse.json(negociation);
  } catch (error) {
    console.error("Erreur GET négociation:", error);
    return NextResponse.json({ message: "Erreur" }, { status: 500 });
  }
}

// PUT - Mettre à jour une négociation
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.id) {
      return NextResponse.json({ error: "Non authentifié" }, { status: 401 });
    }

    const { id } = await params;
    const data = await request.json();
    const isTM =
      session.user.role === "TM" || session.user.role === "ASSISTANTE_TM";

    // Email du contact client obligatoire
    const emailContact = data.emailContact ? String(data.emailContact).trim() : "";
    if (!emailContact || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailContact)) {
      return NextResponse.json({ error: "Email du contact client obligatoire" }, { status: 400 });
    }

    // Prénom/nom du contact : obligatoire quand le champ est envoyé (formulaire
    // d'édition) ; les PUT techniques qui ne le renvoient pas conservent l'existant.
    let contactMarque: string | undefined;
    if (data.contactMarque !== undefined) {
      contactMarque = String(data.contactMarque || "").trim();
      if (!contactMarque) {
        return NextResponse.json(
          { error: "Prénom et nom du contact client obligatoires" },
          { status: 400 }
        );
      }
    }

    // Qualification du contact (agence vs marque en direct + langue) : validée
    // strictement quand elle est envoyée (formulaire d'édition) ; les PUT
    // techniques qui ne renvoient pas ces champs (ex. contre-proposition)
    // conservent les valeurs existantes.
    let contactKind: string | undefined;
    let contactAgence: string | null | undefined;
    if (data.contactKind !== undefined) {
      contactKind = String(data.contactKind || "").trim().toUpperCase();
      if (contactKind !== "MARQUE" && contactKind !== "AGENCE") {
        return NextResponse.json(
          { error: "Précisez si le contact est la marque en direct ou une agence" },
          { status: 400 }
        );
      }
      contactAgence =
        contactKind === "AGENCE" ? String(data.contactAgence || "").trim() : null;
      if (contactKind === "AGENCE" && !contactAgence) {
        return NextResponse.json(
          { error: "Nom de l'agence obligatoire quand le contact est une agence" },
          { status: 400 }
        );
      }
      if (contactKind === "AGENCE") {
        const nomMarqueCheck = data.nomMarqueSaisi
          ? String(data.nomMarqueSaisi).trim()
          : "";
        const normalizeLabel = (s: string) =>
          s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
        if (!nomMarqueCheck) {
          return NextResponse.json(
            {
              error:
                "Nom de la marque obligatoire (c'est ce que le talent voit). Si le contact est une agence, saisissez le nom de la marque.",
            },
            { status: 400 }
          );
        }
        if (normalizeLabel(nomMarqueCheck) === normalizeLabel(contactAgence || "")) {
          return NextResponse.json(
            {
              error:
                "Le nom de la marque doit être différent du nom de l'agence. Le talent voit le nom de la marque, pas celui de l'agence.",
            },
            { status: 400 }
          );
        }
      }
    }
    const contactLanguage: string | undefined =
      data.contactLanguage !== undefined
        ? String(data.contactLanguage || "").trim().toLowerCase() === "en"
          ? "en"
          : "fr"
        : undefined;

    // Récupérer la négociation actuelle
    const negoActuelle = await prisma.negociation.findUnique({
      where: { id },
      include: {
        tm: {
          select: { id: true, prenom: true, nom: true },
        },
      },
    });

    if (!negoActuelle) {
      return NextResponse.json({ error: "Négociation non trouvée" }, { status: 404 });
    }

    // Édition réservée au responsable courant du talent : la TM relai pendant une
    // délégation active, sinon la TM du talent.
    const responsableId = await getResponsableTmId(negoActuelle.talentId);
    const canEdit =
      session.user.id === negoActuelle.tmId ||
      session.user.id === responsableId ||
      ["ADMIN", "HEAD_OF", "HEAD_OF_INFLUENCE"].includes(session.user.role || "");

    if (!canEdit) {
      return NextResponse.json({ error: "Non autorisé" }, { status: 403 });
    }

    // 🔄 Si la négo est REFUSEE, on la remet en BROUILLON
    const ancienStatut = negoActuelle.statut;
    const newStatut = ancienStatut === "REFUSEE" ? "BROUILLON" : ancienStatut;
    const resetRefus = negoActuelle.statut === "REFUSEE";

    // Déterminer si on doit notifier (modification après soumission)
    const shouldNotify = ["EN_ATTENTE", "EN_DISCUSSION"].includes(negoActuelle.statut);

    // Transaction pour garantir l'intégrité
    const negociation = await prisma.$transaction(async (tx) => {
      // 1. Supprimer les anciens livrables
      await tx.negoLivrable.deleteMany({
        where: { negociationId: id },
      });

      // 2. Mettre à jour la négociation
      const nomMarqueSaisi = data.nomMarqueSaisi ? String(data.nomMarqueSaisi).trim() : null;
      const updated = await tx.negociation.update({
        where: { id },
        data: {
          talentId: data.talentId,
          marqueId: data.marqueId || null,
          nomMarqueSaisi: nomMarqueSaisi ?? undefined,
          contactMarque,
          emailContact,
          contactKind,
          contactAgence,
          contactLanguage,
          // TM ne gère que les entrants → forcer INBOUND côté serveur
          source: isTM ? "INBOUND" : data.source || negoActuelle.source,
          brief: data.brief || null,
          budgetMarque: data.budgetMarque ? parseFloat(data.budgetMarque) : null,
          budgetSouhaite: data.budgetSouhaite ? parseFloat(data.budgetSouhaite) : null,
          budgetFinal: data.budgetFinal ? parseFloat(data.budgetFinal) : null,
          dateDeadline: data.dateDeadline ? new Date(data.dateDeadline) : null,
          modifiedSinceReview: shouldNotify,
          lastModifiedAt: new Date(),
          // 🔄 Réinitialiser le statut et la raison de refus si nécessaire
          statut: newStatut,
          raisonRefus: resetRefus ? null : undefined,
          livrables: {
            create: (data.livrables || []).map((l: any) => ({
              typeContenu: l.typeContenu,
              quantite: l.quantite || 1,
              prixDemande: l.prixDemande ? parseFloat(l.prixDemande) : null,
              prixSouhaite: l.prixSouhaite ? parseFloat(l.prixSouhaite) : null,
              prixFinal: l.prixFinal ? parseFloat(l.prixFinal) : null,
              description: l.description || null,
            })),
          },
        },
        include: {
          livrables: true,
        },
      });

      // 2b. Si une collaboration est déjà liée (contre-proposition ou ajout de livrables), recalculer montantBrut + sync livrables collab
      if (negoActuelle.collaborationId) {
        const livrablesApres = updated.livrables;
        const newMontantBrut = livrablesApres.reduce(
          (sum, l) =>
            sum +
            Number(l.prixFinal ?? l.prixSouhaite ?? l.prixDemande ?? 0) * Number(l.quantite ?? 1),
          0
        );
        const collab = await tx.collaboration.findUnique({
          where: { id: negoActuelle.collaborationId },
          select: { commissionPercent: true },
        });
        if (collab) {
          const commissionPercent = Number(collab.commissionPercent ?? 0);
          const commissionEuros = (Number(newMontantBrut) * commissionPercent) / 100;
          const montantNet = Number(newMontantBrut) - commissionEuros;
          await tx.collaboration.update({
            where: { id: negoActuelle.collaborationId },
            data: {
              montantBrut: newMontantBrut,
              commissionEuros,
              montantNet,
            },
          });
          // Synchroniser les livrables de la collaboration avec ceux de la négo (même liste, mêmes prix)
          await tx.collabLivrable.deleteMany({
            where: { collaborationId: negoActuelle.collaborationId },
          });
          if (livrablesApres.length > 0) {
            await tx.collabLivrable.createMany({
              data: livrablesApres.map((l) => ({
                collaborationId: negoActuelle.collaborationId!,
                typeContenu: l.typeContenu,
                quantite: l.quantite ?? 1,
                prixUnitaire: Number(l.prixFinal ?? l.prixSouhaite ?? l.prixDemande ?? 0),
                description: l.description ?? null,
              })),
            });
          }
        }
      }

      // 3. Créer notification et commentaire si nécessaire
      if (resetRefus) {
        // 🔄 Si la négo était refusée, ajouter un commentaire de réouverture
        await tx.negoCommentaire.create({
          data: {
            negociationId: id,
            userId: session.user.id,
            contenu: `🔄 Négociation rouverte et remise en brouillon pour modification`,
          },
        });
        console.log(`🔄 Négociation ${negoActuelle.reference} rouverte après refus`);
      }

      if (shouldNotify) {
        // Trouver tous les HEAD_OF, Head of Influence et ADMIN
        const validateurs = await tx.user.findMany({
          where: {
            role: { in: ["HEAD_OF", "HEAD_OF_INFLUENCE", "ADMIN"] },
            actif: true,
          },
        });

        // Créer une notification pour chaque validateur
        for (const validateur of validateurs) {
          await tx.notification.create({
            data: {
              userId: validateur.id,
              type: "GENERAL",
              titre: "Négociation modifiée",
              message: `${negoActuelle.tm.prenom} ${negoActuelle.tm.nom} a modifié la négociation ${negoActuelle.reference}`,
              lien: `/negociations/${id}`,
            },
          });
        }

        // Ajouter un commentaire automatique pour tracer la modification
        await tx.negoCommentaire.create({
          data: {
            negociationId: id,
            userId: session.user.id,
            contenu: `📝 Négociation mise à jour`,
          },
        });
      }

      return updated;
    });

    // Log d'activité de délégation (statut négo)
    try {
      if (negociation.talentId && ancienStatut !== negociation.statut) {
        await logDelegationActivite({
          talentId: negociation.talentId,
          auteurId: session.user.id,
          type: "STATUT_NEGO",
          entiteType: "NEGO",
          entiteId: negociation.id,
          entiteRef: negociation.reference,
          detail: `Statut : ${ancienStatut} → ${negociation.statut}`,
          ancienneValeur: ancienStatut,
          nouvelleValeur: negociation.statut,
        });
      }
    } catch (e) {
      console.error("Erreur logDelegationActivite STATUT_NEGO:", e);
    }

    return NextResponse.json(negociation);
  } catch (error) {
    console.error("Erreur PUT négociation:", error);
    return NextResponse.json({ error: "Erreur lors de la mise à jour" }, { status: 500 });
  }
}

// DELETE - Supprimer une négociation
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    // Vérifier qu'elle n'est pas déjà convertie
    const nego = await prisma.negociation.findUnique({
      where: { id: id },
      select: { collaborationId: true },
    });

    if (nego?.collaborationId) {
      return NextResponse.json(
        { message: "Impossible de supprimer, déjà convertie en collaboration" },
        { status: 400 }
      );
    }

    await prisma.negociation.delete({
      where: { id: id },
    });

    return NextResponse.json({ message: "Supprimée" });
  } catch (error) {
    console.error("Erreur DELETE négociation:", error);
    return NextResponse.json({ message: "Erreur" }, { status: 500 });
  }
}
