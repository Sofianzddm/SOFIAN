import { NextRequest, NextResponse } from "next/server";
import { getAppSession } from "@/lib/getAppSession";
import { canAccessCartoAiPipeline } from "@/lib/carto-ai/constants";
import { markCartoChatBatchItemCommitted } from "@/lib/carto-chat-batch-job";

export const maxDuration = 30;

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ itemId: string }> }
) {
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

    const { itemId } = await params;
    const body = (await request.json().catch(() => ({}))) as {
      marqueId?: string;
      marqueIdBe?: string;
    };

    await markCartoChatBatchItemCommitted({
      itemId,
      userId: session.user.id,
      marqueId: body.marqueId,
      marqueIdBe: body.marqueIdBe,
    });

    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error(
      "POST /api/lab/carto-pipeline2/batch-jobs/items/[itemId]/mark-committed:",
      e
    );
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Erreur" },
      { status: 500 }
    );
  }
}
