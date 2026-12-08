import OpenAI from "openai";
import { prisma } from "@/lib/prisma";
import { todayParisYmd } from "@/lib/user-activity-constants";
import {
  loadBureauContext,
  serializeBureauContext,
} from "@/lib/bureau/context";
import {
  isBureauPlanMode,
  isBureauPriority,
  type DailyPlanItemDraft,
  type DailyPlanResult,
  type BureauPlanMode,
} from "@/lib/bureau/types";

const MODEL = "gpt-4o";

function buildPrompt(
  dayYmd: string,
  contextJson: string,
  extraNotes: string | null
): string {
  return `Tu es le chef de cabinet stratégique de Sofian (patron multi-activités : Glow Up, SDS Pilates, Sds MOVES, Soleil du sud).
Date du jour (Europe/Paris) : ${dayYmd}.

CONTEXTE STRUCTURÉ (JSON) :
${contextJson}

${
  extraNotes
    ? `NOTES / CONVERSATION CHATGPT (ce qu'on s'est dit, en cours, idées) :
"""
${extraNotes.slice(0, 6000)}
"""
`
    : ""
}

MISSION :
1) Produis le planning PARFAIT pour AUJOURD'HUI (max 7 items).
2) Classe chaque item : DO (Sofian exécute), DELEGATE (quelqu'un de l'équipe), DECIDE (arbitrage patron), STRATEGY (avancer une stratégie sans micro-tâche existante).
3) Pour DELEGATE : assigneeHint = prénom/nom exact depuis "team" si possible, sinon rôle (ex. HEAD_OF_SALES).
4) Analyse aussi les stratégies futures : strategyOutlook (3-6 phrases) + delegations[] (ce qu'il faut sortir de la tête de Sofian).

Règles :
- Priorise : retards → deadlines → URGENT/HIGH → blocages stratégiques.
- Sofian ne doit garder que : décisions, relations clés, vision, 1-2 exécutions à fort levier.
- Le reste → DELEGATE avec un "to" clair dans delegations[] et/ou assigneeHint.
- Si tu rattaches une action existante, actionId exact ; sinon null.
- Titres actionnables (verbe + résultat).

JSON UNIQUEMENT :
{
  "summary": "focus du jour",
  "strategyOutlook": "lecture stratégique + prochaines marches",
  "items": [
    {
      "actionId": "id-ou-null",
      "title": "verbe + résultat",
      "why": "pourquoi aujourd'hui",
      "mode": "DO|DELEGATE|DECIDE|STRATEGY",
      "assigneeHint": "Sofian|Prénom Nom|rôle",
      "ventureHint": "Glow Up|..."
    }
  ],
  "delegations": [
    { "task": "...", "to": "Prénom ou rôle", "why": "..." }
  ]
}`;
}

function parsePlanJson(raw: string): DailyPlanResult | null {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const summary =
      typeof parsed.summary === "string" ? parsed.summary.trim() : "";
    if (!Array.isArray(parsed.items) || !summary) return null;

    const items: DailyPlanItemDraft[] = [];
    for (const row of parsed.items.slice(0, 8)) {
      if (!row || typeof row !== "object") continue;
      const r = row as Record<string, unknown>;
      const title = typeof r.title === "string" ? r.title.trim() : "";
      if (!title) continue;
      const mode: BureauPlanMode = isBureauPlanMode(r.mode) ? r.mode : "DO";
      items.push({
        actionId:
          typeof r.actionId === "string" && r.actionId.trim()
            ? r.actionId.trim()
            : null,
        title,
        why: typeof r.why === "string" && r.why.trim() ? r.why.trim() : null,
        mode,
        assigneeHint:
          typeof r.assigneeHint === "string" && r.assigneeHint.trim()
            ? r.assigneeHint.trim()
            : mode === "DO"
              ? "Sofian"
              : null,
        ventureHint:
          typeof r.ventureHint === "string" && r.ventureHint.trim()
            ? r.ventureHint.trim()
            : null,
      });
    }
    if (!items.length) return null;

    const strategyOutlook =
      typeof parsed.strategyOutlook === "string"
        ? parsed.strategyOutlook.trim()
        : null;

    const delegations: DailyPlanResult["delegations"] = [];
    if (Array.isArray(parsed.delegations)) {
      for (const d of parsed.delegations.slice(0, 12)) {
        if (!d || typeof d !== "object") continue;
        const row = d as Record<string, unknown>;
        const task = typeof row.task === "string" ? row.task.trim() : "";
        const to = typeof row.to === "string" ? row.to.trim() : "";
        const why = typeof row.why === "string" ? row.why.trim() : "";
        if (task && to) delegations.push({ task, to, why: why || "" });
      }
    }

    return {
      summary,
      items,
      model: MODEL,
      strategyOutlook,
      delegations,
    };
  } catch {
    return null;
  }
}

