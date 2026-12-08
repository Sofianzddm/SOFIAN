import { NextRequest, NextResponse } from "next/server";
import { getAppSession } from "@/lib/getAppSession";
import prisma from "@/lib/prisma";
import { generateCollabReference } from "@/lib/generateCollabReference";
import { getTalentIdsAccessibles, logDelegationActivite } from "@/lib/delegations";
import { ensureMarqueContact, parseSenderName } from "@/lib/marque-resolver";
import { getDeviseInfo } from "@/lib/devises";
import { assertNomMarqueGateCleared } from "@/lib/nom-campagne-gate";
import { accountManagerFieldsForCreator } from "@/lib/account-manager-assign";
import { hideSofianPrivateCollabsWhere } from "@/lib/collab-private-access";
import {
  canViewAllTalentCollabs,
  canViewPrivateTalentCollabs,
  isCollabViewOnly,
} from "@/lib/collab-viewer-access";

// GET - Liste des collaborations
export async function GET(request: NextRequest) {
  try {
    const session = await getAppSession(request);
    if (!session?.user) {
      return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
    }

    const gate = await assertNomMarqueGateCleared({
      id: session.user.id,
      role: session.user.role,
    });
    if (!gate.ok) {
      return NextResponse.json(
        {
          error: "Noms de marque à compléter",
          pendingNomMarque: gate.count,
          redirectTo: "/collaborations/rattrapage-marques",
        },
        { status: 403 }
      );
    }

    const user = session.user as { id: string; role: string; email?: string | null };
    const { searchParams } = new URL(request.url);
    const accountManagerId = searchParams.get("accountManagerId");
    const tmId = searchParams.get("tmId");
    const mineOnly = searchParams.get("mine") === "true";
    // Assistante TM : ?relais=1 → uniquement talents en relai / portefeuille (comme une TM)
    const relaisOnly =
      user.role === "ASSISTANTE_TM" && searchParams.get("relais") === "1";

    const where: any = {
      AND: [hideSofianPrivateCollabsWhere({ email: session.user.email })],
    };

    const rolesCanFilterByUser = ["ADMIN", "HEAD_OF", "HEAD_OF_INFLUENCE"];
    const isTalentCollabViewer = canViewAllTalentCollabs(user.role, user.email);

    // STRATEGY_PLANNER hors allowlist : pas d'accès API collabs
    if (user.role === "STRATEGY_PLANNER" && !isTalentCollabViewer) {
      return NextResponse.json({ error: "Accès refusé" }, { status: 403 });
    }

    // Viewer lecture seule (Inès) : collabs publiques seulement
    // Assistante TM : publiques + privées (TM / HoS) — filtre Sofian déjà dans AND
    if (isTalentCollabViewer && !canViewPrivateTalentCollabs(user.role) && !relaisOnly) {
      where.isPrivate = false;
    }
    // Si TM → voir uniquement SES collaborations (via ses talents), tous statuts sauf PERDU
    // Assistante en mode relais : même périmètre portefeuille.
    else if (user.role === "TM" || relaisOnly) {
      const mesTalents = await prisma.talent.findMany({
        where: {
          isArchived: false,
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
        },
        select: { id: true },
      });
      where.talentId = { in: mesTalents.map((t) => t.id) };
      where.statut = { not: "PERDU" };
    }

    // Cloisonnement strict pôle Sales :
    // - HEAD_OF_SALES / BUSINESS_DEVELOPER : QUE leurs propres collabs
    // - CM (Account Manager) : UNIQUEMENT les collabs qui lui sont assignées
    // - ADMIN : voit tout
    // - Viewer collabs : déjà filtré (publiques uniquement)
    // - Autres : voient les publiques OU celles qu'ils ont créées eux-mêmes
    if (isTalentCollabViewer) {
      // déjà filtré ci-dessus
    } else if (
      user.role === "HEAD_OF_SALES" ||
      user.role === "BUSINESS_DEVELOPER"
    ) {
      where.createdById = user.id;
    } else if (user.role === "CM") {
      where.accountManagerId = user.id;
    } else if (user.role !== "ADMIN") {
      where.OR = [
        { isPrivate: false },
        { createdById: user.id },
      ];
    }

    // Filtre "mes collabs" forcé (utile pour endpoint type dashboard)
    if (mineOnly) {
      where.createdById = user.id;
      delete where.OR;
    }

    // Filtrer par Account Manager si spécifié (ADMIN, ou CM sur son propre id)
    if (
      accountManagerId &&
      (user.role === "ADMIN" ||
        (user.role === "CM" && accountManagerId === user.id))
    ) {
      where.accountManagerId = accountManagerId;
    }

    // Admin / Head Of : filtrer par utilisateur (TM) = portefeuille talents (manager + délégations)
    if (tmId && rolesCanFilterByUser.includes(user.role)) {
      const talentsDuTm = await prisma.talent.findMany({
        where: {
          isArchived: false,
          OR: [
            { managerId: tmId },
            {
              delegations: {
                some: {
                  tmRelaiId: tmId,
                  actif: true,
                },
              },
            },
          ],
        },
        select: { id: true },
      });
      const talentIds = talentsDuTm.map((t) => t.id);
      where.AND = [
        ...(Array.isArray(where.AND) ? where.AND : []),
        {
          OR: [
            { createdById: tmId },
            { accountManagerId: tmId },
            ...(talentIds.length > 0 ? [{ talentId: { in: talentIds } }] : []),
          ],
        },
      ];
    }

    const collaborations = await prisma.collaboration.findMany({
      where,
      include: {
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
              select: { actif: true, tmRelaiId: true },
            },
          },
        },
        marque: {
          select: { id: true, nom: true },
        },
        livrables: true,
        quotes: {
          select: {
            reference: true,
            object: true,
            createdAt: true,
          },
          orderBy: { createdAt: "desc" },
          take: 1,
        },
        documents: {
          where: {
            type: { in: ["DEVIS", "FACTURE"] },
            statut: { not: "ANNULE" },
          },
          select: {
            reference: true,
            type: true,
            titre: true,
            dateEmission: true,
            createdAt: true,
          },
          orderBy: { createdAt: "desc" },
        },
        accountManager: {
          select: { id: true, prenom: true, nom: true },
        },
      },
      orderBy: { createdAt: "desc" },
    });

    // Infos confidentielles : seul l'admin voit "Payé" et les dates de paiement
    const isAdmin = user.role === "ADMIN";
    const payload = isAdmin
      ? collaborations
      : collaborations.map((c) => ({
          ...c,
          statut: c.statut === "PAYE" ? "FACTURE_RECUE" : c.statut,
          marquePayeeAt: undefined,
          paidAt: undefined,
        }));

    const payloadWithQuoteReference = payload.map((c) => {
      const latestQuoteDocument = c.documents?.find((d: { type: string }) => d.type === "DEVIS");
      const latestInvoiceDocument = c.documents?.find((d: { type: string }) => d.type === "FACTURE");
      const campaignTitle =
        latestQuoteDocument?.titre ??
        c.quotes?.[0]?.object ??
        latestInvoiceDocument?.titre ??
        null;

      return {
        ...c,
        quoteReference: c.quotes?.[0]?.reference ?? latestQuoteDocument?.reference ?? null,
        campaignTitle,
        invoiceReference: latestInvoiceDocument?.reference ?? null,
        invoiceObject: latestInvoiceDocument?.titre ?? null,
        invoiceDate: latestInvoiceDocument?.dateEmission ?? null,
      };
    });

    return NextResponse.json(payloadWithQuoteReference);
  } catch (error) {
    console.error("Erreur GET collaborations:", error);
    return NextResponse.json({ message: "Erreur" }, { status: 500 });
  }
}

