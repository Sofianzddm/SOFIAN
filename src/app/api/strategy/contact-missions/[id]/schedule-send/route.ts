import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAppSession } from "@/lib/getAppSession";
import {
  CASTING_SEND_DELAY_MS,
  preflightCastingSend,
} from "@/lib/casting-auto-send";
import { isValidForceReason } from "@/lib/contact-cooldown";
import {
  isDeferredSchedule,
  parseScheduledAtInput,
  scheduledAtInPastError,
} from "@/lib/paris-datetime";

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
    // Clic explicite « Envoyer » Rédiger (body.humanSendAck) = revue humaine soft.
    const humanSendAck = body?.humanSendAck === true;
    const requestedAt = parseScheduledAtInput(body?.scheduledAt);
    if (body?.scheduledAt && !requestedAt) {
      return NextResponse.json(
        { error: "Date / heure d'envoi invalide." },
        { status: 400 }
      );
    }
    if (requestedAt) {
      const past = scheduledAtInPastError(requestedAt);
      if (past) {
        return NextResponse.json({ error: past }, { status: 400 });
      }
    }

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
        if (
          !humanSendAck &&
          isIndivQcBlockingSend(mission.castingResearchSnapshot)
        ) {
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
        // SWA : hard blocks (QC / NEEDS_REWRITE / canSendCandidate) restent ;
        // soft (revue manuelle / CI) levés si humanSendAck + scope destinataire.
        if (isSalesWritingAgentMission(snap)) {
          const readiness = evaluateSwaMissionSendReadiness({
            snap,
            clientContacts: mission.clientContacts,
            emails: onlyRecipient ? [onlyRecipient] : undefined,
            humanSendAck,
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
        // Avec humanSendAck, l’approbation est persistée plus bas avant send-now.
        const hasCommercialIntel =
          snap?.commercialIntelligence &&
          typeof snap.commercialIntelligence === "object";
        if (hasCommercialIntel && !humanSendAck) {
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
            })
              .filter(
                (d) => !onlyRecipient || d.email === onlyRecipient
              )
              .map((d) => ({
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
      { force, humanSendAck }
    );
    if (!preflight.ok) {
      return NextResponse.json(
        { error: preflight.error, canForce: preflight.canForce === true },
        { status: 400 }
      );
    }

    // Ne PAS basculer en TO_SEND : le CASTING_MANAGER ne voit que
    // TO_DRAFT / DRAFTED — un stage TO_SEND faisait disparaître la carte
    // pendant le timer 30s. On pose scheduledSendAt ; send-now → SENT.
    const scheduledSendAt =
      requestedAt && isDeferredSchedule(requestedAt)
        ? requestedAt
        : new Date(Date.now() + CASTING_SEND_DELAY_MS);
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
    // Toujours figer la file : send-now n’envoie QUE pendingSendEmails
    // (jamais tous les clientContacts si Louise est décochée).
    const emailsToQueue = scopedContacts
      .map((c: { email?: string }) =>
        String(c?.email || "")
          .trim()
          .toLowerCase()
      )
      .filter((e: string) => e.includes("@"));
    if (emailsToQueue.length === 0) {
      return NextResponse.json(
        { error: "Aucun contact à planifier." },
        { status: 400 }
      );
    }
    const nextDrafts: Record<string, unknown> = { ...prevDrafts };
    for (const e of emailsToQueue) {
      nextDrafts[e] = {
        subject: draftSubject,
        bodyHtml: draftBody,
      };
    }

    // Persiste l’ack humain pour que send-now (30s) ne rebloque pas sur
    // needsManualReview / CI canSend — uniquement soft, hard blocks déjà OK.
    let nextSnap: Record<string, unknown> = {
      ...prevSnap,
      pendingSendEmails: Array.from(
        new Set([...prevPending, ...emailsToQueue])
      ),
      pendingSendDrafts: nextDrafts,
    };
    if (humanSendAck) {
      nextSnap = {
        ...nextSnap,
        needsManualReview: false,
        manualReviewAcknowledged: true,
        manualReviewAcknowledgedAt: new Date().toISOString(),
        manualReviewAcknowledgedBy: session.user.id,
        draftFailure: null,
        commercialSendHold: null,
      };
      const prevRecipientDrafts = Array.isArray(prevSnap.recipientDrafts)
        ? (prevSnap.recipientDrafts as Record<string, unknown>[])
        : [];
      if (prevRecipientDrafts.length > 0) {
        const queued = new Set(emailsToQueue);
        nextSnap.recipientDrafts = prevRecipientDrafts.map((d) => {
          const em = String(d?.email || "")
            .trim()
            .toLowerCase();
          if (!queued.has(em)) return d;
          return { ...d, needsManualReview: false };
        });
      }
      const hasCommercialIntel =
        prevSnap.commercialIntelligence &&
        typeof prevSnap.commercialIntelligence === "object";
      if (hasCommercialIntel) {
        try {
          const {
            resolveCommercialSendGatesFromSnapshot,
            buildCommercialApprovalRecord,
            appendCommercialApprovalToSnap,
            assertCanDraftCommercial,
          } = await import("@/lib/commercial-intelligence-agent/send-gates");
          const gatesBefore = resolveCommercialSendGatesFromSnapshot(nextSnap);
          const draftOk = assertCanDraftCommercial(gatesBefore);
          if (draftOk.ok) {
            const ci =
              nextSnap.commercialIntelligence &&
              typeof nextSnap.commercialIntelligence === "object"
                ? (nextSnap.commercialIntelligence as Record<string, unknown>)
                : {};
            const ctx = (ci.context || {}) as Record<string, unknown>;
            const glo = (ci.global || {}) as Record<string, unknown>;
            const justification = `Envoi Rédiger · ${emailsToQueue.join(", ")}`;
            const approval = buildCommercialApprovalRecord({
              userId: session.user.id,
              userEmail: session.user.email || null,
              userName: session.user.name || null,
              justification,
              decision: String(
                ctx.decision || glo.decision || gatesBefore.decision || ""
              ),
              pressure: String(
                ctx.commercialPressure || glo.commercialPressure || ""
              ),
            });
            nextSnap = appendCommercialApprovalToSnap(nextSnap, approval);
          }
        } catch {
          /* soft : send-now revalidera si besoin */
        }
      }
    }

    const updated = await contactMissionModel.update({
      where: { id },
      data: {
        scheduledSendAt,
        sendError: null,
        forceSend: force,
        castingResearchSnapshot: nextSnap,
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
      delayMs: Math.max(0, scheduledSendAt.getTime() - Date.now()),
      reachableContacts: preflight.contacts.length,
      blockedContacts: preflight.blockedContacts || [],
      canForceMore: (preflight.blockedContacts || []).length > 0 && !force,
    });
  } catch (error) {
    console.error("POST /api/strategy/contact-missions/[id]/schedule-send:", error);
    return NextResponse.json({ error: "Erreur serveur" }, { status: 500 });
  }
}
