import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import {
  findOrCreatePartnerByName,
  linkPartnerToMarque,
  unlinkPartnerFromMarque,
} from "@/lib/agency-partner";

const LINK_ROLES = [
  "ADMIN",
  "HEAD_OF",
  "HEAD_OF_INFLUENCE",
  "HEAD_OF_SALES",
  "BUSINESS_DEVELOPER",
  "CASTING_MANAGER",
] as const;

/**
 * POST — lier une agence à cette marque
 * Body: { partnerId?: string, partnerName?: string }
 * DELETE — ?partnerId=
 */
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

    const { id: marqueId } = await params;
    const body = (await request.json().catch(() => ({}))) as {
      partnerId?: string;
      partnerName?: string;
    };

    const marque = await prisma.marque.findUnique({
      where: { id: marqueId },
      select: { id: true, nom: true },
    });
    if (!marque) {
      return NextResponse.json({ error: "Marque introuvable" }, { status: 404 });
    }

    let partnerId = String(body.partnerId || "").trim();
    let partnerName = String(body.partnerName || "").trim();

    if (!partnerId && partnerName) {
      const created = await findOrCreatePartnerByName(partnerName, userId);
      partnerId = created.id;
      partnerName = created.name;
    }

    if (!partnerId) {
      return NextResponse.json(
        { error: "partnerId ou partnerName requis" },
        { status: 400 }
      );
    }

    const partner = await prisma.partner.findUnique({
      where: { id: partnerId },
      select: { id: true, name: true, slug: true, market: true },
    });
    if (!partner) {
      return NextResponse.json({ error: "Agence introuvable" }, { status: 404 });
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
      partner,
      message: linked.created
        ? `${partner.name} liée à ${marque.nom}`
        : `${partner.name} était déjà liée`,
    });
  } catch (error) {
    console.error("POST /api/marques/[id]/partners:", error);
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

    const { id: marqueId } = await params;
    const partnerId = String(
      request.nextUrl.searchParams.get("partnerId") || ""
    ).trim();
    if (!partnerId) {
      return NextResponse.json({ error: "partnerId requis" }, { status: 400 });
    }

    const result = await unlinkPartnerFromMarque({ marqueId, partnerId });
    return NextResponse.json({
      ok: true,
      removed: result.removed,
      message: result.removed ? "Lien retiré" : "Lien déjà absent",
    });
  } catch (error) {
    console.error("DELETE /api/marques/[id]/partners:", error);
    return NextResponse.json({ error: "Erreur serveur" }, { status: 500 });
  }
}
