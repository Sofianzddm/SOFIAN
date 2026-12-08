import { prisma } from "@/lib/prisma";
import { addParisDays, todayParisYmd } from "@/lib/user-activity-constants";
import { ensureDefaultVentures } from "@/lib/bureau/seed";
import { loadBureauTeamRoster } from "@/lib/bureau/team";

export async function loadBureauContext(options?: { dayYmd?: string }) {
  await ensureDefaultVentures();
  const dayYmd = options?.dayYmd || todayParisYmd();
  const horizon = addParisDays(dayYmd, 14);

  const [ventures, strategies, openActions, overdueActions, plan, inboxNotes, team] =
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
      prisma.bureauInboxNote.findMany({
        where: {
          OR: [{ dayYmd }, { dayYmd: null, createdAt: { gte: new Date(Date.now() - 7 * 864e5) } }],
        },
        orderBy: { createdAt: "desc" },
        take: 30,
      }),
      loadBureauTeamRoster(),
    ]);

  return {
    dayYmd,
    ventures,
    strategies,
    openActions,
    overdueActions,
    plan,
    inboxNotes,
    team,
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
    inboxNotes: ctx.inboxNotes.map((n) => ({
      id: n.id,
      kind: n.kind,
      body: n.body,
      dayYmd: n.dayYmd,
      source: n.source,
      createdAt: n.createdAt.toISOString(),
    })),
    team: ctx.team.map((t) => ({
      id: t.id,
      name: t.name,
      jobTitle: t.jobTitle,
      department: t.department,
      role: t.role,
    })),
    plan: ctx.plan
      ? {
          id: ctx.plan.id,
          dayYmd: ctx.plan.dayYmd,
          summary: ctx.plan.summary,
          model: ctx.plan.model,
          source: ctx.plan.source,
          generatedAt: ctx.plan.generatedAt.toISOString(),
          strategyOutlook: extractOutlook(ctx.plan.rawJson),
          delegations: extractDelegations(ctx.plan.rawJson),
          items: ctx.plan.items.map((it) => ({
            id: it.id,
            title: it.title,
            why: it.why,
            mode: it.mode,
            assigneeHint: it.assigneeHint,
            ventureHint: it.ventureHint,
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

function extractOutlook(raw: unknown): string | null {
  if (!raw || typeof raw !== "object") return null;
  const v = (raw as Record<string, unknown>).strategyOutlook;
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

function extractDelegations(
  raw: unknown
): { task: string; to: string; why: string }[] {
  if (!raw || typeof raw !== "object") return [];
  const arr = (raw as Record<string, unknown>).delegations;
  if (!Array.isArray(arr)) return [];
  const out: { task: string; to: string; why: string }[] = [];
  for (const d of arr) {
    if (!d || typeof d !== "object") continue;
    const row = d as Record<string, unknown>;
    const task = typeof row.task === "string" ? row.task : "";
    const to = typeof row.to === "string" ? row.to : "";
    if (!task || !to) continue;
    out.push({
      task,
      to,
      why: typeof row.why === "string" ? row.why : "",
    });
  }
  return out;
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
