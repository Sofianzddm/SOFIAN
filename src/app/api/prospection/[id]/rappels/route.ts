import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAppSession } from "@/lib/getAppSession";
import { sendProspectionRappelsForFichier } from "@/lib/prospection-rappels";

const ADMIN_ROLES = ["ADMIN", "HEAD_OF_INFLUENCE"] as const;

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getAppSession(request);
    if (!session?.user) {
      return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
    }

    const { id } = await params;
    const actorId = session.user.id;
    const actorRole = (session.user.role || "") as string;

    const fichier = await prisma.fichierProspection.findUnique({
      where: { id },
      select: { id: true, userId: true },
    });

    if (!fichier) {
      return NextResponse.json({ error: "Fichier introuvable" }, { status: 404 });
    }

    const canSeeAll = ADMIN_ROLES.includes(
      actorRole as (typeof ADMIN_ROLES)[number]
    );
    const isOwner = fichier.userId === actorId;
    if (!canSeeAll && !isOwner) {
      return NextResponse.json({ error: "Accès refusé" }, { status: 403 });
    }

    const result = await sendProspectionRappelsForFichier(id, { actorId });

    return NextResponse.json({
      success: true,
      sent: result.sent,
      dueCount: result.dueCount,
    });
  } catch (error) {
    console.error("Erreur POST /api/prospection/[id]/rappels:", error);
    return NextResponse.json(
      { error: "Erreur lors de l'envoi des rappels prospection" },
      { status: 500 }
    );
  }
}
