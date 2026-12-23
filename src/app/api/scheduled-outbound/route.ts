import { NextRequest, NextResponse } from "next/server";
import { getAppSession } from "@/lib/getAppSession";
import {
  cancelPendingScheduledOutbound,
  findPendingScheduledOutbound,
  isScheduledOutboundKind,
} from "@/lib/scheduled-outbound-mail";

export async function GET(request: NextRequest) {
  const session = await getAppSession(request);
  if (!session?.user) {
    return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  }
  const { searchParams } = new URL(request.url);
  const kind = String(searchParams.get("kind") || "");
  const targetId = String(searchParams.get("targetId") || "").trim();
  if (!isScheduledOutboundKind(kind) || !targetId) {
    return NextResponse.json({ error: "kind et targetId requis." }, { status: 400 });
  }
  const pending = await findPendingScheduledOutbound(kind, targetId);
  return NextResponse.json({
    pending: pending
      ? {
          id: pending.id,
          scheduledAt: pending.scheduledAt.toISOString(),
          subject: pending.subject,
        }
      : null,
  });
}

export async function POST(request: NextRequest) {
  const session = await getAppSession(request);
  if (!session?.user) {
    return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  }
  const body = (await request.json().catch(() => ({}))) as {
    kind?: string;
    targetId?: string;
    action?: string;
  };
  const kind = String(body.kind || "");
  const targetId = String(body.targetId || "").trim();
  if (!isScheduledOutboundKind(kind) || !targetId) {
    return NextResponse.json({ error: "kind et targetId requis." }, { status: 400 });
  }
  if (body.action !== "cancel") {
    return NextResponse.json({ error: "Action inconnue." }, { status: 400 });
  }
  const cancelled = await cancelPendingScheduledOutbound(kind, targetId);
  return NextResponse.json({ ok: true, cancelled });
}
