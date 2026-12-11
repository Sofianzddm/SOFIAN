import type { RhLeaveAccount, RhRequestType } from "@prisma/client";
import prisma from "@/lib/prisma";
import {
  BALANCE_ACCOUNTS,
  roundLeaveDays,
} from "@/lib/rh/calculations";
import { creditLeaveBalance } from "@/lib/rh/leave";
import {
  adminCancelTimesheet,
  syncTimesheetAbsencesForDates,
} from "@/lib/rh/timesheet";
import {
  notifyRhRequestCancelled,
  notifyRhRequestCreated,
  notifyRhDecision,
} from "@/lib/rh/notify";
import { createRhRequest, writeRhAudit } from "@/lib/rh/workflow";

const CANCELABLE_TYPES = new Set<RhRequestType>([
  "LEAVE",
  "UNPAID_LEAVE",
  "TIMESHEET",
  "CANCEL_REQUEST",
]);

const CANCEL_REQUEST_TARGETS = new Set<RhRequestType>([
  "LEAVE",
  "UNPAID_LEAVE",
  "TIMESHEET",
]);

/** Annule une demande CP / sans solde / feuille (HS). */
export async function cancelRhRequest(params: {
  requestId: string;
  actorId: string;
  /** true = manager/HR ; false = le collaborateur propriétaire */
  asManager: boolean;
  note?: string;
}) {
  const req = await prisma.rhRequest.findUnique({
    where: { id: params.requestId },
    include: {
      leaveDays: true,
      employee: { select: { id: true, hireDate: true } },
      timesheet: true,
    },
  });
  if (!req) throw new Error("Demande introuvable");
  if (!CANCELABLE_TYPES.has(req.type)) {
    throw new Error("Ce type de demande ne peut pas être annulé ici");
  }

  if (!params.asManager && req.employeeId !== params.actorId) {
    throw new Error("Interdit");
  }

  const pending =
    req.status === "PENDING" ||
    req.status === "PAUSED" ||
    req.status === "DRAFT";
  const approved =
    req.status === "APPROVED" || req.status === "SIGNED";

  if (!pending && !approved) {
    throw new Error(
      "Cette demande ne peut plus être annulée (déjà refusée ou annulée)"
    );
  }

  // Collab : uniquement retrait d’une demande encore en file (pas encore validée)
  // (sauf CANCEL_REQUEST elle-même : toujours retirée seulement si encore PENDING)
  if (!params.asManager && approved && req.type !== "CANCEL_REQUEST") {
    throw new Error(
      "Demande déjà approuvée — utilise « Demande d’annulation » pour que les RH valident"
    );
  }

  if (req.type === "CANCEL_REQUEST" && approved) {
    throw new Error("Cette demande d’annulation a déjà été traitée");
  }

  // Feuille : RH passe par adminCancelTimesheet (y compris signée)
  if (req.type === "TIMESHEET" && params.asManager) {
    const tsId =
      req.timesheet?.id ||
      (typeof (req.payload as { timesheetId?: string })?.timesheetId === "string"
        ? (req.payload as { timesheetId: string }).timesheetId
        : null);
    if (!tsId) throw new Error("Feuille liée manquante");
    await adminCancelTimesheet({
      timesheetId: tsId,
      actorId: params.actorId,
      note: params.note,
    });
    return { ok: true as const };
  }

  // Feuille signée : self-service interdit
  if (req.type === "TIMESHEET" && !params.asManager) {
    const ts =
      req.timesheet ||
      (typeof (req.payload as { timesheetId?: string })?.timesheetId === "string"
        ? await prisma.rhTimesheet.findUnique({
            where: {
              id: (req.payload as { timesheetId: string }).timesheetId,
            },
          })
        : null);
    if (ts?.status === "SIGNED" || ts?.signedAt || ts?.status === "APPROVED") {
      throw new Error(
        "Feuille déjà validée — utilise « Demande d’annulation »"
      );
    }
  }

  const leaveDates = req.leaveDays.map((d) => d.date);
  const payloadAccount = (req.payload as { accountCode?: RhLeaveAccount })
    ?.accountCode;
  const leaveDayAccount = req.leaveDays.find((d) => d.accountCode)?.accountCode;
  const accountCode = (payloadAccount || leaveDayAccount) as
    | RhLeaveAccount
    | undefined;
  // Prefer sum of leave day rows (source of truth) ; fallback req.days
  const leaveDaysSum = roundLeaveDays(
    req.leaveDays.reduce((s, d) => s + (d.days || 0), 0)
  );
  const daysToRestore = leaveDaysSum > 0 ? leaveDaysSum : roundLeaveDays(req.days ?? 0);

  await prisma.$transaction(async (tx) => {
    await tx.rhRequest.update({
      where: { id: req.id },
      data: {
        status: "CANCELLED",
        reviewedById: params.asManager ? params.actorId : req.reviewedById,
        reviewedAt: new Date(),
        reviewNote:
          params.note?.trim() ||
          (params.asManager
            ? "Annulée par le manager / RH"
            : "Annulée par le collaborateur"),
      },
    });

    if (req.type === "LEAVE" || req.type === "UNPAID_LEAVE") {
      await tx.rhLeaveDay.deleteMany({ where: { requestId: req.id } });
    }

    // CANCEL_REQUEST : simple retrait de file, pas d’effet sur la cible

    // TIMESHEET collab (encore en file) : remettre la feuille en brouillon
    if (req.type === "TIMESHEET") {
      const tsId =
        req.timesheet?.id ||
        (req.payload as { timesheetId?: string })?.timesheetId;
      if (tsId) {
        await tx.rhTimesheet.update({
          where: { id: tsId },
          data: {
            status: "DRAFT",
            requestId: null,
            signatureRequestedAt: null,
            signedAt: null,
            signatureName: null,
            pdfUrl: null,
            signedPdfUrl: null,
            docusealSubmissionId: null,
            docusealSigningUrl: null,
          },
        });
      }
    }

    await tx.rhAuditLog.create({
      data: {
        actorId: params.actorId,
        targetId: req.employeeId,
        action: params.asManager ? "request.cancel.admin" : "request.cancel",
        detail: {
          requestId: req.id,
          type: req.type,
          wasStatus: req.status,
          note: params.note || null,
        },
      },
    });
  });

  // Restauration solde CP/RTT/RECUP après congé / récup approuvé
  if (approved && req.type === "LEAVE" && daysToRestore > 0) {
    if (accountCode && BALANCE_ACCOUNTS.has(accountCode)) {
      await creditLeaveBalance({
        employeeId: req.employeeId,
        hireDate: req.employee.hireDate,
        accountCode,
        days: daysToRestore,
      });
    } else if (!accountCode) {
      console.error("[rh.cancel] solde non rétabli — accountCode manquant", {
        requestId: req.id,
        reference: req.reference,
        daysToRestore,
      });
      throw new Error(
        "Annulation impossible : compte de solde introuvable sur la demande"
      );
    }
    // SS / AUTHORIZED / SCHOOL : pas de solde posable — rien à rétablir
  }

  if (leaveDates.length) {
    try {
      await syncTimesheetAbsencesForDates(req.employeeId, leaveDates);
    } catch (e) {
      console.error("[rh.cancel] sync feuille", e);
    }
  }

  await notifyRhRequestCancelled({
    requestId: req.id,
    employeeId: req.employeeId,
    actorId: params.actorId,
    asManager: params.asManager,
    title: req.title,
    reference: req.reference,
    type: req.type,
    note: params.note,
  });

  return { ok: true as const };
}

