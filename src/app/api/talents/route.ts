import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { getAppSession } from "@/lib/getAppSession";
import { belgianPaysPrismaFilter } from "@/lib/pays";
import { canViewArchivedTalents } from "@/lib/talent-archive-access";

// GET - Liste des talents (filtrée par rôle)
export async function GET(request: NextRequest) {
  try {
    // Utiliser la session "effective" (prend en compte l'impersonation admin)
    const session = await getAppSession(request);
    if (!session?.user) {
      return NextResponse.json({ message: "Non autorisé" }, { status: 401 });
    }

    const user = session.user as { id: string; role: string; email?: string | null };
    // Privilège Sofian/Maud : email réel si impersonation
    const privilegeEmail = session.realUser?.email ?? user.email;

    // Si ?presskit=true → retourner tous les talents pour le sélecteur du dashboard
    const { searchParams } = new URL(request.url);
    const isPresskit = searchParams.get('presskit') === 'true';
    // Marché ciblé (outreach) : sur BENELUX, ne proposer que les créateurs belges
    // (même convention que le talent book /talentbook/be).
    const market = searchParams.get('market')?.toUpperCase();
    // Sofian / Maud : liste dédiée des talents archivés
    const archivedOnlyRequested = searchParams.get("archivedOnly") === "true";
    const canListArchivedOnly = canViewArchivedTalents(privilegeEmail);
    if (archivedOnlyRequested && !canListArchivedOnly) {
      return NextResponse.json(
        { message: "Accès réservé aux administrateurs autorisés" },
        { status: 403 }
      );
    }
    const archivedOnly = archivedOnlyRequested && canListArchivedOnly;
    // HoS / Head / Admin : créer une collab sur un ancien talent sans le désarchiver
    const includeArchivedRequested = searchParams.get("includeArchived") === "true";
    const canIncludeArchived = [
      "ADMIN",
      "HEAD_OF",
      "HEAD_OF_INFLUENCE",
      "HEAD_OF_SALES",
    ].includes(user.role);
    const includeArchived = includeArchivedRequested && canIncludeArchived && !archivedOnly;

    let whereClause: any = archivedOnly
      ? { isArchived: true }
      : includeArchived
        ? {}
        : { isArchived: false };

    if (isPresskit && market === "BENELUX") {
      whereClause.pays = belgianPaysPrismaFilter;
    }
    
    if (user.role === "TM" && !isPresskit) {
      whereClause = {
        ...whereClause,
        OR: [
          { managerId: user.id },
          {
            delegations: {
              some: {
                tmRelaiId: user.id,
                actif: true,
              },
            },
          },
        ],
      };
    }

    const talents = await prisma.talent.findMany({
      where: whereClause,
      include: {
        manager: {
          select: {
            id: true,
            prenom: true,
            nom: true,
          },
        },
        stats: true, // Inclure TOUTES les stats pour le sélecteur
        tarifs: true, // Grille tarifaire pour "Notre prix" dans les livrables (négociations)
        _count: {
          select: {
            collaborations: true,
          },
        },
        delegations: {
          where: { actif: true },
          select: {
            actif: true,
            tmRelaiId: true,
            tmOrigine: {
              select: { prenom: true, nom: true },
            },
          },
        },
      },
      orderBy: isPresskit 
        ? [{ stats: { igFollowers: 'desc' } }] // Trier par followers pour le presskit
        : archivedOnly || includeArchived
          ? [{ prenom: "asc" }, { nom: "asc" }]
          : [{ createdAt: "desc" }],
    });

    // Si presskit, formater les données pour le sélecteur
    if (isPresskit) {
      const formatted = talents.map((t) => ({
        id: t.id,
        name: `${t.prenom} ${t.nom}`, // Construire le nom complet
        prenom: t.prenom,
        nom: t.nom,
        photo: t.photo,
        pays: t.pays ?? null,
        instagram: t.instagram,
        tiktok: t.tiktok,
        niches: t.niches || [],
        selectedClients: t.selectedClients || [],
        igFollowers: Number(t.stats?.igFollowers || 0),
        igEngagement: Number(t.stats?.igEngagement || 0),
        ttFollowers: Number(t.stats?.ttFollowers || 0),
        ttEngagement: Number(t.stats?.ttEngagement || 0),
      }));

      return NextResponse.json({ talents: formatted });
    }

    return NextResponse.json(talents);
  } catch (error) {
    console.error("Erreur GET talents:", error);
    return NextResponse.json(
      { message: "Erreur lors de la récupération des talents" },
      { status: 500 }
    );
  }
}

