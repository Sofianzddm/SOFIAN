/**
 * Bureau Patron → même pipeline ChatGPT web que la carto (Contabo /ask-async).
 * kind: "carto" (session Sofian sur le VPS lab).
 */

import {
  appendEndMarkerInstruction,
  answerHasEndMarker,
  stripEndMarker,
} from "@/lib/carto-chat-vps/end-marker";
import {
  cartoChatVpsAskAsync,
  cartoChatVpsHealth,
  cartoChatVpsReadLast,
  isCartoChatVpsConfigured,
} from "@/lib/carto-chat-vps/vps-client";
import {
  loadBureauContext,
  serializeBureauContext,
} from "@/lib/bureau/context";
import { syncPlanFromChatgpt } from "@/lib/bureau/generate-plan";
import {
  isBureauPlanMode,
  type DailyPlanItemDraft,
  type DailyPlanResult,
} from "@/lib/bureau/types";
import { prisma } from "@/lib/prisma";
import { todayParisYmd } from "@/lib/user-activity-constants";

const PENDING_KIND = "PENDING_VPS";

export function isBureauChatVpsConfigured(): boolean {
  return isCartoChatVpsConfigured();
}

function buildBureauVpsPrompt(
  dayYmd: string,
  ctxJson: string,
  extraNotes: string | null
): string {
  return `Tu es le chef de cabinet stratégique de Sofian (Glow Up, SDS Pilates, Sds MOVES, Soleil du sud).
Tu es dans SON ChatGPT (session web). Tu connais déjà Sofian via ta mémoire de conversation.

Date Europe/Paris : ${dayYmd}

CONTEXTE STRUCTURÉ DU BUREAU (JSON) :
${ctxJson}

${
  extraNotes
    ? `NOTES RÉCENTES / EN COURS :
"""
${extraNotes.slice(0, 5000)}
"""
`
    : ""
}

MISSION :
1) Lis les stratégies (id, intent, deadline, priority) et les actions déjà liées — c'est la source de vérité.
2) Pour chaque stratégie ACTIVE avec deadline proche ou URGENT/HIGH : DÉCOUPE en petites tâches concrètes (30–90 min) manquantes, avec dueAt réaliste avant la deadline.
3) Réponds à : « que dois-je faire AUJOURD'HUI ? » — ACTIONS DU JOUR (max 7), tirées en priorité des stratégies / deadlines / retards.
4) Sofian garde : décisions, relations clés, vision, 1-2 exécutions à fort levier. Le reste → DELEGATE (team).

Réponds UNIQUEMENT avec un bloc JSON (pas de markdown autour si possible), de cette forme exacte :
{
  "summary": "focus du jour en 2-4 phrases",
  "strategyOutlook": "où en sont les stratégies + prochaines marches jusqu'aux deadlines",
  "items": [
    {
      "title": "verbe + résultat",
      "why": "pourquoi aujourd'hui (cite la stratégie / deadline)",
      "mode": "DO|DELEGATE|DECIDE|STRATEGY",
      "assigneeHint": "Sofian|Prénom Nom|rôle",
      "ventureHint": "Glow Up|SDS Pilates|Sds MOVES|Soleil du sud",
      "strategyId": "id stratégie si l'item avance une stratégie connue",
      "actionId": "id action existante si tu reprends une openActions"
    }
  ],
  "strategyBreakdown": [
    {
      "strategyId": "id stratégie existante",
      "title": "petite tâche concrète à créer",
      "dueAt": "YYYY-MM-DD",
      "assigneeHint": "Sofian|Prénom",
      "priority": "LOW|NORMAL|HIGH|URGENT",
      "why": "lien deadline / intent"
    }
  ],
  "delegations": [
    { "task": "…", "to": "Prénom ou rôle", "why": "…" }
  ]
}

Règles :
- JSON valide uniquement (pas de commentaire).
- Respecte les deadlines : une stratégie qui arrive = tâches découpées + au moins 1 item du jour si critique.
- strategyBreakdown : seulement des tâches NOUVELLES utiles (pas de doublon avec openActions). Max 12 au total, 2–4 par stratégie prioritaire.
- mode DO = Sofian exécute ; DELEGATE = équipe ; DECIDE = arbitrage ; STRATEGY = avancer une stratégie.
- N'invente pas de collaborateurs hors "team". N'invente pas de strategyId.`;
}

