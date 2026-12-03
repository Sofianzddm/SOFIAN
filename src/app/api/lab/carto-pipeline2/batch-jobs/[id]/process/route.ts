import { NextRequest, NextResponse } from "next/server";
import { getAppSession } from "@/lib/getAppSession";
import { canAccessCartoAiPipeline } from "@/lib/carto-ai/constants";
import { isInternalJobAuth } from "@/lib/internal-job-auth";
import { processCartoChatBatchTick } from "@/lib/carto-chat-batch-job";

export const maxDuration = 300;

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const internal = isInternalJobAuth(request);
    if (!internal) {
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
        return NextResponse.json(
          { error: "Lab non disponible" },
          { status: 403 }
        );
      }
    }

    const { id } = await params;
    // Toujours passer par le tick : en pause il complète + renvoie chars,
    // sans nouveau start (completeOnly).
    const tick = await processCartoChatBatchTick(id);
    return NextResponse.json(tick);
  } catch (e) {
    console.error("POST /api/lab/carto-pipeline2/batch-jobs/[id]/process:", e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Erreur" },
      { status: 500 }
    );
  }
}
