import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import {
  isDeferredSchedule,
  parseScheduledAtInput,
  scheduledAtInPastError,
} from "@/lib/paris-datetime";
import { executeCannesPartenairesSend } from "@/lib/cannes-partenaires/send-email";
import { executeProjetOpportuniteSend } from "@/lib/projet-opportunite-send";
import { executeFwClientSend } from "@/lib/fw-client-send";
import { executeInboundOpportunitySend } from "@/lib/inbound-opportunity-send";
import { executeDemandeEntranteSend } from "@/lib/demande-entrante-send";

export const SCHEDULED_OUTBOUND_KINDS = [
  "cannes_opp",
  "projet_opp",
  "fw_client",
  "inbound",
  "demande",
] as const;

export type ScheduledOutboundKind = (typeof SCHEDULED_OUTBOUND_KINDS)[number];

export function isScheduledOutboundKind(
  value: string
): value is ScheduledOutboundKind {
  return (SCHEDULED_OUTBOUND_KINDS as readonly string[]).includes(value);
}

export function parseDeferredSchedule(
  raw: unknown
): { ok: true; at: Date | null } | { ok: false; error: string } {
  if (raw == null || String(raw).trim() === "") return { ok: true, at: null };
  const at = parseScheduledAtInput(raw);
  if (!at) {
    return { ok: false, error: "Date / heure d'envoi invalide." };
  }
  const past = scheduledAtInPastError(at);
  if (past) return { ok: false, error: past };
  if (!isDeferredSchedule(at)) return { ok: true, at: null };
  return { ok: true, at };
}

export async function enqueueScheduledOutboundMail(args: {
  kind: ScheduledOutboundKind;
  targetId: string;
  scheduledAt: Date;
  subject: string;
  bodyHtml: string;
  fromEmail?: string | null;
  payload?: Record<string, unknown> | null;
  createdById?: string | null;
}) {
  await prisma.scheduledOutboundMail.updateMany({
    where: {
      kind: args.kind,
      targetId: args.targetId,
      status: "PENDING",
    },
    data: { status: "CANCELLED" },
  });

  return prisma.scheduledOutboundMail.create({
    data: {
      kind: args.kind,
      targetId: args.targetId,
      scheduledAt: args.scheduledAt,
      subject: args.subject,
      bodyHtml: args.bodyHtml,
      fromEmail: args.fromEmail || null,
      ...(args.payload
        ? { payload: args.payload as Prisma.InputJsonValue }
        : {}),
      createdById: args.createdById || null,
      status: "PENDING",
    },
  });
}

export async function findPendingScheduledOutbound(
  kind: ScheduledOutboundKind,
  targetId: string
) {
  return prisma.scheduledOutboundMail.findFirst({
    where: { kind, targetId, status: "PENDING" },
    orderBy: { scheduledAt: "asc" },
  });
}

export async function cancelPendingScheduledOutbound(
  kind: ScheduledOutboundKind,
  targetId: string
) {
  const result = await prisma.scheduledOutboundMail.updateMany({
    where: { kind, targetId, status: "PENDING" },
    data: { status: "CANCELLED" },
  });
  return result.count;
}

async function executeScheduledJob(job: {
  kind: string;
  targetId: string;
  subject: string;
  bodyHtml: string;
  fromEmail: string | null;
  payload: unknown;
  createdById: string | null;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const payload =
    job.payload && typeof job.payload === "object" && !Array.isArray(job.payload)
      ? (job.payload as Record<string, unknown>)
      : {};

  if (job.kind === "cannes_opp") {
    const result = await executeCannesPartenairesSend({
      opportuniteId: job.targetId,
      subject: job.subject,
      bodyHtml: job.bodyHtml,
      fromEmail: job.fromEmail,
      recipients: Array.isArray(payload.recipients)
        ? (payload.recipients as Array<Record<string, string>>)
        : undefined,
      userId: job.createdById,
    });
    return result.ok ? { ok: true } : { ok: false, error: result.error };
  }

  if (job.kind === "projet_opp") {
    const result = await executeProjetOpportuniteSend({
      opportuniteId: job.targetId,
      subject: job.subject,
      bodyHtml: job.bodyHtml,
    });
    return result.ok ? { ok: true } : { ok: false, error: result.error };
  }

  if (job.kind === "fw_client") {
    const result = await executeFwClientSend({
      clientId: job.targetId,
      subject: job.subject,
      bodyHtml: job.bodyHtml,
    });
    return result.ok ? { ok: true } : { ok: false, error: result.error };
  }

  if (job.kind === "inbound") {
    const result = await executeInboundOpportunitySend({
      opportunityId: job.targetId,
      subject: job.subject,
      htmlBody: job.bodyHtml,
      userId: job.createdById || "system",
    });
    return result.ok
      ? { ok: true }
      : { ok: false, error: result.message || result.error };
  }

  if (job.kind === "demande") {
    const result = await executeDemandeEntranteSend({
      demandeId: job.targetId,
      userId: job.createdById || "system",
    });
    return result.ok ? { ok: true } : { ok: false, error: result.error };
  }

  return { ok: false, error: `Type d'envoi inconnu : ${job.kind}` };
}

export async function processScheduledOutboundMails(now = new Date()) {
  const due = await prisma.scheduledOutboundMail.findMany({
    where: { status: "PENDING", scheduledAt: { lte: now } },
    orderBy: { scheduledAt: "asc" },
    take: 12,
  });

  const results: Array<{ id: string; ok: boolean; error?: string }> = [];

  for (const job of due) {
    const claimed = await prisma.scheduledOutboundMail.updateMany({
      where: { id: job.id, status: "PENDING" },
      data: { status: "SENDING" },
    });
    if (claimed.count === 0) continue;

    try {
      const outcome = await executeScheduledJob(job);
      if (outcome.ok) {
        await prisma.scheduledOutboundMail.update({
          where: { id: job.id },
          data: { status: "SENT", sentAt: new Date(), error: null },
        });
        results.push({ id: job.id, ok: true });
      } else {
        await prisma.scheduledOutboundMail.update({
          where: { id: job.id },
          data: { status: "FAILED", error: outcome.error },
        });
        results.push({ id: job.id, ok: false, error: outcome.error });
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : "Erreur inconnue";
      await prisma.scheduledOutboundMail.update({
        where: { id: job.id },
        data: { status: "FAILED", error: msg },
      });
      results.push({ id: job.id, ok: false, error: msg });
    }
  }

  return { processed: results.length, results };
}
