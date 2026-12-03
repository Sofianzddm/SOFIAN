import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAppSession } from "@/lib/getAppSession";
import {
  awaitingSourceKindForMission,
  formatAwaitingSourcesLabel,
  notifyAssistanteTmGiftReady,
  notifyCastingMarqueDebloquee,
} from "@/lib/resolve-awaiting-enrichissement";

/**
 * POST — retire une mission de la file d'enrichissement
 * (contacts prêts / traité). Notifie Casting (+ Assistante TM si gift).
 */
const ALLOWED = ["ADMIN", "CASTING_MANAGER", "HEAD_OF", "HEAD_OF_SALES", "BUSINESS_DEVELOPER"] as const;

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getAppSession(request);
    if (!session?.user?.id) {
      return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
    }
    if (!ALLOWED.includes((session.user.role || "") as (typeof ALLOWED)[number])) {
      return NextResponse.json({ error: "Permissions insuffisantes" }, { status: 403 });
    }

    const { id: missionId } = await params;
    const mission = await prisma.contactMission.findUnique({
      where: { id: missionId },
      select: {
        id: true,
        targetBrand: true,
        marqueId: true,
        campaignId: true,
        strategyReason: true,
        awaitingContactsCompletion: true,
        marque: { select: { nom: true } },
        campaign: {
          select: {
            id: true,
            title: true,
            events: {
              where: { type: "CREATED" },
              select: { type: true },
              take: 1,
            },
          },
        },
      },
    });
    if (!mission) {
      return NextResponse.json({ error: "Mission introuvable." }, { status: 404 });
    }

    await prisma.contactMission.update({
      where: { id: missionId },
      data: {
        awaitingContactsCompletion: false,
        // Validation manuelle : ne pas refiler auto tant qu’il reste ≥ 1 email.
        enrichissementWaivedAt: new Date(),
      },
    });

    const name = mission.marque?.nom || mission.targetBrand;
    if (mission.campaignId) {
      await prisma.prospectingCampaignEvent.create({
        data: {
          campaignId: mission.campaignId,
          type: "MARQUE_COMPLETION_RESOLVED",
          message: `${name} — contacts prêts (enrichissement)`,
          payload: {
            missionId,
            marqueId: mission.marqueId,
            marqueName: name,
            source: "resolve-enrichissement",
          },
          actorId: session.user.id,
        },
      });
    }

    const reason = String(mission.strategyReason || "");
    const source = awaitingSourceKindForMission({
      campaignId: mission.campaignId,
      strategyReason: reason,
      campaignHasCreatedEvent: (mission.campaign?.events?.length || 0) > 0,
    });
    const campaignTitle = mission.campaign?.title || null;
    const refMatch = reason.match(/\b(GIFT-\d{4}-\d+)\b/i);
    const giftReference = refMatch?.[1] || null;
    const sourceLabel = formatAwaitingSourcesLabel(
      [source],
      source === "projet" && campaignTitle ? [campaignTitle] : []
    );
    const resolvedByName =
      session.user.name?.trim() || session.user.email || null;
    const mail = await notifyCastingMarqueDebloquee({
      marqueName: name,
      sourceLabel,
      missions: [
        {
          missionId,
          brandName: name,
          source,
          campaignId: mission.campaignId,
          campaignTitle,
          giftReference,
        },
      ],
      actorId: session.user.id,
      resolvedByName,
    });

    let notifiedTo = mail.to;
    let mailSent = mail.sent;
    // Assistante TM uniquement si la marque est liée à un vrai gift.
    if (mission.marqueId) {
      const giftMail = await notifyAssistanteTmGiftReady({
        marqueId: mission.marqueId,
        marqueName: name,
        missions: [
          {
            missionId,
            brandName: name,
            source,
            campaignId: mission.campaignId,
            campaignTitle,
            giftReference,
          },
        ],
        actorId: session.user.id,
        resolvedByName,
      });
      mailSent = mailSent || giftMail.sent;
      notifiedTo = Array.from(new Set([...notifiedTo, ...giftMail.to]));
    }

    return NextResponse.json({
      ok: true,
      missionId,
      awaitingContactsCompletion: false,
      notifiedTo,
      mailSent,
      message: `${name} retirée de la file d'enrichissement.`,
    });
  } catch (error) {
    console.error("POST .../resolve-enrichissement:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Erreur serveur" },
      { status: 500 }
    );
  }
}