function fallbackPlan(
  ctx: Awaited<ReturnType<typeof loadBureauContext>>
): DailyPlanResult {
  const items: DailyPlanItemDraft[] = [];
  for (const a of ctx.overdueActions.slice(0, 3)) {
    items.push({
      actionId: a.id,
      title: a.title,
      why: "En retard",
      mode: "DO",
      assigneeHint: "Sofian",
      ventureHint: a.venture?.name ?? null,
    });
  }
  for (const a of ctx.openActions) {
    if (items.length >= 6) break;
    if (a.priority !== "URGENT" && a.priority !== "HIGH") continue;
    if (items.some((i) => i.actionId === a.id)) continue;
    items.push({
      actionId: a.id,
      title: a.title,
      why: `Priorité ${a.priority}`,
      mode: "DO",
      assigneeHint: "Sofian",
      ventureHint: a.venture?.name ?? null,
    });
  }
  if (!items.length) {
    items.push({
      actionId: null,
      title: "Clarifier 1 priorité par boîte",
      why: "Recadrer le focus",
      mode: "STRATEGY",
      assigneeHint: "Sofian",
    });
  }
  return {
    summary: "Planning de secours (IA indisponible).",
    items,
    model: "fallback-rules",
    strategyOutlook: null,
    delegations: [],
  };
}

async function callOpenAi(
  dayYmd: string,
  ctx: Awaited<ReturnType<typeof loadBureauContext>>,
  extraNotes: string | null
): Promise<DailyPlanResult | null> {
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) return null;

  const serialized = serializeBureauContext(ctx);
  const slim = {
    dayYmd: serialized.dayYmd,
    ventures: serialized.ventures,
    strategies: serialized.strategies.map((s) => ({
      id: s.id,
      title: s.title,
      intent: (s.intent || "").slice(0, 500),
      deadline: s.deadline,
      priority: s.priority,
      status: s.status,
      venture: s.venture.name,
    })),
    overdueActions: serialized.overdueActions.slice(0, 20),
    openActions: serialized.openActions.slice(0, 40),
    inboxNotes: serialized.inboxNotes.slice(0, 15).map((n) => ({
      kind: n.kind,
      body: n.body.slice(0, 800),
      createdAt: n.createdAt,
    })),
    team: serialized.team,
  };

  const prompt = buildPrompt(
    dayYmd,
    JSON.stringify(slim, null, 2),
    extraNotes
  ).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "");

  const openai = new OpenAI({ apiKey });
  const completion = await openai.chat.completions.create({
    model: MODEL,
    temperature: 0.35,
    max_tokens: 2200,
    response_format: { type: "json_object" },
    messages: [
      {
        role: "system",
        content:
          "Tu es un chef de cabinet exécutif. Tu priorises, tu délègues, tu protèges le temps du patron. JSON strict.",
      },
      { role: "user", content: prompt },
    ],
  });

  return parsePlanJson(completion.choices[0]?.message?.content || "");
}

