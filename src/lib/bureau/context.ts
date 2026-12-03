import { prisma } from "@/lib/prisma";
import { addParisDays, todayParisYmd } from "@/lib/user-activity-constants";
import { ensureDefaultVentures } from "@/lib/bureau/seed";

export async function loadBureauContext(options?: { dayYmd?: string }) {
  await ensureDefaultVentures();
  const dayYmd = options?.dayYmd || todayParisYmd();
  const horizon = addParisDays(dayYmd, 14);

  const [ventures, strategies, openActions, overdueActions, plan] =
    await Promise.all([
      prisma.bureauVenture.findMany({
        where: { archivedAt: null },
        orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
      }),
      prisma.bureauStrategy.findMany({
        where: { status: { in: ["IDEA", "ACTIVE", "PAUSED"] } },
        include: {
          venture: { select: { id: true, name: true, color: true, slug: true } },
          _count: { select: { actions: true } },
        },
        orderBy: [{ priority: "desc" }, { deadline: "asc" }, { updatedAt: "desc" }],
      }),
      prisma.bureauAction.findMany({
        where: {
          status: { in: ["TODO", "DOING"] },
          OR: [
            { dueAt: null },
            { dueAt: { lte: new Date(`${horizon}T23:59:59+01:00`) } },
          ],
        },
        include: {
          venture: { select: { id: true, name: true, color: true, slug: true } },
          strategy: { select: { id: true, title: true, deadline: true, priority: true } },
        },
        orderBy: [{ priority: "desc" }, { dueAt: "asc" }, { sortOrder: "asc" }],
        take: 80,
      }),
      prisma.bureauAction.findMany({
        where: {
          status: { in: ["TODO", "DOING"] },
          dueAt: { lt: new Date(`${dayYmd}T00:00:00+01:00`) },
        },
        include: {
          venture: { select: { id: true, name: true, color: true, slug: true } },
          strategy: { select: { id: true, title: true } },
        },
        orderBy: [{ dueAt: "asc" }],
        take: 40,
      }),
      prisma.bureauDailyPlan.findUnique({
        where: { dayYmd },
        include: {
          items: {
            orderBy: { sortOrder: "asc" },
            include: {
              action: {
                select: {
                  id: true,
                  title: true,
                  status: true,
                  priority: true,
                  dueAt: true,
                  ventureId: true,
                  strategyId: true,
                },
              },
            },
          },
        },
      }),
    ]);

  return {
    dayYmd,
    ventures,
    strategies,
    openActions,
    overdueActions,
    plan,
  };
}

export function serializeBureauContext(
  ctx: Awaited<ReturnType<typeof loadBureauContext>>
) {
  return {
    dayYmd: ctx.dayYmd,
    ventures: ctx.ventures.map((v) => ({
      id: v.id,
      name: v.name,
      slug: v.slug,
      color: v.color,
      notes: v.notes,
      sortOrder: v.sortOrder,
    })),
    strategies: ctx.strategies.map((s) => ({
      id: s.id,
      title: s.title,
      intent: s.intent,
      deadline: s.deadline?.toISOString() ?? null,
      priority: s.priority,
      status: s.status,
      venture: s.venture,
      openActionsCount: s._count.actions,
    })),
    overdueActions: ctx.overdueActions.map(serializeAction),
    openActions: ctx.openActions.map(serializeAction),
    plan: ctx.plan
      ? {
          id: ctx.plan.id,
          dayYmd: ctx.plan.dayYmd,
          summary: ctx.plan.summary,
          model: ctx.plan.model,
          source: ctx.plan.source,
          generatedAt: ctx.plan.generatedAt.toISOString(),
          items: ctx.plan.items.map((it) => ({
            id: it.id,
            title: it.title,
            why: it.why,
            sortOrder: it.sortOrder,
            doneAt: it.doneAt?.toISOString() ?? null,
            actionId: it.actionId,
            action: it.action
              ? {
                  id: it.action.id,
                  title: it.action.title,
                  status: it.action.status,
                  priority: it.action.priority,
                  dueAt: it.action.dueAt?.toISOString() ?? null,
                }
              : null,
          })),
        }
      : null,
  };
}

function serializeAction(a: {
  id: string;
  title: string;
  notes: string | null;
  dueAt: Date | null;
  priority: string;
  status: string;
  estimatedMinutes: number | null;
  venture: { id: string; name: string; color: string; slug: string } | null;
  strategy: { id: string; title: string; deadline?: Date | null; priority?: string } | null;
}) {
  return {
    id: a.id,
    title: a.title,
    notes: a.notes,
    dueAt: a.dueAt?.toISOString() ?? null,
    priority: a.priority,
    status: a.status,
    estimatedMinutes: a.estimatedMinutes,
    venture: a.venture,
    strategy: a.strategy
      ? {
          id: a.strategy.id,
          title: a.strategy.title,
          deadline: a.strategy.deadline?.toISOString?.() ?? null,
          priority: a.strategy.priority ?? null,
        }
      : null,
  };
}
