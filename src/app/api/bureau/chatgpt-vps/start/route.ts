import { NextRequest, NextResponse } from "next/server";
import { requireBureauSessionApi } from "@/lib/bureau";
import {
  isBureauChatVpsConfigured,
  startBureauChatVps,
} from "@/lib/bureau/chatgpt-vps";
import { todayParisYmd } from "@/lib/user-activity-constants";

export const maxDuration = 120;

/** POST — envoie le brief Bureau dans ChatGPT web (VPS carto). */
export async function POST(request: NextRequest) {
  const auth = await requireBureauSessionApi(request);
  if (!auth.ok) return auth.response;

  if (!isBureauChatVpsConfigured()) {
    return NextResponse.json(
      { error: "VPS ChatGPT web non configuré (CARTO_CHAT_VPS_URL)" },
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
    const started = await startBureauChatVps({
      dayYmd: day,
      conversationNotes:
        typeof body.conversationNotes === "string"
          ? body.conversationNotes
          : typeof body.notes === "string"
            ? body.notes
            : null,
    });
    return NextResponse.json({
      ...started,
      tip: "ChatGPT web écrit. Dans ~30–90s clique « Récupérer » ou attends le poll auto.",
    });
  } catch (e) {
    console.error("[api.bureau.chatgpt-vps.start]", e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Erreur" },
      { status: 500 }
    );
  }
}
