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
    const recipientEmail = String(body?.recipientEmail || "")
      .trim()
      .toLowerCase();
    const onlyRecipient =
      recipientEmail.includes("@") ? recipientEmail : null;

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

    // QC indiv bloquant : revue manuelle + cohérence commercial / kits.
    try {
      const snap =
        mission.castingResearchSnapshot &&
        typeof mission.castingResearchSnapshot === "object"
          ? (mission.castingResearchSnapshot as Record<string, unknown>)
          : null;
      const isIndiv =
        snap?.indivPipeline === true ||
        String(snap?.promptVersion || "").startsWith("indiv-sales") ||
        Boolean(snap?.senderVoice);
      if (isIndiv) {
        const {
          isIndivQcBlockingSend,
          assessIndivSalesSecurity,
          hasBlockingIndivSecurityIssue,
          rewriteLocalhostKitUrlsInHtml,
          enforceIndivSenderIdentityInHtml,
        } = await import("@/lib/indiv-sales-copy");
        const { resolveIndivAssignedSender } = await import(
          "@/lib/indiv-sales-copy/mission-sender-server"
        );
        if (isIndivQcBlockingSend(mission.castingResearchSnapshot)) {
          return NextResponse.json(
            {
              error:
                "Brouillon en revue QC indiv — valide-le manuellement avant de planifier l’envoi.",
              code: "INDIV_QC_REVIEW_REQUIRED",
              needsManualReview: true,
            },
            { status: 400 }
          );
        }
        const {
          isSalesWritingAgentMission,
          evaluateSwaMissionSendReadiness,
          resolveSwaRecipientDrafts,
        } = await import("@/lib/sales-writing-agent/recipient-drafts");
        // SWA : QC technique / NEEDS_REWRITE non contournable par validation CI humaine.
        if (isSalesWritingAgentMission(snap)) {
          const readiness = evaluateSwaMissionSendReadiness({
            snap,
            clientContacts: mission.clientContacts,
          });
          if (!readiness.canShowReadyToSend) {
            return NextResponse.json(
              {
                error:
                  readiness.blockingReasons[0] ||
                  "Brouillons SWA non envoyables.",
                code: "SWA_SEND_BLOCKED",
                blockingReasons: readiness.blockingReasons,
              },
              { status: 400 }
            );
          }
        }
        // Rédaction manuelle sans analyse commerciale : ne bloque pas sur les gates CI.
        const hasCommercialIntel =
          snap?.commercialIntelligence &&
          typeof snap.commercialIntelligence === "object";
        if (hasCommercialIntel) {
          const {
            resolveCommercialSendGatesFromSnapshot,
            assertCanSendCommercial,
          } = await import("@/lib/commercial-intelligence-agent/send-gates");
          const ciGates = resolveCommercialSendGatesFromSnapshot(snap);
          const sendGate = assertCanSendCommercial(ciGates);
          if (!sendGate.ok) {
            return NextResponse.json(
              {
                error: sendGate.error,
                code: sendGate.code,
                requiresHumanApproval: sendGate.requiresHumanApproval === true,
                blockingReasons:
                  sendGate.blockingReasons || ciGates.blockingReasons,
                cooldownUntil: sendGate.cooldownUntil ?? ciGates.cooldownUntil,
                canDraft: ciGates.canDraft,
                canSend: ciGates.canSend,
              },
              { status: 400 }
            );
          }
        }
        const assigned = await resolveIndivAssignedSender({
          contactMissionId: mission.id,
          marqueId: mission.marqueId,
        });
        const lang =
          String(mission.draftLanguage || "").toLowerCase() === "en"
            ? "en"
            : "fr";
        const bodies = isSalesWritingAgentMission(snap)
          ? resolveSwaRecipientDrafts({
              snap,
              clientContacts: mission.clientContacts,
            }).map((d) => ({
              subject: d.subject,
              body: d.bodyHtml,
            }))
          : [
              {
                subject: String(mission.draftEmailSubject || ""),
                body: String(mission.draftEmailBody || ""),
              },
            ];
        for (const item of bodies) {
          let bodyHtml = rewriteLocalhostKitUrlsInHtml(item.body);
          bodyHtml = enforceIndivSenderIdentityInHtml(
            bodyHtml,
            assigned.ownerFirstname,
            lang
          );
          const sec = assessIndivSalesSecurity(
            `${item.subject}\n${bodyHtml}`,
            { stage: "send", assignedSender: assigned, language: lang }
          );
          if (hasBlockingIndivSecurityIssue(sec)) {
            return NextResponse.json(
              {
                error: `Contrôles techniques bloquants : ${sec
                  .filter((i) => i.blocking)
                  .map((i) => i.message)
                  .join(" · ")}`,
                code: "INDIV_TECH_BLOCK",
              },
              { status: 400 }
            );
          }
        }
      }
      } catch {
      /* soft hors contrôles indiv explicites déjà retournés */
    }

    const allContacts = Array.isArray(mission.clientContacts)
      ? mission.clientContacts
      : [];
    const scopedContacts = onlyRecipient
      ? allContacts.filter(
          (c: { email?: string }) =>
            String(c?.email || "")
              .trim()
              .toLowerCase() === onlyRecipient
        )
      : allContacts;
    if (onlyRecipient && scopedContacts.length === 0) {
      return NextResponse.json(
        {
          error: `Contact ${onlyRecipient} introuvable sur la mission.`,
        },
        { status: 400 }
      );
    }

    const preflight = await preflightCastingSend(
      {
        id: mission.id,
        draftEmailSubject: mission.draftEmailSubject,
        draftEmailBody: mission.draftEmailBody,
        clientContacts: scopedContacts,
        castingResearchSnapshot: mission.castingResearchSnapshot,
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
    const prevSnap =
      mission.castingResearchSnapshot &&
      typeof mission.castingResearchSnapshot === "object"
        ? (mission.castingResearchSnapshot as Record<string, unknown>)
        : {};
    const prevPending = Array.isArray(prevSnap.pendingSendEmails)
      ? (prevSnap.pendingSendEmails as unknown[])
          .map((e) => String(e || "").trim().toLowerCase())
          .filter((e) => e.includes("@"))
      : [];
    const prevDrafts =
      prevSnap.pendingSendDrafts &&
      typeof prevSnap.pendingSendDrafts === "object" &&
      !Array.isArray(prevSnap.pendingSendDrafts)
        ? { ...(prevSnap.pendingSendDrafts as Record<string, unknown>) }
        : {};
    const draftSubject = String(mission.draftEmailSubject || "").trim();
    const draftBody = String(mission.draftEmailBody || "").trim();
    const updated = await contactMissionModel.update({
      where: { id },
      data: {
        ...(wasAlreadySent
          ? {}
          : { stage: "TO_SEND" as const, status: "APPROVED_BY_SALES" as const }),
        scheduledSendAt,
        sendError: null,
        forceSend: force,
        ...(onlyRecipient
          ? {
              castingResearchSnapshot: {
                ...prevSnap,
                // File d’attente : plusieurs clients = mails distincts, sans écraser.
                pendingSendEmails: Array.from(
                  new Set([...prevPending, onlyRecipient])
                ),
                pendingSendDrafts: {
                  ...prevDrafts,
                  [onlyRecipient]: {
                    subject: draftSubject,
                    bodyHtml: draftBody,
                  },
                },
              },
            }
          : {}),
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