function extractJsonObject(raw: string): Record<string, unknown> | null {
  const text = String(raw || "").trim();
  if (!text) return null;

  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fenced?.[1] || text).trim();

  try {
    const parsed = JSON.parse(candidate);
    if (parsed && typeof parsed === "object") {
      return parsed as Record<string, unknown>;
    }
  } catch {
    /* try brace slice */
  }

  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(candidate.slice(start, end + 1));
    if (parsed && typeof parsed === "object") {
      return parsed as Record<string, unknown>;
    }
  } catch {
    return null;
  }
  return null;
}

function parseBureauAnswer(raw: string): {
  summary: string;
  strategyOutlook: string | null;
  items: DailyPlanItemDraft[];
  delegations: NonNullable<DailyPlanResult["delegations"]>;
  strategyBreakdown: NonNullable<DailyPlanResult["strategyBreakdown"]>;
} {
  const obj = extractJsonObject(raw);
  if (!obj) {
    throw new Error(
      "Réponse ChatGPT web sans JSON exploitable — relance ou attends la fin du message"
    );
  }

  const summary =
    typeof obj.summary === "string" && obj.summary.trim()
      ? obj.summary.trim()
      : "Planning ChatGPT web";

  const items: DailyPlanItemDraft[] = [];
  if (Array.isArray(obj.items)) {
    for (const row of obj.items.slice(0, 10)) {
      if (!row || typeof row !== "object") continue;
      const r = row as Record<string, unknown>;
      const title = String(r.title || "").trim();
      if (!title) continue;
      items.push({
        title,
        why: r.why == null ? null : String(r.why),
        mode: isBureauPlanMode(r.mode) ? r.mode : "DO",
        assigneeHint:
          r.assigneeHint == null ? null : String(r.assigneeHint),
        ventureHint: r.ventureHint == null ? null : String(r.ventureHint),
        actionId: r.actionId == null ? null : String(r.actionId),
        strategyId: r.strategyId == null ? null : String(r.strategyId),
      });
    }
  }
  if (!items.length) {
    throw new Error("JSON ChatGPT web sans items");
  }

  const delegations: NonNullable<DailyPlanResult["delegations"]> = [];
  if (Array.isArray(obj.delegations)) {
    for (const d of obj.delegations.slice(0, 12)) {
      if (!d || typeof d !== "object") continue;
      const row = d as Record<string, unknown>;
      const task = String(row.task || "").trim();
      const to = String(row.to || "").trim();
      if (!task || !to) continue;
      delegations.push({
        task,
        to,
        why: String(row.why || "").trim(),
      });
    }
  }

  const strategyBreakdown: NonNullable<DailyPlanResult["strategyBreakdown"]> =
    [];
  if (Array.isArray(obj.strategyBreakdown)) {
    for (const row of obj.strategyBreakdown.slice(0, 12)) {
      if (!row || typeof row !== "object") continue;
      const r = row as Record<string, unknown>;
      const strategyId = String(r.strategyId || "").trim();
      const title = String(r.title || "").trim();
      if (!strategyId || !title) continue;
      const prio = String(r.priority || "NORMAL").toUpperCase();
      strategyBreakdown.push({
        strategyId,
        title,
        dueAt:
          typeof r.dueAt === "string" && /^\d{4}-\d{2}-\d{2}/.test(r.dueAt)
            ? r.dueAt.slice(0, 10)
            : null,
        assigneeHint:
          r.assigneeHint == null ? null : String(r.assigneeHint),
        priority:
          prio === "LOW" ||
          prio === "NORMAL" ||
          prio === "HIGH" ||
          prio === "URGENT"
            ? prio
            : "NORMAL",
        why: r.why == null ? null : String(r.why),
      });
    }
  }

  return {
    summary,
    strategyOutlook:
      typeof obj.strategyOutlook === "string"
        ? obj.strategyOutlook.trim()
        : null,
    items,
    delegations,
    strategyBreakdown,
  };
}

