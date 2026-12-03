import OpenAI from "openai";
import { prisma } from "@/lib/prisma";
import { todayParisYmd } from "@/lib/user-activity-constants";
import {
  loadBureauContext,
  serializeBureauContext,
} from "@/lib/bureau/context";
import type { DailyPlanItemDraft, DailyPlanResult } from "@/lib/bureau/types";

const MODEL = "gpt-4o";

function buildPrompt(dayYmd: string, contextJson: string): string {
  return `Tu es le chef de cabinet stratégique de Sofian (patron multi-activités).
Date du jour (Europe/Paris) : ${dayYmd}.

CONTEXTE STRUCTURÉ (JSON) :
${contextJson}

MISSION :
Produis le planning PARFAIT pour AUJOURD'HUI seulement.
- Max 5 à 7 actions concrètes (pas plus).
- Priorise : retards → deadlines proches → HIGH/URGENT → avancées stratégiques bloquantes.
- Équilibre les boîtes si pertinent (Glow Up / marque / pilates), sauf si un incendie l'emporte.
- Si une stratégie n'a pas d'action liée, propose UNE micro-action concrète pour avancer (sans inventer de fausses données).
- Chaque item doit avoir un "why" court (1 phrase).
- Si tu rattaches une action existante, utilise son id exact dans actionId.
- Sinon actionId = null et un titre actionnable.

Réponds UNIQUEMENT en JSON :
{
  "summary": "2-4 phrases : focus du jour + ordre de bataille",
  "items": [
    { "actionId": "id-ou-null", "title": "verbe + résultat", "why": "pourquoi aujourd'hui" }
  ]
}`;
}

function parsePlanJson(raw: string): DailyPlanResult | null {
  try {
    const parsed = JSON.parse(raw) as {
      summary?: unknown;
      items?: unknown;
    };
    const summary =
      typeof parsed.summary === "string" ? parsed.summary.trim() : "";
    if (!Array.isArray(parsed.items) || !summary) return null;

    const items: DailyPlanItemDraft[] = [];
    for (const row of parsed.items.slice(0, 8)) {
      if (!row || typeof row !== "object") continue;
      const r = row as Record<string, unknown>;
      const title = typeof r.title === "string" ? r.title.trim() : "";
      if (!title) continue;
      const actionId =
        typeof r.actionId === "string" && r.actionId.trim()
          ? r.actionId.trim()
          : null;
      const why =
        typeof r.why === "string" && r.why.trim() ? r.why.trim() : null;
      items.push({ actionId, title, why });
    }
    if (!items.length) return null;
    return { summary, items, model: MODEL };
  } catch {
    return null;
  }
}

/** Fallback déterministe si OpenAI KO. */
function fallbackPlan(
  ctx: Awaited<ReturnType<typeof loadBureauContext>>
): DailyPlanResult {
  const pool = [
    ...ctx.overdueActions.map((a) => ({
      actionId: a.id,
      title: a.title,
      why: "En retard — à débloquer en premier",
      score: 100,
    })),
    ...ctx.openActions
      .filter((a) => a.priority === "URGENT" || a.priority === "HIGH")
      .map((a) => ({
        actionId: a.id,
        title: a.title,
        why: `Priorité ${a.priority}`,
        score: a.priority === "URGENT" ? 90 : 70,
      })),
    ...ctx.strategies
      .filter((s) => s.status === "ACTIVE" && s.deadline)
      .slice(0, 3)
      .map((s) => ({
        actionId: null as string | null,
        title: `Avancer : ${s.title}`,
        why: `Stratégie ${s.venture.name} — deadline proche`,
        score: 60,
      })),
  ];

  const seen = new Set<string>();
  const items: DailyPlanItemDraft[] = [];
  for (const p of pool.sort((a, b) => b.score - a.score)) {
    const key = p.actionId || p.title;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({ actionId: p.actionId, title: p.title, why: p.why });
    if (items.length >= 6) break;
  }

  if (!items.length) {
    items.push({
      actionId: null,
      title: "Clarifier 1 priorité par boîte pour la semaine",
      why: "Aucune action ouverte — recadrer le focus",
    });
  }

  return {
    summary:
      "Planning de secours (IA indisponible) : retards et urgences d’abord, puis avancées stratégiques.",
    items,
    model: "fallback-rules",
  };
}

async function callOpenAi(
  dayYmd: string,
  ctx: Awaited<ReturnType<typeof loadBureauContext>>
): Promise<DailyPlanResult | null> {
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) return null;

  const serialized = serializeBureauContext(ctx);
  const slim = {
    dayYmd: serialized.dayYmd,
    ventures: serialized.ventures.map((v) => ({
      id: v.id,
      name: v.name,
      notes: v.notes,
    })),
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
    openActions: serialized.openActions.slice(0, 40).map((a) => ({
      id: a.id,
      title: a.title,
      notes: (a.notes || "").slice(0, 200),
      dueAt: a.dueAt,
      priority: a.priority,
      status: a.status,
      estimatedMinutes: a.estimatedMinutes,
      venture: a.venture?.name ?? null,
      strategy: a.strategy?.title ?? null,
    })),
  };

  const prompt = buildPrompt(dayYmd, JSON.stringify(slim, null, 2)).replace(
    /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g,
    ""
  );

  const openai = new OpenAI({ apiKey });
  const completion = await openai.chat.completions.create({
    model: MODEL,
    temperature: 0.35,
    max_tokens: 1400,
    response_format: { type: "json_object" },
    messages: [
      {
        role: "system",
        content:
          "Tu es un stratège exécutif francophone. Tu produis des plannings journaliers concrets et priorisés. JSON strict uniquement.",
      },
      { role: "user", content: prompt },
    ],
  });

  const raw = completion.choices[0]?.message?.content || "";
  return parsePlanJson(raw);
}

export async function generateAndStoreDailyPlan(options?: {
  dayYmd?: string;
  source?: string;
  force?: boolean;
}) {
  const dayYmd = options?.dayYmd || todayParisYmd();
  const source = options?.source || "app";
  const force = options?.force !== false;

  const ctx = await loadBureauContext({ dayYmd });
  if (ctx.plan && !force) {
    return { plan: ctx.plan, created: false as const, usedAi: false };
  }

  let result: DailyPlanResult;
  let usedAi = false;
  try {
    const ai = await callOpenAi(dayYmd, ctx);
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

  const itemsData = result.items.map((it, idx) => ({
    title: it.title.slice(0, 280),
    why: it.why?.slice(0, 400) || null,
    sortOrder: idx,
    actionId:
      it.actionId && validActionIds.has(it.actionId) ? it.actionId : null,
  }));

  const plan = await prisma.$transaction(async (tx) => {
    const existing = await tx.bureauDailyPlan.findUnique({
      where: { dayYmd },
    });
    if (existing) {
      await tx.bureauDailyPlanItem.deleteMany({
        where: { planId: existing.id },
      });
      return tx.bureauDailyPlan.update({
        where: { id: existing.id },
        data: {
          summary: result.summary,
          model: result.model,
          source,
          rawJson: { items: result.items },
          generatedAt: new Date(),
          items: { create: itemsData },
        },
        include: {
          items: { orderBy: { sortOrder: "asc" } },
        },
      });
    }
    return tx.bureauDailyPlan.create({
      data: {
        dayYmd,
        summary: result.summary,
        model: result.model,
        source,
        rawJson: { items: result.items },
        generatedAt: new Date(),
        items: { create: itemsData },
      },
      include: {
        items: { orderBy: { sortOrder: "asc" } },
      },
    });
  });

  return { plan, created: true as const, usedAi };
}
