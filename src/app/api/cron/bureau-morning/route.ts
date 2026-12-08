import { NextRequest, NextResponse } from "next/server";
import { generateAndStoreDailyPlan } from "@/lib/bureau";
import {
  isBureauChatVpsConfigured,
  startBureauChatVps,
} from "@/lib/bureau/chatgpt-vps";
import { todayParisYmd } from "@/lib/user-activity-constants";

export const maxDuration = 120;

/**
 * Cron matin — kick ChatGPT web VPS (même mode carto) + fallback OpenAI API.
 * Auth: Authorization: Bearer ${CRON_SECRET}
 *
 * Le VPS écrit en async : Sofian (ou un 2e cron / bouton) récupère via
 * /api/bureau/chatgpt-vps/complete. Le fallback OpenAI garantit un plan même
 * si le VPS est down.
 */
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET?.trim();
  const auth = request.headers.get("authorization") || "";
  if (!secret || auth !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const dayYmd = todayParisYmd();
  const out: Record<string, unknown> = { ok: true, dayYmd };

  if (isBureauChatVpsConfigured()) {
    try {
      const started = await startBureauChatVps({ dayYmd });
      out.vps = {
        started: true,
        endMarker: started.endMarker,
        promptPreview: started.promptPreview,
      };
    } catch (e) {
      out.vps = {
        started: false,
        error: e instanceof Error ? e.message : "VPS start failed",
      };
      console.error("[cron.bureau-morning] vps", e);
    }
  } else {
    out.vps = { started: false, error: "not_configured" };
  }

  try {
    const result = await generateAndStoreDailyPlan({
      dayYmd,
      source: "cron",
      force: true,
    });
    out.openaiFallback = {
      usedAi: result.usedAi,
      items: result.plan.items.length,
      summaryPreview: (result.plan.summary || "").slice(0, 200),
    };
  } catch (e) {
    console.error("[cron.bureau-morning] openai", e);
    out.openaiFallback = {
      error: e instanceof Error ? e.message : "Erreur",
    };
    if (!(out.vps as { started?: boolean })?.started) {
      return NextResponse.json(
        { ...out, ok: false, error: "Aucune génération possible" },
        { status: 500 }
      );
    }
  }

  return NextResponse.json(out);
}
