import { NextRequest, NextResponse } from "next/server";
import {
  generateAndStoreDailyPlan,
  requireBureauSessionApi,
} from "@/lib/bureau";
import { todayParisYmd } from "@/lib/user-activity-constants";

/** POST /api/bureau/generate — régénère le planning du jour. */
export async function POST(request: NextRequest) {
  const auth = await requireBureauSessionApi(request);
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

  try {
    const result = await generateAndStoreDailyPlan({
      dayYmd: day,
      source: "app",
      force: true,
    });
    return NextResponse.json({
      ok: true,
      usedAi: result.usedAi,
      strategyOutlook: result.strategyOutlook,
      delegations: result.delegations,
      plan: {
        id: result.plan.id,
        dayYmd: result.plan.dayYmd,
        summary: result.plan.summary,
        model: result.plan.model,
        source: result.plan.source,
        generatedAt: result.plan.generatedAt.toISOString(),
        items: result.plan.items.map((it) => ({
          id: it.id,
          title: it.title,
          why: it.why,
          mode: it.mode,
          assigneeHint: it.assigneeHint,
          ventureHint: it.ventureHint,
          sortOrder: it.sortOrder,
          doneAt: it.doneAt?.toISOString() ?? null,
          actionId: it.actionId,
        })),
      },
    });
  } catch (e) {
    console.error("[api.bureau.generate]", e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Erreur" },
      { status: 500 }
    );
  }
}
