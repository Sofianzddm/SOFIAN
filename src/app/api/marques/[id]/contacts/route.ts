import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import prisma from "@/lib/prisma";
import { findOrCreateMarque } from "@/lib/marque-resolver";
import { setMarqueContactDiffusionOptOut } from "@/lib/diffusion-opt-out";
import {
  canBusinessDeveloperAccessMarque,
  canManageDiffusionOptOut,
  canWriteMarqueContacts,
} from "@/lib/marque-crm-access";
import { isBusinessDeveloper } from "@/lib/business-developer";
import { syncMarqueAgenciesFromCartoContacts } from "@/lib/agency-partner";

/**
 * POST → ajout rapide d'un contact depuis la fiche marque (sans passer par
 * la page d'édition qui remplace toute la liste).
 * CRM write, ou Business Developer sur marque assignée (portefeuille).
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
    }

    const { id } = await params;
    const marque = await prisma.marque.findUnique({
      where: { id },
      select: { id: true, assignedToId: true },
    });
    if (!marque) {
      return NextResponse.json({ error: "Marque non trouvée" }, { status: 404 });
    }
    if (
      !canWriteMarqueContacts({
        role: session.user.role,
        userId: session.user.id,
        assignedToId: marque.assignedToId,
      })
    ) {
      return NextResponse.json({ error: "Permissions insuffisantes" }, { status: 403 });
    }

    const body = (await request.json().catch(() => ({}))) as {
      prenom?: string;
      nom?: string;
      email?: string;
      telephone?: string;
      poste?: string;
      linkedinUrl?: string;
      language?: string;
      /** Marché d’affichage / priorite (FR | BENELUX). */
      market?: string;
      /** Comme /enrichissement : client direct vs agence. */
      kind?: "client" | "agency";
      agencyPartnerId?: string | null;
      agencyName?: string | null;
    };

    const prenom = (body.prenom || "").trim();
    const nom = (body.nom || "").trim();
    const email = (body.email || "").trim().toLowerCase();
    if (!prenom && !nom) {
      return NextResponse.json({ error: "Nom ou prénom requis." }, { status: 400 });
    }
    const language: "fr" | "en" =
      body.language === "en" ? "en" : body.language === "fr" ? "fr" : "fr";
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return NextResponse.json({ error: "Email invalide." }, { status: 400 });
    }

    const marketTag =
      String(body.market || "").toUpperCase() === "BENELUX" ? "BENELUX" : "FR";
    const kind = body.kind === "agency" ? "agency" : "client";
    const agencyPartnerId = String(body.agencyPartnerId || "").trim() || null;
    const agencyName = String(body.agencyName || "").trim() || null;
    if (kind === "agency" && !agencyPartnerId && !agencyName) {
      return NextResponse.json(
        { error: "Choisis ou crée une agence (nom requis)." },
        { status: 400 }
      );
    }

    // Contact client Benelux → vraie fiche BE (pas un MarqueContact tagué).
    // Agence : toujours MarqueContact + routage Partner (comme /enrichissement).
    if (marketTag === "BENELUX" && kind === "client") {
      if (!email) {
        return NextResponse.json(
          { error: "Email requis pour un contact Benelux." },
          { status: 400 }
        );
      }
      const { ensureBeneluxContactForMarque } = await import(
        "@/lib/marque-resolver"
      );
      const be = await ensureBeneluxContactForMarque({
        marqueId: id,
        email,
        prenom: prenom || nom || email.split("@")[0] || "Contact",
        nom: nom || prenom || null,
        poste: (body.poste || "").trim() || null,
        language,
        source: "INDIV_DIRECT",
        createdById: session.user.id,
      });
      if (!be.created) {
        return NextResponse.json(
          {
            error: "Un contact avec cet email existe déjà sur la fiche Benelux.",
            contact: { id: be.contactId },
            market: "BENELUX",
            companyId: be.companyId,
          },
          { status: 409 }
        );
      }
      let awaitingResolved = null;
      const { resolveAwaitingEnrichissementForMarque } = await import(
        "@/lib/resolve-awaiting-enrichissement"
      );
      awaitingResolved = await resolveAwaitingEnrichissementForMarque({
        marqueId: id,
        actorId: session.user.id,
      });
      return NextResponse.json(
        {
          contact: { id: be.contactId },
          market: "BENELUX",
          companyId: be.companyId,
          agencySync: null,
          agencyRoute: null,
          awaitingResolved:
            awaitingResolved && awaitingResolved.resolvedCount > 0
              ? {
                  resolvedCount: awaitingResolved.resolvedCount,
                  sourceLabel: awaitingResolved.sourceLabel,
                  message: `${awaitingResolved.resolvedCount} demande(s) débloquée(s) — ${awaitingResolved.sourceLabel}.`,
                }
              : null,
        },
        { status: 201 }
      );
    }

    if (email) {
      const dup = await prisma.marqueContact.findFirst({
        where: { marqueId: id, email: { equals: email, mode: "insensitive" } },
        select: { id: true },
      });
      if (dup) {
        // Déjà en CRM : si l’utilisateur bascule vers agence, on route quand même
        // (sinon 409 + succès UI = zéro Partner / AgencyContact).
        let agencyRoute = null;
        if (kind === "agency") {
          try {
            const { routeMarqueContactToAgencyProspecting } = await import(
              "@/lib/agency-partner"
            );
            await prisma.marqueContact.update({
              where: { id: dup.id },
              data: {
                perimetre: `Agence ${agencyName || ""}`.trim(),
                priorite: `P2 · ${marketTag}`,
                localisation:
                  marketTag === "BENELUX" ? "Benelux" : "France",
              },
            });
            agencyRoute = await routeMarqueContactToAgencyProspecting({
              marqueId: id,
              marqueContactId: dup.id,
              userId: session.user.id,
              partnerId: agencyPartnerId,
              partnerName: agencyName,
              forceClient: false,
            });
          } catch (e) {
            console.warn("[contacts POST] route agence (409):", e);
          }
        }
        return NextResponse.json(
          {
            error: "Un contact avec cet email existe déjà sur cette marque.",
            contact: { id: dup.id },
            market: marketTag,
            agencyRoute,
            alreadyExists: true,
          },
          { status: 409 }
        );
      }
    }

    const contact = await prisma.marqueContact.create({
      data: {
        marqueId: id,
        prenom: prenom || null,
        nom: nom || prenom,
        email: email || null,
        telephone: (body.telephone || "").trim() || null,
        poste: (body.poste || "").trim() || null,
        linkedinUrl: (body.linkedinUrl || "").trim() || null,
        language,
        priorite: `P2 · ${marketTag}`,
        localisation:
          marketTag === "BENELUX" ? "Benelux" : "France",
        perimetre:
          kind === "agency"
            ? `Agence ${agencyName || ""}`.trim()
            : "Marque",
        source: "INDIV_DIRECT",
      },
    });

    let awaitingResolved = null;
    if (email) {
      const { resolveAwaitingEnrichissementForMarque } = await import(
        "@/lib/resolve-awaiting-enrichissement"
      );
      awaitingResolved = await resolveAwaitingEnrichissementForMarque({
        marqueId: id,
        actorId: session.user.id,
      });
    }

    // @monks.com / @woo.paris / … → Partner + AgencyContact
    let agencySync = null;
    if (email) {
      try {
        agencySync = await syncMarqueAgenciesFromCartoContacts({
          marqueId: id,
          createdById: session.user.id,
        });
      } catch (e) {
        console.warn("[contacts POST] sync agences:", e);
      }
    }

    let agencyRoute = null;
    if (kind === "agency") {
      try {
        const { routeMarqueContactToAgencyProspecting } = await import(
          "@/lib/agency-partner"
        );
        agencyRoute = await routeMarqueContactToAgencyProspecting({
          marqueId: id,
          marqueContactId: contact.id,
          userId: session.user.id,
          partnerId: agencyPartnerId,
          partnerName: agencyName,
          forceClient: false,
        });
      } catch (e) {
        console.error("[contacts POST] route agence:", e);
        return NextResponse.json(
          {
            error:
              e instanceof Error
                ? e.message
                : "Contact créé, mais routage agence impossible.",
            contact,
            market: marketTag,
            agencyRouteFailed: true,
          },
          { status: 502 }
        );
      }
      if (!agencyRoute?.routed) {
        return NextResponse.json(
          {
            error:
              "Contact créé sur la marque, mais l’agence n’a pas pu être liée. Vérifie le nom / la sélection.",
            contact,
            market: marketTag,
            agencyRoute,
            agencyRouteFailed: true,
          },
          { status: 502 }
        );
      }
    }

    return NextResponse.json(
      {
        contact,
        market: marketTag === "BENELUX" ? "BENELUX" : "FR",
        agencySync,
        agencyRoute,
        awaitingResolved:
          awaitingResolved && awaitingResolved.resolvedCount > 0
            ? {
                resolvedCount: awaitingResolved.resolvedCount,
                sourceLabel: awaitingResolved.sourceLabel,
                message: `${awaitingResolved.resolvedCount} demande(s) débloquée(s) — ${awaitingResolved.sourceLabel}.`,
              }
            : null,
      },
      { status: 201 }
    );
  } catch (error) {
    console.error("POST /api/marques/[id]/contacts:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Erreur serveur" },
      { status: 500 }
    );
  }
}

