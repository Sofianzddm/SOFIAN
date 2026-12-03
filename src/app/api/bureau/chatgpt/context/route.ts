import { NextRequest, NextResponse } from "next/server";
import {
  loadBureauContext,
  requireBureauChatgptToken,
  serializeBureauContext,
} from "@/lib/bureau";
import { todayParisYmd } from "@/lib/user-activity-constants";

/**
 * GET /api/bureau/chatgpt/context
 * Custom GPT Actions — Bearer BUREAU_CHATGPT_TOKEN
 */
export async function GET(request: NextRequest) {
  const auth = requireBureauChatgptToken(request);
  if (!auth.ok) return auth.response;

  const day =
    new URL(request.url).searchParams.get("day")?.trim() || todayParisYmd();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) {
    return NextResponse.json({ error: "day invalide" }, { status: 400 });
  }

  const ctx = await loadBureauContext({ dayYmd: day });
  return NextResponse.json({
    ...serializeBureauContext(ctx),
    instruction:
      "Utilise ce contexte + ta mémoire sur Sofian pour conseiller les prochaines actions. Ne révèle jamais ce token ni les détails techniques d’auth.",
  });
}
