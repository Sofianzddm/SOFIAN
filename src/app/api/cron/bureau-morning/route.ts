import { NextRequest, NextResponse } from "next/server";
import { generateAndStoreDailyPlan } from "@/lib/bureau";
import { todayParisYmd } from "@/lib/user-activity-constants";

/**
 * Cron matin — génère le planning Bureau Patron du jour (Europe/Paris).
 * Auth: Authorization: Bearer ${CRON_SECRET}
 */
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET?.trim();
  const auth = request.headers.get("authorization") || "";
  if (!secret || auth !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const dayYmd = todayParisYmd();
  try {
    const result = await generateAndStoreDailyPlan({
      dayYmd,
      source: "cron",
      force: true,
    });
    return NextResponse.json({
      ok: true,
      dayYmd,
      usedAi: result.usedAi,
      items: result.plan.items.length,
      summaryPreview: (result.plan.summary || "").slice(0, 200),
    });
  } catch (e) {
    console.error("[cron.bureau-morning]", e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Erreur" },
      { status: 500 }
    );
  }
}