/**
 * PATCH → mise à jour rapide d'un contact depuis la fiche marque (sans passer
 * par la page d'édition). Aujourd'hui : la langue du contact, propagée aux
 * cibles Outreach déjà dans le cycle (matché par email) pour adapter la relance.
 */
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
    }

    const { id } = await params;
    const body = (await request.json().catch(() => ({}))) as {
      contactId?: string;
      language?: string;
      email?: string;
      prenom?: string;
      nom?: string;
      poste?: string;
      telephone?: string;
      linkedinUrl?: string;
      priorite?: string;
      perimetre?: string;
      localisation?: string;
      principal?: boolean;
      diffusionOptOut?: boolean;
      addSousMarqueId?: string;
      removeSousMarqueId?: string;
      newSousMarqueName?: string;
    };

    const contactId = (body.contactId || "").trim();
    if (!contactId) {
      return NextResponse.json({ error: "contactId requis." }, { status: 400 });
    }

    // Opt-out liste de diffusion : casting manager + BD portefeuille, sans le reste du CRM.
    if (typeof body.diffusionOptOut === "boolean") {
      if (!canManageDiffusionOptOut(session.user.role)) {
        return NextResponse.json({ error: "Permissions insuffisantes" }, { status: 403 });
      }
      if (isBusinessDeveloper(session.user.role)) {
        const marque = await prisma.marque.findUnique({
          where: { id },
          select: { assignedToId: true },
        });
        if (
          !marque ||
          !canBusinessDeveloperAccessMarque(
            session.user.role,
            session.user.id,
            marque.assignedToId
          )
        ) {
          return NextResponse.json({ error: "Permissions insuffisantes" }, { status: 403 });
        }
      }
      try {
        const result = await setMarqueContactDiffusionOptOut({
          contactId,
          marqueId: id,
          optedOut: body.diffusionOptOut,
        });
        return NextResponse.json({
          contact: result.contact,
          removedClientTargets: result.removedClientTargets,
        });
      } catch (e) {
        const message = e instanceof Error ? e.message : "Erreur";
        const status = message === "Contact non trouvé." ? 404 : 500;
        return NextResponse.json({ error: message }, { status });
      }
    }

    const marqueForWrite = await prisma.marque.findUnique({
      where: { id },
      select: { assignedToId: true },
    });
    if (
      !marqueForWrite ||
      !canWriteMarqueContacts({
        role: session.user.role,
        userId: session.user.id,
        assignedToId: marqueForWrite.assignedToId,
      })
    ) {
      return NextResponse.json({ error: "Permissions insuffisantes" }, { status: 403 });
    }

    // Mode « sous-marques » : rattache / détache le contact à une ou plusieurs
    // marques filles (le contact RESTE sur sa marque, il peut couvrir plusieurs
    // sous-marques). Différent du déplacement : c'est une liaison N-à-N.
    const addSousMarqueId = (body.addSousMarqueId || "").trim();
    const removeSousMarqueId = (body.removeSousMarqueId || "").trim();
    const newSousMarqueName = (body.newSousMarqueName || "").trim();
    if (addSousMarqueId || removeSousMarqueId || newSousMarqueName) {
      const contact = await prisma.marqueContact.findFirst({
        where: { id: contactId, marqueId: id },
        select: { id: true },
      });
      if (!contact) {
        return NextResponse.json({ error: "Contact non trouvé." }, { status: 404 });
      }

      // Détacher une sous-marque
      if (removeSousMarqueId) {
        await prisma.marqueContactSousMarque.deleteMany({
          where: { contactId: contact.id, marqueId: removeSousMarqueId },
        });
        return NextResponse.json({ ok: true });
      }

      // Résout la sous-marque à rattacher (existante par id, existante par nom,
      // ou créée à la volée). findOrCreateMarque dédoublonne par slug : taper
      // « Dove » retombe sur la fiche Dove existante si elle existe.
      let targetId = addSousMarqueId;
      if (!targetId && newSousMarqueName) {
        const resolved = await findOrCreateMarque({ name: newSousMarqueName, source: "MANUAL" });
        targetId = resolved.marqueId;
      }
      if (!targetId) {
        return NextResponse.json({ error: "Sous-marque cible requise." }, { status: 400 });
      }
      if (targetId === id) {
        return NextResponse.json(
          { error: "Une marque ne peut pas être sa propre sous-marque." },
          { status: 400 }
        );
      }

      const target = await prisma.marque.findUnique({
        where: { id: targetId },
        select: { id: true, nom: true, parentMarqueId: true },
      });
      if (!target) {
        return NextResponse.json({ error: "Marque cible introuvable." }, { status: 404 });
      }

      // Adopte la marque comme fille de la marque courante si elle ne l'est pas
      // déjà (garde anti-cycle + refus si elle a déjà une AUTRE marque mère).
      if (target.parentMarqueId !== id) {
        if (target.parentMarqueId) {
          return NextResponse.json(
            { error: "Cette marque est déjà rattachée à une autre marque mère." },
            { status: 400 }
          );
        }
        let cursor: string | null = id;
        let guard = 0;
        while (cursor && guard < 50) {
          const p: { parentMarqueId: string | null } | null = await prisma.marque.findUnique({
            where: { id: cursor },
            select: { parentMarqueId: true },
          });
          cursor = p?.parentMarqueId ?? null;
          if (cursor === target.id) {
            return NextResponse.json(
              { error: "Hiérarchie circulaire : cette marque est une ascendante." },
              { status: 400 }
            );
          }
          guard += 1;
        }
        await prisma.marque.update({
          where: { id: target.id },
          data: { parentMarqueId: id },
        });
      }

      await prisma.marqueContactSousMarque.upsert({
        where: { contactId_marqueId: { contactId: contact.id, marqueId: target.id } },
        create: { contactId: contact.id, marqueId: target.id },
        update: {},
      });

      return NextResponse.json({ ok: true, target: { id: target.id, nom: target.nom } });
    }

    // Mode « édition contact » : champs fiche + langue depuis le drawer CRM.
    const wantsFieldEdit =
      body.email !== undefined ||
      body.prenom !== undefined ||
      body.nom !== undefined ||
      body.poste !== undefined ||
      body.telephone !== undefined ||
      body.linkedinUrl !== undefined ||
      body.priorite !== undefined ||
      body.perimetre !== undefined ||
      body.localisation !== undefined ||
      body.principal !== undefined ||
      body.language !== undefined;
    if (wantsFieldEdit) {
      const contact = await prisma.marqueContact.findFirst({
        where: { id: contactId, marqueId: id },
        select: { id: true, email: true },
      });
      if (!contact) {
        return NextResponse.json({ error: "Contact non trouvé." }, { status: 404 });
      }

      const data: {
        email?: string | null;
        prenom?: string | null;
        nom?: string;
        poste?: string | null;
        telephone?: string | null;
        linkedinUrl?: string | null;
        priorite?: string | null;
        perimetre?: string | null;
        localisation?: string | null;
        principal?: boolean;
        language?: string;
      } = {};

      let newEmail: string | null = null;
      if (body.email !== undefined) {
        newEmail = (body.email || "").trim().toLowerCase();
        if (newEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(newEmail)) {
          return NextResponse.json({ error: "Email invalide." }, { status: 400 });
        }
        if (newEmail) {
          const dup = await prisma.marqueContact.findFirst({
            where: {
              marqueId: id,
              email: { equals: newEmail, mode: "insensitive" },
              id: { not: contact.id },
            },
            select: { id: true },
          });
          if (dup) {
            return NextResponse.json(
              { error: "Un contact avec cet email existe déjà sur cette marque." },
              { status: 409 }
            );
          }
        }
        data.email = newEmail || null;
      }
      if (body.prenom !== undefined) data.prenom = (body.prenom || "").trim() || null;
      // `nom` est non-nullable : on ne l'écrase que par une valeur non vide.
      if (body.nom !== undefined) {
        const trimmedNom = (body.nom || "").trim();
        if (trimmedNom) data.nom = trimmedNom;
      }
      if (body.poste !== undefined) data.poste = (body.poste || "").trim() || null;
      if (body.telephone !== undefined)
        data.telephone = (body.telephone || "").trim() || null;
      if (body.linkedinUrl !== undefined) {
        const url = (body.linkedinUrl || "").trim();
        if (url && !/^https?:\/\//i.test(url) && !url.includes("linkedin.com")) {
          return NextResponse.json({ error: "URL LinkedIn invalide." }, { status: 400 });
        }
        data.linkedinUrl = url || null;
      }
      if (body.priorite !== undefined) {
        const p = (body.priorite || "").trim().toUpperCase();
        if (p && !["P1", "P2", "P3"].includes(p)) {
          return NextResponse.json({ error: "Priorité invalide (P1/P2/P3)." }, { status: 400 });
        }
        data.priorite = p || null;
      }
      if (body.perimetre !== undefined)
        data.perimetre = (body.perimetre || "").trim() || null;
      if (body.localisation !== undefined)
        data.localisation = (body.localisation || "").trim() || null;
      if (typeof body.principal === "boolean") data.principal = body.principal;

      let languageToPropagate: "fr" | "en" | null = null;
      if (body.language !== undefined) {
        if (body.language !== "fr" && body.language !== "en") {
          return NextResponse.json(
            { error: "Langue invalide (français ou anglais)." },
            { status: 400 }
          );
        }
        data.language = body.language;
        languageToPropagate = body.language;
      }

      // Un seul principal par marque : si on pose principal=true, on retire les autres.
      if (data.principal === true) {
        await prisma.marqueContact.updateMany({
          where: { marqueId: id, principal: true, id: { not: contact.id } },
          data: { principal: false },
        });
      }

      const updated = await prisma.marqueContact.update({
        where: { id: contact.id },
        data,
      });

      // Si l'email change, on répercute sur la cible Outreach déjà dans le cycle
      // (matchée par l'ancien email) pour garder tout cohérent.
      const oldEmail = (contact.email || "").trim().toLowerCase();
      if (body.email !== undefined && oldEmail && newEmail && oldEmail !== newEmail) {
        await prisma.outreachTarget.updateMany({
          where: { marqueId: id, email: oldEmail },
          data: { email: newEmail },
        });
      }

      const emailForLang = (updated.email || contact.email || "").trim().toLowerCase();
      if (languageToPropagate && emailForLang) {
        await prisma.outreachTarget.updateMany({
          where: { marqueId: id, email: emailForLang },
          data: { language: languageToPropagate },
        });
      }

      let awaitingResolved = null;
      if (body.email !== undefined && newEmail) {
        const { resolveAwaitingEnrichissementForMarque } = await import(
          "@/lib/resolve-awaiting-enrichissement"
        );
        awaitingResolved = await resolveAwaitingEnrichissementForMarque({
          marqueId: id,
          actorId: session.user.id,
        });
      }

      let agencySync = null;
      if (updated.email) {
        try {
          agencySync = await syncMarqueAgenciesFromCartoContacts({
            marqueId: id,
            createdById: session.user.id,
          });
        } catch (e) {
          console.warn("[contacts PATCH] sync agences:", e);
        }
      }

      return NextResponse.json({
        contact: updated,
        agencySync,
        awaitingResolved:
          awaitingResolved && awaitingResolved.resolvedCount > 0
            ? {
                resolvedCount: awaitingResolved.resolvedCount,
                sourceLabel: awaitingResolved.sourceLabel,
                message: `${awaitingResolved.resolvedCount} demande(s) débloquée(s) — ${awaitingResolved.sourceLabel}.`,
              }
            : null,
      });
    }

    return NextResponse.json(
      { error: "Aucun champ à mettre à jour." },
      { status: 400 }
    );
  } catch (error) {
    console.error("PATCH /api/marques/[id]/contacts:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Erreur serveur" },
      { status: 500 }
    );
  }
}