// POST - Créer un talent (ADMIN et HEAD_OF uniquement)
export async function POST(request: NextRequest) {
  try {
    const session = await getAppSession(request);
    if (!session?.user) {
      return NextResponse.json({ message: "Non autorisé" }, { status: 401 });
    }

    const user = session.user as { id: string; role: string };
    
    if (!["ADMIN", "HEAD_OF", "HEAD_OF_INFLUENCE", "ASSISTANTE_TM"].includes(user.role)) {
      return NextResponse.json(
        { message: "Vous n'avez pas les droits pour créer un talent" },
        { status: 403 }
      );
    }

    const data = await request.json();
    const isAdmin = user.role === "ADMIN";

    // Validation basique (seuls champs vraiment requis en base)
    if (!data.prenom || !data.nom || !data.email || !data.managerId) {
      return NextResponse.json(
        { message: "Champs obligatoires manquants (prénom, nom, email, manager)" },
        { status: 400 }
      );
    }

    // ADMIN : peut créer un talent incomplet (réseaux, stats, tarifs plus tard).
    // Les autres rôles conservent la validation complète.
    const hasInstagram = data.instagram && data.instagram.trim() !== "";
    const hasTiktok = data.tiktok && data.tiktok.trim() !== "";

    if (!isAdmin) {
      if (!hasInstagram && !hasTiktok) {
        return NextResponse.json(
          { message: "Le talent doit avoir au moins un compte Instagram ou TikTok" },
          { status: 400 }
        );
      }

      if (hasInstagram && (!data.igFollowers || !data.igEngagement)) {
        return NextResponse.json(
          { message: "Les statistiques Instagram (followers et engagement) sont obligatoires" },
          { status: 400 }
        );
      }

      if (hasTiktok && (!data.ttFollowers || !data.ttEngagement)) {
        return NextResponse.json(
          { message: "Les statistiques TikTok (followers et engagement) sont obligatoires" },
          { status: 400 }
        );
      }

      if (hasInstagram && (!data.tarifStory || !data.tarifPost || !data.tarifReel)) {
        return NextResponse.json(
          { message: "Les tarifs Story, Post et Reel sont obligatoires" },
          { status: 400 }
        );
      }

      if (hasTiktok && !data.tarifTiktokVideo) {
        return NextResponse.json(
          { message: "Le tarif Vidéo TikTok est obligatoire" },
          { status: 400 }
        );
      }
    }

    // Créer le talent avec stats et tarifs dans une transaction
    const talent = await prisma.$transaction(async (tx) => {
      // 1. Créer le talent
      const newTalent = await tx.talent.create({
        data: {
          prenom: data.prenom,
          nom: data.nom,
          email: data.email,
          telephone: data.telephone || null,
          telephoneSecondaire: data.telephoneSecondaire || null,
          dateNaissance: data.dateNaissance ? new Date(data.dateNaissance) : null,
          nationalite: data.nationalite || null,
          typePeau: data.typePeau || null,
          typeCheveux: data.typeCheveux || null,
          couleurCheveux: data.couleurCheveux || null,
          tendancePeau: Array.isArray(data.tendancePeau) ? data.tendancePeau : [],
          tendanceCheveux: Array.isArray(data.tendanceCheveux) ? data.tendanceCheveux : [],
          animaux: Array.isArray(data.animaux) ? data.animaux : [],
          nombreEnfants:
            data.nombreEnfants !== undefined &&
            data.nombreEnfants !== null &&
            data.nombreEnfants !== ""
              ? parseInt(String(data.nombreEnfants), 10)
              : null,
          agesEnfants: Array.isArray(data.agesEnfants) ? data.agesEnfants : [],
          enceinte: Boolean(data.enceinte),
          sports: Array.isArray(data.sports) ? data.sports : [],
          mobilite: Array.isArray(data.mobilite) ? data.mobilite : [],
          bio: data.bio || null,
          presentation: data.presentation || null,
          presentationEn: data.presentationEn || null,
          adresse: data.adresse || null,
          codePostal: data.codePostal || null,
          ville: data.ville || null,
          pays: data.pays || "France",
          photo: data.photo || null,
          instagram: data.instagram || null,
          tiktok: data.tiktok || null,
          youtube: data.youtube || null,
          niches: data.niches || [],
          selectedClients: data.selectedClients || [],
          commissionInbound: parseFloat(data.commissionInbound) || 20,
          commissionOutbound: parseFloat(data.commissionOutbound) || 30,
          siret: data.siret || null,
          iban: data.iban || null,
          bic: data.bic || null,
          titulaireCompte: data.titulaireCompte || null,
          nomBanque: data.nomBanque || null,
          formeJuridique: data.formeJuridique || null,
          raisonSociale: data.raisonSociale || null,
          numeroTVA: data.numeroTVA || null,
          contactUrgenceNom: data.contactUrgenceNom || null,
          contactUrgenceTel: data.contactUrgenceTel || null,
          contactUrgenceLien: data.contactUrgenceLien || null,
          notesInternes: data.notesInternes || null,
          managerId: data.managerId,

          stats: {
            create: {
              igFollowers: data.igFollowers ? parseInt(data.igFollowers) : null,
              igFollowersEvol: data.igFollowersEvol ? parseFloat(data.igFollowersEvol) : null,
              igEngagement: data.igEngagement ? parseFloat(data.igEngagement) : null,
              igEngagementEvol: data.igEngagementEvol ? parseFloat(data.igEngagementEvol) : null,
              igGenreFemme: data.igGenreFemme ? parseFloat(data.igGenreFemme) : null,
              igGenreHomme: data.igGenreHomme ? parseFloat(data.igGenreHomme) : null,
              igAge13_17: data.igAge13_17 ? parseFloat(data.igAge13_17) : null,
              igAge18_24: data.igAge18_24 ? parseFloat(data.igAge18_24) : null,
              igAge25_34: data.igAge25_34 ? parseFloat(data.igAge25_34) : null,
              igAge35_44: data.igAge35_44 ? parseFloat(data.igAge35_44) : null,
              igAge45Plus: data.igAge45Plus ? parseFloat(data.igAge45Plus) : null,
              igLocFrance: data.igLocFrance ? parseFloat(data.igLocFrance) : null,
              igLocBelgium: data.igLocBelgium ? parseFloat(data.igLocBelgium) : null,
              ttFollowers: data.ttFollowers ? parseInt(data.ttFollowers) : null,
              ttFollowersEvol: data.ttFollowersEvol ? parseFloat(data.ttFollowersEvol) : null,
              ttEngagement: data.ttEngagement ? parseFloat(data.ttEngagement) : null,
              ttEngagementEvol: data.ttEngagementEvol ? parseFloat(data.ttEngagementEvol) : null,
              ttGenreFemme: data.ttGenreFemme ? parseFloat(data.ttGenreFemme) : null,
              ttGenreHomme: data.ttGenreHomme ? parseFloat(data.ttGenreHomme) : null,
              ttAge13_17: data.ttAge13_17 ? parseFloat(data.ttAge13_17) : null,
              ttAge18_24: data.ttAge18_24 ? parseFloat(data.ttAge18_24) : null,
              ttAge25_34: data.ttAge25_34 ? parseFloat(data.ttAge25_34) : null,
              ttAge35_44: data.ttAge35_44 ? parseFloat(data.ttAge35_44) : null,
              ttAge45Plus: data.ttAge45Plus ? parseFloat(data.ttAge45Plus) : null,
              ttLocFrance: data.ttLocFrance ? parseFloat(data.ttLocFrance) : null,
              ttLocBelgium: data.ttLocBelgium ? parseFloat(data.ttLocBelgium) : null,
              ytAbonnes: data.ytAbonnes ? parseInt(data.ytAbonnes) : null,
              ytAbonnesEvol: data.ytAbonnesEvol ? parseFloat(data.ytAbonnesEvol) : null,
            },
          },

          tarifs: {
            create: {
              tarifStory: data.tarifStory ? parseFloat(data.tarifStory) : null,
              tarifStoryConcours: data.tarifStoryConcours ? parseFloat(data.tarifStoryConcours) : null,
              tarifPost: data.tarifPost ? parseFloat(data.tarifPost) : null,
              tarifPostConcours: data.tarifPostConcours ? parseFloat(data.tarifPostConcours) : null,
              tarifPostCommun: data.tarifPostCommun ? parseFloat(data.tarifPostCommun) : null,
              tarifPostCrosspost: data.tarifPostCrosspost ? parseFloat(data.tarifPostCrosspost) : null,
              tarifReel: data.tarifReel ? parseFloat(data.tarifReel) : null,
              tarifReelCrosspost: data.tarifReelCrosspost ? parseFloat(data.tarifReelCrosspost) : null,
              tarifReelConcours: data.tarifReelConcours ? parseFloat(data.tarifReelConcours) : null,
              tarifTiktokVideo: data.tarifTiktokVideo ? parseFloat(data.tarifTiktokVideo) : null,
              tarifTiktokConcours: data.tarifTiktokConcours ? parseFloat(data.tarifTiktokConcours) : null,
              tarifYoutubeVideo: data.tarifYoutubeVideo ? parseFloat(data.tarifYoutubeVideo) : null,
              tarifYoutubeShort: data.tarifYoutubeShort ? parseFloat(data.tarifYoutubeShort) : null,
              tarifSnapchatStory: data.tarifSnapchatStory ? parseFloat(data.tarifSnapchatStory) : null,
              tarifSnapchatSpotlight: data.tarifSnapchatSpotlight ? parseFloat(data.tarifSnapchatSpotlight) : null,
              tarifEvent: data.tarifEvent ? parseFloat(data.tarifEvent) : null,
              tarifShooting: data.tarifShooting ? parseFloat(data.tarifShooting) : null,
              tarifAmbassadeur: data.tarifAmbassadeur ? parseFloat(data.tarifAmbassadeur) : null,
            },
          },
        },
        include: {
          manager: {
            select: {
              prenom: true,
              nom: true,
            },
          },
        },
      });

      // 2. Récupérer toutes les HEAD_OF pour les notifier (sauf le créateur)
      const headsOf = await tx.user.findMany({
        where: {
          role: { in: ["HEAD_OF", "HEAD_OF_INFLUENCE", "HEAD_OF_SALES", "BUSINESS_DEVELOPER", "ADMIN"] },
          actif: true,
          id: { not: user.id }, // Exclure l'utilisateur qui crée le talent
        },
        select: { id: true, prenom: true, nom: true },
      });

      // 3. Créer les notifications pour chaque HEAD_OF (si il y en a d'autres)
      if (headsOf.length > 0) {
        const notifications = headsOf.map((head) =>
          tx.notification.create({
            data: {
              userId: head.id,
              type: "NOUVEAU_TALENT",
              titre: "🎉 Nouveau talent ajouté",
              message: `${newTalent.prenom} ${newTalent.nom} a été ajouté par ${newTalent.manager.prenom} ${newTalent.manager.nom}. Pensez à vérifier les tarifs !`,
              lien: `/talents/${newTalent.id}`,
              talentId: newTalent.id,
            },
          })
        );

        await Promise.all(notifications);
      }

      return newTalent;
    });

    return NextResponse.json(talent, { status: 201 });
  } catch (error) {
    console.error("Erreur POST talent:", error);
    return NextResponse.json(
      { message: "Erreur lors de la création du talent" },
      { status: 500 }
    );
  }
}