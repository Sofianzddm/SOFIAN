import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import {
  isBureauActionStatus,
  isBureauPriority,
  requireBureauSessionApi,
} from "@/lib/bureau";

type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(request: NextRequest, ctx: Ctx) {
  const auth = await requireBureauSessionApi(request);
  if (!auth.ok) return auth.response;

  const { id } = await ctx.params;
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "JSON invalide" }, { status: 400 });
  }

  const data: Record<string, unknown> = {};
  if (body.title != null) data.title = String(body.title).trim();
  if (body.notes !== undefined) {
    data.notes = body.notes == null ? null : String(body.notes);
  }
  if (body.priority != null && isBureauPriority(body.priority)) {
    data.priority = body.priority;
  }
  if (body.status != null && isBureauActionStatus(body.status)) {
    data.status = body.status;
    if (body.status === "DONE") data.completedAt = new Date();
    if (body.status === "TODO" || body.status === "DOING") {
      data.completedAt = null;
    }
  }
  if (body.ventureId !== undefined) {
    data.ventureId = body.ventureId ? String(body.ventureId) : null;
  }
  if (body.strategyId !== undefined) {
    data.strategyId = body.strategyId ? String(body.strategyId) : null;
  }
  if (body.dueAt !== undefined) {
    if (body.dueAt == null || body.dueAt === "") data.dueAt = null;
    else {
      const d = new Date(String(body.dueAt));
      if (!Number.isNaN(d.getTime())) data.dueAt = d;
    }
  }
  if (
    body.estimatedMinutes !== undefined &&
    Number.isFinite(Number(body.estimatedMinutes))
  ) {
    data.estimatedMinutes = Number(body.estimatedMinutes);
  }

  try {
    const action = await prisma.bureauAction.update({
      where: { id },
      data,
      include: {
        venture: { select: { id: true, name: true, color: true, slug: true } },
        strategy: { select: { id: true, title: true, deadline: true } },
      },
    });
    return NextResponse.json({ action });
  } catch {
    return NextResponse.json({ error: "Introuvable" }, { status: 404 });
  }
}

export async function DELETE(request: NextRequest, ctx: Ctx) {
  const auth = await requireBureauSessionApi(request);
  if (!auth.ok) return auth.response;

  const { id } = await ctx.params;
  try {
    await prisma.bureauAction.update({
      where: { id },
      data: { status: "ARCHIVED" },
    });
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: "Introuvable" }, { status: 404 });
  }
}
