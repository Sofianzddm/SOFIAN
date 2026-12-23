import { NextRequest, NextResponse } from "next/server";
import { getAppSession } from "@/lib/getAppSession";
import { executeProjetOpportuniteSend } from "@/lib/projet-opportunite-send";
import {
  enqueueScheduledOutboundMail,
  parseDeferredSchedule,
} from "@/lib/scheduled-outbound-mail";
import { formatParisInstantLabel } from "@/lib/paris-datetime";

/**
 * Envoi du mail de prospection d'une opportunité marque, depuis la boîte
 * d'envoi du PROJET. `scheduledAt` programme l'envoi (heure FR).
 */

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getAppSession(request);
    if (!session?.user) {
      return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
    }
    const role = session.user.role || "";
    if (role !== "ADMIN" && role !== "STRATEGY_PLANNER") {
      return NextResponse.json({ error: "Permissions insuffisantes" }, { status: 403 });
    }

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
        kind: "projet_opp",
        targetId: id,
        scheduledAt: schedule.at,
        subject,
        bodyHtml,
        createdById: session.user.id,
      });
      return NextResponse.json({
        ok: true,
        scheduled: true,
        scheduledAt: job.scheduledAt.toISOString(),
        scheduledLabel: formatParisInstantLabel(job.scheduledAt),
        jobId: job.id,
      });
    }

    const result = await executeProjetOpportuniteSend({
      opportuniteId: id,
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
    console.error("POST /api/strategy/opportunites/[id]/send-email:", error);
    return NextResponse.json({ error: "Erreur serveur" }, { status: 500 });
  }
}
