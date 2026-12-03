import { NextRequest, NextResponse } from "next/server";
import { getAppSession } from "@/lib/getAppSession";
import { canAccessCartoAiPipeline } from "@/lib/carto-ai/constants";
import {
  cancelCartoChatBatchJob,
  getCartoChatBatchJob,
} from "@/lib/carto-chat-batch-job";

export const maxDuration = 30;

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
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

    const { id } = await params;
    const job = await getCartoChatBatchJob(id, session.user.id);
    if (!job) {
      return NextResponse.json({ error: "Job introuvable" }, { status: 404 });
    }
    return NextResponse.json({ job });
  } catch (e) {
    console.error("GET /api/lab/carto-pipeline2/batch-jobs/[id]:", e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Erreur" },
      { status: 500 }
    );
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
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

    const { id } = await params;
    await cancelCartoChatBatchJob(id, session.user.id);
    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error("DELETE /api/lab/carto-pipeline2/batch-jobs/[id]:", e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Erreur" },
      { status: 500 }
    );
  }
}
