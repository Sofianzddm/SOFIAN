import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import prisma from "@/lib/prisma";
import { canWriteMarqueCrm } from "@/lib/marque-crm-access";
import { isMarquePortfolioRole } from "@/lib/marque-portfolio";
import { resolvePortfolioSender } from "@/lib/marque-portfolio-server";
import { findOrCreateMarque } from "@/lib/marque-resolver";

type RouteContext = { params: Promise<{ id: string }> };

function canAssignPortfolio(role: string | undefined | null): boolean {
  return canWriteMarqueCrm(role) || role === "CASTING_MANAGER";
}

/**
 * PATCH — Attribue la marque FR au portefeuille Leyna ou Joey.
 * Body: { assignedToId: string | null, marqueIdBe?: string }
 * `id` peut être une Marque FR **ou** une BeneluxCompany (annuaire BE) :
 * dans ce cas on rattache / crée la fiche FR liée puis on attribue.
 * Si marqueIdBe (ou fiches BE déjà linkedMarqueId) : garantit le lien FR↔BE
 * pour que le portefeuille s’applique aussi à la fiche Benelux liée.
 * Sync aussi `fromEmail` sur les targets outreach FR (+ BE liés).
 */
export async function PATCH(request: NextRequest, { params }: RouteContext) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
    }
    if (!canAssignPortfolio(session.user.role)) {
      return NextResponse.json({ error: "Permissions insuffisantes" }, { status: 403 });
    }

    const { id: rawId } = await params;
    const body = (await request.json().catch(() => ({}))) as {
      assignedToId?: string | null;
      /** Fiche Benelux à (re)lier explicitement à cette marque FR. */
      marqueIdBe?: string | null;
    };

    if (!("assignedToId" in body)) {
      return NextResponse.json(
        { error: "assignedToId requis (string ou null)" },
        { status: 400 }
      );
    }

    const assignedToId =
      body.assignedToId === null || body.assignedToId === ""
        ? null
        : String(body.assignedToId).trim();

    if (assignedToId) {
      const owner = await prisma.user.findFirst({
        where: { id: assignedToId, actif: true },
        select: { id: true, role: true, prenom: true, nom: true, email: true },
      });
      if (!owner || !isMarquePortfolioRole(owner.role)) {
        return NextResponse.json(
          {
            error:
              "L’assignation doit viser Leyna (Head of Sales) ou Joey (Business Developer).",
          },
          { status: 400 }
        );
      }
    }

    // Résoudre FR : id Marque, sinon BeneluxCompany → fiche FR liée / créée.
    let id = rawId;
    const existing = await prisma.marque.findUnique({
      where: { id: rawId },
      select: { id: true },
    });
    if (!existing) {
      const beCompany = await prisma.beneluxCompany.findUnique({
        where: { id: rawId },
        select: {
          id: true,
          nom: true,
          secteur: true,
          siteWeb: true,
          ville: true,
          linkedMarqueId: true,
        },
      });
      if (!beCompany) {
        return NextResponse.json({ error: "Marque introuvable" }, { status: 404 });
      }
      if (beCompany.linkedMarqueId) {
        id = beCompany.linkedMarqueId;
      } else {
        const resolved = await findOrCreateMarque({
          name: beCompany.nom,
          source: "MANUAL",
          createDefaults: {
            secteur: beCompany.secteur,
            siteWeb: beCompany.siteWeb,
            ville: beCompany.ville,
            pays: "Belgique",
          },
        });
        id = resolved.marqueId;
        await prisma.beneluxCompany.update({
          where: { id: beCompany.id },
          data: { linkedMarqueId: id },
        });
      }
    }

    const marqueIdBe = String(body.marqueIdBe || "").trim() || null;
    if (marqueIdBe) {
      const be = await prisma.beneluxCompany.findUnique({
        where: { id: marqueIdBe },
        select: { id: true },
      });
      if (!be) {
        return NextResponse.json(
          { error: "Fiche Benelux introuvable" },
          { status: 404 }
        );
      }
      await prisma.beneluxCompany.update({
        where: { id: marqueIdBe },
        data: { linkedMarqueId: id },
      });
    }

    // Même portefeuille sur les 2 marchés : rattache les homonymes BE
    // pas encore liés (ex. Dreame FR + Dreame BE) pour qu’ils partagent
    // le même assignedTo (stocké uniquement sur la fiche FR).
    const frMarque = await prisma.marque.findUnique({
      where: { id },
      select: { nom: true },
    });
    if (frMarque?.nom) {
      await prisma.beneluxCompany.updateMany({
        where: {
          linkedMarqueId: null,
          nom: { equals: frMarque.nom, mode: "insensitive" },
        },
        data: { linkedMarqueId: id },
      });
    }

    // Toute fiche BE déjà liée reste liée ; on compte pour le feedback UI.
    const linkedBe = await prisma.beneluxCompany.findMany({
      where: { linkedMarqueId: id },
      select: { id: true, nom: true },
    });

    const marque = await prisma.marque.update({
      where: { id },
      data: { assignedToId },
      select: {
        id: true,
        assignedToId: true,
        assignedTo: {
          select: {
            id: true,
            prenom: true,
            nom: true,
            email: true,
            role: true,
          },
        },
      },
    });

    // Boîte d’envoi = owner portefeuille (Joey / Leyna) → sync targets cycle.
    const sender = await resolvePortfolioSender(id);
    const fromEmail = sender.fromEmail.trim().toLowerCase() || null;
    const frUpdated = await prisma.outreachTarget.updateMany({
      where: { marqueId: id },
      data: { fromEmail },
    });
    let beUpdated = 0;
    if (linkedBe.length > 0) {
      const beRes = await prisma.beneluxOutreachTarget.updateMany({
        where: { companyId: { in: linkedBe.map((b) => b.id) } },
        data: { fromEmail },
      });
      beUpdated = beRes.count;
    }

    return NextResponse.json({
      ...marque,
      fromEmail,
      ownerFirstname: sender.ownerFirstname,
      targetsSynced: { fr: frUpdated.count, benelux: beUpdated },
      linkedBenelux: linkedBe,
      appliedToBenelux: linkedBe.length > 0,
    });
  } catch (error) {
    console.error("PATCH marque assign:", error);
    return NextResponse.json({ error: "Erreur serveur" }, { status: 500 });
  }
}
