import { NextRequest, NextResponse } from "next/server";
import { getAppSession } from "@/lib/getAppSession";
import { executeInboundOpportunitySend } from "@/lib/inbound-opportunity-send";
import {
  enqueueScheduledOutboundMail,
  parseDeferredSchedule,
} from "@/lib/scheduled-outbound-mail";
import { formatParisInstantLabel } from "@/lib/paris-datetime";

const ALLOWED_ROLES = ["CASTING_MANAGER", "ADMIN"] as const;

type RequestBody = {
  subject?: unknown;
  htmlBody?: unknown;
  scheduledAt?: unknown;
};

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getAppSession(req);
    if (!session?.user?.id) {
      return NextResponse.json({ error: "Non autorise" }, { status: 401 });
    }
    const role = session.user.role || "";
    if (!ALLOWED_ROLES.includes(role as (typeof ALLOWED_ROLES)[number])) {
      return NextResponse.json({ error: "Acces refuse" }, { status: 403 });
    }

    const body = (await req.json().catch(() => null)) as RequestBody | null;
    const subject = typeof body?.subject === "string" ? body.subject.trim() : "";
    const htmlBody = typeof body?.htmlBody === "string" ? body.htmlBody : "";
    if (!subject || !htmlBody.trim()) {
      return NextResponse.json({ error: "subject et htmlBody requis." }, { status: 400 });
    }

    const { id } = await params;
    const schedule = parseDeferredSchedule(body?.scheduledAt);
    if (!schedule.ok) {
      return NextResponse.json({ error: schedule.error }, { status: 400 });
    }
    if (schedule.at) {
      const job = await enqueueScheduledOutboundMail({
        kind: "inbound",
        targetId: id,
        scheduledAt: schedule.at,
        subject,
        bodyHtml: htmlBody,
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

    const result = await executeInboundOpportunitySend({
      opportunityId: id,
      subject,
      htmlBody,
      userId: session.user.id,
    });
    if (!result.ok) {
      return NextResponse.json(
        {
          error: result.error,
          ...(result.message ? { message: result.message } : {}),
          ...(result.previous ? { previous: result.previous } : {}),
          ...(result.cooldownDays ? { cooldownDays: result.cooldownDays } : {}),
        },
        { status: result.status }
      );
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("POST /api/inbound/opportunities/[id]/send error:", error);
    return NextResponse.json({ error: "Erreur serveur" }, { status: 500 });
  }
}
