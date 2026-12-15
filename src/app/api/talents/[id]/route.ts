import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import prisma from "@/lib/prisma";
import {
  getTalentIdsAccessibles,
  logDelegationActivite,
  syncDelegationsApresChangementManager,
} from "@/lib/delegations";

// GET - Détail d'un talent
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
    }

    const { id } = await params;
    const talent = await prisma.talent.findUnique({
      where: { id },
      include: {
        stats: true,
        tarifs: true,
        manager: {
          select: {
            id: true,
            prenom: true,
            nom: true,
            email: true,
          },
        },
        delegations: {
          where: { actif: true },
          select: {
            tmRelaiId: true,
            actif: true,
            tmRelai: { select: { prenom: true, nom: true } },
          },
        },
        user: {
          select: {
            id: true,
            email: true,
            actif: true,
          },
        },
        collaborations: {
          include: {
            marque: {
              select: { id: true, nom: true },
            },
            livrables: true,
          },
          orderBy: { createdAt: "desc" },
        },
        negociations: {
          include: {
            marque: {
              select: { id: true, nom: true },
            },
          },
          orderBy: { createdAt: "desc" },
        },
        demandesGift: {
          include: {
            tm: {
              select: {
                id: true,
                prenom: true,
                nom: true,
              },
            },
            accountManager: {
              select: {
                id: true,
                prenom: true,
                nom: true,
              },
            },
          },
          orderBy: { createdAt: "desc" },
        },
      },
    });

    if (!talent) {
      return NextResponse.json({ error: "Talent non trouvé" }, { status: 404 });
    }

    return NextResponse.json(talent);
  } catch (error) {
    console.error("Erreur GET talent:", error);
    return NextResponse.json({ error: "Erreur serveur" }, { status: 500 });
  }
}