async function rememberPendingVps(opts: {
  dayYmd: string;
  endMarker: string;
  promptPreview: string;
}) {
  await prisma.bureauInboxNote.create({
    data: {
      kind: PENDING_KIND,
      body: `Job ChatGPT web en cours (marker ${opts.endMarker})`,
      dayYmd: opts.dayYmd,
      source: "chatgpt-vps",
      meta: {
        endMarker: opts.endMarker,
        promptPreview: opts.promptPreview.slice(0, 400),
        startedAt: new Date().toISOString(),
      },
    },
  });
}

export async function getPendingBureauVpsJob(dayYmd?: string) {
  const day = dayYmd || todayParisYmd();
  const note = await prisma.bureauInboxNote.findFirst({
    where: { kind: PENDING_KIND, dayYmd: day },
    orderBy: { createdAt: "desc" },
  });
  if (!note) return null;
  const meta = (note.meta || {}) as Record<string, unknown>;
  const endMarker =
    typeof meta.endMarker === "string" ? meta.endMarker : null;
  if (!endMarker) return null;
  return {
    noteId: note.id,
    endMarker,
    dayYmd: day,
    createdAt: note.createdAt.toISOString(),
  };
}

/** Lance le prompt dans ChatGPT web (async, même worker que la carto). */
export async function startBureauChatVps(opts?: {
  dayYmd?: string;
  conversationNotes?: string | null;
}) {
  if (!isBureauChatVpsConfigured()) {
    throw new Error("CARTO_CHAT_VPS_URL manquant — VPS ChatGPT web non configuré");
  }

  const dayYmd = opts?.dayYmd || todayParisYmd();
  // Ne pas bloquer sur /health : comme le script priorités, on enqueue via
  // ask-async même si health timeoute / loggedIn flaky (CDP auto-heal).
  const health = await cartoChatVpsHealth({ kind: "carto", timeoutMs: 4_000 });

  const ctx = await loadBureauContext({ dayYmd });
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
      openActionsCount: s.openActionsCount,
      // actions déjà liées (pour éviter les doublons au découpage)
      linkedActions: serialized.openActions
        .filter((a) => a.strategy?.id === s.id)
        .slice(0, 8)
        .map((a) => ({
          id: a.id,
          title: a.title,
          dueAt: a.dueAt,
          priority: a.priority,
          status: a.status,
        })),
    })),
    overdueActions: serialized.overdueActions.slice(0, 15),
    openActions: serialized.openActions.slice(0, 40).map((a) => ({
      id: a.id,
      title: a.title,
      dueAt: a.dueAt,
      priority: a.priority,
      status: a.status,
      venture: a.venture?.name ?? null,
      strategyId: a.strategy?.id ?? null,
      strategyTitle: a.strategy?.title ?? null,
      strategyDeadline: a.strategy?.deadline ?? null,
    })),
    inboxNotes: serialized.inboxNotes
      .filter((n) => n.kind !== PENDING_KIND)
      .slice(0, 12)
      .map((n) => ({ kind: n.kind, body: n.body.slice(0, 600) })),
    team: serialized.team,
  };

  const extra = [
    opts?.conversationNotes?.trim() || "",
    ...ctx.inboxNotes
      .filter((n) => n.kind !== PENDING_KIND)
      .slice(0, 8)
      .map((n) => `[${n.kind}] ${n.body}`),
  ]
    .filter(Boolean)
    .join("\n\n");

  const basePrompt = buildBureauVpsPrompt(
    dayYmd,
    JSON.stringify(slim, null, 2),
    extra || null
  );
  const { prompt, endMarker } = appendEndMarkerInstruction(basePrompt);

  const started = await cartoChatVpsAskAsync({
    prompt,
    endMarker,
    timeoutMs: 540_000,
    kind: "carto",
    // Effort un cran au-dessus d'Instant pour le raisonnement stratégique
    effortLevel: 3,
  });

  await rememberPendingVps({
    dayYmd,
    endMarker: started.endMarker || endMarker,
    promptPreview: started.promptPreview,
  });

  return {
    ok: true as const,
    dayYmd,
    endMarker: started.endMarker || endMarker,
    startedAt: started.startedAt,
    promptPreview: started.promptPreview,
    vps: {
      loggedIn: health.ok ? health.loggedIn : undefined,
      busy: health.ok ? health.busy : undefined,
      slots: health.ok ? health.slots : undefined,
      healthSkipped: !health.ok,
    },
  };
}

/**
 * Lit l'écran ChatGPT web. Si le marker est là → parse JSON → sync Bureau.
 * Si pas encore prêt → { pending: true }.
 */
