import { NextRequest, NextResponse } from "next/server";
import {
  loadBureauContext,
  requireBureauSessionApi,
  serializeBureauContext,
} from "@/lib/bureau";
import { todayParisYmd } from "@/lib/user-activity-constants";

/** GET /api/bureau/today — contexte + planning du jour (Sofian). */
export async function GET(request: NextRequest) {
  const auth = await requireBureauSessionApi(request);
  if (!auth.ok) return auth.response;

  const day =
    new URL(request.url).searchParams.get("day")?.trim() || todayParisYmd();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) {
    return NextResponse.json({ error: "day invalide" }, { status: 400 });
  }

  const ctx = await loadBureauContext({ dayYmd: day });
  return NextResponse.json(serializeBureauContext(ctx));
}
