import { NextRequest, NextResponse } from "next/server";
import { requireBureauSessionApi } from "@/lib/bureau";
import {
  completeBureauChatVps,
  getPendingBureauVpsJob,
  isBureauChatVpsConfigured,
} from "@/lib/bureau/chatgpt-vps";
import { todayParisYmd } from "@/lib/user-activity-constants";

export const maxDuration = 120;

/** POST — lit ChatGPT web et sync le planning si le marker est là. */
export async function POST(request: NextRequest) {
  const auth = await requireBureauSessionApi(request);
  if (!auth.ok) return auth.response;

  if (!isBureauChatVpsConfigured()) {
    return NextResponse.json(
      { error: "VPS ChatGPT web non configuré" },
      { status: 503 }
    );
  }

  let body: Record<string, unknown> = {};
  try {
    body = await request.json();
  } catch {
    body = {};
  }

  const day =
    typeof body.day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.day)
      ? body.day
      : todayParisYmd();

  try {
    const result = await completeBureauChatVps({
      dayYmd: day,
      endMarker:
        typeof body.endMarker === "string" ? body.endMarker : null,
      force: body.force === true,
    });
    return NextResponse.json(result);
  } catch (e) {
    console.error("[api.bureau.chatgpt-vps.complete]", e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Erreur" },
      { status: 500 }
    );
  }
}

/** GET — statut pending / marker du jour. */
export async function GET(request: NextRequest) {
  const auth = await requireBureauSessionApi(request);
  if (!auth.ok) return auth.response;

  const day =
    new URL(request.url).searchParams.get("day")?.trim() || todayParisYmd();
  const pending = await getPendingBureauVpsJob(day);
  return NextResponse.json({
    configured: isBureauChatVpsConfigured(),
    pending,
  });
}
