import { NextRequest, NextResponse } from "next/server";
import { executeFwClientSend } from "@/lib/fw-client-send";
import { requireFwAccess } from "../../../_auth";
import {
  enqueueScheduledOutboundMail,
  parseDeferredSchedule,
} from "@/lib/scheduled-outbound-mail";
import { formatParisInstantLabel } from "@/lib/paris-datetime";

/**
 * Envoi du mail de prospection FW depuis la boîte du projet fashion-week.
 * `scheduledAt` programme l'envoi (heure FR).
 */

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await requireFwAccess(request);
    if (!auth.ok) return auth.error;

    const { id } = await params;
    const body = (await request.json().catch(() => ({}))) as {
      subject?: string;
      bodyHtml?: string;
      bodyText?: string;
      scheduledAt?: string | null;
    };

    const schedule = parseDeferredSchedule(body.scheduledAt);
    if (!schedule.ok) {
      return NextResponse.json({ error: schedule.error }, { status: 400 });
    }
    if (schedule.at) {
      const subject = (body.subject || "").trim();
      const bodyHtml = body.bodyHtml || body.bodyText || "";
      if (!subject || !bodyHtml.replace(/<[^>]*>/g, "").trim()) {
        return NextResponse.json(
          { error: "Sujet et corps du mail requis." },
          { status: 400 }
        );
      }
      const job = await enqueueScheduledOutboundMail({
        kind: "fw_client",
        targetId: id,
        scheduledAt: schedule.at,
        subject,
        bodyHtml,
        createdById: auth.userId || null,
      });
      return NextResponse.json({
        ok: true,
        scheduled: true,
        scheduledAt: job.scheduledAt.toISOString(),
        scheduledLabel: formatParisInstantLabel(job.scheduledAt),
        jobId: job.id,
      });
    }

    const result = await executeFwClientSend({
      clientId: id,
      subject: body.subject || "",
      bodyHtml: body.bodyHtml,
      bodyText: body.bodyText,
    });
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: result.status });
    }
    return NextResponse.json({
      ok: true,
      fromEmail: result.fromEmail,
      recipients: result.recipients,
      failed: result.failed,
      statut: result.statut,
      sentAt: result.sentAt,
    });
  } catch (error) {
    console.error("POST /api/strategy/fw/clients/[id]/send-email:", error);
    return NextResponse.json({ error: "Erreur serveur" }, { status: 500 });
  }
}
