import { NextRequest, NextResponse } from "next/server";
import {
  ingestBureauNote,
  requireBureauChatgptToken,
} from "@/lib/bureau";
import { todayParisYmd } from "@/lib/user-activity-constants";

/**
 * POST /api/bureau/chatgpt/ingest
 * ChatGPT envoie ce qu'on s'est dit / en cours / idées → inbox Bureau.
 * Body: { body, kind?, day?, meta? }
 */
export async function POST(request: NextRequest) {
  const auth = requireBureauChatgptToken(request);
  if (!auth.ok) return auth.response;

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "JSON invalide" }, { status: 400 });
  }

  const text = String(body.body || body.notes || "").trim();
  if (!text) {
    return NextResponse.json({ error: "body requis" }, { status: 400 });
  }

  const day =
    typeof body.day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.day)
      ? body.day
      : todayParisYmd();

  try {
    const note = await ingestBureauNote({
      body: text,
      kind: body.kind == null ? "CONVERSATION" : String(body.kind),
      dayYmd: day,
      meta:
        body.meta && typeof body.meta === "object"
          ? (body.meta as Record<string, unknown>)
          : {},
    });
    return NextResponse.json({
      ok: true,
      note: {
        id: note.id,
        kind: note.kind,
        dayYmd: note.dayYmd,
        createdAt: note.createdAt.toISOString(),
      },
      tip: "Ensuite appelle generateMorningPlan ou syncDailyPlan pour transformer ça en liste du jour.",
    });
  } catch (e) {
    console.error("[api.bureau.chatgpt.ingest]", e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Erreur" },
      { status: 500 }
    );
  }
}
