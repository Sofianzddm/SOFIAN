import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import {
  isBureauPriority,
  isBureauStrategyStatus,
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
  if (body.intent !== undefined) {
    data.intent = body.intent == null ? null : String(body.intent);
  }
  if (body.priority != null && isBureauPriority(body.priority)) {
    data.priority = body.priority;
  }
  if (body.status != null && isBureauStrategyStatus(body.status)) {
    data.status = body.status;
  }
  if (body.ventureId != null) data.ventureId = String(body.ventureId);
  if (body.deadline !== undefined) {
    if (body.deadline == null || body.deadline === "") {
      data.deadline = null;
    } else {
      const d = new Date(String(body.deadline));
      if (!Number.isNaN(d.getTime())) data.deadline = d;
    }
  }
  if (body.sortOrder != null && Number.isFinite(Number(body.sortOrder))) {
    data.sortOrder = Number(body.sortOrder);
  }

  try {
    const strategy = await prisma.bureauStrategy.update({
      where: { id },
      data,
      include: {
        venture: { select: { id: true, name: true, color: true, slug: true } },
      },
    });
    return NextResponse.json({ strategy });
  } catch {
    return NextResponse.json({ error: "Introuvable" }, { status: 404 });
  }
}

export async function DELETE(request: NextRequest, ctx: Ctx) {
  const auth = await requireBureauSessionApi(request);
  if (!auth.ok) return auth.response;

  const { id } = await ctx.params;
  try {
    await prisma.bureauStrategy.update({
      where: { id },
      data: { status: "ARCHIVED" },
    });
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: "Introuvable" }, { status: 404 });
  }
}
