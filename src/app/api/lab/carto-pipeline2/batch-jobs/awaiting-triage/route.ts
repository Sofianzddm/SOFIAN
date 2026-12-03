import { NextRequest, NextResponse } from "next/server";
import { getAppSession } from "@/lib/getAppSession";
import { canAccessCartoAiPipeline } from "@/lib/carto-ai/constants";
import { listAwaitingTriageItems } from "@/lib/carto-chat-batch-job";

export const maxDuration = 30;

export async function GET(request: NextRequest) {
  try {
    const session = await getAppSession(request);
    if (!session?.user?.id) {
      return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
    }
    if (
      !canAccessCartoAiPipeline({
        email: session.user.email,
        role: session.user.role,
      })
    ) {
      return NextResponse.json({ error: "Lab non disponible" }, { status: 403 });
    }

    const items = await listAwaitingTriageItems(session.user.id);
    return NextResponse.json({ items, count: items.length });
  } catch (e) {
    console.error(
      "GET /api/lab/carto-pipeline2/batch-jobs/awaiting-triage:",
      e
    );
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Erreur" },
      { status: 500 }
    );
  }
}
