import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAppSession } from "@/lib/getAppSession";
import {
  INDIV_SALES_PROMPT_VERSION,
  isCurrentIndivSalesPromptVersion,
  isIndivDraftManuallyEdited,
} from "@/lib/indiv-sales-copy";
import { createIndivDraftJob } from "@/lib/casting-indiv-draft-job";

const ALLOWED = [
  "ADMIN",
  "HEAD_OF",
  "CASTING_MANAGER",
  "HEAD_OF_SALES",
  "STRATEGY_PLANNER",
] as const;

/**
 * Régénère en masse les brouillons indiv sur l’ancien prompt.
 * - Skip brouillons modifiés manuellement
 * - Skip déjà envoyés
 * - Réutilise les snapshots research quand exploitables
 */
export async function POST(request: NextRequest) {
  try {
    const session = await getAppSession(request);
    if (!session?.user) {
      return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
    }
    if (!ALLOWED.includes(session.user.role as (typeof ALLOWED)[number])) {
      return NextResponse.json({ error: "Permissions insuffisantes" }, { status: 403 });
    }

    const body = await request.json().catch(() => ({}));
    const talentId = String(body.talentId || "").trim() || null;
    const limit = Math.min(Math.max(Number(body.limit) || 50, 1), 200);
    const dryRun = body.dryRun === true;

    const candidates = await prisma.contactMission.findMany({
      where: {
        stage: "DRAFTED_FOR_VALIDATION",
        sentAt: null,
        draftEmailBody: { not: null },
        talentId: talentId || { not: null },
        scheduledSendAt: null,
      },
      orderBy: { updatedAt: "desc" },
      take: limit * 3,
      select: {
        id: true,
        talentId: true,
        targetBrand: true,
        creatorName: true,
        draftEmailBody: true,
        castingResearchSnapshot: true,
      },
    });

    const toRegen: string[] = [];
    const skippedManual: string[] = [];
    const skippedCurrent: string[] = [];
    const skippedNoSnap: string[] = [];

    for (const m of candidates) {
      if (toRegen.length >= limit) break;
      const snap = m.castingResearchSnapshot;
      const flags = snap && typeof snap === "object" ? (snap as Record<string, unknown>) : {};
      const version = String(flags.promptVersion || "").trim();
      if (isCurrentIndivSalesPromptVersion(version)) {
        skippedCurrent.push(m.id);
        continue;
      }
      if (isIndivDraftManuallyEdited(snap, m.draftEmailBody)) {
        skippedManual.push(m.id);
        continue;
      }
      if (!flags.brandResearch || !flags.talentResearch) {
        skippedNoSnap.push(m.id);
        // Toujours éligible : le job refaire les recherches
      }
      // Heuristique indiv : pas de livrables campagne dans snap pipeline projet
      if (flags.pipeline === "projet") continue;
      toRegen.push(m.id);
    }

    if (dryRun) {
      return NextResponse.json({
        dryRun: true,
        promptVersion: INDIV_SALES_PROMPT_VERSION,
        wouldRegen: toRegen.length,
        missionIds: toRegen,
        skippedManual: skippedManual.length,
        skippedCurrent: skippedCurrent.length,
        skippedNoSnap: skippedNoSnap.length,
      });
    }

    if (toRegen.length === 0) {
      return NextResponse.json({
        ok: true,
        regenerated: 0,
        message: "Aucun brouillon à régénérer.",
      });
    }

    // Grouper par talent pour createIndivDraftJob
    const byTalent = new Map<string, string[]>();
    const rows = await prisma.contactMission.findMany({
      where: { id: { in: toRegen } },
      select: { id: true, talentId: true },
    });
    for (const r of rows) {
      if (!r.talentId) continue;
      const list = byTalent.get(r.talentId) || [];
      list.push(r.id);
      byTalent.set(r.talentId, list);
    }

    const jobs: Array<{ talentId: string; jobId: string; count: number }> = [];
    for (const [tid, missionIds] of byTalent) {
      const meta = await prisma.contactMission.findMany({
        where: { id: { in: missionIds } },
        select: { id: true, targetBrand: true, talentId: true },
      });
      // DRAFTED + ancienne version → needsPromptRegen=true (snapshots réutilisés).
      const { jobId } = await createIndivDraftJob({
        userId: session.user.id,
        talentId: tid,
        items: meta.map((m) => ({
          missionId: m.id,
          talentId: m.talentId,
          brandName: m.targetBrand,
        })),
      });
      jobs.push({ talentId: tid, jobId, count: missionIds.length });
    }

    return NextResponse.json({
      ok: true,
      promptVersion: INDIV_SALES_PROMPT_VERSION,
      regenerated: toRegen.length,
      jobs,
      skippedManual: skippedManual.length,
      skippedCurrent: skippedCurrent.length,
    });
  } catch (e) {
    console.error("[indiv-prompt-regen]", e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Erreur" },
      { status: 500 }
    );
  }
}

export async function GET(request: NextRequest) {
  const session = await getAppSession(request);
  if (!session?.user) {
    return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  }
  return NextResponse.json({
    promptVersion: INDIV_SALES_PROMPT_VERSION,
    endpoint: "POST /api/casting/indiv-prompt-regen",
    body: {
      dryRun: true,
      talentId: "optional",
      limit: 50,
    },
  });
}
