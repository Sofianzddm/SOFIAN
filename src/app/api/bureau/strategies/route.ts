import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import {
  isBureauPriority,
  isBureauStrategyStatus,
  requireBureauSessionApi,
} from "@/lib/bureau";

export async function GET(request: NextRequest) {
  const auth = await requireBureauSessionApi(request);
  if (!auth.ok) return auth.response;

  const sp = new URL(request.url).searchParams;
  const ventureId = sp.get("ventureId")?.trim() || "";
  const status = sp.get("status")?.trim() || "";

  const strategies = await prisma.bureauStrategy.findMany({
    where: {
      ...(ventureId ? { ventureId } : {}),
      ...(status && isBureauStrategyStatus(status)
        ? { status }
        : { status: { not: "ARCHIVED" } }),
    },
    include: {
      venture: { select: { id: true, name: true, color: true, slug: true } },
      _count: { select: { actions: true } },
    },
    orderBy: [{ status: "asc" }, { priority: "desc" }, { deadline: "asc" }],
  });

  return NextResponse.json({ strategies });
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

  const ventureId = String(body.ventureId || "").trim();
  const title = String(body.title || "").trim();
  if (!ventureId || !title) {
    return NextResponse.json(
      { error: "ventureId et title requis" },
      { status: 400 }
    );
  }

  const venture = await prisma.bureauVenture.findFirst({
    where: { id: ventureId, archivedAt: null },
  });
  if (!venture) {
    return NextResponse.json({ error: "Venture introuvable" }, { status: 404 });
  }

  const priority = isBureauPriority(body.priority) ? body.priority : "NORMAL";
  const status = isBureauStrategyStatus(body.status) ? body.status : "IDEA";
  let deadline: Date | null = null;
  if (body.deadline) {
    const d = new Date(String(body.deadline));
    if (!Number.isNaN(d.getTime())) deadline = d;
  }

  const strategy = await prisma.bureauStrategy.create({
    data: {
      ventureId,
      title,
      intent: body.intent == null ? null : String(body.intent),
      deadline,
      priority,
      status,
      sortOrder: Number.isFinite(Number(body.sortOrder))
        ? Number(body.sortOrder)
        : 0,
    },
    include: {
      venture: { select: { id: true, name: true, color: true, slug: true } },
    },
  });

  return NextResponse.json({ strategy }, { status: 201 });
}
