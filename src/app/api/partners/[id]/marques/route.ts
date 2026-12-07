import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import {
  linkPartnerToMarque,
  unlinkPartnerFromMarque,
} from "@/lib/agency-partner";

const VIEW_ROLES = [
  "ADMIN",
  "HEAD_OF",
  "HEAD_OF_INFLUENCE",
  "HEAD_OF_SALES",
  "BUSINESS_DEVELOPER",
  "CASTING_MANAGER",
  "CM",
] as const;

const LINK_ROLES = [
  "ADMIN",
  "HEAD_OF",
  "HEAD_OF_INFLUENCE",
  "HEAD_OF_SALES",
  "BUSINESS_DEVELOPER",
  "CASTING_MANAGER",
] as const;

/**
 * GET  — marques CRM accompagnées par cette agence
 * POST — lier une marque { marqueId }
 * DELETE — retirer le lien ?marqueId=
 */
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json({ error: "Non authentifié" }, { status: 401 });
    }
    const role = (session.user as { role?: string }).role || "";
    if (!VIEW_ROLES.includes(role as (typeof VIEW_ROLES)[number])) {
      return NextResponse.json({ error: "Accès refusé" }, { status: 403 });
    }

    const { id: partnerId } = await params;
    const partner = await prisma.partner.findUnique({
      where: { id: partnerId },
      select: { id: true },
    });
    if (!partner) {
      return NextResponse.json({ error: "Agence introuvable" }, { status: 404 });
    }

    const links = await prisma.marquePartner.findMany({
      where: { partnerId },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        source: true,
        createdAt: true,
        marque: {
          select: {
            id: true,
            nom: true,
            slug: true,
            secteur: true,
            ville: true,
            siteWeb: true,
          },
        },
      },
    });

    return NextResponse.json({
      marques: links.map((l) => ({
        linkId: l.id,
        source: l.source,
        createdAt: l.createdAt,
        ...l.marque,
      })),
    });
  } catch (error) {
    console.error("GET /api/partners/[id]/marques:", error);
    return NextResponse.json({ error: "Erreur serveur" }, { status: 500 });
  }
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json({ error: "Non authentifié" }, { status: 401 });
    }
    const role = (session.user as { role?: string }).role || "";
    const userId = (session.user as { id?: string }).id || null;
    if (!LINK_ROLES.includes(role as (typeof LINK_ROLES)[number])) {
      return NextResponse.json({ error: "Permissions insuffisantes" }, { status: 403 });
    }

    const { id: partnerId } = await params;
    const body = (await request.json().catch(() => ({}))) as {
      marqueId?: string;
    };
    const marqueId = String(body.marqueId || "").trim();
    if (!marqueId) {
      return NextResponse.json({ error: "marqueId requis" }, { status: 400 });
    }

    const [partner, marque] = await Promise.all([
      prisma.partner.findUnique({ where: { id: partnerId }, select: { id: true, name: true } }),
      prisma.marque.findUnique({
        where: { id: marqueId },
        select: { id: true, nom: true, slug: true, secteur: true, ville: true, siteWeb: true },
      }),
    ]);
    if (!partner) {
      return NextResponse.json({ error: "Agence introuvable" }, { status: 404 });
    }
    if (!marque) {
      return NextResponse.json({ error: "Marque introuvable" }, { status: 404 });
    }

    const linked = await linkPartnerToMarque({
      marqueId,
      partnerId,
      source: "MANUAL",
      createdById: userId,
    });

    return NextResponse.json({
      ok: true,
      created: linked.created,
      linkId: linked.id,
      marque,
      message: linked.created
        ? `${marque.nom} liée à ${partner.name}`
        : `${marque.nom} était déjà liée`,
    });
  } catch (error) {
    console.error("POST /api/partners/[id]/marques:", error);
    return NextResponse.json({ error: "Erreur serveur" }, { status: 500 });
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json({ error: "Non authentifié" }, { status: 401 });
    }
    const role = (session.user as { role?: string }).role || "";
    if (!LINK_ROLES.includes(role as (typeof LINK_ROLES)[number])) {
      return NextResponse.json({ error: "Permissions insuffisantes" }, { status: 403 });
    }

    const { id: partnerId } = await params;
    const marqueId = String(
      request.nextUrl.searchParams.get("marqueId") || ""
    ).trim();
    if (!marqueId) {
      return NextResponse.json({ error: "marqueId requis" }, { status: 400 });
    }

    const result = await unlinkPartnerFromMarque({ marqueId, partnerId });
    return NextResponse.json({
      ok: true,
      removed: result.removed,
      message: result.removed ? "Lien retiré" : "Lien déjà absent",
    });
  } catch (error) {
    console.error("DELETE /api/partners/[id]/marques:", error);
    return NextResponse.json({ error: "Erreur serveur" }, { status: 500 });
  }
}
