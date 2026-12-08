import { NextRequest, NextResponse } from "next/server";
import {
  generateAndStoreDailyPlan,
  requireBureauChatgptToken,
} from "@/lib/bureau";
import { todayParisYmd } from "@/lib/user-activity-constants";

/**
 * POST /api/bureau/chatgpt/morning-plan
 * Génère le planning du jour à partir du Bureau + notes conversation.
 * Body: { day?, force?, conversationNotes? }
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
  const conversationNotes =
    typeof body.conversationNotes === "string"
      ? body.conversationNotes
      : typeof body.notes === "string"
        ? body.notes
        : null;

  try {
    const result = await generateAndStoreDailyPlan({
      dayYmd: day,
      source: "chatgpt",
      force,
      conversationNotes,
    });

    return NextResponse.json({
      ok: true,
      usedAi: result.usedAi,
      dayYmd: result.plan.dayYmd,
      summary: result.plan.summary,
      strategyOutlook: result.strategyOutlook,
      delegations: result.delegations,
      model: result.plan.model,
      generatedAt: result.plan.generatedAt.toISOString(),
      items: result.plan.items.map((it, i) => ({
        rank: i + 1,
        title: it.title,
        why: it.why,
        mode: it.mode,
        assigneeHint: it.assigneeHint,
        ventureHint: it.ventureHint,
        done: Boolean(it.doneAt),
        actionId: it.actionId,
      })),
      tip: "Présente 1) les DO Sofian 2) les DELEGATE avec le nom 3) strategyOutlook. Propose d’ajuster selon l’énergie du jour.",
    });
  } catch (e) {
    console.error("[api.bureau.chatgpt.morning-plan]", e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Erreur" },
      { status: 500 }
    );
  }
}
