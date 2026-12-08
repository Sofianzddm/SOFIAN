import { NextRequest, NextResponse } from "next/server";
import {
  isBureauPlanMode,
  requireBureauChatgptToken,
  syncPlanFromChatgpt,
} from "@/lib/bureau";
import { todayParisYmd } from "@/lib/user-activity-constants";
import type { DailyPlanItemDraft } from "@/lib/bureau/types";

/**
 * POST /api/bureau/chatgpt/sync-plan
 * ChatGPT (avec sa mémoire) pousse la liste analysée → Bureau.
 * Body: { summary, items[{title, why?, mode?, assigneeHint?, ventureHint?}], strategyOutlook?, delegations?, conversationNotes?, day? }
 */
export async function POST(request: NextRequest) {
  const auth = requireBureauChatgptToken(request);
  if (!auth.ok) return auth.response;

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "JSON invalide" }, { status: 400 });
  }

  const summary = String(body.summary || "").trim();
  if (!summary) {
    return NextResponse.json({ error: "summary requis" }, { status: 400 });
  }
  if (!Array.isArray(body.items) || !body.items.length) {
    return NextResponse.json({ error: "items requis" }, { status: 400 });
  }

  const day =
    typeof body.day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.day)
      ? body.day
      : todayParisYmd();

  const items: DailyPlanItemDraft[] = [];
  for (const row of body.items.slice(0, 10)) {
    if (!row || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    const title = String(r.title || "").trim();
    if (!title) continue;
    items.push({
      title,
      why: r.why == null ? null : String(r.why),
      mode: isBureauPlanMode(r.mode) ? r.mode : "DO",
      assigneeHint: r.assigneeHint == null ? null : String(r.assigneeHint),
      ventureHint: r.ventureHint == null ? null : String(r.ventureHint),
      actionId: r.actionId == null ? null : String(r.actionId),
    });
  }

  const delegations: { task: string; to: string; why: string }[] = [];
  if (Array.isArray(body.delegations)) {
    for (const d of body.delegations.slice(0, 12)) {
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

  try {
    const result = await syncPlanFromChatgpt({
      dayYmd: day,
      summary,
      strategyOutlook:
        body.strategyOutlook == null ? null : String(body.strategyOutlook),
      items,
      delegations,
      conversationNotes:
        typeof body.conversationNotes === "string"
          ? body.conversationNotes
          : typeof body.notes === "string"
            ? body.notes
            : null,
    });

    return NextResponse.json({
      ok: true,
      dayYmd: result.plan.dayYmd,
      summary: result.plan.summary,
      strategyOutlook: result.strategyOutlook,
      delegations: result.delegations,
      items: result.plan.items.map((it, i) => ({
        rank: i + 1,
        title: it.title,
        why: it.why,
        mode: it.mode,
        assigneeHint: it.assigneeHint,
        ventureHint: it.ventureHint,
        actionId: it.actionId,
      })),
      tip: "Confirme à Sofian la liste, surtout les DELEGATE (qui / quoi / deadline implicite).",
    });
  } catch (e) {
    console.error("[api.bureau.chatgpt.sync-plan]", e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Erreur" },
      { status: 500 }
    );
  }
}
