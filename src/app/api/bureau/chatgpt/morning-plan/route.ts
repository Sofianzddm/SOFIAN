import { NextRequest, NextResponse } from "next/server";
import {
  generateAndStoreDailyPlan,
  requireBureauChatgptToken,
} from "@/lib/bureau";
import { todayParisYmd } from "@/lib/user-activity-constants";

/**
 * POST /api/bureau/chatgpt/morning-plan
 * Custom GPT Actions — génère / régénère le planning du jour.
 * Body optionnel: { "day": "YYYY-MM-DD", "force": true }
 */
export async function POST(request: NextRequest) {
  const auth = requireBureauChatgptToken(request);
  if (!auth.ok) return auth.response;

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
  const force = body.force !== false;

  try {
    const result = await generateAndStoreDailyPlan({
      dayYmd: day,
      source: "chatgpt",
      force,
    });

    return NextResponse.json({
      ok: true,
      usedAi: result.usedAi,
      dayYmd: result.plan.dayYmd,
      summary: result.plan.summary,
      model: result.plan.model,
      generatedAt: result.plan.generatedAt.toISOString(),
      items: result.plan.items.map((it, i) => ({
        rank: i + 1,
        title: it.title,
        why: it.why,
        done: Boolean(it.doneAt),
        actionId: it.actionId,
      })),
      tip: "Présente ce planning clairement à Sofian, puis propose d’ajuster selon son énergie du jour.",
    });
  } catch (e) {
    console.error("[api.bureau.chatgpt.morning-plan]", e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Erreur" },
      { status: 500 }
    );
  }
}
