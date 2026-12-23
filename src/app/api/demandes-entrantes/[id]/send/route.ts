import { NextRequest, NextResponse } from "next/server";
import { getAppSession } from "@/lib/getAppSession";
import { executeDemandeEntranteSend } from "@/lib/demande-entrante-send";
import {
  enqueueScheduledOutboundMail,
  parseDeferredSchedule,
} from "@/lib/scheduled-outbound-mail";
import { formatParisInstantLabel } from "@/lib/paris-datetime";

const ALLOWED_ROLES = ["CASTING_MANAGER", "ADMIN"] as const;

function isAllowed(role: string | undefined): boolean {
  return role !== undefined && (ALLOWED_ROLES as readonly string[]).includes(role);
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getAppSession(request);
    if (!session?.user) {
      return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
    }
    if (!isAllowed(session.user.role)) {
      return NextResponse.json(
        { error: "Accès réservé au Casting Manager et Admin." },
        { status: 403 }
      );
    }

    const { id } = await params;
    const body = (await request.json().catch(() => ({}))) as {
      scheduledAt?: string | null;
      subject?: string;
      htmlBody?: string;
    };

    const schedule = parseDeferredSchedule(body.scheduledAt);
    if (!schedule.ok) {
      return NextResponse.json({ error: schedule.error }, { status: 400 });
    }
    if (schedule.at) {
      const job = await enqueueScheduledOutboundMail({
        kind: "demande",
        targetId: id,
        scheduledAt: schedule.at,
        subject: (body.subject || "").trim() || "Réponse demande entrante",
        bodyHtml: body.htmlBody || "",
        fromEmail: "leyna@glowupagence.fr",
        createdById: session.user.id,
      });
      return NextResponse.json({
        success: true,
        scheduled: true,
        scheduledAt: job.scheduledAt.toISOString(),
        scheduledLabel: formatParisInstantLabel(job.scheduledAt),
        jobId: job.id,
      });
    }

    const result = await executeDemandeEntranteSend({
      demandeId: id,
      userId: session.user.id,
    });
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: result.status });
    }

    return NextResponse.json({ success: true, messageId: result.messageId });
  } catch (e) {
    console.error("POST /api/demandes-entrantes/[id]/send:", e);
    return NextResponse.json(
      { error: "Erreur lors de l'envoi Gmail." },
      { status: 500 }
    );
  }
}