export async function completeBureauChatVps(opts?: {
  dayYmd?: string;
  endMarker?: string | null;
  force?: boolean;
}) {
  if (!isBureauChatVpsConfigured()) {
    throw new Error("CARTO_CHAT_VPS_URL manquant");
  }

  const dayYmd = opts?.dayYmd || todayParisYmd();
  const pending = await getPendingBureauVpsJob(dayYmd);
  const endMarker =
    (opts?.endMarker && opts.endMarker.trim()) ||
    pending?.endMarker ||
    null;

  let read: Awaited<ReturnType<typeof cartoChatVpsReadLast>>;
  try {
    read = await cartoChatVpsReadLast(
      endMarker
        ? { endMarker, kind: "carto", timeoutMs: 25_000 }
        : { kind: "carto", timeoutMs: 25_000 }
    );
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    const browserDead =
      /browser has been closed|Target closed|Target page|context or browser/i.test(
        msg
      );
    const soft =
      browserDead ||
      /timeout|injoignable|abort|ECONNRESET|fetch failed/i.test(msg);
    if (soft) {
      return {
        ok: true as const,
        pending: true as const,
        dayYmd,
        endMarker,
        answerChars: 0,
        message: browserDead
          ? "Chrome ChatGPT fermé sur le VPS — le brief est en file, mais il faut relancer Chrome (VNC) pour qu’il s’écrive"
          : "ChatGPT web pas encore lisible — réessaie dans quelques secondes",
      };
    }
    throw e;
  }
  const raw = read.answer || "";

  if (endMarker && !answerHasEndMarker(raw, endMarker) && !opts?.force) {
    return {
      ok: true as const,
      pending: true as const,
      dayYmd,
      endMarker,
      answerChars: raw.length,
      message: "ChatGPT web encore en train d’écrire — réessaie dans quelques secondes",
    };
  }

  const cleaned = stripEndMarker(raw, endMarker);
  const parsed = parseBureauAnswer(cleaned);

  const synced = await syncPlanFromChatgpt({
    dayYmd,
    summary: parsed.summary,
    strategyOutlook: parsed.strategyOutlook,
    items: parsed.items,
    delegations: parsed.delegations,
    strategyBreakdown: parsed.strategyBreakdown,
    conversationNotes: `Import ChatGPT web VPS (${new Date().toISOString()})\n\n${cleaned.slice(0, 4000)}`,
  });

  // Nettoie les jobs pending du jour
  await prisma.bureauInboxNote.deleteMany({
    where: { kind: PENDING_KIND, dayYmd },
  });

  return {
    ok: true as const,
    pending: false as const,
    dayYmd,
    endMarker,
    answerChars: cleaned.length,
    summary: synced.plan.summary,
    strategyOutlook: synced.strategyOutlook,
    delegations: synced.delegations,
    strategyBreakdownCreated: synced.strategyBreakdownCreated,
    items: synced.plan.items.map((it, i) => ({
      rank: i + 1,
      title: it.title,
      why: it.why,
      mode: it.mode,
      assigneeHint: it.assigneeHint,
      ventureHint: it.ventureHint,
    })),
  };
}

/** Cron / bouton sync bloquant : start + boucle courte de read (best-effort). */
export async function runBureauChatVpsOnce(opts?: {
  dayYmd?: string;
  maxWaitMs?: number;
}) {
  const dayYmd = opts?.dayYmd || todayParisYmd();
  const started = await startBureauChatVps({ dayYmd });
  const maxWait = Math.min(Math.max(opts?.maxWaitMs ?? 180_000, 30_000), 480_000);
  const t0 = Date.now();
  let lastChars = 0;

  while (Date.now() - t0 < maxWait) {
    await new Promise((r) => setTimeout(r, 8_000));
    const step = await completeBureauChatVps({
      dayYmd,
      endMarker: started.endMarker,
    });
    if (!step.pending) return { ...step, started };
    lastChars = step.answerChars;
  }

  return {
    ok: true as const,
    pending: true as const,
    dayYmd,
    endMarker: started.endMarker,
    answerChars: lastChars,
    message: "Timeout attente ChatGPT web — le job continue sur le VPS, reclique « Récupérer »",
    started,
  };
}