async function persistPlan(
  dayYmd: string,
  source: string,
  result: DailyPlanResult,
  validActionIds: Set<string>
) {
  const itemsData = result.items.map((it, idx) => ({
    title: it.title.slice(0, 280),
    why: it.why?.slice(0, 400) || null,
    mode: it.mode || "DO",
    assigneeHint: it.assigneeHint?.slice(0, 120) || null,
    ventureHint: it.ventureHint?.slice(0, 120) || null,
    sortOrder: idx,
    actionId:
      it.actionId && validActionIds.has(it.actionId) ? it.actionId : null,
  }));

  return prisma.$transaction(async (tx) => {
    const existing = await tx.bureauDailyPlan.findUnique({ where: { dayYmd } });
    const rawJson = {
      items: result.items,
      strategyOutlook: result.strategyOutlook || null,
      delegations: result.delegations || [],
    };
    if (existing) {
      await tx.bureauDailyPlanItem.deleteMany({ where: { planId: existing.id } });
      return tx.bureauDailyPlan.update({
        where: { id: existing.id },
        data: {
          summary: result.summary,
          model: result.model,
          source,
          rawJson,
          generatedAt: new Date(),
          items: { create: itemsData },
        },
        include: { items: { orderBy: { sortOrder: "asc" } } },
      });
    }
    return tx.bureauDailyPlan.create({
      data: {
        dayYmd,
        summary: result.summary,
        model: result.model,
        source,
        rawJson,
        generatedAt: new Date(),
        items: { create: itemsData },
      },
      include: { items: { orderBy: { sortOrder: "asc" } } },
    });
  });
}

export async function generateAndStoreDailyPlan(options?: {
  dayYmd?: string;
  source?: string;
  force?: boolean;
  /** Notes conversation ChatGPT / brief oral */
  conversationNotes?: string | null;
}) {
  const dayYmd = options?.dayYmd || todayParisYmd();
  const source = options?.source || "app";
  const force = options?.force !== false;
  const conversationNotes = options?.conversationNotes?.trim() || null;

  if (conversationNotes) {
    await prisma.bureauInboxNote.create({
      data: {
        kind: "CONVERSATION",
        body: conversationNotes.slice(0, 12000),
        dayYmd,
        source: source === "chatgpt" ? "chatgpt" : source,
      },
    });
  }

  const ctx = await loadBureauContext({ dayYmd });
  if (ctx.plan && !force) {
    return {
      plan: ctx.plan,
      created: false as const,
      usedAi: false,
      strategyOutlook: null as string | null,
      delegations: [] as NonNullable<DailyPlanResult["delegations"]>,
    };
  }

  const inboxBlob = [
    conversationNotes,
    ...ctx.inboxNotes.map((n) => `[${n.kind}] ${n.body}`),
  ]
    .filter(Boolean)
    .join("\n\n");

  let result: DailyPlanResult;
  let usedAi = false;
  try {
    const ai = await callOpenAi(dayYmd, ctx, inboxBlob || null);
    if (ai) {
      result = ai;
      usedAi = true;
    } else {
      result = fallbackPlan(ctx);
    }
  } catch (e) {
    console.error("[bureau.generate-plan] OpenAI error", e);
    result = fallbackPlan(ctx);
  }

  const validActionIds = new Set(ctx.openActions.map((a) => a.id));
  for (const a of ctx.overdueActions) validActionIds.add(a.id);

  const plan = await persistPlan(dayYmd, source, result, validActionIds);

  return {
    plan,
    created: true as const,
    usedAi,
    strategyOutlook: result.strategyOutlook || null,
    delegations: result.delegations || [],
  };
}

