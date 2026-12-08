import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { logDelegationActivite } from "@/lib/delegations";
import { getTalentIdsAccessibles, isTmPortfolioRole } from "@/lib/delegations";
import { findOrCreateMarque, ensureMarqueContact, parseSenderName } from "@/lib/marque-resolver";
import { assertNomMarqueGateCleared } from "@/lib/nom-campagne-gate";

// GET - Liste des négociations (filtrée par rôle)
export async function GET(request: NextRequest) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json({ message: "Non autorisé" }, { status: 401 });
    }

    const gate = await assertNomMarqueGateCleared({
      id: session.user.id as string,
      role: session.user.role,
    });
    if (!gate.ok) {
      return NextResponse.json(
        {
          message: "Noms de marque à compléter",
          pendingNomMarque: gate.count,
          redirectTo: "/collaborations/rattrapage-marques",
        },
        { status: 403 }
      );
    }

    const { searchParams } = new URL(request.url);
    const statut = searchParams.get("statut");
    const tmId = searchParams.get("tmId");

    // Construire le where selon le rôle
    const where: any = {};

    // TM / Assistante TM : négos des talents accessibles
    // (portefeuille propre + relais actifs), indépendamment du tmId.
    if (isTmPortfolioRole(session.user.role)) {
      const talentIds = await getTalentIdsAccessibles(session.user.id as string);
      // Si aucun talent accessible, on force un IN vide pour ne rien retourner.
      where.talentId = { in: talentIds.length > 0 ? talentIds : ["__none__"] };
    }
    // Head Of et Admin voient tout (possibilité de filtrer par TM).
    // Même sémantique que les collaborations : le filtre TM porte sur le
    // portefeuille du TM (ses talents + ceux qu'il a en relai actif).
    else if (tmId) {
      where.talent = {
        OR: [
          { managerId: tmId },
          { delegations: { some: { tmRelaiId: tmId, actif: true } } },
        ],
      };
    }

    if (statut) {
      // Compat historique:
      // - Les nouvelles négociations converties sont archivées en ANNULEE
      // - Certaines anciennes négociations converties sont restées en VALIDEE avec collaborationId
      // Le filtre "Archivé" doit afficher les deux.
      if (statut === "ANNULEE") {
        where.OR = [
          { statut: "ANNULEE" },
          { statut: "VALIDEE", collaborationId: { not: null } },
        ];
      } else {
        where.statut = statut;
      }
    }

    const negociations = await prisma.negociation.findMany({
      where,
      include: {
        tm: {
          select: { id: true, prenom: true, nom: true },
        },
        talent: {
          select: {
            id: true,
            prenom: true,
            nom: true,
            photo: true,
            managerId: true,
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
        livrables: true,
        validateur: {
          select: { id: true, prenom: true, nom: true },
        },
        _count: {
          select: { commentaires: true },
        },
      },
      orderBy: { createdAt: "desc" },
    });

    return NextResponse.json(negociations);
  } catch (error) {
    console.error("Erreur GET négociations:", error);
    return NextResponse.json({ message: "Erreur" }, { status: 500 });
  }
}