/**
 * Salarié : demande d’annulation d’un congé / récup / feuille déjà approuvée.
 * Crée une CANCEL_REQUEST PENDING → inbox RH (Maud).
 */
export async function createCancelRequest(params: {
  targetRequestId: string;
  employeeId: string;
  comment: string;
}) {
  const comment = params.comment.trim();
  if (comment.length < 3) {
    throw new Error("Indique un motif (au moins 3 caractères)");
  }

  const target = await prisma.rhRequest.findUnique({
    where: { id: params.targetRequestId },
    include: {
      timesheet: { select: { id: true, status: true, signedAt: true } },
    },
  });
  if (!target) throw new Error("Demande introuvable");
  if (target.employeeId !== params.employeeId) throw new Error("Interdit");
  if (!CANCEL_REQUEST_TARGETS.has(target.type)) {
    throw new Error(
      "Seuls les congés, récup et feuilles de temps peuvent être annulés ainsi"
    );
  }
  if (target.status !== "APPROVED" && target.status !== "SIGNED") {
    throw new Error(
      "Seule une demande déjà approuvée nécessite une demande d’annulation — sinon utilise Annuler"
    );
  }

  const pendingCancels = await prisma.rhRequest.findMany({
    where: {
      employeeId: params.employeeId,
      type: "CANCEL_REQUEST",
      status: { in: ["PENDING", "PAUSED"] },
    },
    select: { id: true, reference: true, payload: true },
  });
  const existing = pendingCancels.find(
    (r) =>
      (r.payload as { targetRequestId?: string })?.targetRequestId === target.id
  );
  if (existing) {
    throw new Error(
      `Une demande d’annulation est déjà en cours (${existing.reference})`
    );
  }

  const typeLabel =
    target.type === "TIMESHEET"
      ? "feuille de temps"
      : target.type === "UNPAID_LEAVE"
        ? "congé sans solde"
        : "absence / récup";

  const request = await createRhRequest({
    type: "CANCEL_REQUEST",
    status: "PENDING",
    employeeId: params.employeeId,
    title: `Annulation · ${target.reference}`,
    comment,
    dateFrom: target.dateFrom ?? undefined,
    dateTo: target.dateTo ?? undefined,
    days: target.days ?? undefined,
    prefix: "ANN",
    payload: {
      targetRequestId: target.id,
      targetReference: target.reference,
      targetType: target.type,
      targetTitle: target.title,
      targetStatus: target.status,
      timesheetId: target.timesheet?.id ?? null,
    },
  });

  await writeRhAudit({
    actorId: params.employeeId,
    targetId: params.employeeId,
    action: "request.cancel_request.create",
    detail: {
      requestId: request.id,
      targetRequestId: target.id,
      comment,
    },
  });

  await notifyRhRequestCreated({
    employeeId: params.employeeId,
    title: request.title,
    reference: request.reference,
    type: `annulation ${typeLabel}`,
  });

  return request;
}