/** ChatGPT pousse sa propre analyse (mémoire + jugement) → on stocke le plan. */
export async function syncPlanFromChatgpt(input: {
  dayYmd?: string;
  summary: string;
  strategyOutlook?: string | null;
  items: DailyPlanItemDraft[];
  delegations?: DailyPlanResult["delegations"];
  strategyBreakdown?: DailyPlanResult["strategyBreakdown"];
  conversationNotes?: string | null;
}) {
  const dayYmd = input.dayYmd || todayParisYmd();
  if (input.conversationNotes?.trim()) {
    await prisma.bureauInboxNote.create({
      data: {
        kind: "CONVERSATION",
        body: input.conversationNotes.trim().slice(0, 12000),
        dayYmd,
        source: "chatgpt",
      },
    });
  }

  const ctx = await loadBureauContext({ dayYmd });
  const validActionIds = new Set(ctx.openActions.map((a) => a.id));
  for (const a of ctx.overdueActions) validActionIds.add(a.id);
  const strategyById = new Map(ctx.strategies.map((s) => [s.id, s]));
  const existingTitles = new Set(
    [...ctx.openActions, ...ctx.overdueActions].map((a) =>
      a.title.trim().toLowerCase()
    )
  );

  const items = input.items
    .map((it) => ({
      ...it,
      title: String(it.title || "").trim(),
      mode: isBureauPlanMode(it.mode) ? it.mode : ("DO" as const),
      strategyId:
        it.strategyId && strategyById.has(it.strategyId) ? it.strategyId : null,
    }))
    .filter((it) => it.title)
    .slice(0, 10);

  if (!items.length) {
    throw new Error("items requis");
  }

  const result: DailyPlanResult = {
    summary: input.summary.trim() || "Planning ChatGPT",
    items,
    model: "chatgpt-sync",
    strategyOutlook: input.strategyOutlook?.trim() || null,
    delegations: input.delegations || [],
    strategyBreakdown: input.strategyBreakdown || [],
  };

  const createdFromBreakdown: { id: string; title: string; strategyId: string }[] =
    [];

  // Découpe stratégies → petites BureauAction liées
  for (const task of (input.strategyBreakdown || []).slice(0, 12)) {
    const strategy = strategyById.get(task.strategyId);
    if (!strategy) continue;
    const title = task.title.trim().slice(0, 280);
    if (!title) continue;
    const key = title.toLowerCase();
    if (existingTitles.has(key)) continue;
    const dueYmd =
      task.dueAt && /^\d{4}-\d{2}-\d{2}$/.test(task.dueAt)
        ? task.dueAt
        : dayYmd;
    const created = await prisma.bureauAction.create({
      data: {
        title,
        notes: [
          task.why,
          task.assigneeHint ? `Owner: ${task.assigneeHint}` : null,
          `Depuis stratégie: ${strategy.title}`,
        ]
          .filter(Boolean)
          .join("\n"),
        status: "TODO",
        priority: isBureauPriority(task.priority) ? task.priority : "NORMAL",
        ventureId: strategy.ventureId,
        strategyId: strategy.id,
        dueAt: new Date(`${dueYmd}T18:00:00+01:00`),
      },
    });
    existingTitles.add(key);
    validActionIds.add(created.id);
    createdFromBreakdown.push({
      id: created.id,
      title: created.title,
      strategyId: strategy.id,
    });
  }

  // Crée des actions Bureau pour les DO sans actionId
  for (const it of items) {
    if (it.actionId || it.mode === "DELEGATE") continue;
    const strategy =
      it.strategyId && strategyById.has(it.strategyId)
        ? strategyById.get(it.strategyId)!
        : null;
    const venture = strategy
      ? ctx.ventures.find((v) => v.id === strategy.ventureId) || null
      : it.ventureHint
        ? ctx.ventures.find(
            (v) =>
              v.name.toLowerCase() === it.ventureHint!.toLowerCase() ||
              v.slug === it.ventureHint!.toLowerCase()
          )
        : null;
    const created = await prisma.bureauAction.create({
      data: {
        title: it.title.slice(0, 280),
        notes: [it.why, it.assigneeHint ? `Owner: ${it.assigneeHint}` : null]
          .filter(Boolean)
          .join("\n"),
        status: "TODO",
        priority: "NORMAL",
        ventureId: venture?.id ?? strategy?.ventureId ?? null,
        strategyId: strategy?.id ?? null,
        dueAt: new Date(`${dayYmd}T18:00:00+01:00`),
      },
    });
    it.actionId = created.id;
    validActionIds.add(created.id);
  }

  const plan = await persistPlan(dayYmd, "chatgpt-sync", result, validActionIds);
  return {
    plan,
    strategyOutlook: result.strategyOutlook,
    delegations: result.delegations || [],
    strategyBreakdownCreated: createdFromBreakdown,
  };
}

export async function ingestBureauNote(input: {
  body: string;
  kind?: string;
  dayYmd?: string | null;
  meta?: Record<string, unknown>;
}) {
  const body = input.body.trim();
  if (!body) throw new Error("body requis");
  return prisma.bureauInboxNote.create({
    data: {
      body: body.slice(0, 12000),
      kind: (input.kind || "CONVERSATION").slice(0, 40),
      dayYmd: input.dayYmd || todayParisYmd(),
      source: "chatgpt",
      meta: (input.meta ?? {}) as object,
    },
  });
}
