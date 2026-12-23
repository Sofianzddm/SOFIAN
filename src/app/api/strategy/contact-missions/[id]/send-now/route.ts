import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAppSession } from "@/lib/getAppSession";
import { executeCastingSend } from "@/lib/casting-auto-send";

const ALLOWED_ROLES = ["HEAD_OF_SALES", "BUSINESS_DEVELOPER", "ADMIN", "HEAD_OF", "CASTING_MANAGER"] as const;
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
        sentAt: true,
        scheduledSendAt: true,
        stage: true,
      },
    });
    if (!mission) {
      return NextResponse.json({ error: "Mission introuvable." }, { status: 404 });
    }

    const { getMissionCastingGate } = await import("@/lib/brand-condensation");
    const gate = await getMissionCastingGate(id, { role });
    if (gate.blocked) {
      return NextResponse.json(
        { error: gate.message, code: gate.code, waveId: gate.waveId },
        { status: 400 }
      );
    }

    if (!mission.scheduledSendAt) {
      return NextResponse.json(
        { error: "Aucun envoi planifie (annulation deja effectuee ?)." },
        { status: 409 }
      );
    }
    // Un envoi programmé loin dans le futur attend le cron / le timer client.
    if (mission.scheduledSendAt.getTime() > Date.now() + 60_000) {
      return NextResponse.json(
        {
          error: "Envoi programmé pour plus tard.",
          scheduledSendAt: mission.scheduledSendAt.toISOString(),
        },
        { status: 409 }
      );
    }
    // NB : on n'interdit plus le cas `mission.sentAt` defini : c'est le
    // scenario "j'ajoute un contact apres l'envoi initial" et seules les
    // adresses non encore contactees recevront le mail (cf. executeCastingSend).

    const outcome = await executeCastingSend(id);

    try {
      const { logUserActivity } = await import("@/lib/user-activity-log");
      const detail = await contactMissionModel.findUnique({
        where: { id },
        select: { creatorName: true, targetBrand: true },
      });
      const label = detail
        ? `${detail.creatorName} × ${detail.targetBrand}`
        : id;
      logUserActivity({
        userId: session.user.id,
        action: "MAIL_SENT",
        module: "casting",
        summary: `Envoi casting — ${label} (${outcome.succeeded}/${outcome.attempted})`,
        path: `/api/strategy/contact-missions/${id}/send-now`,
        method: "POST",
        meta: {
          missionId: id,
          talent: detail?.creatorName,
          brand: detail?.targetBrand,
          attempted: outcome.attempted,
          succeeded: outcome.succeeded,
          failed: outcome.failed,
        },
      });
    } catch {
      /* ignore */
    }

    return NextResponse.json({
      ok: outcome.succeeded > 0,
      attempted: outcome.attempted,
      succeeded: outcome.succeeded,
      failed: outcome.failed,
      errors: outcome.errors,
    });
  } catch (error) {
    console.error("POST /api/strategy/contact-missions/[id]/send-now:", error);
    const message = error instanceof Error ? error.message : "Erreur serveur";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