/** RH : valide ou refuse une CANCEL_REQUEST. */
export async function decideCancelRequest(params: {
  requestId: string;
  reviewerId: string;
  approve: boolean;
  note?: string;
}) {
  const req = await prisma.rhRequest.findUnique({
    where: { id: params.requestId },
  });
  if (!req) throw new Error("Demande introuvable");
  if (req.type !== "CANCEL_REQUEST") {
    throw new Error("Pas une demande d’annulation");
  }
  if (req.status !== "PENDING" && req.status !== "PAUSED") {
    throw new Error("Demande déjà traitée");
  }

  const payload = req.payload as {
    targetRequestId?: string;
    targetReference?: string;
  };
  const targetId = payload.targetRequestId;
  if (!targetId) throw new Error("Cible d’annulation manquante");

  if (!params.approve) {
    await prisma.rhRequest.update({
      where: { id: req.id },
      data: {
        status: "REFUSED",
        reviewedById: params.reviewerId,
        reviewedAt: new Date(),
        reviewNote: params.note?.trim() || "Annulation refusée",
      },
    });
    await writeRhAudit({
      actorId: params.reviewerId,
      targetId: req.employeeId,
      action: "request.cancel_request.refuse",
      detail: { requestId: req.id, targetRequestId: targetId },
    });
    await notifyRhDecision({
      employeeId: req.employeeId,
      title: req.title,
      reference: req.reference,
      approved: false,
      note: params.note,
    });
    return { ok: true as const, cancelledTarget: false };
  }

  await cancelRhRequest({
    requestId: targetId,
    actorId: params.reviewerId,
    asManager: true,
    note:
      params.note?.trim() ||
      req.comment ||
      `Annulation validée (${req.reference})`,
  });

  await prisma.rhRequest.update({
    where: { id: req.id },
    data: {
      status: "APPROVED",
      reviewedById: params.reviewerId,
      reviewedAt: new Date(),
      reviewNote:
        params.note?.trim() ||
        `Annulation de ${payload.targetReference || targetId} validée`,
    },
  });

  await writeRhAudit({
    actorId: params.reviewerId,
    targetId: req.employeeId,
    action: "request.cancel_request.approve",
    detail: { requestId: req.id, targetRequestId: targetId },
  });

  await notifyRhDecision({
    employeeId: req.employeeId,
    title: req.title,
    reference: req.reference,
    approved: true,
    note: params.note,
  });

  return { ok: true as const, cancelledTarget: true };
}