// POST - Créer une négociation
export async function POST(request: NextRequest) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json({ message: "Non autorisé" }, { status: 401 });
    }

    const data = await request.json();
    const isTM = isTmPortfolioRole(session.user.role);

    if (!data.talentId) {
      return NextResponse.json({ message: "Talent obligatoire" }, { status: 400 });
    }
    // Marque : soit marqueId (existant), soit nomMarqueSaisi (texte libre → fiche marque créée à la validation)
    const hasMarque = data.marqueId || (data.nomMarqueSaisi && String(data.nomMarqueSaisi).trim());
    if (!hasMarque) {
      return NextResponse.json({ message: "Nom de la marque obligatoire" }, { status: 400 });
    }
    // Email du contact client obligatoire
    const emailContact = data.emailContact ? String(data.emailContact).trim() : "";
    if (!emailContact || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailContact)) {
      return NextResponse.json({ message: "Email du contact client obligatoire" }, { status: 400 });
    }
    // Prénom/nom du contact obligatoire : la fiche contact et le cycle outreach
    // en ont besoin (personnalisation des mails).
    const contactMarque = data.contactMarque ? String(data.contactMarque).trim() : "";
    if (!contactMarque) {
      return NextResponse.json(
        { message: "Prénom et nom du contact client obligatoires" },
        { status: 400 }
      );
    }
    // Qualification du contact obligatoire : agence ou marque en direct + langue.
    // Route le contact vers le bon pipeline outreach à la clôture du deal
    // (jamais d'agence dans Outreach Clients).
    const contactKind = String(data.contactKind || "").trim().toUpperCase();
    if (contactKind !== "MARQUE" && contactKind !== "AGENCE") {
      return NextResponse.json(
        { message: "Précisez si le contact est la marque en direct ou une agence" },
        { status: 400 }
      );
    }
    const contactAgence =
      contactKind === "AGENCE" ? String(data.contactAgence || "").trim() : "";
    if (contactKind === "AGENCE" && !contactAgence) {
      return NextResponse.json(
        { message: "Nom de l'agence obligatoire quand le contact est une agence" },
        { status: 400 }
      );
    }
    const nomMarqueSaisi = data.nomMarqueSaisi ? String(data.nomMarqueSaisi).trim() : null;
    const normalizeLabel = (s: string) =>
      s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
    if (contactKind === "AGENCE") {
      let brandLabel = nomMarqueSaisi;
      if (!brandLabel && data.marqueId) {
        const existingMarque = await prisma.marque.findUnique({
          where: { id: data.marqueId },
          select: { nom: true },
        });
        brandLabel = existingMarque?.nom?.trim() || null;
      }
      if (!brandLabel) {
        return NextResponse.json(
          {
            message:
              "Nom de la marque obligatoire (c'est ce que le talent voit). Si le contact est une agence, saisissez le nom de la marque.",
          },
          { status: 400 }
        );
      }
      if (normalizeLabel(brandLabel) === normalizeLabel(contactAgence)) {
        return NextResponse.json(
          {
            message:
              "Le nom de la marque doit être différent du nom de l'agence. Le talent voit le nom de la marque, pas celui de l'agence.",
          },
          { status: 400 }
        );
      }
    }
    const contactLanguage =
      String(data.contactLanguage || "").trim().toLowerCase() === "en" ? "en" : "fr";

    // Générer la référence NEG-2026-0001
    const year = new Date().getFullYear();
    const compteur = await prisma.compteur.upsert({
      where: { type_annee: { type: "NEG", annee: year } },
      update: { dernierNumero: { increment: 1 } },
      create: { type: "NEG", annee: year, dernierNumero: 1 },
    });
    const reference = `NEG-${year}-${String(compteur.dernierNumero).padStart(4, "0")}`;

    let marqueId: string | null = data.marqueId || null;
    if (!marqueId && nomMarqueSaisi) {
      // Le résolveur matche par slug/alias : "Nike", "NIKE", "Nike France"
      // pointent vers la même fiche, création uniquement si vraiment inconnue.
      const resolved = await findOrCreateMarque({
        name: nomMarqueSaisi,
        source: "NEGOCIATION",
      });
      marqueId = resolved.marqueId;
    }
    // Enrichir la fiche marque avec le contact (dédup par email : si déjà
    // présent on n'ajoute rien) — aussi quand la marque existait déjà.
    if (marqueId) {
      const parsedContact = parseSenderName(contactMarque);
      await ensureMarqueContact({
        marqueId,
        email: emailContact,
        prenom: parsedContact.prenom,
        nom: parsedContact.nom || contactMarque,
      });
    }
    // TM ne gère que les entrants → forcer INBOUND côté serveur
    const source: "INBOUND" | "OUTBOUND" =
      isTM ? "INBOUND" : data.source === "OUTBOUND" ? "OUTBOUND" : "INBOUND";

    // Créer la négociation (marqueId optionnel si nomMarqueSaisi fourni)
    const negociation = await prisma.negociation.create({
      data: {
        reference,
        tmId: session.user.id, // Le TM connecté
        talentId: data.talentId,
        marqueId,
        nomMarqueSaisi: nomMarqueSaisi || null,
        contactMarque,
        emailContact,
        contactKind,
        contactAgence: contactAgence || null,
        contactLanguage,
        source,
        brief: data.brief || null,
        budgetMarque: data.budgetMarque ? parseFloat(data.budgetMarque) : null,
        budgetSouhaite: data.budgetSouhaite ? parseFloat(data.budgetSouhaite) : null,
        dateDeadline: data.dateDeadline ? new Date(data.dateDeadline) : null,
        statut: "BROUILLON", // Créer en brouillon, le TM devra soumettre
        livrables: {
          create: (data.livrables || []).map((l: any) => ({
            typeContenu: l.typeContenu,
            quantite: l.quantite || 1,
            prixDemande: l.prixDemande ? parseFloat(l.prixDemande) : null,
            prixSouhaite: l.prixSouhaite ? parseFloat(l.prixSouhaite) : null,
            description: l.description || null,
          })),
        },
      },
      include: {
        tm: { select: { prenom: true, nom: true } },
        talent: { select: { prenom: true, nom: true } },
        marque: { select: { id: true, nom: true } },
        livrables: true,
      },
    });

    // Log d'activité de délégation (création négo)
    logDelegationActivite({
      talentId: negociation.talentId,
      auteurId: session.user.id,
      type: "NEGO_CREEE",
      entiteType: "NEGO",
      entiteId: negociation.id,
      entiteRef: negociation.reference,
      detail: "Nouvelle négociation créée",
    }).catch(console.error);

    // L'email de notif part à la soumission (BROUILLON → EN_ATTENTE),
    // pas à la création en brouillon — voir /api/negociations/[id]/soumettre.

    return NextResponse.json(negociation, { status: 201 });
  } catch (error) {
    console.error("Erreur POST négociation:", error);
    return NextResponse.json({ message: "Erreur lors de la création" }, { status: 500 });
  }
}
