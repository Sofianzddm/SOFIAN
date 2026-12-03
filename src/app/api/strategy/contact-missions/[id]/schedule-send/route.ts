import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAppSession } from "@/lib/getAppSession";
import {
  CASTING_SEND_DELAY_MS,
  preflightCastingSend,
} from "@/lib/casting-auto-send";
import { isValidForceReason } from "@/lib/contact-cooldown";

const ALLOWED_ROLES = ["HEAD_OF_SALES", "BUSINESS_DEVELOPER", "ADMIN", "HEAD_OF", "CASTING_MANAGER"] as const;
const FORCE_ROLES = ["CASTING_MANAGER", "ADMIN", "HEAD_OF", "HEAD_OF_SALES", "BUSINESS_DEVELOPER"] as const;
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
    const mission = await contactMissionModel.findUnique({ where: { id } });
    if (!mission) {
      return NextResponse.json({ error: "Mission introuvable." }, { status: 404 });
    }

    const { getMissionCastingGate } = await import("@/lib/brand-condensation");
    const gate = await getMissionCastingGate(id, { role });
    if (gate.blocked) {
      return NextResponse.json(
        {
          error: gate.message,
          code: gate.code,
          waveId: gate.waveId,
        },
        { status: 400 }
      );
    }

    const body = await request.json().catch(() => ({}));
    const force = body?.force === true;
    const forceReason =
      typeof body?.forceReason === "string" ? body.forceReason.trim() : "";

    if (force) {
      if (!FORCE_ROLES.includes(role as (typeof FORCE_ROLES)[number])) {
        return NextResponse.json(
          { error: "Seuls les casting managers peuvent forcer un envoi urgent." },
          { status: 403 }
        );
      }
      if (!isValidForceReason(forceReason)) {
        return NextResponse.json(
          {
            error:
              "Motif « projet urgent » obligatoire (min. 5 caractères) pour forcer l'envoi.",
            needsForceReason: true,
            canForce: true,
          },
          { status: 400 }
        );
      }
    }

    const preflight = await preflightCastingSend(
      {
        id: mission.id,
        draftEmailSubject: mission.draftEmailSubject,
        draftEmailBody: mission.draftEmailBody,
        clientContacts: mission.clientContacts,
        sentMessageIds: mission.sentMessageIds,
        talentId: mission.talentId,
        creatorName: mission.creatorName,
        marqueId: mission.marqueId,
        targetBrandKey: mission.targetBrandKey,
        targetBrand: mission.targetBrand,
      },
      { force }
    );
    if (!preflight.ok) {
      return NextResponse.json(
        { error: preflight.error, canForce: preflight.canForce === true },
        { status: 400 }
      );
    }

    // Si la mission est deja envoyee (cas reenvoi pour nouveaux contacts),
    // on ne redescend pas le stage en TO_SEND : on garde la carte dans
    // "Envoye" et on programme juste l'envoi additionnel.
    const wasAlreadySent = Boolean(mission.sentAt);
    const scheduledSendAt = new Date(Date.now() + CASTING_SEND_DELAY_MS);
    const updated = await contactMissionModel.update({
      where: { id },
      data: {
        ...(wasAlreadySent
          ? {}
          : { stage: "TO_SEND" as const, status: "APPROVED_BY_SALES" as const }),
        scheduledSendAt,
        sendError: null,
        forceSend: force,
      },
    });

    if (force) {
      console.info(
        `[casting-force] mission=${id} by=${session.user.email || session.user.id} ` +
          `role=${role} reason=${JSON.stringify(forceReason)} ` +
          `brand=${mission.targetBrand || ""} contacts=${preflight.contacts.length}`
      );
    }

    try {
      const { logUserActivity } = await import("@/lib/user-activity-log");
      logUserActivity({
        userId: session.user.id,
        action: "MAIL_SCHEDULED",
        module: "casting",
        summary: `Envoi planifié — ${mission.creatorName} × ${mission.targetBrand}`,
        path: `/api/strategy/contact-missions/${id}/schedule-send`,
        method: "POST",
        meta: {
          missionId: id,
          talent: mission.creatorName,
          brand: mission.targetBrand,
          scheduledSendAt: scheduledSendAt.toISOString(),
          force,
          forceReason: force ? forceReason : undefined,
        },
      });
    } catch {
      /* ignore */
    }

    return NextResponse.json({
      mission: updated,
      scheduledSendAt: scheduledSendAt.toISOString(),
      delayMs: CASTING_SEND_DELAY_MS,
      reachableContacts: preflight.contacts.length,
      blockedContacts: preflight.blockedContacts || [],
      canForceMore: (preflight.blockedContacts || []).length > 0 && !force,
    });
  } catch (error) {
    console.error("POST /api/strategy/contact-missions/[id]/schedule-send:", error);
    return NextResponse.json({ error: "Erreur serveur" }, { status: 500 });
  }
}
