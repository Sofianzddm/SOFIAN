import { NextRequest, NextResponse } from "next/server";
import { getAppSession } from "@/lib/getAppSession";
import { canAccessCannesPartenaires } from "@/lib/cannes-partenaires/constants";
import { executeCannesPartenairesSend } from "@/lib/cannes-partenaires/send-email";
import {
  enqueueScheduledOutboundMail,
  parseDeferredSchedule,
} from "@/lib/scheduled-outbound-mail";
import { formatParisInstantLabel } from "@/lib/paris-datetime";

/**
 * Envoi prospection Cannes Partenaires — même mécanique que strategy/send-email,
 * borné au projet cannes-partenaires. `scheduledAt` (heure FR) programme l'envoi.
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
    if (!canAccessCannesPartenaires(session.user.role || "")) {
      return NextResponse.json({ error: "Permissions insuffisantes" }, { status: 403 });
    }

    const { id } = await params;
    const body = (await request.json().catch(() => ({}))) as {
      subject?: string;
      bodyHtml?: string;
      bodyText?: string;
      fromEmail?: string | null;
      scheduledAt?: string | null;
      recipients?: Array<{
        email?: string;
        firstname?: string;
        firstName?: string;
        lastname?: string;
        lastName?: string;
      }>;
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
        kind: "cannes_opp",
        targetId: id,
        scheduledAt: schedule.at,
        subject,
        bodyHtml,
        fromEmail: body.fromEmail || null,
        payload: { recipients: body.recipients || [] },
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

    const result = await executeCannesPartenairesSend({
      opportuniteId: id,
      subject: body.subject || "",
      bodyHtml: body.bodyHtml,
      bodyText: body.bodyText,
      fromEmail: body.fromEmail,
      recipients: body.recipients,
      userId: session.user.id,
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
    console.error("POST /api/cannes-partenaires/.../send-email:", error);
    return NextResponse.json({ error: "Erreur serveur" }, { status: 500 });
  }
}
