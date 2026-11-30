import { NextRequest, NextResponse } from "next/server";
import { getAppSession } from "@/lib/getAppSession";
import {
  CastingWizardBusyError,
  createRosterFitJob,
  getCastingWizardBusyState,
  kickRosterFitJobProcess,
  type CreateRosterFitJobBrandInput,
} from "@/lib/casting-roster-fit-job";
import { normalizeBrandResearch } from "@/lib/casting-roster-fit-core";
import { isCastingFitExternalWorker } from "@/lib/internal-job-auth";
import prisma from "@/lib/prisma";

export const maxDuration = 60;

const ALLOWED_ROLES = [
  "CASTING_MANAGER",
  "STRATEGY_PLANNER",
  "HEAD_OF_SALES", "BUSINESS_DEVELOPER",
  "ADMIN",
] as const;

function isAllowed(role: string | undefined): boolean {
  return role !== undefined && (ALLOWED_ROLES as readonly string[]).includes(role);
}

/** Liste les jobs actifs de l’utilisateur (plusieurs marchés en parallèle OK). */
export async function GET(request: NextRequest) {
  try {
    const session = await getAppSession(request);
    if (!session?.user) {
      return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
    }
    if (!isAllowed(session.user.role)) {
      return NextResponse.json({ error: "Accès refusé." }, { status: 403 });
    }

    const marketFilter = request.nextUrl.searchParams.get("market")?.trim();

    const jobs = await prisma.castingRosterFitJob.findMany({
      where: {
        userId: session.user.id,
        cancelRequested: false,
        status: { in: ["pending", "running"] },
        ...(marketFilter ? { market: marketFilter } : {}),
      },
      orderBy: { createdAt: "desc" },
      take: 50,
      select: {
        id: true,
        status: true,
        market: true,
        totalBrands: true,
        completed: true,
        failed: true,
        currentBrandName: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    // Verrou global (tous users + Contabo) → griser Analyser côté UI.
    const wizardBusy = await getCastingWizardBusyState(
      marketFilter || "FR"
    );

    // Compat : `active` = le plus récent (éventuellement filtré market).
    return NextResponse.json({
      active: jobs[0] || null,
      jobs,
      wizardBusy,
    });
  } catch (e) {
    console.error("GET /api/casting/roster-fit-jobs:", e);
    return NextResponse.json({ error: "Erreur serveur." }, { status: 500 });
  }
}

/** Crée un job + démarre le premier tick serveur. */
export async function POST(request: NextRequest) {
  try {
    const session = await getAppSession(request);
    if (!session?.user) {
      return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
    }
    if (!isAllowed(session.user.role)) {
      return NextResponse.json({ error: "Accès refusé." }, { status: 403 });
    }
    if (!process.env.XAI_API_KEY?.trim()) {
      return NextResponse.json(
        { error: "Clé XAI_API_KEY non configurée sur le serveur." },
        { status: 500 }
      );
    }

    const body = await request.json().catch(() => null);
    const market =
      typeof body?.market === "string" ? body.market.trim() : "FR";
    const talentIds = Array.isArray(body?.talentIds)
      ? body.talentIds.map((id: unknown) => String(id || "").trim()).filter(Boolean)
      : [];
    const rawBrands = Array.isArray(body?.brands) ? body.brands : [];

    const brands: CreateRosterFitJobBrandInput[] = [];
    for (const b of rawBrands) {
      if (!b || typeof b !== "object") continue;
      const groupKey = String(b.groupKey || "").trim();
      const brandName = String(b.brandName || "").trim();
      const research = normalizeBrandResearch(b.brandResearch);
      // Brief optionnel : le worker fait l’analyse marque si manquant (indiv / VPS).
      if (!groupKey || !brandName) continue;
      const targetIds = Array.isArray(b.targetIds)
        ? b.targetIds.map((id: unknown) => String(id || "").trim()).filter(Boolean)
        : [];
      brands.push({
        groupKey,
        brandName,
        company: b.company ? String(b.company) : null,
        brandResearch: research,
        targetIds,
        pipeline: b.pipeline === "BENELUX" ? "BENELUX" : b.pipeline === "FR" ? "FR" : null,
      });
    }

    if (talentIds.length === 0 || brands.length === 0) {
      return NextResponse.json(
        {
          error: "talentIds et brands sont requis.",
        },
        { status: 400 }
      );
    }

    const { jobId } = await createRosterFitJob({
      userId: session.user.id,
      market,
      talentIds,
      brands,
    });

    // Kick app (no-op si CASTING_FIT_EXTERNAL_WORKER=1 → le VPS pm2 consomme).
    kickRosterFitJobProcess(jobId);

    const external = isCastingFitExternalWorker();

    return NextResponse.json({
      jobId,
      totalBrands: brands.length,
      parallelActive: 1,
      worker: external ? "vps" : process.env.VERCEL ? "vercel" : "in-process",
      message: external
        ? "Casting lancé — 1 seul job à la fois (VPS). Tu peux quitter."
        : "Casting lancé — 1 seul job à la fois. Tu peux quitter.",
    });
  } catch (e) {
    if (e instanceof CastingWizardBusyError) {
      return NextResponse.json(
        {
          error: e.message,
          code: e.code,
          busy: e.busy,
        },
        { status: 409 }
      );
    }
    console.error("POST /api/casting/roster-fit-jobs:", e);
    return NextResponse.json(
      {
        error:
          e instanceof Error ? e.message : "Impossible de créer le job.",
      },
      { status: 500 }
    );
  }
}
