import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import {
  isBureauActionStatus,
  isBureauPriority,
  requireBureauSessionApi,
} from "@/lib/bureau";

export async function GET(request: NextRequest) {
  const auth = await requireBureauSessionApi(request);
  if (!auth.ok) return auth.response;

  const sp = new URL(request.url).searchParams;
  const ventureId = sp.get("ventureId")?.trim() || "";
  const strategyId = sp.get("strategyId")?.trim() || "";
  const status = sp.get("status")?.trim() || "";
  const openOnly = sp.get("open") === "1";

  const actions = await prisma.bureauAction.findMany({
    where: {
      ...(ventureId ? { ventureId } : {}),
      ...(strategyId ? { strategyId } : {}),
      ...(status && isBureauActionStatus(status)
        ? { status }
        : openOnly
          ? { status: { in: ["TODO", "DOING"] } }
          : { status: { not: "ARCHIVED" } }),
    },
    include: {
      venture: { select: { id: true, name: true, color: true, slug: true } },
      strategy: { select: { id: true, title: true, deadline: true } },
    },
    orderBy: [{ status: "asc" }, { priority: "desc" }, { dueAt: "asc" }],
    take: 200,
  });

  return NextResponse.json({ actions });
}

export async function POST(request: NextRequest) {
  const auth = await requireBureauSessionApi(request);
  if (!auth.ok) return auth.response;

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "JSON invalide" }, { status: 400 });
  }

  const title = String(body.title || "").trim();
  if (!title) {
    return NextResponse.json({ error: "title requis" }, { status: 400 });
  }

  const priority = isBureauPriority(body.priority) ? body.priority : "NORMAL";
  const status = isBureauActionStatus(body.status) ? body.status : "TODO";
  let dueAt: Date | null = null;
  if (body.dueAt) {
    const d = new Date(String(body.dueAt));
    if (!Number.isNaN(d.getTime())) dueAt = d;
  }

  const ventureId = body.ventureId ? String(body.ventureId) : null;
  const strategyId = body.strategyId ? String(body.strategyId) : null;

  const action = await prisma.bureauAction.create({
    data: {
      title,
      notes: body.notes == null ? null : String(body.notes),
      dueAt,
      priority,
      status,
      ventureId,
      strategyId,
      estimatedMinutes:
        body.estimatedMinutes != null &&
        Number.isFinite(Number(body.estimatedMinutes))
          ? Number(body.estimatedMinutes)
          : null,
      sortOrder: Number.isFinite(Number(body.sortOrder))
        ? Number(body.sortOrder)
        : 0,
      completedAt: status === "DONE" ? new Date() : null,
    },
    include: {
      venture: { select: { id: true, name: true, color: true, slug: true } },
      strategy: { select: { id: true, title: true, deadline: true } },
    },
  });

  return NextResponse.json({ action }, { status: 201 });
}
