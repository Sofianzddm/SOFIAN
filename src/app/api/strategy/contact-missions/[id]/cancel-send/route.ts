import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAppSession } from "@/lib/getAppSession";

const ALLOWED_ROLES = [
  "HEAD_OF_SALES",
  "BUSINESS_DEVELOPER",
  "ADMIN",
  "HEAD_OF",
  "CASTING_MANAGER",
] as const;
const contactMissionModel = (prisma as unknown as { contactMission: any }).contactMission;

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getAppSession(request);
    if (!session?.user) {
      return NextResponse.json({ error: "Non autorise" }, { status: 401 });
    }
    const role = session.user.role || "";
    if (!ALLOWED_ROLES.includes(role as (typeof ALLOWED_ROLES)[number])) {
      return NextResponse.json({ error: "Permissions insuffisantes" }, { status: 403 });
    }

    const { id } = await params;
    const mission = await contactMissionModel.findUnique({
      where: { id },
      select: {
        id: true,
        stage: true,
        scheduledSendAt: true,
        sentAt: true,
        castingResearchSnapshot: true,
      },
    });
    if (!mission) {
      return NextResponse.json({ error: "Mission introuvable." }, { status: 404 });
    }

    if (!mission.scheduledSendAt) {
      return NextResponse.json(
        { error: "Aucun envoi planifie pour cette mission." },
        { status: 409 }
      );
    }

    // Renvoi post-envoi (nouveaux contacts) : on annule seulement le
    // scheduledSendAt, sans redescendre le stage ni toucher a sentAt.
    // Toujours vider la file pending sinon un prochain schedule-send
    // réinjecte les anciens destinataires annulés.
    const wasAlreadySent = Boolean(mission.sentAt);
    const prevSnap =
      mission.castingResearchSnapshot &&
      typeof mission.castingResearchSnapshot === "object"
        ? (mission.castingResearchSnapshot as Record<string, unknown>)
        : {};
    const nextSnap = {
      ...prevSnap,
      pendingSendEmails: [],
      pendingSendDrafts: {},
    };

    const updated = await contactMissionModel.update({
      where: { id },
      data: wasAlreadySent
        ? {
            scheduledSendAt: null,
            castingResearchSnapshot: nextSnap,
          }
        : {
            scheduledSendAt: null,
            stage: "DRAFTED_FOR_VALIDATION",
            status: "EMAIL_DRAFTED",
            castingResearchSnapshot: nextSnap,
          },
    });

    return NextResponse.json({
      mission: updated,
      cancelledAdditional: wasAlreadySent,
    });
  } catch (error) {
    console.error("POST /api/strategy/contact-missions/[id]/cancel-send:", error);
    return NextResponse.json({ error: "Erreur serveur" }, { status: 500 });
  }
}