// POST - Créer une collaboration avec livrables
export async function POST(request: NextRequest) {
  try {
    const session = await getAppSession(request);
    if (!session?.user) {
      return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
    }

    const viewerUser = session.user as { role?: string; email?: string | null };
    if (isCollabViewOnly(viewerUser.role || "", viewerUser.email)) {
      return NextResponse.json(
        { error: "Accès lecture seule — création interdite" },
        { status: 403 }
      );
    }

    // Bloquer aussi la création de collab tant que le rattrapage n'est pas fini
    const gate = await assertNomMarqueGateCleared({
      id: session.user.id,
      role: session.user.role,
    });
    if (!gate.ok) {
      return NextResponse.json(
        {
          message: "Complète d'abord les noms de marque manquants.",
          pendingNomMarque: gate.count,
          redirectTo: "/collaborations/rattrapage-marques",
        },
        { status: 403 }
      );
    }

    const data = await request.json();

    if (!data.talentId || !data.marqueId || !data.livrables?.length) {
      return NextResponse.json({ message: "Champs obligatoires manquants" }, { status: 400 });
    }

    // Vérification d'accès au talent : TM relai ou rôles libres uniquement
    const user = session.user as { id: string; role?: string };
    const role = user.role ?? "";
    // HEAD_OF_SALES peut créer des collabs (privées) pour n'importe quel talent
    const rolesLibres = ["ADMIN", "HEAD_OF", "HEAD_OF_INFLUENCE", "HEAD_OF_SALES", "BUSINESS_DEVELOPER"];
    if (!rolesLibres.includes(role)) {
      const talentIds = await getTalentIdsAccessibles(user.id);
      if (!talentIds.includes(data.talentId)) {
        return NextResponse.json({ error: "Accès refusé" }, { status: 403 });
      }
    }

    // Visibilité : seuls HEAD_OF_SALES, ADMIN et HEAD_OF peuvent créer des collabs privées (pôle Sales)
    const rolesAutorisantPrivee = ["ADMIN", "HEAD_OF", "HEAD_OF_SALES", "BUSINESS_DEVELOPER"];
    let isPrivate = false;
    if (data.isPrivate === true && rolesAutorisantPrivee.includes(role)) {
      isPrivate = true;
    } else if ((role === "HEAD_OF_SALES" || role === "BUSINESS_DEVELOPER") && data.isPrivate === undefined) {
      // Sécurité : si la HoS oublie le flag, on cloisonne par défaut
      isPrivate = true;
    }

    // Validation facturation client : doit toujours être remplie pour toute création de collab (pour devis / facture)
    const billing = data.billing || {};
    if (
      !billing.raisonSociale ||
      !billing.adresseRue ||
      !billing.codePostal ||
      !billing.ville ||
      !billing.pays
    ) {
      return NextResponse.json(
        { message: "Informations de facturation client manquantes (raison sociale, adresse, code postal, ville, pays)." },
        { status: 400 }
      );
    }

    // Email du client obligatoire (devis / facture / signature)
    const emailClient = billing.emailClient ? String(billing.emailClient).trim() : "";
    if (!emailClient || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailClient)) {
      return NextResponse.json(
        { message: "Email du client obligatoire." },
        { status: 400 }
      );
    }

    // Prénom/nom du contact client obligatoire : la fiche contact et le cycle
    // outreach en ont besoin (personnalisation des mails après la collab).
    const contactName = billing.contactName ? String(billing.contactName).trim() : "";
    if (!contactName) {
      return NextResponse.json(
        { message: "Prénom et nom du contact client obligatoires." },
        { status: 400 }
      );
    }

    // Qualification du contact obligatoire : agence ou marque en direct + langue.
    // Route le contact vers le bon pipeline outreach à la fin de la collab
    // (jamais d'agence dans Outreach Clients).
    const contactKind = String(data.contactKind || "").trim().toUpperCase();
    if (contactKind !== "MARQUE" && contactKind !== "AGENCE") {
      return NextResponse.json(
        { message: "Précisez si le contact est la marque en direct ou une agence." },
        { status: 400 }
      );
    }
    const contactAgence =
      contactKind === "AGENCE" ? String(data.contactAgence || "").trim() : "";
    if (contactKind === "AGENCE" && !contactAgence) {
      return NextResponse.json(
        { message: "Nom de l'agence obligatoire quand le contact est une agence." },
        { status: 400 }
      );
    }

    // Nom commercial de la marque (affiché au talent) : obligatoire, et
    // distinct de l'agence quand le contact est une agence — sinon le talent
    // ne voit que le nom de l'agence.
    const normalizeLabel = (s: string) =>
      s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
    const nomMarquePayload = data.nomMarque ? String(data.nomMarque).trim() : "";
    const marqueRow = await prisma.marque.findUnique({
      where: { id: data.marqueId },
      select: { id: true, nom: true },
    });
    if (!marqueRow) {
      return NextResponse.json({ message: "Marque introuvable." }, { status: 400 });
    }
    const nomMarqueEffectif = nomMarquePayload || marqueRow.nom?.trim() || "";
    if (!nomMarqueEffectif) {
      return NextResponse.json(
        {
          message:
            "Nom de la marque obligatoire (c'est ce que le talent voit). Si le contact est une agence, saisissez le nom de la marque.",
        },
        { status: 400 }
      );
    }
    if (contactKind === "AGENCE" && normalizeLabel(nomMarqueEffectif) === normalizeLabel(contactAgence)) {
      return NextResponse.json(
        {
          message:
            "Le nom de la marque doit être différent du nom de l'agence. Le talent voit le nom de la marque, pas celui de l'agence.",
        },
        { status: 400 }
      );
    }

    const contactLanguage =
      String(data.contactLanguage || "").trim().toLowerCase() === "en" ? "en" : "fr";

    // Mettre à jour les infos de facturation de la marque AVANT de créer la collaboration.
    // Le nom commercial (vu par le talent) est déjà posé à la création/résolution
    // de la fiche ; on ne l'écrase pas ici avec la raison sociale.
    const deviseMarque = billing.devise
      ? getDeviseInfo(String(billing.devise)).code
      : undefined;
    await prisma.marque.update({
      where: { id: data.marqueId },
      data: {
        raisonSociale: String(billing.raisonSociale).trim(),
        adresseRue: String(billing.adresseRue).trim(),
        codePostal: String(billing.codePostal).trim(),
        ville: String(billing.ville).trim(),
        pays: String(billing.pays).trim(),
        siret: billing.siret ? String(billing.siret).trim() : null,
        numeroTVA: billing.numeroTVA ? String(billing.numeroTVA).trim() : null,
        ...(deviseMarque ? { devise: deviseMarque } : {}),
      },
    });

    // Enregistrer le contact client sur la fiche marque (dédup par email),
    // avec son vrai prénom/nom (et non la raison sociale).
    const parsedContact = parseSenderName(contactName);
    await ensureMarqueContact({
      marqueId: data.marqueId,
      email: emailClient,
      prenom: parsedContact.prenom || null,
      nom: parsedContact.nom || contactName,
      principal: true,
    });

    // Générer une référence unique via le compteur centralisé
    const reference = await generateCollabReference();
    console.log(`🆕 Création collaboration manuelle: ${reference}`);

    // Date collab optionnelle (backdate) : ADMIN / HEAD_OF_SALES
    let createdAtOverride: Date | undefined;
    if (data.createdAt !== undefined && data.createdAt !== null && data.createdAt !== "") {
      if (role !== "ADMIN" && role !== "HEAD_OF_SALES") {
        return NextResponse.json(
          { message: "Seuls ADMIN et HEAD_OF_SALES peuvent fixer la date de collaboration" },
          { status: 403 }
        );
      }
      const raw = typeof data.createdAt === "string" ? data.createdAt.trim() : "";
      const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw);
      if (!match) {
        return NextResponse.json(
          { message: "Date de collaboration invalide (attendu YYYY-MM-DD)" },
          { status: 400 }
        );
      }
      createdAtOverride = new Date(
        Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12, 0, 0)
      );
    }

    const amAssign = await accountManagerFieldsForCreator({
      id: user.id,
      email: session.user.email,
    });

    // Créer la collaboration avec les livrables
    const collaboration = await prisma.collaboration.create({
      data: {
        reference,
        talentId: data.talentId,
        marqueId: data.marqueId,
        source: data.source || "INBOUND",
        description: data.description || null,
        montantBrut: parseFloat(data.montantBrut) || 0,
        commissionPercent: parseFloat(data.commissionPercent) || 20,
        commissionEuros: parseFloat(data.commissionEuros) || 0,
        montantNet: parseFloat(data.montantNet) || 0,
        isLongTerme: data.isLongTerme || false,
        contactKind,
        contactAgence: contactAgence || null,
        contactLanguage,
        nomMarqueVerifieAt: new Date(),
        statut: "EN_COURS", // Création manuelle = déjà en cours ; le TM peut mettre "Publié" en 1 clic
        createdById: user.id,
        isPrivate,
        ...(amAssign ?? {}),
        ...(createdAtOverride ? { createdAt: createdAtOverride } : {}),
        livrables: {
          create: data.livrables.map((l: any) => ({
            typeContenu: l.typeContenu,
            quantite: l.quantite || 1,
            prixUnitaire: parseFloat(l.prixUnitaire) || 0,
            description: l.description || null,
          })),
        },
      },
      include: {
        talent: { select: { prenom: true, nom: true } },
        marque: { select: { nom: true } },
        livrables: true,
      },
    });

    // Log d'activité de délégation (création collab)
    // ⚠️ Pas de log si la collab est privée (pôle Sales) pour ne pas la révéler aux TM
    if (!isPrivate) {
      logDelegationActivite({
        talentId: collaboration.talentId,
        auteurId: session.user.id,
        type: "COLLAB_CREEE",
        entiteType: "COLLAB",
        entiteId: collaboration.id,
        entiteRef: collaboration.reference,
        detail: "Nouvelle collaboration créée",
      }).catch(console.error);
    }

    return NextResponse.json(collaboration, { status: 201 });
  } catch (error) {
    console.error("Erreur POST collaboration:", error);
    return NextResponse.json({ message: "Erreur lors de la création" }, { status: 500 });
  }
}
