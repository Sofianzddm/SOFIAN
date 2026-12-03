import { NextRequest, NextResponse } from "next/server";
import { getAppSession } from "@/lib/getAppSession";
import { canAccessCartoAiPipeline } from "@/lib/carto-ai/constants";
import { commitCartoChatBatchItem } from "@/lib/carto-chat-batch-job";
import type { CartoAiContactCandidate } from "@/lib/carto-ai/types";

export const maxDuration = 300;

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
      selectedRows?: CartoAiContactCandidate[];
      marqueId?: string;
    };

    const result = await commitCartoChatBatchItem({
      itemId,
      userId: session.user.id,
      selectedRows: body.selectedRows,
      marqueId: body.marqueId,
    });

    return NextResponse.json(result);
  } catch (e) {
    console.error(
      "POST /api/lab/carto-pipeline2/batch-jobs/items/[itemId]/commit:",
      e
    );
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Erreur commit" },
      { status: 500 }
    );
  }
}