// PUT - Mettre à jour un talent
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
    }

    const userRole = session.user.role;
    const userId = (session.user as { id?: string }).id;
    
    // Vérifier les permissions
    if (!["ADMIN", "HEAD_OF", "HEAD_OF_INFLUENCE", "TM", "ASSISTANTE_TM"].includes(userRole)) {
      return NextResponse.json({ 
        error: "Permissions insuffisantes" 
      }, { status: 403 });
    }

    const { id } = await params;
    const data = await request.json();

    // Un TM ne peut modifier que ses talents (portefeuille + délégations actives).
    // ASSISTANTE_TM : tous les talents (comme HEAD_OF).
    if (userRole === "TM") {
      const existing = await prisma.talent.findUnique({
        where: { id },
        select: { managerId: true },
      });
      if (!existing) {
        return NextResponse.json({ error: "Talent non trouvé" }, { status: 404 });
      }
      if (!userId) {
        return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
      }
      const talentIds = await getTalentIdsAccessibles(userId);
      if (!talentIds.includes(id)) {
        return NextResponse.json(
          { error: "Vous ne pouvez modifier que vos propres talents ou ceux dont vous avez le relais" },
          { status: 403 }
        );
      }
    }

    // Séparer les champs Talent, Stats et Tarifs
    const talentData: any = {};
    const rawStatsData: any = {};
    const rawTarifsData: any = {};
    
    // ========== CHAMPS TALENT ==========
    if (data.prenom !== undefined) talentData.prenom = data.prenom;
    if (data.nom !== undefined) talentData.nom = data.nom;
    if (data.email !== undefined) talentData.email = data.email;
    if (data.telephone !== undefined) talentData.telephone = data.telephone || null;
    if (data.ville !== undefined) talentData.ville = data.ville || null;
    if (data.photo !== undefined) talentData.photo = data.photo || null;
    if (data.presentation !== undefined) talentData.presentation = data.presentation || null;
    if (data.presentationEn !== undefined) talentData.presentationEn = data.presentationEn || null;
    if (data.instagram !== undefined) talentData.instagram = data.instagram || null;
    if (data.tiktok !== undefined) talentData.tiktok = data.tiktok || null;
    if (data.youtube !== undefined) talentData.youtube = data.youtube || null;
    if (data.snapchat !== undefined) talentData.snapchat = data.snapchat || null;
    if (data.niches !== undefined) talentData.niches = data.niches;
    if (data.selectedClients !== undefined) talentData.selectedClients = data.selectedClients;
    if (data.bio !== undefined) talentData.bio = data.bio || null;
    if (data.adresse !== undefined) talentData.adresse = data.adresse || null;
    if (data.codePostal !== undefined) talentData.codePostal = data.codePostal || null;
    if (data.pays !== undefined) talentData.pays = data.pays || null;
    if (data.siret !== undefined) talentData.siret = data.siret || null;
    if (data.iban !== undefined) talentData.iban = data.iban || null;
    if (data.bic !== undefined) talentData.bic = data.bic || null;
    if (data.titulaireCompte !== undefined) talentData.titulaireCompte = data.titulaireCompte || null;
    if (data.nomBanque !== undefined) talentData.nomBanque = data.nomBanque || null;
    if (data.formeJuridique !== undefined) talentData.formeJuridique = data.formeJuridique || null;
    if (data.raisonSociale !== undefined) talentData.raisonSociale = data.raisonSociale || null;
    if (data.numeroTVA !== undefined) talentData.numeroTVA = data.numeroTVA || null;
    if (data.telephoneSecondaire !== undefined) talentData.telephoneSecondaire = data.telephoneSecondaire || null;
    if (data.nationalite !== undefined) talentData.nationalite = data.nationalite || null;
    if (data.typePeau !== undefined) talentData.typePeau = data.typePeau || null;
    if (data.typeCheveux !== undefined) talentData.typeCheveux = data.typeCheveux || null;
    if (data.couleurCheveux !== undefined) talentData.couleurCheveux = data.couleurCheveux || null;
    if (data.tendancePeau !== undefined) talentData.tendancePeau = Array.isArray(data.tendancePeau) ? data.tendancePeau : [];
    if (data.tendanceCheveux !== undefined) talentData.tendanceCheveux = Array.isArray(data.tendanceCheveux) ? data.tendanceCheveux : [];
    if (data.animaux !== undefined) talentData.animaux = Array.isArray(data.animaux) ? data.animaux : [];
    if (data.nombreEnfants !== undefined)
      talentData.nombreEnfants =
        data.nombreEnfants === null || data.nombreEnfants === ""
          ? null
          : parseInt(String(data.nombreEnfants), 10);
    if (data.agesEnfants !== undefined) talentData.agesEnfants = Array.isArray(data.agesEnfants) ? data.agesEnfants : [];
    if (data.enceinte !== undefined) talentData.enceinte = Boolean(data.enceinte);
    if (data.sports !== undefined) talentData.sports = Array.isArray(data.sports) ? data.sports : [];
    if (data.mobilite !== undefined) talentData.mobilite = Array.isArray(data.mobilite) ? data.mobilite : [];
    if (data.contactUrgenceNom !== undefined) talentData.contactUrgenceNom = data.contactUrgenceNom || null;
    if (data.contactUrgenceTel !== undefined) talentData.contactUrgenceTel = data.contactUrgenceTel || null;
    if (data.contactUrgenceLien !== undefined) talentData.contactUrgenceLien = data.contactUrgenceLien || null;
    if (data.notesInternes !== undefined) talentData.notesInternes = data.notesInternes || null;
    if (data.dateNaissance !== undefined) talentData.dateNaissance = data.dateNaissance ? new Date(data.dateNaissance) : null;
    if (data.dateArrivee !== undefined) talentData.dateArrivee = data.dateArrivee ? new Date(data.dateArrivee) : null;
    if (data.isArchived !== undefined) talentData.isArchived = !!data.isArchived;
    if (data.managerId !== undefined) talentData.manager = { connect: { id: data.managerId } };
    if (data.moyenneVuesStory !== undefined) {
      const v = data.moyenneVuesStory;
      talentData.moyenneVuesStory = (v === "" || v === null || v === undefined) ? null : parseInt(String(v), 10);
    }
    if (data.moyenneVuesSnap !== undefined) {
      const v = data.moyenneVuesSnap;
      talentData.moyenneVuesSnap = (v === "" || v === null || v === undefined) ? null : parseInt(String(v), 10);
    }

    // Commissions (nombres)
    if (data.commissionInbound !== undefined) {
      talentData.commissionInbound = data.commissionInbound ? parseFloat(data.commissionInbound) : 20;
    }
    if (data.commissionOutbound !== undefined) {
      talentData.commissionOutbound = data.commissionOutbound ? parseFloat(data.commissionOutbound) : 30;
    }
    
    // ========== CHAMPS TALENTSTATS (raw) ==========
    // Instagram
    if (data.igFollowers !== undefined) rawStatsData.igFollowers = data.igFollowers;
    if (data.igFollowersEvol !== undefined) rawStatsData.igFollowersEvol = data.igFollowersEvol;
    if (data.igEngagement !== undefined) rawStatsData.igEngagement = data.igEngagement;
    if (data.igEngagementEvol !== undefined) rawStatsData.igEngagementEvol = data.igEngagementEvol;
    if (data.igGenreFemme !== undefined) rawStatsData.igGenreFemme = data.igGenreFemme;
    if (data.igGenreHomme !== undefined) rawStatsData.igGenreHomme = data.igGenreHomme;
    if (data.igAge13_17 !== undefined) rawStatsData.igAge13_17 = data.igAge13_17;
    if (data.igAge18_24 !== undefined) rawStatsData.igAge18_24 = data.igAge18_24;
    if (data.igAge25_34 !== undefined) rawStatsData.igAge25_34 = data.igAge25_34;
    if (data.igAge35_44 !== undefined) rawStatsData.igAge35_44 = data.igAge35_44;
    if (data.igAge45Plus !== undefined) rawStatsData.igAge45Plus = data.igAge45Plus;
    if (data.igLocFrance !== undefined) rawStatsData.igLocFrance = data.igLocFrance;
    if (data.igLocBelgium !== undefined) rawStatsData.igLocBelgium = data.igLocBelgium;
    if (data.igLocAutre !== undefined) rawStatsData.igLocAutre = data.igLocAutre;
    
    // TikTok
    if (data.ttFollowers !== undefined) rawStatsData.ttFollowers = data.ttFollowers;
    if (data.ttFollowersEvol !== undefined) rawStatsData.ttFollowersEvol = data.ttFollowersEvol;
    if (data.ttEngagement !== undefined) rawStatsData.ttEngagement = data.ttEngagement;
    if (data.ttEngagementEvol !== undefined) rawStatsData.ttEngagementEvol = data.ttEngagementEvol;
    if (data.ttGenreFemme !== undefined) rawStatsData.ttGenreFemme = data.ttGenreFemme;
    if (data.ttGenreHomme !== undefined) rawStatsData.ttGenreHomme = data.ttGenreHomme;
    if (data.ttAge13_17 !== undefined) rawStatsData.ttAge13_17 = data.ttAge13_17;
    if (data.ttAge18_24 !== undefined) rawStatsData.ttAge18_24 = data.ttAge18_24;
    if (data.ttAge25_34 !== undefined) rawStatsData.ttAge25_34 = data.ttAge25_34;
    if (data.ttAge35_44 !== undefined) rawStatsData.ttAge35_44 = data.ttAge35_44;
    if (data.ttAge45Plus !== undefined) rawStatsData.ttAge45Plus = data.ttAge45Plus;
    if (data.ttLocFrance !== undefined) rawStatsData.ttLocFrance = data.ttLocFrance;
    if (data.ttLocBelgium !== undefined) rawStatsData.ttLocBelgium = data.ttLocBelgium;
    if (data.ttLocAutre !== undefined) rawStatsData.ttLocAutre = data.ttLocAutre;
    
    // YouTube
    if (data.ytAbonnes !== undefined) rawStatsData.ytAbonnes = data.ytAbonnes;
    if (data.ytAbonnesEvol !== undefined) rawStatsData.ytAbonnesEvol = data.ytAbonnesEvol;

    // Stories (vues / clics / screenshots)
    if (data.storyViews30d !== undefined) rawStatsData.storyViews30d = data.storyViews30d;
    if (data.storyViews7d !== undefined) rawStatsData.storyViews7d = data.storyViews7d;
    if (data.storyLinkClicks30d !== undefined) rawStatsData.storyLinkClicks30d = data.storyLinkClicks30d;
    if (data.storyScreenshots !== undefined) rawStatsData.storyScreenshots = data.storyScreenshots;

    // ========== CHAMPS TARIFS (raw) ==========
    if (data.tarifStory !== undefined) rawTarifsData.tarifStory = data.tarifStory;
    if (data.tarifStoryConcours !== undefined) rawTarifsData.tarifStoryConcours = data.tarifStoryConcours;
    if (data.tarifPost !== undefined) rawTarifsData.tarifPost = data.tarifPost;
    if (data.tarifPostConcours !== undefined) rawTarifsData.tarifPostConcours = data.tarifPostConcours;
    if (data.tarifPostCommun !== undefined) rawTarifsData.tarifPostCommun = data.tarifPostCommun;
    if (data.tarifPostCrosspost !== undefined) rawTarifsData.tarifPostCrosspost = data.tarifPostCrosspost;
    if (data.tarifReel !== undefined) rawTarifsData.tarifReel = data.tarifReel;
    if (data.tarifReelCrosspost !== undefined) rawTarifsData.tarifReelCrosspost = data.tarifReelCrosspost;
    if (data.tarifReelConcours !== undefined) rawTarifsData.tarifReelConcours = data.tarifReelConcours;
    if (data.tarifTiktokVideo !== undefined) rawTarifsData.tarifTiktokVideo = data.tarifTiktokVideo;
    if (data.tarifTiktokConcours !== undefined) rawTarifsData.tarifTiktokConcours = data.tarifTiktokConcours;
    if (data.tarifYoutubeVideo !== undefined) rawTarifsData.tarifYoutubeVideo = data.tarifYoutubeVideo;
    if (data.tarifYoutubeShort !== undefined) rawTarifsData.tarifYoutubeShort = data.tarifYoutubeShort;
    if (data.tarifSnapchatStory !== undefined) rawTarifsData.tarifSnapchatStory = data.tarifSnapchatStory;
    if (data.tarifSnapchatSpotlight !== undefined) rawTarifsData.tarifSnapchatSpotlight = data.tarifSnapchatSpotlight;
    if (data.tarifEvent !== undefined) rawTarifsData.tarifEvent = data.tarifEvent;
    if (data.tarifShooting !== undefined) rawTarifsData.tarifShooting = data.tarifShooting;
    if (data.tarifAmbassadeur !== undefined) rawTarifsData.tarifAmbassadeur = data.tarifAmbassadeur;

    // ========== PARSER LES STATS ==========
    // Convertir en nombres avec les bons types (Int ou Decimal)
    // "" devient null, sinon parseInt/parseFloat
    const parsedStatsData: any = {};
    
    // Int fields (parseInt)
    const intFields = ['igFollowers', 'ttFollowers', 'ytAbonnes', 'storyViews30d', 'storyViews7d', 'storyLinkClicks30d'];
    intFields.forEach(field => {
      if (field in rawStatsData) {
        const val = rawStatsData[field];
        parsedStatsData[field] = (val === "" || val === null || val === undefined) ? null : parseInt(val);
      }
    });
    
    // Decimal fields (parseFloat)
    const decimalFields = [
      'igFollowersEvol', 'igEngagement', 'igEngagementEvol',
      'igGenreFemme', 'igGenreHomme',
      'igAge13_17', 'igAge18_24', 'igAge25_34', 'igAge35_44', 'igAge45Plus',
      'igLocFrance', 'igLocBelgium',
      'ttFollowersEvol', 'ttEngagement', 'ttEngagementEvol',
      'ttGenreFemme', 'ttGenreHomme',
      'ttAge13_17', 'ttAge18_24', 'ttAge25_34', 'ttAge35_44', 'ttAge45Plus',
      'ttLocFrance', 'ttLocBelgium',
      'ytAbonnesEvol'
    ];
    decimalFields.forEach(field => {
      if (field in rawStatsData) {
        const val = rawStatsData[field];
        parsedStatsData[field] = (val === "" || val === null || val === undefined) ? null : parseFloat(val);
      }
    });
    
    // String fields
    if ('igLocAutre' in rawStatsData) parsedStatsData.igLocAutre = rawStatsData.igLocAutre || null;
    if ('ttLocAutre' in rawStatsData) parsedStatsData.ttLocAutre = rawStatsData.ttLocAutre || null;
    if ('storyScreenshots' in rawStatsData) parsedStatsData.storyScreenshots = rawStatsData.storyScreenshots || null;

    // Si des stats sont fournies, inclure l'upsert et forcer lastUpdate pour que le dashboard TM ne marque plus "à mettre à jour"
    if (Object.keys(parsedStatsData).length > 0) {
      const now = new Date();
      const statsCreate = { ...parsedStatsData, lastUpdate: now };
      const statsUpdate = { ...parsedStatsData, lastUpdate: now };
      talentData.stats = {
        upsert: {
          create: statsCreate,
          update: statsUpdate,
        },
      };
    }

    // ========== PARSER LES TARIFS ==========
    if (Object.keys(rawTarifsData).length > 0) {
      const parsedTarifsData: any = {};
      const tarifFields = [
        "tarifStory",
        "tarifStoryConcours",
        "tarifPost",
        "tarifPostConcours",
        "tarifPostCommun",
        "tarifPostCrosspost",
        "tarifReel",
        "tarifReelCrosspost",
        "tarifReelConcours",
        "tarifTiktokVideo",
        "tarifTiktokConcours",
        "tarifYoutubeVideo",
        "tarifYoutubeShort",
        "tarifSnapchatStory",
        "tarifSnapchatSpotlight",
        "tarifEvent",
        "tarifShooting",
        "tarifAmbassadeur",
      ] as const;

      tarifFields.forEach((field) => {
        if (field in rawTarifsData) {
          const val = rawTarifsData[field];
          parsedTarifsData[field] =
            val === "" || val === null || val === undefined ? null : parseFloat(val);
        }
      });

      if (Object.keys(parsedTarifsData).length > 0) {
        talentData.tarifs = {
          upsert: {
            create: parsedTarifsData,
            update: parsedTarifsData,
          },
        };
      }
    }

    // Liaison compte utilisateur (rôle TALENT) ↔ fiche Talent : 1 user = 1 talent max
    if (data.userId !== undefined) {
      const newUserId = data.userId === "" || data.userId == null ? null : data.userId;
      talentData.user = newUserId ? { connect: { id: newUserId } } : { disconnect: true };
      if (newUserId) {
        await prisma.talent.updateMany({
          where: { userId: newUserId, id: { not: id } },
          data: { userId: null },
        });
      }
    }

    const ancienManagerId =
      data.managerId !== undefined
        ? (
            await prisma.talent.findUnique({
              where: { id },
              select: { managerId: true },
            })
          )?.managerId ?? null
        : null;

    const talent = await prisma.talent.update({
      where: { id },
      data: talentData,
      include: {
        stats: true,
        tarifs: true,
        manager: {
          select: {
            id: true,
            prenom: true,
            nom: true,
            email: true,
          },
        },
        user: {
          select: {
            id: true,
            email: true,
            actif: true,
          },
        },
        collaborations: {
          include: {
            marque: {
              select: { id: true, nom: true },
            },
            livrables: true,
          },
          orderBy: { createdAt: "desc" },
        },
        negociations: {
          include: {
            marque: {
              select: { id: true, nom: true },
            },
          },
          orderBy: { createdAt: "desc" },
        },
        demandesGift: {
          include: {
            tm: {
              select: {
                id: true,
                prenom: true,
                nom: true,
              },
            },
            accountManager: {
              select: {
                id: true,
                prenom: true,
                nom: true,
              },
            },
          },
          orderBy: { createdAt: "desc" },
        },
      },
    });

    // Changement de TM : les délégations en cours et l'ownership (gifts, négos)
    // doivent suivre le nouveau responsable.
    if (data.managerId) {
      try {
        await syncDelegationsApresChangementManager({
          talentId: id,
          ancienManagerId,
          nouveauManagerId: data.managerId,
        });
      } catch (e) {
        console.error("Erreur sync délégations après changement de TM:", e);
      }
    }

    if (userRole === "TM" && userId) {
      await logDelegationActivite({
        talentId: id,
        auteurId: userId,
        type: "TALENT_MODIFIE",
        entiteType: "TALENT",
        entiteId: id,
        detail: "Modification fiche / statistiques talent",
      });
    }

    return NextResponse.json(talent);
  } catch (error) {
    console.error("Erreur PUT talent:", error);
    return NextResponse.json({ error: "Erreur serveur" }, { status: 500 });
  }
}