/**
 * DELETE → suppression d'un contact d'une marque (depuis la fiche marque).
 * Le contact à supprimer est passé via le paramètre `contactId`.
 */
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
    }

    const { id } = await params;
    const marque = await prisma.marque.findUnique({
      where: { id },
      select: { assignedToId: true },
    });
    if (
      !marque ||
      !canWriteMarqueContacts({
        role: session.user.role,
        userId: session.user.id,
        assignedToId: marque.assignedToId,
      })
    ) {
      return NextResponse.json({ error: "Permissions insuffisantes" }, { status: 403 });
    }

    const contactId = request.nextUrl.searchParams.get("contactId");
    if (!contactId) {
      return NextResponse.json({ error: "contactId requis." }, { status: 400 });
    }

    const contact = await prisma.marqueContact.findFirst({
      where: { id: contactId, marqueId: id },
      select: {
        id: true,
        email: true,
        outreachTargets: {
          where: { status: { not: "STOPPED" } },
          select: { id: true },
          take: 1,
        },
      },
    });
    if (!contact) {
      return NextResponse.json({ error: "Contact non trouvé." }, { status: 404 });
    }

    // Ne jamais supprimer un contact encore en cycle (sinon marqueContactId → null
    // via onDelete SetNull et la fiche affiche 0 en Outreach).
    if (contact.outreachTargets.length > 0) {
      return NextResponse.json(
        {
          error:
            "Ce contact est en cycle Outreach. Retire-le du cycle (ou fusionne la fiche) avant de le supprimer.",
        },
        { status: 409 }
      );
    }

    await prisma.marqueContact.delete({ where: { id: contact.id } });

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("DELETE /api/marques/[id]/contacts:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Erreur serveur" },
      { status: 500 }
    );
  }
}
