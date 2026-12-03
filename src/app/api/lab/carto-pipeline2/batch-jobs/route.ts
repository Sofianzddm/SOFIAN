import { NextRequest, NextResponse } from "next/server";
import { getAppSession } from "@/lib/getAppSession";
import { canAccessCartoAiPipeline } from "@/lib/carto-ai/constants";
import {
  buildSeedsFromAwaitingEnrichissement,
  createCartoChatBatchJob,
  kickCartoChatBatchJobProcess,
  listCartoChatBatchJobs,
  parseBatchListText,
  type CartoChatBatchMarket,
  type CartoChatBatchSeedItem,
} from "@/lib/carto-chat-batch-job";

export const maxDuration = 60;

function normMarket(raw: unknown): CartoChatBatchMarket {
  const m = String(raw || "FR").trim().toUpperCase();
  return m === "BENELUX" || m === "BE" ? "BENELUX" : "FR";
}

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

    const jobs = await listCartoChatBatchJobs(session.user.id);
    return NextResponse.json({ jobs });
  } catch (e) {
    console.error("GET /api/lab/carto-pipeline2/batch-jobs:", e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Erreur" },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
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

    const body = (await request.json().catch(() => ({}))) as {
      text?: string;
      items?: CartoChatBatchSeedItem[];
      fromAwaiting?: boolean;
      defaultMarket?: string;
      autoDetectMarket?: boolean;
    };

    const defaultMarket = normMarket(body.defaultMarket);
    let items: CartoChatBatchSeedItem[] = [];

    if (body.fromAwaiting) {
      items = await buildSeedsFromAwaitingEnrichissement();
    } else if (Array.isArray(body.items) && body.items.length > 0) {
      items = body.items;
    } else {
      items = parseBatchListText(String(body.text || ""), defaultMarket);
    }

    if (items.length === 0) {
      return NextResponse.json(
        { error: "Liste vide — colle des marques ou importe la file enrichissement" },
        { status: 400 }
      );
    }

    const created = await createCartoChatBatchJob({
      userId: session.user.id,
      items,
      defaultMarket,
      autoDetectMarket: body.autoDetectMarket === true && !body.fromAwaiting,
    });

    kickCartoChatBatchJobProcess(created.jobId);

    return NextResponse.json(
      {
        jobId: created.jobId,
        totalItems: created.totalItems,
      },
      { status: 201 }
    );
  } catch (e) {
    console.error("POST /api/lab/carto-pipeline2/batch-jobs:", e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Erreur" },
      { status: 500 }
    );
  }
}
