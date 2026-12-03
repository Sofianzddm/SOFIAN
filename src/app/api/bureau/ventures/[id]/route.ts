import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireBureauSessionApi } from "@/lib/bureau";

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
  if (body.name != null) data.name = String(body.name).trim();
  if (body.color != null) data.color = String(body.color).slice(0, 32);
  if (body.notes !== undefined) {
    data.notes = body.notes == null ? null : String(body.notes);
  }
  if (body.sortOrder != null && Number.isFinite(Number(body.sortOrder))) {
    data.sortOrder = Number(body.sortOrder);
  }
  if (body.archived === true) data.archivedAt = new Date();
  if (body.archived === false) data.archivedAt = null;

  try {
    const venture = await prisma.bureauVenture.update({
      where: { id },
      data,
    });
    return NextResponse.json({ venture });
  } catch {
    return NextResponse.json({ error: "Introuvable" }, { status: 404 });
  }
}

export async function DELETE(request: NextRequest, ctx: Ctx) {
  const auth = await requireBureauSessionApi(request);
  if (!auth.ok) return auth.response;

  const { id } = await ctx.params;
  try {
    await prisma.bureauVenture.update({
      where: { id },
      data: { archivedAt: new Date() },
    });
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: "Introuvable" }, { status: 404 });
  }
}
