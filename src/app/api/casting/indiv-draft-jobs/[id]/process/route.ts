import { NextRequest, NextResponse } from "next/server";
import { getAppSession } from "@/lib/getAppSession";
import {
  isCastingFitExternalWorker,
  isInternalJobAuth,
} from "@/lib/internal-job-auth";
import {
  kickIndivDraftJobProcess,
  processIndivDraftJobTick,
} from "@/lib/casting-indiv-draft-job";
import prisma from "@/lib/prisma";

export const maxDuration = 300;

const ALLOWED_ROLES = [
  "CASTING_MANAGER",
  "STRATEGY_PLANNER",
  "HEAD_OF_SALES",
  "BUSINESS_DEVELOPER",
  "ADMIN",
] as const;

function isAllowed(role: string | undefined): boolean {
  return role !== undefined && (ALLOWED_ROLES as readonly string[]).includes(role);
}

const TERMINAL = new Set(["completed", "failed", "cancelled", "missing"]);

export async function POST(
  request: NextRequest,
  ctx: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await ctx.params;
    const internal = isInternalJobAuth(request);

    if (!internal) {
      const session = await getAppSession(request);
      if (!session?.user) {
        return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
      }
      if (!isAllowed(session.user.role)) {
        return NextResponse.json({ error: "Accès refusé." }, { status: 403 });
      }
      const owned = await prisma.castingIndivDraftJob.findFirst({
        where: { id, userId: session.user.id },
        select: { id: true },
      });
      if (!owned) {
        return NextResponse.json({ error: "Job introuvable." }, { status: 404 });
      }
    } else {
      const exists = await prisma.castingIndivDraftJob.findUnique({
        where: { id },
        select: { id: true },
      });
      if (!exists) {
        return NextResponse.json({ error: "Job introuvable." }, { status: 404 });
      }
    }

    // Worker Contabo owner : ignorer les kicks Vercel/self-HTTP
    // (sinon « fetch failed » en ~200ms et la carte affiche l’échec).
    if (isCastingFitExternalWorker()) {
      const job = await prisma.castingIndivDraftJob.findUnique({
        where: { id },
        select: {
          status: true,
          currentBrandName: true,
        },
      });
      const status = job?.status || "missing";
      return NextResponse.json({
        processed: 0,
        done: TERMINAL.has(status),
        status,
        currentBrandName: job?.currentBrandName || null,
        worker: "vps",
      });
    }

    if (!process.env.XAI_API_KEY?.trim()) {
      return NextResponse.json(
        { error: "XAI_API_KEY manquante." },
        { status: 500 }
      );
    }

    const tick = await processIndivDraftJobTick(id, 1);

    if (!tick.done) {
      kickIndivDraftJobProcess(id);
    }

    return NextResponse.json(tick);
  } catch (e) {
    console.error("POST /api/casting/indiv-draft-jobs/[id]/process:", e);
    return NextResponse.json(
      { error: "Erreur process job." },
      { status: 500 }
    );
  }
}