// DELETE - Supprimer un talent
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json({ error: "Non authentifié" }, { status: 401 });
    }

    const userRole = session.user.role;
    
    // ADMIN, HEAD_OF et HEAD_OF_INFLUENCE peuvent supprimer un talent
    if (!["ADMIN", "HEAD_OF", "HEAD_OF_INFLUENCE"].includes(userRole)) {
      return NextResponse.json({ 
        error: "Permissions insuffisantes pour supprimer un talent" 
      }, { status: 403 });
    }

    const { id } = await params;
    
    // Vérifier si le talent a des collaborations
    const collabCount = await prisma.collaboration.count({
      where: { talentId: id },
    });

    if (collabCount > 0) {
      return NextResponse.json({ 
        error: `Impossible de supprimer ce talent car il a ${collabCount} collaboration(s) associée(s)` 
      }, { status: 400 });
    }

    // Vérifier si le talent a des négociations
    const negoCount = await prisma.negociation.count({
      where: { talentId: id },
    });

    if (negoCount > 0) {
      return NextResponse.json(
        { error: `Impossible de supprimer ce talent car il a ${negoCount} négociation(s) associée(s)` },
        { status: 400 }
      );
    }

    await prisma.talent.delete({
      where: { id },
    });

    return NextResponse.json({ message: "Talent supprimé avec succès" });
  } catch (error) {
    console.error("Erreur DELETE talent:", error);
    return NextResponse.json({ error: "Erreur serveur" }, { status: 500 });
  }
}
